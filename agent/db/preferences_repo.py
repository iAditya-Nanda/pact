from datetime import datetime
import json
import re
from typing import List, Optional, Tuple, Dict, Any
from agent.db.connection import DatabaseManager, db_manager
from agent.models.preferences import UserPreference, ConstraintType, PreferenceScope


def _extract_hhmm_and_day(ts: str) -> Tuple[Optional[str], Optional[str]]:
    """
    Parse ISO-8601 ('2026-10-31T09:00:00Z'), SQLite ('2026-10-31 09:00:00'), or '09:00'
    into ('HH:MM', weekday_name_or_None).
    """
    if not ts:
        return None, None
    cleaned = ts.strip()

    # Try full ISO / datetime parse first
    iso_candidate = cleaned.replace("Z", "+00:00")
    for fmt in (None, "%Y-%m-%d %H:%M:%S", "%Y-%m-%d %H:%M"):
        try:
            dt = datetime.fromisoformat(iso_candidate) if fmt is None else datetime.strptime(cleaned, fmt)
            return dt.strftime("%H:%M"), dt.strftime("%A")
        except Exception:
            continue

    m = re.search(r"(\d{1,2}):(\d{2})", cleaned)
    if m:
        hh, mm = int(m.group(1)), int(m.group(2))
        if "pm" in cleaned.lower() and hh < 12:
            hh += 12
        elif "am" in cleaned.lower() and hh == 12:
            hh = 0
        return f"{hh:02d}:{mm:02d}", None

    return None, None


