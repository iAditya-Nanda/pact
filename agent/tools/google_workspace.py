import base64
from datetime import datetime, timedelta, timezone
from email.message import EmailMessage as MIMEBuildMessage
import re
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
    for fmt in ("%Y-%m-%d %H:%M:%S", "%Y-%m-%d %H:%M", "%Y-%m-%d"):
        try:
            dt = datetime.strptime(cleaned, fmt).replace(tzinfo=timezone.utc)
            return dt.isoformat()
        except Exception:
            continue
    return cleaned


def _parse_iso_dt(ts: str) -> Optional[datetime]:
    if not ts:
        return None
    cleaned = ts.strip().replace("Z", "+00:00")
    try:
        dt = datetime.fromisoformat(cleaned)
        return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)
    except Exception:
        for fmt in ("%Y-%m-%d %H:%M:%S", "%Y-%m-%d %H:%M"):
            try:
                return datetime.strptime(cleaned, fmt).replace(tzinfo=timezone.utc)
            except Exception:
                continue
    return None


def _decode_base64url(data: str) -> str:
    if not data:
        return ""
    padded = data + "=" * ((4 - len(data) % 4) % 4)
    try:
        return base64.urlsafe_b64decode(padded.encode("ascii")).decode("utf-8", errors="replace")
    except Exception:
        return ""


