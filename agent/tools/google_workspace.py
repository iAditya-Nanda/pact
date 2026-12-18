import base64
from datetime import datetime, timedelta, timezone
from email.message import EmailMessage as MIMEBuildMessage
import time
from typing import Any, Callable, Dict, List, Optional
import httpx

from agent.tools.base import (
    CalendarEvent,
    EmailMessage,
    ICalendarService,
    IEmailService,
    ITaskService,
    TaskItem,
)

RETRYABLE_STATUS = {429, 500, 502, 503, 504}


def _to_rfc3339(ts: Optional[str], default_offset_hours: int = 1) -> str:
    if not ts:
        dt = datetime.now(timezone.utc).replace(minute=0, second=0, microsecond=0) + timedelta(
            hours=default_offset_hours
        )
        return dt.isoformat()
    cleaned = ts.strip()
    if "T" in cleaned:
        return cleaned if ("Z" in cleaned or "+" in cleaned) else f"{cleaned}Z"
    try:
        dt = datetime.strptime(cleaned, "%Y-%m-%d %H:%M:%S").replace(tzinfo=timezone.utc)
        return dt.isoformat()
    except Exception:
        return cleaned


def _google_request(
    token_provider: Callable[[], Optional[str]],
    method: str,
    url: str,
    params: Optional[Dict[str, Any]] = None,
    json_body: Optional[Dict[str, Any]] = None,
    max_retries: int = 2,
) -> Dict[str, Any]:
    token = token_provider()
    if not token:
        raise RuntimeError("Missing Google OAuth access token for live Workspace call.")

    headers = {"Authorization": f"Bearer {token}", "Content-Type": "application/json"}
    last_exc: Optional[Exception] = None
    for attempt in range(max_retries + 1):
        try:
            with httpx.Client(timeout=15.0) as client:
                resp = client.request(method, url, headers=headers, params=params, json=json_body)
            if resp.status_code in RETRYABLE_STATUS and attempt < max_retries:
                time.sleep(0.5 * (2**attempt))
                continue
            resp.raise_for_status()
            return resp.json() if resp.content else {}
        except (httpx.TimeoutException, httpx.TransportError, httpx.HTTPStatusError) as exc:
            last_exc = exc
            status = getattr(getattr(exc, "response", None), "status_code", None)
            if status and status not in RETRYABLE_STATUS:
                raise RuntimeError(f"Google API {method} {url} failed ({status}): {exc}") from exc
            if attempt < max_retries:
                time.sleep(0.5 * (2**attempt))
                continue
            break
    raise RuntimeError(f"Google API request failed after retries: {last_exc}") from last_exc


