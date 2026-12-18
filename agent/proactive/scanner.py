from datetime import datetime, timedelta, timezone
import re
from typing import Dict, List, Set

from agent.db.connection import DatabaseManager, db_manager
from agent.db.preferences_repo import PreferencesRepository
from agent.models.alerts import AlertSeverity, ProactiveAlert, ProactiveAlertType
from agent.models.preferences import ConstraintType

_STOPWORDS: Set[str] = {
    "the", "and", "for", "with", "need", "before", "after", "from", "this", "that",
    "your", "urgent", "review", "finalize", "quick", "about", "what", "will", "have",
}


def _keywords(text: str) -> Set[str]:
    tokens = re.findall(r"[a-zA-Z0-9]{3,}", (text or "").lower())
    return {t for t in tokens if t not in _STOPWORDS}


def _find_open_slot_hint(events: List[Dict], duration_minutes: int = 45) -> tuple[str, str]:
    """Compute a dynamic upcoming open slot instead of hardcoded 2026-10-31 timestamps."""
    base_day = datetime.now(timezone.utc).replace(hour=11, minute=30, second=0, microsecond=0)
    if events:
        try:
            first_start = str(events[0]["start_time"]).replace("Z", "+00:00")
            parsed = datetime.fromisoformat(first_start)
            base_day = parsed.replace(hour=16, minute=0, second=0, microsecond=0)
        except Exception:
            pass
    end_dt = base_day + timedelta(minutes=duration_minutes)
    return base_day.strftime("%Y-%m-%d %H:%M:%S"), end_dt.strftime("%Y-%m-%d %H:%M:%S")