def _extract_gmail_body(payload: Dict[str, Any], fallback_snippet: str = "") -> str:
    """Recursively extract plain text (or stripped HTML) body from a Gmail full message payload."""
    mime = payload.get("mimeType", "")
    body_data = payload.get("body", {}).get("data", "")
    if mime == "text/plain" and body_data:
        return _decode_base64url(body_data).strip()

    parts = payload.get("parts") or []
    html_fallback = ""
    for part in parts:
        p_mime = part.get("mimeType", "")
        if p_mime == "text/plain":
            text = _decode_base64url(part.get("body", {}).get("data", "")).strip()
            if text:
                return text
        elif p_mime == "text/html" and not html_fallback:
            raw_html = _decode_base64url(part.get("body", {}).get("data", ""))
            html_fallback = re.sub(r"<[^>]+>", " ", raw_html)
            html_fallback = re.sub(r"\s+", " ", html_fallback).strip()
        elif part.get("parts"):
            nested = _extract_gmail_body(part, "")
            if nested:
                return nested

    if html_fallback:
        return html_fallback
    if mime == "text/html" and body_data:
        stripped = re.sub(r"<[^>]+>", " ", _decode_base64url(body_data))
        return re.sub(r"\s+", " ", stripped).strip() or fallback_snippet
    return fallback_snippet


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
            params={"q": q, "maxResults": min(int(limit), 25)},
        )
        messages: List[EmailMessage] = []
        for item in data.get("messages", [])[:limit]:
            msg = self._read_message_summary(item["id"])
            if msg:
                messages.append(msg)
        return messages

    def _read_message_summary(self, email_id: str) -> Optional[EmailMessage]:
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

    def read_email(self, email_id: str, **kwargs) -> Optional[EmailMessage]:
        data = _google_request(
            self._token_provider,
            "GET",
            f"{self.BASE_URL}/messages/{email_id}",
            params={"format": "full"},
        )
        payload = data.get("payload", {})
        headers = {
            h["name"].lower(): h["value"]
            for h in payload.get("headers", [])
        }
        labels = data.get("labelIds", [])
        full_body = _extract_gmail_body(payload, data.get("snippet", ""))
        return EmailMessage(
            email_id=data["id"],
            sender=headers.get("from", "Unknown"),
            recipient=headers.get("to", "me"),
            subject=headers.get("subject", "(No Subject)"),
            body=full_body[:6000],
            priority="HIGH" if "IMPORTANT" in labels else "NORMAL",
            is_read="UNREAD" not in labels,
            status="SENT" if "SENT" in labels else ("DRAFT" if "DRAFT" in labels else "INBOX"),
            received_at=headers.get("date", ""),
        )

    def list_sent(self, limit: int = 20) -> List[Dict[str, Any]]:
        data = _google_request(
            self._token_provider,
            "GET",
            f"{self.BASE_URL}/messages",
            params={"labelIds": "SENT", "maxResults": min(int(limit), 25)},
        )
        items: List[Dict[str, Any]] = []
        for entry in data.get("messages", [])[:limit]:
            msg = self._read_message_summary(entry["id"])
            if msg:
                items.append(msg.model_dump())
        return items

    def list_drafts(self, limit: int = 20) -> List[Dict[str, Any]]:
        data = _google_request(
            self._token_provider,
            "GET",
            f"{self.BASE_URL}/drafts",
            params={"maxResults": min(int(limit), 25)},
        )
        drafts: List[Dict[str, Any]] = []
        for item in data.get("drafts", [])[:limit]:
            draft_id = item.get("id", "")
            msg_id = item.get("message", {}).get("id", "")
            if not msg_id:
                continue
            try:
                detail = _google_request(
                    self._token_provider,
                    "GET",
                    f"{self.BASE_URL}/drafts/{draft_id}",
                    params={"format": "metadata"},
                )
                msg = detail.get("message", {})
                headers = {
                    h["name"].lower(): h["value"]
                    for h in msg.get("payload", {}).get("headers", [])
                }
                drafts.append(
                    {
                        "draft_id": draft_id,
                        "email_id": msg.get("id", msg_id),
                        "sender": headers.get("from", "me"),
                        "recipient": headers.get("to", ""),
                        "subject": headers.get("subject", "(No Subject)"),
                        "body": msg.get("snippet", ""),
                        "status": "DRAFT",
                        "is_read": True,
                        "received_at": headers.get("date", ""),
                    }
                )
            except Exception:
                continue
        return drafts

    def delete_draft(self, draft_id: str, **kwargs) -> Dict[str, Any]:
        did = draft_id or kwargs.get("id")
        if not did:
            raise ValueError("Missing draft_id for deletion.")
        _google_request(self._token_provider, "DELETE", f"{self.BASE_URL}/drafts/{did}")
        return {"draft_id": did, "status": "DELETED"}

    def _encode_raw_mime(
        self,
        recipient: str,
        subject: str,
        body: str,
        in_reply_to: Optional[str] = None,
        references: Optional[str] = None,
    ) -> str:
        msg = MIMEBuildMessage()
        msg["To"] = recipient
        msg["Subject"] = subject
        if in_reply_to:
            msg["In-Reply-To"] = in_reply_to
        if references:
            msg["References"] = references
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
        if draft_id:
            res = _google_request(
                self._token_provider,
                "POST",
                f"{self.BASE_URL}/drafts/send",
                json_body={"id": draft_id},
            )
            return {
                "message_id": res.get("id", ""),
                "recipient": recipient or kwargs.get("to") or "",
                "subject": subject or "Sent Draft",
                "status": "SENT",
                "delivered": True,
            }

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

    def reply_email(
        self,
        email_id: Optional[str] = None,
        body: Optional[str] = None,
        recipient: Optional[str] = None,
        subject: Optional[str] = None,
        **kwargs,
    ) -> Dict[str, Any]:
        eid = email_id or kwargs.get("message_id") or kwargs.get("id")
        if not eid:
            raise ValueError("email_id is required to reply to an email thread.")
        orig = _google_request(
            self._token_provider,
            "GET",
            f"{self.BASE_URL}/messages/{eid}",
            params={"format": "metadata", "metadataHeaders": ["From", "Subject", "Message-ID", "References"]},
        )
        headers = {h["name"].lower(): h["value"] for h in orig.get("payload", {}).get("headers", [])}
        thread_id = orig.get("threadId")
        rcpt = recipient or kwargs.get("to") or headers.get("from", "")
        if not rcpt:
            raise ValueError("Could not determine reply recipient.")
        orig_subj = headers.get("subject", "Follow-up")
        sbj = subject or (orig_subj if orig_subj.lower().startswith("re:") else f"Re: {orig_subj}")
        msg_id_hdr = headers.get("message-id")
        refs_hdr = " ".join(x for x in [headers.get("references", ""), msg_id_hdr or ""] if x).strip() or None
        raw = self._encode_raw_mime(rcpt, sbj, body or "", in_reply_to=msg_id_hdr, references=refs_hdr)
        payload: Dict[str, Any] = {"raw": raw}
        if thread_id:
            payload["threadId"] = thread_id
        res = _google_request(
            self._token_provider,
            "POST",
            f"{self.BASE_URL}/messages/send",
            json_body=payload,
        )
        return {
            "message_id": res.get("id", ""),
            "thread_id": res.get("threadId", thread_id),
            "recipient": rcpt,
            "subject": sbj,
            "status": "SENT",
            "delivered": True,
        }

    def modify_email_labels(
        self,
        email_id: Optional[str] = None,
        add_labels: Optional[List[str]] = None,
        remove_labels: Optional[List[str]] = None,
        **kwargs,
    ) -> Dict[str, Any]:
        eid = email_id or kwargs.get("message_id") or kwargs.get("id")
        if not eid:
            raise ValueError("email_id is required to modify labels.")
        add_list = list(add_labels or [])
        rem_list = list(remove_labels or [])
        res = _google_request(
            self._token_provider,
            "POST",
            f"{self.BASE_URL}/messages/{eid}/modify",
            json_body={"addLabelIds": add_list, "removeLabelIds": rem_list},
        )
        return {
            "email_id": eid,
            "label_ids": res.get("labelIds", []),
            "status": "UPDATED",
            "compensating_action": {
                "tool_name": "modify_email_labels",
                "parameters": {"email_id": eid, "add_labels": rem_list, "remove_labels": add_list},
            },
        }

    def trash_email(self, email_id: Optional[str] = None, **kwargs) -> Dict[str, Any]:
        eid = email_id or kwargs.get("message_id") or kwargs.get("id")
        if not eid:
            raise ValueError("email_id is required to trash email.")
        _google_request(self._token_provider, "POST", f"{self.BASE_URL}/messages/{eid}/trash")
        return {
            "email_id": eid,
            "status": "TRASHED",
            "compensating_action": {
                "tool_name": "modify_email_labels",
                "parameters": {"email_id": eid, "add_labels": ["INBOX"], "remove_labels": ["TRASH"]},
            },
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
        t_min = _to_rfc3339(start_time or kwargs.get("start") or kwargs.get("start_date"), default_offset_hours=0)
        t_max = _to_rfc3339(end_time or kwargs.get("end") or kwargs.get("end_date"), default_offset_hours=168)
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

    def find_free_slots(
        self,
        date_str: Optional[str] = None,
        duration_minutes: int = 30,
        work_start_hour: int = 9,
        work_end_hour: int = 18,
        max_slots: int = 6,
        **kwargs,
    ) -> Dict[str, Any]:
        now = datetime.now(timezone.utc)
        target_day = _parse_iso_dt(date_str) if date_str else now
        if target_day is None:
            target_day = now + timedelta(days=1) if str(date_str or "").lower() == "tomorrow" else now
        day_start = target_day.replace(hour=int(work_start_hour), minute=0, second=0, microsecond=0)
        day_end = target_day.replace(hour=int(work_end_hour), minute=0, second=0, microsecond=0)

        events = self.list_events(start_time=day_start.isoformat(), end_time=day_end.isoformat())
        busy: List[tuple[datetime, datetime]] = []
        for ev in events:
            s = _parse_iso_dt(ev.start_time)
            e = _parse_iso_dt(ev.end_time)
            if s and e and e > s:
                busy.append((s, e))
        busy.sort(key=lambda pair: pair[0])

        dur = timedelta(minutes=max(15, int(duration_minutes)))
        cursor = day_start
        slots: List[Dict[str, str]] = []
        for b_start, b_end in busy:
            if b_start > cursor and (b_start - cursor) >= dur:
                slots.append({"start_time": cursor.isoformat(), "end_time": (cursor + dur).isoformat()})
                if len(slots) >= max_slots:
                    break
            if b_end > cursor:
                cursor = b_end
        while len(slots) < max_slots and (day_end - cursor) >= dur:
            slots.append({"start_time": cursor.isoformat(), "end_time": (cursor + dur).isoformat()})
            cursor += dur
        return {
            "date": day_start.strftime("%Y-%m-%d"),
            "duration_minutes": int(duration_minutes),
            "free_slots": slots,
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
        if kwargs.get("location"):
            body["location"] = str(kwargs["location"])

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

    def update_event(
        self,
        event_id: Optional[str] = None,
        title: Optional[str] = None,
        description: Optional[str] = None,
        start_time: Optional[str] = None,
        end_time: Optional[str] = None,
        attendees: Optional[List[str]] = None,
        location: Optional[str] = None,
        **kwargs,
    ) -> Dict[str, Any]:
        existing = self._find_event(event_id, kwargs)
        evt_id = existing["id"]
        patch: Dict[str, Any] = {}
        if title is not None:
            patch["summary"] = title
        if description is not None:
            patch["description"] = description
        if location is not None:
            patch["location"] = location
        if start_time:
            patch["start"] = {"dateTime": _to_rfc3339(start_time)}
        if end_time:
            patch["end"] = {"dateTime": _to_rfc3339(end_time)}
        if attendees is not None:
            patch["attendees"] = [{"email": a} for a in attendees if "@" in a]
        if not patch:
            raise ValueError("No fields provided to update calendar event.")

        orig_start = existing.get("start", {}).get("dateTime") or existing.get("start", {}).get("date", "")
        orig_end = existing.get("end", {}).get("dateTime") or existing.get("end", {}).get("date", "")
        res = _google_request(
            self._token_provider,
            "PATCH",
            f"{self.BASE_URL}/events/{evt_id}",
            json_body=patch,
        )
        return {
            "event_id": evt_id,
            "title": res.get("summary", existing.get("summary", "")),
            "description": res.get("description"),
            "start_time": res.get("start", {}).get("dateTime", orig_start),
            "end_time": res.get("end", {}).get("dateTime", orig_end),
            "status": "CONFIRMED",
            "compensating_action": {
                "tool_name": "update_calendar_event",
                "parameters": {
                    "event_id": evt_id,
                    "title": existing.get("summary"),
                    "description": existing.get("description"),
                    "start_time": orig_start,
                    "end_time": orig_end,
                    "attendees": [a.get("email", "") for a in existing.get("attendees", []) if a.get("email")],
                },
            },
        }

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
        orig_attendees = [a.get("email", "") for a in existing.get("attendees", []) if a.get("email")]
        _google_request(self._token_provider, "DELETE", f"{self.BASE_URL}/events/{evt_id}")
        # Deleted events cannot be PATCHed on Google Calendar — compensating rollback recreates the event.
        return {
            "event_id": evt_id,
            "title": existing.get("summary", ""),
            "status": "CANCELLED",
            "reason": reason,
            "compensating_action": {
                "tool_name": "create_calendar_event",
                "parameters": {
                    "title": existing.get("summary", "Restored Meeting"),
                    "description": existing.get("description") or "",
                    "start_time": orig_start,
                    "end_time": orig_end,
                    "attendees": orig_attendees,
                },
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
        data = _google_request(
            self._token_provider,
            "GET",
            self.BASE_URL,
            params={"showCompleted": "true", "showHidden": "true", "maxResults": 100},
        )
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

    def update_task(
        self,
        task_id: Optional[str] = None,
        title: Optional[str] = None,
        description: Optional[str] = None,
        due_date: Optional[str] = None,
        status: Optional[str] = None,
        priority: Optional[str] = None,
        **kwargs,
    ) -> Dict[str, Any]:
        tid = task_id or kwargs.get("id")
        if not tid:
            raise ValueError("Missing task_id for Google Tasks update.")
        existing = self.get_task(tid)
        patch: Dict[str, Any] = {}
        if title is not None:
            patch["title"] = title
        if description is not None:
            patch["notes"] = description
        if due_date is not None:
            patch["due"] = _to_rfc3339(due_date) if due_date else None
        if status is not None:
            s_upper = status.upper()
            patch["status"] = "completed" if s_upper == "COMPLETED" else "needsAction"
        if not patch:
            raise ValueError("No fields provided to update task.")
        res = _google_request(
            self._token_provider,
            "PATCH",
            f"{self.BASE_URL}/{tid}",
            json_body=patch,
        )
        return {
            "task_id": tid,
            "title": res.get("title", existing.get("title", "")),
            "description": res.get("notes"),
            "due_date": res.get("due"),
            "status": "COMPLETED" if res.get("status") == "completed" else "PENDING",
            "priority": priority or "MEDIUM",
            "compensating_action": {
                "tool_name": "update_task",
                "parameters": {
                    "task_id": tid,
                    "title": existing.get("title"),
                    "description": existing.get("notes"),
                    "due_date": existing.get("due"),
                    "status": "COMPLETED" if existing.get("status") == "completed" else "PENDING",
                },
            },
        }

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

    def reopen_task(
        self,
        task_id: Optional[str] = None,
        idempotency_key: str = "",
        **kwargs,
    ) -> Dict[str, Any]:
        tid = task_id or kwargs.get("id")
        if not tid:
            raise ValueError("Missing task_id for Google Tasks reopen.")
        res = _google_request(
            self._token_provider,
            "PATCH",
            f"{self.BASE_URL}/{tid}",
            json_body={"status": "needsAction"},
        )
        return {
            "task_id": tid,
            "title": res.get("title", tid),
            "status": "PENDING",
            "completed": False,
        }

    def delete_task(self, task_id: Optional[str] = None, **kwargs) -> Dict[str, Any]:
        tid = task_id or kwargs.get("id")
        if not tid:
            raise ValueError("Missing task_id for Google Tasks deletion.")
        existing = self.get_task(tid)
        _google_request(self._token_provider, "DELETE", f"{self.BASE_URL}/{tid}")
        return {
            "task_id": tid,
            "title": existing.get("title", ""),
            "status": "DELETED",
            "compensating_action": {
                "tool_name": "create_task",
                "parameters": {
                    "title": existing.get("title", "Restored Task"),
                    "description": existing.get("notes"),
                    "due_date": existing.get("due"),
                },
            },
        }

    def get_task(self, task_id: str) -> Dict[str, Any]:
        return _google_request(self._token_provider, "GET", f"{self.BASE_URL}/{task_id}")
