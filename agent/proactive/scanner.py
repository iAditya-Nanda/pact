from datetime import datetime, timedelta, timezone
import os
import re
from typing import Any, Dict, List, Optional, Set, Tuple

from agent.db.connection import DatabaseManager, db_manager
from agent.db.oauth_repo import OAuthTokenRepository
from agent.db.preferences_repo import PreferencesRepository
from agent.models.alerts import AlertSeverity, ProactiveAlert, ProactiveAlertType
from agent.models.preferences import ConstraintType
from agent.proactive.email_intelligence import EmailIntelligenceService
from agent.tools.google_workspace import (
    GoogleCalendarAdapter,
    GoogleGmailAdapter,
    GoogleTasksAdapter,
)

_STOPWORDS: Set[str] = {
    "the", "and", "for", "with", "need", "before", "after", "from", "this", "that",
    "your", "urgent", "review", "finalize", "quick", "about", "what", "will", "have",
}


def _keywords(text: str) -> Set[str]:
    tokens = re.findall(r"[a-zA-Z0-9]{3,}", (text or "").lower())
    return {t for t in tokens if t not in _STOPWORDS}


def _parse_dt(raw: str) -> Optional[datetime]:
    if not raw:
        return None
    cleaned = str(raw).strip().replace("Z", "+00:00")
    try:
        dt = datetime.fromisoformat(cleaned)
        return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)
    except Exception:
        for fmt in ("%Y-%m-%d %H:%M:%S", "%Y-%m-%d %H:%M", "%Y-%m-%d"):
            try:
                return datetime.strptime(cleaned, fmt).replace(tzinfo=timezone.utc)
            except Exception:
                continue
    return None


def _find_open_slot_hint(events: List[Dict[str, Any]], duration_minutes: int = 45) -> Tuple[str, str]:
    """Compute a dynamic upcoming open slot that avoids existing confirmed events."""
    now = datetime.now(timezone.utc).replace(minute=0, second=0, microsecond=0) + timedelta(hours=1)
    dur = timedelta(minutes=duration_minutes)
    busy: List[Tuple[datetime, datetime]] = []
    for ev in events:
        s = _parse_dt(ev.get("start_time", ""))
        e = _parse_dt(ev.get("end_time", ""))
        if s and e and e > s:
            busy.append((s, e))
    busy.sort(key=lambda pair: pair[0])

    cursor = now
    for b_start, b_end in busy:
        if b_start > cursor and (b_start - cursor) >= dur:
            return cursor.strftime("%Y-%m-%d %H:%M:%S"), (cursor + dur).strftime("%Y-%m-%d %H:%M:%S")
        if b_end > cursor:
            cursor = b_end
    return cursor.strftime("%Y-%m-%d %H:%M:%S"), (cursor + dur).strftime("%Y-%m-%d %H:%M:%S")