class ProactiveScanner:
    def __init__(self, manager: DatabaseManager = db_manager):
        self.manager = manager
        self.pref_repo = PreferencesRepository(manager)

    def scan_all(self, user_id: str = "default_user") -> List[ProactiveAlert]:
        """Run all deterministic checks and return deduplicated alerts."""
        alerts: List[ProactiveAlert] = []
        alerts.extend(self.scan_schedule_conflicts())
        alerts.extend(self.scan_preference_violations(user_id=user_id))
        alerts.extend(self.scan_impending_deadlines())
        alerts.extend(self.scan_tri_vector_deadlocks())

        seen: Set[str] = set()
        deduped: List[ProactiveAlert] = []
        for a in alerts:
            if a.alert_id not in seen:
                seen.add(a.alert_id)
                deduped.append(a)
        return deduped

    def scan_schedule_conflicts(self) -> List[ProactiveAlert]:
        """Detect mathematical interval overlaps between confirmed appointments."""
        alerts = []
        with self.manager.get_connection() as conn:
            rows = conn.execute(
                """
                SELECT event_id, title, start_time, end_time FROM mock_calendar_events
                WHERE status = 'CONFIRMED'
                ORDER BY start_time ASC;
                """
            ).fetchall()

        events = [dict(r) for r in rows]
        suggested_start, suggested_end = _find_open_slot_hint(events, duration_minutes=60)

        for i in range(len(events)):
            for j in range(i + 1, len(events)):
                ev1, ev2 = events[i], events[j]
                if ev1["start_time"] < ev2["end_time"] and ev2["start_time"] < ev1["end_time"]:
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

    def scan_preference_violations(self, user_id: str = "default_user") -> List[ProactiveAlert]:
        """Detect appointments that violate user soft or hard constraints."""
        alerts = []
        with self.manager.get_connection() as conn:
            rows = conn.execute(
                "SELECT * FROM mock_calendar_events WHERE status = 'CONFIRMED';"
            ).fetchall()

        for row in rows:
            allowed, reason, violated_pref = self.pref_repo.evaluate_calendar_slot(
                start_time_str=row["start_time"],
                end_time_str=row["end_time"],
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

    def scan_impending_deadlines(self) -> List[ProactiveAlert]:
        """Detect pending urgent or high-priority tasks."""
        alerts = []
        with self.manager.get_connection() as conn:
            rows = conn.execute(
                """
                SELECT * FROM mock_tasks
                WHERE status = 'PENDING' AND (priority = 'URGENT' OR priority = 'HIGH');
                """
            ).fetchall()
            events = [
                dict(r)
                for r in conn.execute(
                    "SELECT start_time, end_time FROM mock_calendar_events WHERE status = 'CONFIRMED' ORDER BY start_time ASC;"
                ).fetchall()
            ]

        focus_start, focus_end = _find_open_slot_hint(events, duration_minutes=45)
        for row in rows:
            alert_id = f"alert_deadline_{row['task_id']}"
            alerts.append(
                ProactiveAlert(
                    alert_id=alert_id,
                    alert_type=ProactiveAlertType.IMPENDING_DEADLINE,
                    severity=AlertSeverity.HIGH if row["priority"] == "URGENT" else AlertSeverity.MEDIUM,
                    title=f"Priority Deadline: '{row['title']}'",
                    description=f"Task is marked {row['priority']} and due at {row['due_date']}.",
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

    def scan_tri_vector_deadlocks(self) -> List[ProactiveAlert]:
        """
        Tri-Vector Correlation: Correlate unread high-priority emails with pending urgent/high
        tasks via real keyword/topic intersection before proposing a coordinated resolution.
        """
        alerts = []
        with self.manager.get_connection() as conn:
            email_rows = conn.execute(
                """
                SELECT * FROM mock_emails
                WHERE is_read = 0 AND priority IN ('HIGH', 'URGENT') AND status = 'INBOX'
                ORDER BY received_at DESC;
                """
            ).fetchall()

            task_rows = conn.execute(
                """
                SELECT * FROM mock_tasks
                WHERE status = 'PENDING' AND priority IN ('URGENT', 'HIGH')
                ORDER BY due_date ASC;
                """
            ).fetchall()

            event_count = conn.execute(
                "SELECT COUNT(*) AS cnt FROM mock_calendar_events WHERE status = 'CONFIRMED';"
            ).fetchone()["cnt"]

        for email_row in email_rows:
            email_kw = _keywords(f"{email_row['subject']} {email_row['body']}")
            for task_row in task_rows:
                task_kw = _keywords(f"{task_row['title']} {task_row['description'] or ''}")
                shared = sorted(email_kw & task_kw)
                if not shared:
                    continue

                alert_id = f"alert_tri_vector_{email_row['email_id']}_{task_row['task_id']}"
                sender = email_row["sender"]
                sender_name = sender.split("@")[0].replace(".", " ").title() if "@" in sender else sender
                alerts.append(
                    ProactiveAlert(
                        alert_id=alert_id,
                        alert_type=ProactiveAlertType.TRI_VECTOR_DEADLOCK,
                        severity=AlertSeverity.CRITICAL,
                        title=f"Tri-App Deadlock: Review Needed for '{task_row['title']}'",
                        description=(
                            f"Stakeholder '{sender}' requested coordination on '{email_row['subject']}' "
                            f"(shared topic: {', '.join(shared)}), blocking task '{task_row['title']}' "
                            f"due at {task_row['due_date']} across {event_count} confirmed calendar block(s)."
                        ),
                        detected_entities={
                            "email": dict(email_row),
                            "task": dict(task_row),
                            "shared_keywords": shared,
                        },
                        proposed_resolution=(
                            f"Hold 30m before '{task_row['due_date']}' and reply to '{sender}' "
                            f"confirming the review slot."
                        ),
                        proposed_action={
                            "tool_name": "send_email",
                            "parameters": {
                                "recipient": sender,
                                "subject": f"Re: {email_row['subject']}",
                                "body": (
                                    f"Hi {sender_name}, I saw your note regarding '{email_row['subject']}' "
                                    f"and our '{task_row['title']}' deadline ({task_row['due_date']}). "
                                    f"Let's hold a 30-minute review slot prior to the deadline."
                                ),
                            },
                        },
                    )
                )
        return alerts


proactive_scanner = ProactiveScanner()