class GoogleGmailAdapter(IEmailService):
    BASE_URL = "https://gmail.googleapis.com/gmail/v1/users/me"

    def __init__(self, token_provider: Callable[[], Optional[str]]):
        self._token_provider = token_provider

    def search_inbox(self, query: str = "", limit: int = 10, **kwargs) -> List[EmailMessage]:
        q = query or kwargs.get("q") or kwargs.get("sender") or ""
        data = _google_request(
            self._token_provider,
            "GET",
            f"{self.BASE_URL}/messages",
            params={"q": q, "maxResults": min(limit, 25)},
        )
        messages: List[EmailMessage] = []
        for item in data.get("messages", [])[:limit]:
            msg = self.read_email(item["id"])
            if msg:
                messages.append(msg)
        return messages

    def read_email(self, email_id: str, **kwargs) -> Optional[EmailMessage]:
        data = _google_request(
            self._token_provider,
            "GET",
            f"{self.BASE_URL}/messages/{email_id}",
            params={"format": "metadata", "metadataHeaders": ["From", "To", "Subject", "Date"]},
        )
        headers = {
            h["name"].lower(): h["value"]
            for h in data.get("payload", {}).get("headers", [])
        }
        labels = data.get("labelIds", [])
        return EmailMessage(
            email_id=data["id"],
            sender=headers.get("from", "Unknown"),
            recipient=headers.get("to", "me"),
            subject=headers.get("subject", "(No Subject)"),
            body=data.get("snippet", ""),
            priority="HIGH" if "IMPORTANT" in labels else "NORMAL",
            is_read="UNREAD" not in labels,
            status="SENT" if "SENT" in labels else ("DRAFT" if "DRAFT" in labels else "INBOX"),
            received_at=headers.get("date", ""),
        )

    def _encode_raw_mime(self, recipient: str, subject: str, body: str) -> str:
        msg = MIMEBuildMessage()
        msg["To"] = recipient
        msg["Subject"] = subject
        msg.set_content(body)
        return base64.urlsafe_b64encode(msg.as_bytes()).decode("ascii")

    def create_draft(
        self,
        recipient: Optional[str] = None,
        subject: Optional[str] = None,
        body: Optional[str] = None,
        **kwargs,
    ) -> Dict[str, Any]:
        rcpt = recipient or kwargs.get("to")
        if not rcpt:
            raise ValueError("Cannot create draft without recipient email address.")
        sbj = subject or "Follow-up"
        bdy = body or ""
        raw = self._encode_raw_mime(rcpt, sbj, bdy)
        res = _google_request(
            self._token_provider,
            "POST",
            f"{self.BASE_URL}/drafts",
            json_body={"message": {"raw": raw}},
        )
        return {"draft_id": res.get("id", ""), "recipient": rcpt, "subject": sbj, "status": "DRAFT"}

    def send_email(
        self,
        recipient: Optional[str] = None,
        subject: Optional[str] = None,
        body: Optional[str] = None,
        draft_id: Optional[str] = None,
        idempotency_key: str = "",
        **kwargs,
    ) -> Dict[str, Any]:
        rcpt = recipient or kwargs.get("to")
        if not rcpt:
            raise ValueError("Cannot send email without recipient email address.")
        sbj = subject or "Follow-up"
        bdy = body or ""
        raw = self._encode_raw_mime(rcpt, sbj, bdy)
        res = _google_request(
            self._token_provider,
            "POST",
            f"{self.BASE_URL}/messages/send",
            json_body={"raw": raw},
        )
        return {
            "message_id": res.get("id", ""),
            "recipient": rcpt,
            "subject": sbj,
            "status": "SENT",
            "delivered": True,
        }

    def verify_sent(self, message_id: str) -> bool:
        data = _google_request(self._token_provider, "GET", f"{self.BASE_URL}/messages/{message_id}")
        return "SENT" in data.get("labelIds", [])


