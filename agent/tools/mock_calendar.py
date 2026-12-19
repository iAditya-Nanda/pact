from datetime import datetime, timedelta, timezone
import json
import re
import uuid
from typing import Any, Dict, List, Optional
from agent.db.connection import DatabaseManager, db_manager
from agent.db.schema import sync_sqlite_to_workspace_json
from agent.tools.base import CalendarEvent, ICalendarService


def _default_slot(offset_hours: int = 1, duration_minutes: int = 30) -> tuple[str, str]:
    now = datetime.now(timezone.utc).replace(minute=0, second=0, microsecond=0) + timedelta(hours=offset_hours)
    end = now + timedelta(minutes=duration_minutes)
    return now.strftime("%Y-%m-%d %H:%M:%S"), end.strftime("%Y-%m-%d %H:%M:%S")


def _parse_hhmm_filter(raw_time: Optional[str]) -> Optional[str]:
    if not raw_time:
        return None
    m = re.search(r"(\d{1,2})(?::(\d{2}))?\s*(am|pm)?", str(raw_time).lower())
    if not m:
        return None
    hour = int(m.group(1))
    minute = int(m.group(2) or 0)
    ampm = m.group(3)
    if ampm == "pm" and hour < 12:
        hour += 12
    elif ampm == "am" and hour == 12:
        hour = 0
    return f"{hour:02d}:{minute:02d}"