class PreferencesRepository:
    def __init__(self, manager: DatabaseManager = db_manager):
        self.manager = manager

    def create_or_update(self, pref: UserPreference) -> UserPreference:
        with self.manager.get_connection() as conn:
            conn.execute(
                """
                INSERT INTO user_preferences 
                (preference_id, user_id, scope, rule_key, description, constraint_type, parameters_json, allowed_overrides_json, is_active, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
                ON CONFLICT(preference_id) DO UPDATE SET
                    description = excluded.description,
                    constraint_type = excluded.constraint_type,
                    parameters_json = excluded.parameters_json,
                    allowed_overrides_json = excluded.allowed_overrides_json,
                    is_active = excluded.is_active,
                    updated_at = CURRENT_TIMESTAMP;
                """,
                (
                    pref.preference_id,
                    pref.user_id,
                    pref.scope.value,
                    pref.rule_key,
                    pref.description,
                    pref.constraint_type.value,
                    json.dumps(pref.parameters),
                    json.dumps(pref.allowed_overrides),
                    1 if pref.is_active else 0,
                ),
            )
        return pref

    def get_by_id(self, preference_id: str) -> Optional[UserPreference]:
        with self.manager.get_connection() as conn:
            row = conn.execute(
                "SELECT * FROM user_preferences WHERE preference_id = ?",
                (preference_id,),
            ).fetchone()
            if not row:
                return None
            return self._row_to_model(row)

    def list_active(self, user_id: str = "default_user", scope: Optional[PreferenceScope] = None) -> List[UserPreference]:
        query = "SELECT * FROM user_preferences WHERE user_id = ? AND is_active = 1"
        params = [user_id]
        if scope:
            query += " AND scope = ?"
            params.append(scope.value)

        with self.manager.get_connection() as conn:
            rows = conn.execute(query, params).fetchall()
            return [self._row_to_model(r) for r in rows]

    def delete(self, preference_id: str) -> bool:
        with self.manager.get_connection() as conn:
            cursor = conn.execute(
                "DELETE FROM user_preferences WHERE preference_id = ?",
                (preference_id,),
            )
            return cursor.rowcount > 0

    def evaluate_calendar_slot(
        self,
        start_time_str: str,
        end_time_str: str,
        attendee_email: Optional[str] = None,
        user_id: str = "default_user",
    ) -> Tuple[bool, Optional[str], Optional[UserPreference]]:
        """
        Evaluate a proposed calendar slot against active CALENDAR preferences.
        Supports both well-known rule keys and generic parameter-driven rules
        (cutoff_time/earliest_hour, start_time/end_time window, latest_time, blocked days).
        """
        active_prefs = self.list_active(user_id=user_id, scope=PreferenceScope.CALENDAR)
        start_hhmm, weekday = _extract_hhmm_and_day(start_time_str)
        if not start_hhmm:
            return True, None, None

        attendee_list = [attendee_email] if attendee_email else []

        for pref in active_prefs:
            params = pref.parameters or {}
            vip_override = (
                pref.constraint_type == ConstraintType.SOFT
                and any(att in pref.allowed_overrides for att in attendee_list)
            )
            if vip_override:
                continue

            # 1. Earliest cutoff rule (e.g. cutoff_time="10:00" or earliest_hour=10)
            cutoff = params.get("cutoff_time")
            if cutoff is None and "earliest_hour" in params:
                cutoff = f"{int(params['earliest_hour']):02d}:00"
            if cutoff and ("before" in pref.rule_key or "earliest" in pref.rule_key or pref.rule_key == "no_meetings_before_10am"):
                if start_hhmm < str(cutoff):
                    label = "HARD constraint" if pref.constraint_type == ConstraintType.HARD else "preference"
                    return False, f"Violates {label} '{pref.description}' (Proposed {start_hhmm} < Cutoff {cutoff})", pref

            # 2. Protected time window block (e.g. child_pickup_block / focus_block)
            if "start_time" in params and "end_time" in params:
                block_start = str(params["start_time"])
                block_end = str(params["end_time"])
                target_day = params.get("day")
                day_matches = (not target_day) or (weekday and weekday.lower() == str(target_day).lower())
                if day_matches and block_start <= start_hhmm < block_end:
                    label = "HARD constraint" if pref.constraint_type == ConstraintType.HARD else "preference"
                    return False, f"Violates {label} '{pref.description}' ({block_start}-{block_end})", pref

            # 3. Day + cutoff rule (e.g. no_friday_afternoon_calls: {"day": "Friday", "cutoff": "14:00"})
            if "day" in params and "cutoff" in params and weekday:
                if weekday.lower() == str(params["day"]).lower() and start_hhmm >= str(params["cutoff"]):
                    label = "HARD constraint" if pref.constraint_type == ConstraintType.HARD else "preference"
                    return False, f"Violates {label} '{pref.description}' ({params['day']} >= {params['cutoff']})", pref

            # 4. Latest meeting cutoff
            if "latest_time" in params and start_hhmm >= str(params["latest_time"]):
                label = "HARD constraint" if pref.constraint_type == ConstraintType.HARD else "preference"
                return False, f"Violates {label} '{pref.description}' (Proposed {start_hhmm} >= {params['latest_time']})", pref

        return True, None, None

    def evaluate_tool_call(
        self,
        tool_name: str,
        parameters: Dict[str, Any],
        user_id: str = "default_user",
    ) -> Tuple[List[str], List[str]]:
        """
        Evaluate a planned tool execution against user HARD and SOFT preferences.
        Returns (hard_violations, soft_warnings).
        """
        hard_violations: List[str] = []
        soft_warnings: List[str] = []

        if tool_name in {"create_calendar_event", "reschedule_calendar_event"}:
            start_str = str(
                parameters.get("start_time")
                or parameters.get("new_start")
                or parameters.get("proposed_time")
                or ""
            )
            end_str = str(
                parameters.get("end_time")
                or parameters.get("new_end")
                or start_str
            )
            attendees = parameters.get("attendees") or []
            primary_attendee = attendees[0] if isinstance(attendees, list) and attendees else parameters.get("person")

            if start_str:
                allowed, reason, violated = self.evaluate_calendar_slot(
                    start_time_str=start_str,
                    end_time_str=end_str,
                    attendee_email=primary_attendee if isinstance(primary_attendee, str) else None,
                    user_id=user_id,
                )
                if not allowed and violated and reason:
                    if violated.constraint_type == ConstraintType.HARD:
                        hard_violations.append(reason)
                    else:
                        soft_warnings.append(reason)

        elif tool_name == "send_email":
            recipient = str(parameters.get("recipient") or parameters.get("to") or "").lower()
            email_prefs = self.list_active(user_id=user_id, scope=PreferenceScope.EMAIL)
            for pref in email_prefs:
                blocked = [str(r).lower() for r in pref.parameters.get("blocked_recipients", [])]
                if recipient and recipient in blocked:
                    msg = f"Recipient '{recipient}' is blocked by rule '{pref.description}'"
                    if pref.constraint_type == ConstraintType.HARD:
                        hard_violations.append(msg)
                    else:
                        soft_warnings.append(msg)

        return hard_violations, soft_warnings

    def _row_to_model(self, row) -> UserPreference:
        return UserPreference(
            preference_id=row["preference_id"],
            user_id=row["user_id"],
            scope=PreferenceScope(row["scope"]),
            rule_key=row["rule_key"],
            description=row["description"],
            constraint_type=ConstraintType(row["constraint_type"]),
            parameters=json.loads(row["parameters_json"]),
            allowed_overrides=json.loads(row["allowed_overrides_json"]),
            is_active=bool(row["is_active"]),
        )