class GoogleCalendarAdapter(ICalendarService):
    BASE_URL = "https://www.googleapis.com/calendar/v3/calendars/primary"

    def __init__(self, token_provider: Callable[[], Optional[str]]):
        self._token_provider = token_provider

    def list_events(
        self,
        start_time: Optional[str] = None,
        end_time: Optional[str] = None,
        **kwargs,
    ) -> List[CalendarEvent]:
        t_min = _to_rfc3339(start_time or kwargs.get("start"), default_offset_hours=0)
        t_max = _to_rfc3339(end_time or kwargs.get("end"), default_offset_hours=168)
        data = _google_request(
            self._token_provider,
            "GET",
            f"{self.BASE_URL}/events",
            params={"timeMin": t_min, "timeMax": t_max, "singleEvents": "true", "orderBy": "startTime"},
        )
        return [self._to_model(ev) for ev in data.get("items", []) if ev.get("status") != "cancelled"]

    def check_conflicts(
        self,
        proposed_start: Optional[str] = None,
        proposed_end: Optional[str] = None,
        **kwargs,
    ) -> Dict[str, Any]:
        p_start = _to_rfc3339(proposed_start or kwargs.get("start_time") or kwargs.get("start"), default_offset_hours=1)
        p_end = _to_rfc3339(proposed_end or kwargs.get("end_time") or kwargs.get("end"), default_offset_hours=2)
        events = self.list_events(start_time=p_start, end_time=p_end)
        conflicts = [ev.model_dump() for ev in events]
        return {
            "has_conflict": len(conflicts) > 0,
            "conflict_count": len(conflicts),
            "conflicting_events": conflicts,
            "proposed_start": p_start,
            "proposed_end": p_end,
        }

    def create_event(
        self,
        title: Optional[str] = None,
        start_time: Optional[str] = None,
        end_time: Optional[str] = None,
        attendees: Optional[List[str]] = None,
        description: Optional[str] = None,
        idempotency_key: str = "",
        **kwargs,
    ) -> Dict[str, Any]:
        s_iso = _to_rfc3339(start_time or kwargs.get("start"), default_offset_hours=1)
        e_iso = _to_rfc3339(end_time or kwargs.get("end"), default_offset_hours=2)
        body: Dict[str, Any] = {
            "summary": title or kwargs.get("summary") or "New Meeting",
            "description": description or "",
            "start": {"dateTime": s_iso},
            "end": {"dateTime": e_iso},
        }
        if attendees:
            body["attendees"] = [{"email": a} for a in attendees if "@" in a]

        res = _google_request(self._token_provider, "POST", f"{self.BASE_URL}/events", json_body=body)
        evt_id = res["id"]
        return {
            "event_id": evt_id,
            "title": res.get("summary", body["summary"]),
            "description": res.get("description"),
            "start_time": res.get("start", {}).get("dateTime", s_iso),
            "end_time": res.get("end", {}).get("dateTime", e_iso),
            "attendees": attendees or [],
            "status": "CONFIRMED",
            "compensating_action": {
                "tool_name": "cancel_calendar_event",
                "parameters": {"event_id": evt_id},
            },
        }

    def _find_event(self, event_id: Optional[str], kwargs: Dict[str, Any]) -> Dict[str, Any]:
        if event_id:
            try:
                return _google_request(self._token_provider, "GET", f"{self.BASE_URL}/events/{event_id}")
            except RuntimeError:
                pass
        query = str(event_id or kwargs.get("title") or kwargs.get("person") or "").strip()
        if not query:
            raise ValueError("Missing event identifier or search criteria.")
        data = _google_request(
            self._token_provider,
            "GET",
            f"{self.BASE_URL}/events",
            params={"q": query, "singleEvents": "true", "maxResults": 5},
        )
        items = [i for i in data.get("items", []) if i.get("status") != "cancelled"]
        if len(items) == 1:
            return items[0]
        if len(items) > 1:
            raise ValueError(f"Ambiguous calendar events matching '{query}'")
        raise ValueError(f"Calendar event matching '{query}' not found.")

    def reschedule_event(
        self,
        event_id: Optional[str] = None,
        new_start: Optional[str] = None,
        new_end: Optional[str] = None,
        idempotency_key: str = "",
        **kwargs,
    ) -> Dict[str, Any]:
        existing = self._find_event(event_id, kwargs)
        evt_id = existing["id"]
        orig_start = existing.get("start", {}).get("dateTime") or existing.get("start", {}).get("date", "")
        orig_end = existing.get("end", {}).get("dateTime") or existing.get("end", {}).get("date", "")
        s_iso = _to_rfc3339(new_start or kwargs.get("start_time"), default_offset_hours=2)
        e_iso = _to_rfc3339(new_end or kwargs.get("end_time"), default_offset_hours=3)

        res = _google_request(
            self._token_provider,
            "PATCH",
            f"{self.BASE_URL}/events/{evt_id}",
            json_body={"start": {"dateTime": s_iso}, "end": {"dateTime": e_iso}},
        )
        return {
            "event_id": evt_id,
            "title": res.get("summary", existing.get("summary", "")),
            "previous_start": orig_start,
            "previous_end": orig_end,
            "new_start": res.get("start", {}).get("dateTime", s_iso),
            "new_end": res.get("end", {}).get("dateTime", e_iso),
            "status": "CONFIRMED",
            "compensating_action": {
                "tool_name": "reschedule_calendar_event",
                "parameters": {"event_id": evt_id, "new_start": orig_start, "new_end": orig_end},
            },
        }

    def cancel_event(
        self,
        event_id: Optional[str] = None,
        reason: Optional[str] = None,
        idempotency_key: str = "",
        **kwargs,
    ) -> Dict[str, Any]:
        existing = self._find_event(event_id, kwargs)
        evt_id = existing["id"]
        orig_start = existing.get("start", {}).get("dateTime") or existing.get("start", {}).get("date", "")
        orig_end = existing.get("end", {}).get("dateTime") or existing.get("end", {}).get("date", "")
        _google_request(self._token_provider, "DELETE", f"{self.BASE_URL}/events/{evt_id}")
        return {
            "event_id": evt_id,
            "title": existing.get("summary", ""),
            "status": "CANCELLED",
            "reason": reason,
            "compensating_action": {
                "tool_name": "reschedule_calendar_event",
                "parameters": {"event_id": evt_id, "new_start": orig_start, "new_end": orig_end},
            },
        }

    def get_event(self, event_id: str) -> Dict[str, Any]:
        return _google_request(self._token_provider, "GET", f"{self.BASE_URL}/events/{event_id}")

    def _to_model(self, ev: Dict[str, Any]) -> CalendarEvent:
        return CalendarEvent(
            event_id=ev["id"],
            title=ev.get("summary", "(Untitled)"),
            description=ev.get("description"),
            start_time=ev.get("start", {}).get("dateTime") or ev.get("start", {}).get("date", ""),
            end_time=ev.get("end", {}).get("dateTime") or ev.get("end", {}).get("date", ""),
            attendees=[a.get("email", "") for a in ev.get("attendees", []) if a.get("email")],
            status=str(ev.get("status", "confirmed")).upper(),
        )