class ProactiveScanner:
    def __init__(self, manager: DatabaseManager = db_manager):
        self.manager = manager
        self.pref_repo = PreferencesRepository(manager)
        self.oauth_repo = OAuthTokenRepository(manager)
        self.email_intel = EmailIntelligenceService(manager=manager)

    def _has_live_google(self, user_id: str) -> bool:
        if os.getenv("PACT_FORCE_MOCK_TOOLS", "false").lower() in {"1", "true", "yes"}:
            return False
        try:
            return bool(self.oauth_repo.get_valid_access_token(user_id=user_id))
        except Exception:
            return False

    def _load_snapshot(self, user_id: str) -> Tuple[List[Dict[str, Any]], List[Dict[str, Any]], List[Dict[str, Any]]]:
        """Load events, pending tasks, and unread emails from live Google Workspace when authorized, else SQLite."""
        if self._has_live_google(user_id):
            token_fn = lambda: self.oauth_repo.get_valid_access_token(user_id=user_id)  # noqa: E731
            cal = GoogleCalendarAdapter(token_fn)
            tasks_svc = GoogleTasksAdapter(token_fn)
            gmail = GoogleGmailAdapter(token_fn)
            try:
                now = datetime.now(timezone.utc)
                ev_models = cal.list_events(
                    start_time=now.replace(hour=0, minute=0, second=0, microsecond=0).isoformat(),
                    end_time=(now + timedelta(days=7)).isoformat(),
                )
                events = [e.model_dump() for e in ev_models if e.status != "CANCELLED"]
            except Exception:
                events = []
            try:
                task_models = tasks_svc.list_tasks(status="PENDING")
                tasks = [t.model_dump() for t in task_models]
            except Exception:
                tasks = []
            try:
                mail_models = gmail.search_inbox("is:unread", limit=15)
                emails = [m.model_dump() for m in mail_models if not m.is_read]
            except Exception:
                emails = []
            return events, tasks, emails

        with self.manager.get_connection() as conn:
            events = [
                dict(r)
                for r in conn.execute(
                    """
                    SELECT event_id, title, start_time, end_time, description FROM mock_calendar_events
                    WHERE status = 'CONFIRMED'
                    ORDER BY start_time ASC;
                    """
                ).fetchall()
            ]
            tasks = [
                dict(r)
                for r in conn.execute(
                    """
                    SELECT * FROM mock_tasks
                    WHERE status = 'PENDING'
                    ORDER BY due_date ASC;
                    """
                ).fetchall()
            ]
            emails = [
                dict(r)
                for r in conn.execute(
                    """
                    SELECT * FROM mock_emails
                    WHERE is_read = 0 AND status = 'INBOX'
                    ORDER BY received_at DESC;
                    """
                ).fetchall()
            ]
        return events, tasks, emails

    def scan_all(self, user_id: str = "default_user") -> List[ProactiveAlert]:
        """Run all deterministic checks and AI email intent extraction against live Google Workspace (when connected) or local SQLite."""
        events, tasks, emails = self._load_snapshot(user_id=user_id)
        alerts: List[ProactiveAlert] = []
        alerts.extend(self.scan_schedule_conflicts(events=events))
        alerts.extend(self.scan_preference_violations(user_id=user_id, events=events))
        alerts.extend(self.scan_impending_deadlines(tasks=tasks, events=events))
        alerts.extend(self.scan_tri_vector_deadlocks(emails=emails, tasks=tasks, events=events))
        alerts.extend(self.scan_incoming_email_intents(user_id=user_id, emails=emails, events=events))

        seen: Set[str] = set()
        deduped: List[ProactiveAlert] = []
        for a in alerts:
            if a.alert_id not in seen:
                seen.add(a.alert_id)
                deduped.append(a)
        return deduped

    def scan_incoming_email_intents(
        self,
        user_id: str = "default_user",
        emails: Optional[List[Dict[str, Any]]] = None,
        events: Optional[List[Dict[str, Any]]] = None,
        max_emails: int = 15,
        max_tier_b: int = 5,
    ) -> List[ProactiveAlert]:
        """Run the 3-stage funnel (Spam -> Encoder Relevancy -> Tier B LLM) on new unread emails."""
        if emails is None or events is None:
            le, _, lm = self._load_snapshot(user_id=user_id)
            events = events if events is not None else le
            emails = emails if emails is not None else lm

        live_gmail = None
        if self._has_live_google(user_id):
            token_fn = lambda: self.oauth_repo.get_valid_access_token(user_id=user_id)  # noqa: E731
            live_gmail = GoogleGmailAdapter(token_fn)

        alerts: List[ProactiveAlert] = []
        inspected = 0
        escalated = 0
        for em in emails:
            if inspected >= max_emails or escalated >= max_tier_b:
                break
            email_id = str(em.get("email_id") or "")
            if not email_id or self.email_intel.is_processed(user_id, email_id):
                continue

            sender = str(em.get("sender") or "")
            subject = str(em.get("subject") or "")
            body = str(em.get("body") or "")

            if live_gmail is not None:
                try:
                    full_msg = live_gmail.read_email(email_id)
                    if full_msg and full_msg.body:
                        body = full_msg.body
                        sender = full_msg.sender or sender
                        subject = full_msg.subject or subject
                except Exception:
                    pass

            triage, extraction = self.email_intel.analyze_email_with_triage(
                user_id=user_id,
                email_id=email_id,
                sender=sender,
                subject=subject,
                body=body,
                use_llm=True,
            )
            self.email_intel.mark_processed(user_id, email_id, extraction, triage=triage)
            inspected += 1
            if triage.should_escalate_to_tier_b:
                escalated += 1

            alert = self.email_intel.build_alert(
                user_id=user_id,
                email_id=email_id,
                sender=sender,
                subject=subject,
                extraction=extraction,
                existing_events=events,
            )
            if alert:
                alerts.append(alert)

        return alerts

    def scan_schedule_conflicts(self, events: Optional[List[Dict[str, Any]]] = None) -> List[ProactiveAlert]:
        """Detect mathematical interval overlaps between confirmed appointments."""
        if events is None:
            events, _, _ = self._load_snapshot("default_user")
        alerts: List[ProactiveAlert] = []
        suggested_start, suggested_end = _find_open_slot_hint(events, duration_minutes=60)

        for i in range(len(events)):
            for j in range(i + 1, len(events)):
                ev1, ev2 = events[i], events[j]
                s1, e1 = _parse_dt(ev1.get("start_time", "")), _parse_dt(ev1.get("end_time", ""))
                s2, e2 = _parse_dt(ev2.get("start_time", "")), _parse_dt(ev2.get("end_time", ""))
                overlaps = (s1 < e2 and s2 < e1) if (s1 and e1 and s2 and e2) else (
                    ev1.get("start_time", "") < ev2.get("end_time", "")
                    and ev2.get("start_time", "") < ev1.get("end_time", "")
                )
                if overlaps:
                    alert_id = f"alert_conflict_{ev1['event_id']}_{ev2['event_id']}"
                    alerts.append(
                        ProactiveAlert(
                            alert_id=alert_id,
                            alert_type=ProactiveAlertType.SCHEDULE_CONFLICT,
                            severity=AlertSeverity.HIGH,
                            title=f"Schedule Conflict: '{ev1['title']}' overlaps with '{ev2['title']}'",
                            description=(
                                f"Meeting '{ev1['title']}' ({ev1['start_time']} - {ev1['end_time']}) "
                                f"conflicts with '{ev2['title']}' ({ev2['start_time']} - {ev2['end_time']})."
                            ),
                            detected_entities={"event_a": ev1, "event_b": ev2},
                            proposed_resolution=f"Reschedule '{ev1['title']}' to {suggested_start}.",
                            proposed_action={
                                "tool_name": "reschedule_calendar_event",
                                "parameters": {
                                    "event_id": ev1["event_id"],
                                    "new_start": suggested_start,
                                    "new_end": suggested_end,
                                },
                            },
                        )
                    )
        return alerts

    def scan_preference_violations(
        self,
        user_id: str = "default_user",
        events: Optional[List[Dict[str, Any]]] = None,
    ) -> List[ProactiveAlert]:
        """Detect appointments that violate user soft or hard constraints."""
        if events is None:
            events, _, _ = self._load_snapshot(user_id=user_id)
        alerts: List[ProactiveAlert] = []
        for row in events:
            allowed, reason, violated_pref = self.pref_repo.evaluate_calendar_slot(
                start_time_str=row.get("start_time", ""),
                end_time_str=row.get("end_time", ""),
                attendee_email=None,
                user_id=user_id,
            )
            if not allowed and violated_pref:
                severity = (
                    AlertSeverity.CRITICAL
                    if violated_pref.constraint_type == ConstraintType.HARD
                    else AlertSeverity.MEDIUM
                )
                alert_id = f"alert_pref_{row['event_id']}_{violated_pref.rule_key}"
                alerts.append(
                    ProactiveAlert(
                        alert_id=alert_id,
                        alert_type=ProactiveAlertType.PREFERENCE_VIOLATION,
                        severity=severity,
                        title=f"Policy Violation: '{row['title']}' breaches '{violated_pref.rule_key}'",
                        description=reason or "Violates active user preference.",
                        detected_entities={"event": dict(row), "preference_id": violated_pref.preference_id},
                        proposed_resolution="Move meeting outside the restricted window.",
                    )
                )
        return alerts

    def scan_impending_deadlines(
        self,
        tasks: Optional[List[Dict[str, Any]]] = None,
        events: Optional[List[Dict[str, Any]]] = None,
    ) -> List[ProactiveAlert]:
        """Detect pending urgent/high-priority or soon-due tasks."""
        if tasks is None or events is None:
            loaded_events, loaded_tasks, _ = self._load_snapshot("default_user")
            events = events if events is not None else loaded_events
            tasks = tasks if tasks is not None else loaded_tasks

        alerts: List[ProactiveAlert] = []
        now = datetime.now(timezone.utc)
        focus_start, focus_end = _find_open_slot_hint(events, duration_minutes=45)

        for row in tasks:
            prio = str(row.get("priority", "MEDIUM")).upper()
            due_dt = _parse_dt(row.get("due_date") or "")
            is_soon = bool(due_dt and due_dt <= now + timedelta(hours=36))
            if prio not in {"URGENT", "HIGH"} and not is_soon:
                continue

            alert_id = f"alert_deadline_{row['task_id']}"
            alerts.append(
                ProactiveAlert(
                    alert_id=alert_id,
                    alert_type=ProactiveAlertType.IMPENDING_DEADLINE,
                    severity=AlertSeverity.HIGH if prio == "URGENT" else AlertSeverity.MEDIUM,
                    title=f"Priority Deadline: '{row['title']}'",
                    description=f"Task is marked {prio} and due at {row.get('due_date') or 'soon'}.",
                    detected_entities={"task": dict(row)},
                    proposed_resolution="Block 45m of focus time on calendar to complete this deliverable.",
                    proposed_action={
                        "tool_name": "create_calendar_event",
                        "parameters": {
                            "title": f"Focus Block: {row['title']}",
                            "start_time": focus_start,
                            "end_time": focus_end,
                        },
                    },
                )
            )
        return alerts

    def scan_tri_vector_deadlocks(
        self,
        emails: Optional[List[Dict[str, Any]]] = None,
        tasks: Optional[List[Dict[str, Any]]] = None,
        events: Optional[List[Dict[str, Any]]] = None,
    ) -> List[ProactiveAlert]:
        """Correlate unread emails with pending tasks via keyword/topic intersection."""
        if emails is None or tasks is None or events is None:
            le, lt, lm = self._load_snapshot("default_user")
            events = events if events is not None else le
            tasks = tasks if tasks is not None else lt
            emails = emails if emails is not None else lm

        alerts: List[ProactiveAlert] = []
        event_count = len(events)

        for email_row in emails:
            email_prio = str(email_row.get("priority", "NORMAL")).upper()
            if email_prio not in {"HIGH", "URGENT"}:
                continue
            email_kw = _keywords(f"{email_row.get('subject', '')} {email_row.get('body', '')}")
            for task_row in tasks:
                task_prio = str(task_row.get("priority", "MEDIUM")).upper()
                if task_prio not in {"HIGH", "URGENT"}:
                    continue
                task_kw = _keywords(f"{task_row.get('title', '')} {task_row.get('description') or ''}")
                shared = sorted(email_kw & task_kw)
                if not shared:
                    continue

                alert_id = f"alert_tri_vector_{email_row['email_id']}_{task_row['task_id']}"
                sender = str(email_row.get("sender", ""))
                sender_name = sender.split("@")[0].replace(".", " ").title() if "@" in sender else sender
                alerts.append(
                    ProactiveAlert(
                        alert_id=alert_id,
                        alert_type=ProactiveAlertType.TRI_VECTOR_DEADLOCK,
                        severity=AlertSeverity.CRITICAL,
                        title=f"Tri-App Deadlock: Review Needed for '{task_row['title']}'",
                        description=(
                            f"Stakeholder '{sender}' requested coordination on '{email_row.get('subject', '')}' "
                            f"(shared topic: {', '.join(shared)}), blocking task '{task_row['title']}' "
                            f"due at {task_row.get('due_date')} across {event_count} confirmed calendar block(s)."
                        ),
                        detected_entities={
                            "email": dict(email_row),
                            "task": dict(task_row),
                            "shared_keywords": shared,
                        },
                        proposed_resolution=(
                            f"Hold 30m before '{task_row.get('due_date')}' and reply to '{sender}' "
                            f"confirming the review slot."
                        ),
                        proposed_action={
                            "tool_name": "send_email",
                            "parameters": {
                                "recipient": sender,
                                "subject": f"Re: {email_row.get('subject', '')}",
                                "body": (
                                    f"Hi {sender_name}, I saw your note regarding '{email_row.get('subject', '')}' "
                                    f"and our '{task_row['title']}' deadline ({task_row.get('due_date')}). "
                                    f"Let's hold a 30-minute review slot prior to the deadline."
                                ),
                            },
                        },
                    )
                )
        return alerts


proactive_scanner = ProactiveScanner()