class MockCalendarAdapter(ICalendarService):
    def __init__(self, manager: DatabaseManager = db_manager):
        self.manager = manager

    def list_events(
        self,
        start_time: Optional[str] = None,
        end_time: Optional[str] = None,
        **kwargs,
    ) -> List[CalendarEvent]:
        start = start_time or kwargs.get("start") or "2020-01-01 00:00:00"
        end = end_time or kwargs.get("end") or "2035-12-31 23:59:59"
        with self.manager.get_connection() as conn:
            rows = conn.execute(
                """
                SELECT * FROM mock_calendar_events
                WHERE start_time >= ? AND end_time <= ? AND status != 'CANCELLED'
                ORDER BY start_time ASC;
                """,
                (start, end),
            ).fetchall()
            return [self._row_to_model(r) for r in rows]

    def check_conflicts(
        self,
        proposed_start: Optional[str] = None,
        proposed_end: Optional[str] = None,
        **kwargs,
    ) -> Dict[str, Any]:
        """
        Calculate mathematical interval collisions:
        Overlap exists iff (event.start < proposed_end) AND (event.end > proposed_start).
        """
        default_start, default_end = _default_slot(offset_hours=1, duration_minutes=60)
        start = proposed_start or kwargs.get("start_time") or kwargs.get("start") or default_start
        end = proposed_end or kwargs.get("end_time") or kwargs.get("end") or default_end

        with self.manager.get_connection() as conn:
            rows = conn.execute(
                """
                SELECT * FROM mock_calendar_events
                WHERE start_time < ? AND end_time > ? AND status != 'CANCELLED';
                """,
                (end, start),
            ).fetchall()

            conflicts = [self._row_to_model(r).model_dump() for r in rows]
            return {
                "has_conflict": len(conflicts) > 0,
                "conflict_count": len(conflicts),
                "conflicting_events": conflicts,
                "proposed_start": start,
                "proposed_end": end,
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
        event_id = f"evt_{uuid.uuid4().hex[:8]}"
        t_title = title or kwargs.get("summary") or "New Meeting"
        default_start, default_end = _default_slot(offset_hours=2, duration_minutes=30)
        s_time = start_time or kwargs.get("start") or default_start
        e_time = end_time or kwargs.get("end") or default_end
        attendees_list = attendees or kwargs.get("attendee_emails") or []
        with self.manager.get_connection() as conn:
            conn.execute(
                """
                INSERT INTO mock_calendar_events 
                (event_id, title, description, start_time, end_time, attendees_json, status)
                VALUES (?, ?, ?, ?, ?, ?, 'CONFIRMED');
                """,
                (event_id, t_title, description, s_time, e_time, json.dumps(attendees_list)),
            )
        sync_sqlite_to_workspace_json(self.manager)
        return {
            "event_id": event_id,
            "title": t_title,
            "description": description,
            "start_time": s_time,
            "end_time": e_time,
            "attendees": attendees_list,
            "status": "CONFIRMED",
            "compensating_action": {
                "tool_name": "cancel_calendar_event",
                "parameters": {"event_id": event_id},
            },
        }

    def _resolve_target_event(
        self,
        conn,
        event_id: Optional[str],
        kwargs: Dict[str, Any],
        allow_already_cancelled: bool = False,
    ):
        """
        Resolve target calendar event unambiguously by event_id, title/person/attendee,
        or original start time. Fails closed (raises ValueError) if no match exists
        instead of mutating an arbitrary event.
        """
        candidate_id = event_id or kwargs.get("id")
        if candidate_id:
            row = conn.execute(
                "SELECT * FROM mock_calendar_events WHERE event_id = ? LIMIT 1",
                (candidate_id,),
            ).fetchone()
            if row:
                return row

        status_filter = "1=1" if allow_already_cancelled else "status != 'CANCELLED'"
        search_term = str(
            candidate_id
            or kwargs.get("title")
            or kwargs.get("person")
            or kwargs.get("query")
            or ""
        ).strip()
        if search_term:
            like = f"%{search_term}%"
            rows = conn.execute(
                f"""
                SELECT * FROM mock_calendar_events
                WHERE {status_filter}
                  AND (title LIKE ? OR description LIKE ? OR attendees_json LIKE ?)
                ORDER BY CASE WHEN status != 'CANCELLED' THEN 0 ELSE 1 END, start_time ASC;
                """,
                (like, like, like),
            ).fetchall()
            if len(rows) == 1:
                return rows[0]
            if len(rows) > 1:
                hhmm = _parse_hhmm_filter(kwargs.get("original_time") or kwargs.get("time"))
                if hhmm:
                    time_filtered = [r for r in rows if hhmm in str(r["start_time"])]
                    if len(time_filtered) == 1:
                        return time_filtered[0]
                titles = ", ".join(f"{r['event_id']} ({r['title']})" for r in rows[:3])
                raise ValueError(f"Ambiguous calendar target matching '{search_term}': {titles}")

        hhmm = _parse_hhmm_filter(kwargs.get("original_time") or kwargs.get("time"))
        if hhmm:
            rows = conn.execute(
                f"""
                SELECT * FROM mock_calendar_events
                WHERE {status_filter} AND start_time LIKE ?
                ORDER BY CASE WHEN status != 'CANCELLED' THEN 0 ELSE 1 END, start_time ASC;
                """,
                (f"%{hhmm}%",),
            ).fetchall()
            if len(rows) == 1:
                return rows[0]
            if len(rows) > 1:
                titles = ", ".join(f"{r['event_id']} ({r['title']})" for r in rows[:3])
                raise ValueError(f"Multiple events found at {hhmm}: {titles}")

        raise ValueError(f"Calendar event matching '{search_term or hhmm or 'unspecified'}' not found.")

    def reschedule_event(
        self,
        event_id: Optional[str] = None,
        new_start: Optional[str] = None,
        new_end: Optional[str] = None,
        idempotency_key: str = "",
        **kwargs,
    ) -> Dict[str, Any]:
        """
        Reschedule an event and preserve original timestamps for 1-click compensating rollback.
        """
        default_start, default_end = _default_slot(offset_hours=3, duration_minutes=60)
        s_start = new_start or kwargs.get("start_time") or default_start
        s_end = new_end or kwargs.get("end_time") or default_end

        with self.manager.get_connection() as conn:
            existing = self._resolve_target_event(conn, event_id, kwargs)
            evt_id = existing["event_id"]
            original_start = existing["start_time"]
            original_end = existing["end_time"]

            conn.execute(
                """
                UPDATE mock_calendar_events
                SET start_time = ?, end_time = ?, status = 'CONFIRMED'
                WHERE event_id = ?;
                """,
                (s_start, s_end, evt_id),
            )
        sync_sqlite_to_workspace_json(self.manager)

        return {
            "event_id": evt_id,
            "title": existing["title"],
            "previous_start": original_start,
            "previous_end": original_end,
            "new_start": s_start,
            "new_end": s_end,
            "status": "CONFIRMED",
            "compensating_action": {
                "tool_name": "reschedule_calendar_event",
                "parameters": {
                    "event_id": evt_id,
                    "new_start": original_start,
                    "new_end": original_end,
                },
            },
        }

    def cancel_event(
        self,
        event_id: Optional[str] = None,
        reason: Optional[str] = None,
        idempotency_key: str = "",
        **kwargs,
    ) -> Dict[str, Any]:
        with self.manager.get_connection() as conn:
            existing = self._resolve_target_event(
                conn,
                event_id,
                kwargs,
                allow_already_cancelled=True,
            )
            evt_id = existing["event_id"]
            conn.execute(
                "UPDATE mock_calendar_events SET status = 'CANCELLED' WHERE event_id = ?",
                (evt_id,),
            )
        sync_sqlite_to_workspace_json(self.manager)
        return {
            "event_id": evt_id,
            "title": existing["title"],
            "status": "CANCELLED",
            "reason": reason,
            "compensating_action": {
                "tool_name": "reschedule_calendar_event",
                "parameters": {
                    "event_id": evt_id,
                    "new_start": existing["start_time"],
                    "new_end": existing["end_time"],
                },
            },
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
        target_day = now + timedelta(days=1) if str(date_str or "").lower() == "tomorrow" else now
        if date_str and len(str(date_str)) >= 10 and str(date_str)[:4].isdigit():
            try:
                target_day = datetime.strptime(str(date_str)[:10], "%Y-%m-%d").replace(tzinfo=timezone.utc)
            except Exception:
                pass
        day_start = target_day.replace(hour=int(work_start_hour), minute=0, second=0, microsecond=0)
        day_end = target_day.replace(hour=int(work_end_hour), minute=0, second=0, microsecond=0)
        events = self.list_events(
            start_time=day_start.strftime("%Y-%m-%d %H:%M:%S"),
            end_time=day_end.strftime("%Y-%m-%d %H:%M:%S"),
        )
        busy: List[tuple[datetime, datetime]] = []
        for ev in events:
            try:
                s = datetime.fromisoformat(str(ev.start_time).replace("Z", "+00:00"))
                e = datetime.fromisoformat(str(ev.end_time).replace("Z", "+00:00"))
                if s.tzinfo is None:
                    s = s.replace(tzinfo=timezone.utc)
                if e.tzinfo is None:
                    e = e.replace(tzinfo=timezone.utc)
                if e > s:
                    busy.append((s, e))
            except Exception:
                continue
        busy.sort(key=lambda p: p[0])
        dur = timedelta(minutes=max(15, int(duration_minutes)))
        cursor = day_start
        slots: List[Dict[str, str]] = []
        for b_start, b_end in busy:
            if b_start > cursor and (b_start - cursor) >= dur:
                slots.append({"start_time": cursor.strftime("%Y-%m-%d %H:%M:%S"), "end_time": (cursor + dur).strftime("%Y-%m-%d %H:%M:%S")})
                if len(slots) >= max_slots:
                    break
            if b_end > cursor:
                cursor = b_end
        while len(slots) < max_slots and (day_end - cursor) >= dur:
            slots.append({"start_time": cursor.strftime("%Y-%m-%d %H:%M:%S"), "end_time": (cursor + dur).strftime("%Y-%m-%d %H:%M:%S")})
            cursor += dur
        return {"date": day_start.strftime("%Y-%m-%d"), "duration_minutes": int(duration_minutes), "free_slots": slots}

    def update_event(
        self,
        event_id: Optional[str] = None,
        title: Optional[str] = None,
        description: Optional[str] = None,
        start_time: Optional[str] = None,
        end_time: Optional[str] = None,
        attendees: Optional[List[str]] = None,
        **kwargs,
    ) -> Dict[str, Any]:
        with self.manager.get_connection() as conn:
            existing = self._resolve_target_event(conn, event_id, kwargs)
            evt_id = existing["event_id"]
            new_title = title if title is not None else existing["title"]
            new_desc = description if description is not None else existing["description"]
            new_start = start_time or existing["start_time"]
            new_end = end_time or existing["end_time"]
            new_att = json.dumps(attendees) if attendees is not None else existing["attendees_json"]
            conn.execute(
                """
                UPDATE mock_calendar_events
                SET title = ?, description = ?, start_time = ?, end_time = ?, attendees_json = ?, status = 'CONFIRMED'
                WHERE event_id = ?;
                """,
                (new_title, new_desc, new_start, new_end, new_att, evt_id),
            )
        sync_sqlite_to_workspace_json(self.manager)
        return {
            "event_id": evt_id,
            "title": new_title,
            "description": new_desc,
            "start_time": new_start,
            "end_time": new_end,
            "status": "CONFIRMED",
        }

    def _row_to_model(self, row) -> CalendarEvent:
        attendees = []
        if row["attendees_json"]:
            try:
                attendees = json.loads(row["attendees_json"])
            except Exception:
                attendees = []
        return CalendarEvent(
            event_id=row["event_id"],
            title=row["title"],
            description=row["description"],
            start_time=row["start_time"],
            end_time=row["end_time"],
            attendees=attendees,
            status=row["status"],
        )