class GoogleTasksAdapter(ITaskService):
    BASE_URL = "https://tasks.googleapis.com/tasks/v1/lists/@default/tasks"

    def __init__(self, token_provider: Callable[[], Optional[str]]):
        self._token_provider = token_provider

    def list_tasks(
        self,
        status: Optional[str] = None,
        priority: Optional[str] = None,
    ) -> List[TaskItem]:
        data = _google_request(self._token_provider, "GET", self.BASE_URL)
        items = []
        for t in data.get("items", []):
            t_status = "COMPLETED" if t.get("status") == "completed" else "PENDING"
            if status and t_status != status.upper():
                continue
            items.append(
                TaskItem(
                    task_id=t["id"],
                    title=t.get("title", ""),
                    description=t.get("notes"),
                    due_date=t.get("due"),
                    priority=priority or "MEDIUM",
                    status=t_status,
                )
            )
        return items

    def create_task(
        self,
        title: Optional[str] = None,
        description: Optional[str] = None,
        due_date: Optional[str] = None,
        priority: str = "MEDIUM",
        idempotency_key: str = "",
        **kwargs,
    ) -> TaskItem:
        body: Dict[str, Any] = {"title": title or kwargs.get("name") or "Follow-up Task"}
        if description:
            body["notes"] = description
        if due_date:
            body["due"] = _to_rfc3339(due_date)
        res = _google_request(self._token_provider, "POST", self.BASE_URL, json_body=body)
        return TaskItem(
            task_id=res["id"],
            title=res.get("title", body["title"]),
            description=res.get("notes"),
            due_date=res.get("due"),
            priority=priority,
            status="PENDING",
        )

    def complete_task(
        self,
        task_id: Optional[str] = None,
        idempotency_key: str = "",
        **kwargs,
    ) -> Dict[str, Any]:
        tid = task_id or kwargs.get("id")
        if not tid:
            raise ValueError("Missing task_id for Google Tasks completion.")
        res = _google_request(
            self._token_provider,
            "PATCH",
            f"{self.BASE_URL}/{tid}",
            json_body={"status": "completed"},
        )
        return {
            "task_id": tid,
            "title": res.get("title", tid),
            "status": "COMPLETED",
            "completed": True,
            "compensating_action": {"tool_name": "reopen_task", "parameters": {"task_id": tid}},
        }

    def get_task(self, task_id: str) -> Dict[str, Any]:
        return _google_request(self._token_provider, "GET", f"{self.BASE_URL}/{task_id}")
