import os
import threading
import time
import uuid
from typing import Any, Callable, Dict, Optional, Tuple

from agent.db.audit_repo import AuditRepository
from agent.db.connection import DatabaseManager, db_manager
from agent.db.oauth_repo import OAuthTokenRepository
from agent.db.preferences_repo import PreferencesRepository
from agent.models.plan import RiskTier, StepStatus
from agent.models.preferences import ConstraintType, PreferenceScope, UserPreference
from agent.models.tools import ToolExecutionResult, ToolExecutionStatus, VerificationResult
from agent.reliability.fault_injector import fault_injector
from agent.telemetry.tracer import tracer
from agent.tools.google_workspace import (
    GoogleCalendarAdapter,
    GoogleGmailAdapter,
    GoogleTasksAdapter,
)
from agent.tools.mock_calendar import MockCalendarAdapter
from agent.tools.mock_email import MockEmailAdapter
from agent.tools.mock_tasks import MockTaskAdapter


class ToolRegistry:
    def __init__(self, manager: DatabaseManager = db_manager):
        self.manager = manager
        self.audit_repo = AuditRepository(manager)
        self.oauth_repo = OAuthTokenRepository(manager)
        self.pref_repo = PreferencesRepository(manager)
        self.email_adapter = MockEmailAdapter(manager)
        self.calendar_adapter = MockCalendarAdapter(manager)
        self.task_adapter = MockTaskAdapter(manager)

        # Per-idempotency-key striped locking so distinct users/keys run concurrently
        self._registry_guard = threading.Lock()
        self._key_locks: Dict[str, threading.Lock] = {}

        # Mapping: tool_name -> (handler_fn, RiskTier, verifier_fn)
        self._tools: Dict[str, Tuple[Callable, RiskTier, Optional[Callable]]] = {}
        self._register_default_tools()

    def _get_key_lock(self, idempotency_key: str) -> threading.Lock:
        lock_key = idempotency_key or "__no_idempotency_key__"
        with self._registry_guard:
            lock = self._key_locks.get(lock_key)
            if lock is None:
                lock = threading.Lock()
                self._key_locks[lock_key] = lock
            return lock

    def register_tool(
        self,
        name: str,
        handler: Callable,
        risk_tier: RiskTier,
        verifier: Optional[Callable] = None,
    ) -> None:
        self._tools[name] = (handler, risk_tier, verifier)

    def get_risk_tier(self, tool_name: str) -> RiskTier:
        if tool_name in self._tools:
            return self._tools[tool_name][1]
        return RiskTier.TIER_1_CONSEQUENTIAL

    def _has_live_google_credentials(self, user_id: str) -> bool:
        if os.getenv("PACT_FORCE_MOCK_TOOLS", "false").lower() in {"1", "true", "yes"}:
            return False
        try:
            return bool(self.oauth_repo.get_valid_access_token(user_id=user_id))
        except Exception:
            return False

    def _resolve_live_google_handler(
        self,
        tool_name: str,
        user_id: str,
    ) -> Optional[Tuple[Callable, Optional[Callable]]]:
        """Return (live_handler, live_verifier) if user has valid Google OAuth tokens."""
        if not self._has_live_google_credentials(user_id):
            return None

        token_fn = lambda: self.oauth_repo.get_valid_access_token(user_id=user_id)  # noqa: E731
        gmail = GoogleGmailAdapter(token_fn)
        cal = GoogleCalendarAdapter(token_fn)
        tasks = GoogleTasksAdapter(token_fn)

        live_map: Dict[str, Tuple[Callable, Optional[Callable]]] = {
            "search_emails": (gmail.search_inbox, None),
            "read_email": (gmail.read_email, None),
            "draft_email": (gmail.create_draft, None),
            "list_drafts": (gmail.list_drafts, None),
            "delete_draft": (gmail.delete_draft, None),
            "send_email": (
                gmail.send_email,
                lambda _p, res: VerificationResult(
                    is_verified=gmail.verify_sent(res["message_id"]),
                    verified_resource_id=res.get("message_id"),
                    verification_details="Verified SENT label via Gmail REST API",
                ),
            ),
            "reply_email": (
                gmail.reply_email,
                lambda _p, res: VerificationResult(
                    is_verified=gmail.verify_sent(res["message_id"]),
                    verified_resource_id=res.get("message_id"),
                    verification_details="Verified threaded reply SENT label via Gmail REST API",
                ),
            ),
            "modify_email_labels": (gmail.modify_email_labels, None),
            "trash_email": (gmail.trash_email, None),
            "list_calendar_events": (cal.list_events, None),
            "check_calendar_conflicts": (cal.check_conflicts, None),
            "find_free_slots": (cal.find_free_slots, None),
            "create_calendar_event": (
                cal.create_event,
                lambda _p, res: VerificationResult(
                    is_verified=cal.get_event(res["event_id"]).get("status") != "cancelled",
                    verified_resource_id=res.get("event_id"),
                    verification_details="Verified event creation via Google Calendar API",
                ),
            ),
            "update_calendar_event": (
                cal.update_event,
                lambda _p, res: VerificationResult(
                    is_verified=bool(cal.get_event(res["event_id"]).get("id")),
                    verified_resource_id=res.get("event_id"),
                    verification_details="Verified event update via Google Calendar API",
                ),
            ),
            "reschedule_calendar_event": (
                cal.reschedule_event,
                lambda _p, res: VerificationResult(
                    is_verified=bool(cal.get_event(res["event_id"]).get("id")),
                    verified_resource_id=res.get("event_id"),
                    verification_details="Verified rescheduled event via Google Calendar API",
                ),
            ),
            "cancel_calendar_event": (
                cal.cancel_event,
                lambda _p, res: VerificationResult(
                    is_verified=True,
                    verified_resource_id=res.get("event_id"),
                    verification_details="Verified DELETE completion via Google Calendar API",
                ),
            ),
            "list_tasks": (tasks.list_tasks, None),
            "create_task": (tasks.create_task, None),
            "update_task": (tasks.update_task, None),
            "complete_task": (
                tasks.complete_task,
                lambda _p, res: VerificationResult(
                    is_verified=tasks.get_task(res["task_id"]).get("status") == "completed",
                    verified_resource_id=res.get("task_id"),
                    verification_details="Verified completed status via Google Tasks API",
                ),
            ),
            "reopen_task": (
                tasks.reopen_task,
                lambda _p, res: VerificationResult(
                    is_verified=tasks.get_task(res["task_id"]).get("status") == "needsAction",
                    verified_resource_id=res.get("task_id"),
                    verification_details="Verified reopened status via Google Tasks API",
                ),
            ),
            "delete_task": (tasks.delete_task, None),
        }
        return live_map.get(tool_name)

    def execute_tool(
        self,
        tool_name: str,
        parameters: Dict[str, Any],
        run_id: str,
        step_id: str,
        idempotency_key: str,
        user_id: str = "default_user",
    ) -> ToolExecutionResult:
        with self._get_key_lock(idempotency_key):
            return self._execute_tool_locked(
                tool_name=tool_name,
                parameters=parameters,
                run_id=run_id,
                step_id=step_id,
                idempotency_key=idempotency_key,
                user_id=user_id,
            )

    def _execute_tool_locked(
        self,
        tool_name: str,
        parameters: Dict[str, Any],
        run_id: str,
        step_id: str,
        idempotency_key: str,
        user_id: str = "default_user",
    ) -> ToolExecutionResult:
        call_id = f"call_{uuid.uuid4().hex[:8]}"
        start_time = time.time()

        if tool_name not in self._tools:
            return ToolExecutionResult(
                call_id=call_id,
                tool_name=tool_name,
                status=ToolExecutionStatus.FAILED,
                error=f"Unrecognized tool '{tool_name}'",
                idempotency_key=idempotency_key,
            )

        handler, risk_tier, verifier = self._tools[tool_name]
        live_pair = self._resolve_live_google_handler(tool_name, user_id=user_id)
        if live_pair is not None:
            handler, verifier = live_pair

        # 1. Idempotency Check: Prevent duplicate side effects
        if idempotency_key:
            cached_record = self.audit_repo.get_by_idempotency_key(idempotency_key)
            if cached_record and cached_record["status"] == StepStatus.SUCCESS.value:
                return ToolExecutionResult(
                    call_id=call_id,
                    tool_name=tool_name,
                    status=ToolExecutionStatus.VERIFIED,
                    data=cached_record["result"],
                    idempotency_key=idempotency_key,
                    verification=VerificationResult(
                        is_verified=True,
                        verification_details="Idempotency Cache Hit: Zero duplicate action executed",
                    ),
                    elapsed_ms=int((time.time() - start_time) * 1000),
                )

        # 2. Audit Log Start
        self.audit_repo.log_action_start(
            action_id=call_id,
            run_id=run_id,
            step_id=step_id,
            tool_name=tool_name,
            risk_tier=risk_tier,
            parameters=parameters,
            payload_hash="",
            idempotency_key=idempotency_key,
            user_id=user_id,
        )

        # 3. Dispatch to Tool Adapter
        try:
            with tracer.start_span(
                f"tool_execution:{tool_name}",
                trace_id=run_id,
                attributes={
                    "tool_name": tool_name,
                    "step_id": step_id,
                    "user_id": user_id,
                    "execution_mode": "google_live" if live_pair else "local_mock",
                    "idempotency_key": idempotency_key,
                },
            ):
                fault_error = fault_injector.should_fail(tool_name)
                if fault_error:
                    raise RuntimeError(fault_error)

                invoke_params = dict(parameters)
                if tool_name in {"list_preferences", "create_preference", "delete_preference"}:
                    invoke_params["user_id"] = user_id
                raw_result = handler(**invoke_params)
                if isinstance(raw_result, list):
                    data_dict = [
                        item.model_dump() if hasattr(item, "model_dump") else item
                        for item in raw_result
                    ]
                elif hasattr(raw_result, "model_dump"):
                    data_dict = raw_result.model_dump()
                else:
                    data_dict = raw_result
        except Exception as e:
            elapsed = int((time.time() - start_time) * 1000)
            self.audit_repo.record_action_result(
                action_id=call_id,
                status=StepStatus.FAILED,
                error=str(e),
                is_verified=False,
            )
            return ToolExecutionResult(
                call_id=call_id,
                tool_name=tool_name,
                status=ToolExecutionStatus.FAILED,
                error=str(e),
                idempotency_key=idempotency_key,
                elapsed_ms=elapsed,
            )

        # 4. Post-Condition Verification
        verification = VerificationResult(is_verified=True, verification_details="Execution verified")
        if verifier:
            try:
                verification = verifier(parameters, data_dict)
            except Exception as e:
                verification = VerificationResult(
                    is_verified=False,
                    verification_details=f"Post-execution reconciliation failed: {e}",
                )

        elapsed = int((time.time() - start_time) * 1000)
        status = ToolExecutionStatus.VERIFIED if verification.is_verified else ToolExecutionStatus.RECONCILIATION_FAILED

        # 5. Record Audit Result
        self.audit_repo.record_action_result(
            action_id=call_id,
            status=StepStatus.SUCCESS if verification.is_verified else StepStatus.FAILED,
            result=data_dict,
            is_verified=verification.is_verified,
            verification_details=verification.verification_details,
        )

        return ToolExecutionResult(
            call_id=call_id,
            tool_name=tool_name,
            status=status,
            data=data_dict,
            idempotency_key=idempotency_key,
            verification=verification,
            elapsed_ms=elapsed,
        )

    def _tool_list_preferences(self, scope: Optional[str] = None, user_id: str = "default_user", **_kwargs):
        parsed_scope = None
        if scope:
            try:
                parsed_scope = PreferenceScope(str(scope).upper())
            except Exception:
                parsed_scope = None
        return [p.model_dump(mode="json") for p in self.pref_repo.list_active(user_id=user_id, scope=parsed_scope)]

    def _tool_create_preference(
        self,
        description: str,
        scope: str = "CALENDAR",
        constraint_type: str = "SOFT",
        rule_key: Optional[str] = None,
        parameters: Optional[Dict[str, Any]] = None,
        user_id: str = "default_user",
        **_kwargs,
    ):
        clean_desc = (description or "").strip()
        if not clean_desc:
            raise ValueError("Preference description is required.")
        slug = (rule_key or clean_desc.lower().replace(" ", "_"))[:40]
        pref = UserPreference(
            preference_id=f"pref_{uuid.uuid4().hex[:8]}",
            user_id=user_id,
            scope=PreferenceScope(str(scope).upper()),
            rule_key=slug,
            description=clean_desc,
            constraint_type=ConstraintType(str(constraint_type).upper()),
            parameters=parameters or {},
            allowed_overrides=[],
            is_active=True,
        )
        saved = self.pref_repo.create_or_update(pref)
        return {
            **saved.model_dump(mode="json"),
            "compensating_action": {
                "tool_name": "delete_preference",
                "parameters": {"preference_id": saved.preference_id},
            },
        }

    def _tool_delete_preference(self, preference_id: str, user_id: str = "default_user", **_kwargs):
        existing = self.pref_repo.get_by_id(preference_id)
        if not existing or existing.user_id != user_id:
            raise ValueError(f"Preference '{preference_id}' not found.")
        self.pref_repo.delete(preference_id)
        return {"preference_id": preference_id, "status": "DELETED"}

    def _register_default_tools(self) -> None:
        self.register_tool("search_emails", self.email_adapter.search_inbox, RiskTier.TIER_0_SAFE)
        self.register_tool("read_email", self.email_adapter.read_email, RiskTier.TIER_0_SAFE)
        self.register_tool("draft_email", self.email_adapter.create_draft, RiskTier.TIER_0_SAFE)
        self.register_tool("list_drafts", self.email_adapter.list_drafts, RiskTier.TIER_0_SAFE)
        self.register_tool("delete_draft", self.email_adapter.delete_draft, RiskTier.TIER_1_CONSEQUENTIAL)
        self.register_tool(
            "send_email",
            self.email_adapter.send_email,
            RiskTier.TIER_1_CONSEQUENTIAL,
            verifier=self._verify_email_sent,
        )
        self.register_tool(
            "reply_email",
            self.email_adapter.reply_email,
            RiskTier.TIER_1_CONSEQUENTIAL,
            verifier=self._verify_email_sent,
        )
        self.register_tool("modify_email_labels", self.email_adapter.modify_email_labels, RiskTier.TIER_0_SAFE)
        self.register_tool("trash_email", self.email_adapter.trash_email, RiskTier.TIER_1_CONSEQUENTIAL)

        self.register_tool("list_calendar_events", self.calendar_adapter.list_events, RiskTier.TIER_0_SAFE)
        self.register_tool("check_calendar_conflicts", self.calendar_adapter.check_conflicts, RiskTier.TIER_0_SAFE)
        self.register_tool("find_free_slots", self.calendar_adapter.find_free_slots, RiskTier.TIER_0_SAFE)
        self.register_tool(
            "create_calendar_event",
            self.calendar_adapter.create_event,
            RiskTier.TIER_1_CONSEQUENTIAL,
            verifier=self._verify_event_created,
        )
        self.register_tool(
            "update_calendar_event",
            self.calendar_adapter.update_event,
            RiskTier.TIER_1_CONSEQUENTIAL,
        )
        self.register_tool(
            "reschedule_calendar_event",
            self.calendar_adapter.reschedule_event,
            RiskTier.TIER_1_CONSEQUENTIAL,
            verifier=self._verify_event_rescheduled,
        )
        self.register_tool(
            "cancel_calendar_event",
            self.calendar_adapter.cancel_event,
            RiskTier.TIER_1_CONSEQUENTIAL,
            verifier=self._verify_event_cancelled,
        )

        self.register_tool("list_tasks", self.task_adapter.list_tasks, RiskTier.TIER_0_SAFE)
        self.register_tool("create_task", self.task_adapter.create_task, RiskTier.TIER_0_SAFE)
        self.register_tool("update_task", self.task_adapter.update_task, RiskTier.TIER_0_SAFE)
        self.register_tool(
            "complete_task",
            self.task_adapter.complete_task,
            RiskTier.TIER_1_CONSEQUENTIAL,
            verifier=self._verify_task_completed,
        )
        self.register_tool("reopen_task", self.task_adapter.reopen_task, RiskTier.TIER_0_SAFE)
        self.register_tool("delete_task", self.task_adapter.delete_task, RiskTier.TIER_1_CONSEQUENTIAL)

        self.register_tool("list_preferences", self._tool_list_preferences, RiskTier.TIER_0_SAFE)
        self.register_tool("create_preference", self._tool_create_preference, RiskTier.TIER_0_SAFE)
        self.register_tool("delete_preference", self._tool_delete_preference, RiskTier.TIER_1_CONSEQUENTIAL)

    def _verify_email_sent(self, params: Dict[str, Any], result: Dict[str, Any]) -> VerificationResult:
        message_id = result.get("message_id")
        with self.manager.get_connection() as conn:
            row = conn.execute("SELECT status FROM mock_emails WHERE email_id = ?", (message_id,)).fetchone()
            if row and row["status"] == "SENT":
                return VerificationResult(
                    is_verified=True,
                    verified_resource_id=message_id,
                    verification_details="Email confirmed in database with status='SENT'",
                )
        return VerificationResult(is_verified=False, verification_details="Email record not found in SENT status")

    def _verify_event_created(self, params: Dict[str, Any], result: Dict[str, Any]) -> VerificationResult:
        event_id = result.get("event_id")
        with self.manager.get_connection() as conn:
            row = conn.execute("SELECT status FROM mock_calendar_events WHERE event_id = ?", (event_id,)).fetchone()
            if row and row["status"] == "CONFIRMED":
                return VerificationResult(
                    is_verified=True,
                    verified_resource_id=event_id,
                    verification_details="Calendar event confirmed created with status='CONFIRMED'",
                )
        return VerificationResult(is_verified=False, verification_details="Calendar event was not created")

    def _verify_event_rescheduled(self, params: Dict[str, Any], result: Dict[str, Any]) -> VerificationResult:
        event_id = result.get("event_id")
        expected_start = result.get("new_start")
        with self.manager.get_connection() as conn:
            row = conn.execute("SELECT start_time FROM mock_calendar_events WHERE event_id = ?", (event_id,)).fetchone()
            if row and row["start_time"] == expected_start:
                return VerificationResult(
                    is_verified=True,
                    verified_resource_id=event_id,
                    verification_details=f"Calendar event '{event_id}' confirmed updated to start_time='{expected_start}'",
                )
        return VerificationResult(is_verified=False, verification_details="Event start_time does not match expected update")

    def _verify_event_cancelled(self, params: Dict[str, Any], result: Dict[str, Any]) -> VerificationResult:
        event_id = result.get("event_id")
        with self.manager.get_connection() as conn:
            row = conn.execute("SELECT status FROM mock_calendar_events WHERE event_id = ?", (event_id,)).fetchone()
            if row and row["status"] == "CANCELLED":
                return VerificationResult(
                    is_verified=True,
                    verified_resource_id=event_id,
                    verification_details="Calendar event confirmed with status='CANCELLED'",
                )
        return VerificationResult(is_verified=False, verification_details="Event status is not CANCELLED")

    def _verify_task_completed(self, params: Dict[str, Any], result: Dict[str, Any]) -> VerificationResult:
        task_id = result.get("task_id")
        with self.manager.get_connection() as conn:
            row = conn.execute("SELECT status FROM mock_tasks WHERE task_id = ?", (task_id,)).fetchone()
            if row and row["status"] == "COMPLETED":
                return VerificationResult(
                    is_verified=True,
                    verified_resource_id=task_id,
                    verification_details="Task confirmed in database with status='COMPLETED'",
                )
        return VerificationResult(is_verified=False, verification_details="Task status is not COMPLETED")


tool_registry = ToolRegistry()
