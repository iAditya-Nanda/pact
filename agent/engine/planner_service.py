from datetime import datetime, timedelta, timezone
import re
import uuid
from typing import Dict, List, Optional, Set

from agent.engine.prompts import DAG_PLANNER_SYSTEM_PROMPT
from agent.engine.router import LLMRouter, llm_router
from agent.models.intent import ActionType, IntentCategory, ParsedIntent
from agent.models.plan import ExecutionPlan, RiskTier, StepStatus
from agent.models.preferences import UserPreference

VALID_TOOLS: Set[str] = {
    "search_emails",
    "read_email",
    "draft_email",
    "list_drafts",
    "delete_draft",
    "send_email",
    "reply_email",
    "modify_email_labels",
    "trash_email",
    "check_calendar_conflicts",
    "list_calendar_events",
    "find_free_slots",
    "create_calendar_event",
    "update_calendar_event",
    "reschedule_calendar_event",
    "cancel_calendar_event",
    "list_tasks",
    "create_task",
    "update_task",
    "complete_task",
    "reopen_task",
    "delete_task",
    "list_preferences",
    "create_preference",
    "delete_preference",
}

CONSEQUENTIAL_TOOLS: Set[str] = {
    "send_email",
    "reply_email",
    "delete_draft",
    "trash_email",
    "create_calendar_event",
    "update_calendar_event",
    "reschedule_calendar_event",
    "cancel_calendar_event",
    "complete_task",
    "delete_task",
    "delete_preference",
}


def _resolve_date_window(entities: Dict[str, object], default_hour: int = 14) -> tuple[str, str]:
    """Compute real UTC ISO-like timestamps dynamically instead of hardcoded demo dates."""
    now = datetime.now(timezone.utc)
    proposed_date = str(entities.get("proposed_date") or "").lower()
    target_day = now + timedelta(days=1) if "tomorrow" in proposed_date else now

    hour = default_hour
    minute = 0
    raw_time = str(entities.get("proposed_time") or entities.get("time") or "")
    m = re.search(r"(\d{1,2})(?::(\d{2}))?\s*(am|pm)?", raw_time.lower())
    if m:
        hour = int(m.group(1))
        minute = int(m.group(2) or 0)
        ampm = m.group(3)
        if ampm == "pm" and hour < 12:
            hour += 12
        elif ampm == "am" and hour == 12:
            hour = 0

    start_dt = target_day.replace(hour=hour, minute=minute, second=0, microsecond=0)
    end_dt = start_dt + timedelta(hours=1)
    return start_dt.strftime("%Y-%m-%d %H:%M:%S"), end_dt.strftime("%Y-%m-%d %H:%M:%S")


def _allowed_tools_for_intent(intent: ParsedIntent) -> Set[str]:
    """
    Intent-scoped capability allowlist. Prevents an LLM from escalating a QUERY
    or CREATE intent into destructive tools, without brittle English word matching.
    """
    lower = (intent.raw_instruction or "").lower()
    negated_cancel = bool(re.search(r"\b(don't|do not|never|without)\s+(cancel|delete|remove)\b", lower))
    negated_send = bool(re.search(r"\b(don't|do not|never|without)\s+(send|email)\b", lower))

    if intent.action == ActionType.QUERY:
        allowed = {
            "search_emails",
            "read_email",
            "list_drafts",
            "check_calendar_conflicts",
            "list_calendar_events",
            "find_free_slots",
            "list_tasks",
            "list_preferences",
        }
    elif intent.category == IntentCategory.EMAIL:
        if intent.action == ActionType.CREATE:
            allowed = {"search_emails", "read_email", "list_drafts", "draft_email", "send_email", "reply_email"}
        elif intent.action == ActionType.UPDATE:
            allowed = {"search_emails", "read_email", "modify_email_labels", "reply_email"}
        elif intent.action == ActionType.DELETE:
            allowed = {"search_emails", "read_email", "list_drafts", "trash_email", "delete_draft"}
        else:
            allowed = {"search_emails", "read_email", "list_drafts"}
    elif intent.category == IntentCategory.CALENDAR:
        if intent.action == ActionType.CREATE:
            allowed = {"check_calendar_conflicts", "list_calendar_events", "find_free_slots", "create_calendar_event"}
        elif intent.action == ActionType.UPDATE:
            allowed = {"check_calendar_conflicts", "list_calendar_events", "find_free_slots", "reschedule_calendar_event", "update_calendar_event"}
        elif intent.action == ActionType.DELETE:
            allowed = {"check_calendar_conflicts", "list_calendar_events", "cancel_calendar_event"}
        else:
            allowed = {"check_calendar_conflicts", "list_calendar_events", "find_free_slots"}
    elif intent.category == IntentCategory.TASK:
        if intent.action == ActionType.CREATE:
            allowed = {"list_tasks", "create_task"}
        elif intent.action == ActionType.UPDATE:
            allowed = {"list_tasks", "update_task", "complete_task", "reopen_task"}
        elif intent.action == ActionType.DELETE:
            allowed = {"list_tasks", "delete_task", "complete_task"}
        else:
            allowed = {"list_tasks"}
    elif intent.category == IntentCategory.PREFERENCE:
        if intent.action == ActionType.CREATE:
            allowed = {"list_preferences", "create_preference"}
        elif intent.action == ActionType.DELETE:
            allowed = {"list_preferences", "delete_preference"}
        else:
            allowed = {"list_preferences", "create_preference", "delete_preference"}
    else:
        allowed = set(VALID_TOOLS)

    if negated_cancel:
        allowed.discard("cancel_calendar_event")
        allowed.discard("delete_task")
        allowed.discard("trash_email")
    if negated_send:
        allowed.discard("send_email")
        allowed.discard("reply_email")
    return allowed


class DAGPlanningService:
    def __init__(self, router: LLMRouter = llm_router):
        self.router = router

    def generate_plan(
        self,
        intent: ParsedIntent,
        preferences: Optional[List[UserPreference]] = None,
        run_id: Optional[str] = None,
        replan_reason: Optional[str] = None,
        conversation_history: Optional[List[Dict[str, str]]] = None,
        workspace_context: Optional[str] = None,
    ) -> ExecutionPlan:
        """
        Synthesize a dependency-aware ExecutionPlan DAG using the Two-Tier LLMRouter
        (Tier B 70B+ API for complex/mutating intents; Tier A local for simple queries).
        """
        active_run_id = run_id or f"run_{uuid.uuid4().hex[:12]}"
        pref_descriptions = []
        for p in preferences or []:
            if hasattr(p, "rule_key") and hasattr(p, "constraint_type"):
                pref_descriptions.append(f"- {p.rule_key} ({p.constraint_type.value}): {p.description}")
            elif isinstance(p, dict):
                pref_descriptions.append(
                    f"- {p.get('rule_key', '')} ({p.get('constraint_type', 'SOFT')}): {p.get('description', '')}"
                )
            elif isinstance(p, str):
                pref_descriptions.append(f"- {p}")
        prefs_text = "\n".join(pref_descriptions) if pref_descriptions else "No active preferences."

        now_iso = datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S UTC")
        replan_block = (
            f"\nPrevious Plan Constraint / Conflict Feedback (MUST AVOID):\n{replan_reason}\n"
            if replan_reason
            else ""
        )
        history_block = ""
        if conversation_history:
            recent = [
                f"{str(t.get('role', 'user')).capitalize()}: {str(t.get('content', '')).strip()[:300]}"
                for t in conversation_history[-6:]
                if str(t.get("content", "")).strip()
            ]
            if recent:
                history_block = "\nRecent Conversation Context:\n" + "\n".join(recent) + "\n"

        ws_block = (
            f"\nLive Workspace Briefing (ALWAYS use exact real event_id/task_id/email_id from here; NEVER invent placeholder IDs):\n{workspace_context}\n"
            if workspace_context
            else ""
        )

        prompt = f"""
Current UTC Time: {now_iso}
{ws_block}
Goal / Objective: "{intent.raw_instruction}"
Intent Category: {intent.category.value}
Intent Action: {intent.action.value}
Extracted Entities: {intent.entities}
{history_block}
Active User Preferences & Constraints:
{prefs_text}
{replan_block}
Decompose this objective into an ordered DAG of PlanSteps using only the registered tools.
Mark every mutating action (send_email, reply_email, trash_email, delete_draft, create_calendar_event, update_calendar_event, reschedule_calendar_event, cancel_calendar_event, complete_task, delete_task, delete_preference) as TIER_1_CONSEQUENTIAL.
Return the ExecutionPlan JSON with run_id="{active_run_id}" and plan_id="plan_{uuid.uuid4().hex[:8]}".
"""
        fallback_plan = self._deterministic_fallback_plan(intent, active_run_id)
        target_tier = self.router.select_tier_for_intent(intent)

        try:
            plan, _ = self.router.generate_structured(
                prompt=prompt,
                system_prompt=DAG_PLANNER_SYSTEM_PROMPT,
                response_model=ExecutionPlan,
                tier=target_tier,
                deterministic_fallback=fallback_plan,
            )
        except Exception:
            plan = ExecutionPlan.model_validate(fallback_plan)

        plan.run_id = active_run_id

        # Enforce tool validity & intent-scoped capability allowlist
        allowed_tools = _allowed_tools_for_intent(intent)
        filtered_steps = [
            s for s in plan.steps if s.tool_name in VALID_TOOLS and s.tool_name in allowed_tools
        ]
        if filtered_steps:
            plan.steps = filtered_steps
        else:
            plan = ExecutionPlan.model_validate(fallback_plan)

        # Normalize risk tiers & compute initial deterministic idempotency keys
        for step in plan.steps:
            if step.tool_name in CONSEQUENTIAL_TOOLS:
                step.risk_tier = RiskTier.TIER_1_CONSEQUENTIAL
            else:
                step.risk_tier = RiskTier.TIER_0_SAFE
            step.compute_idempotency_key(active_run_id)

        return plan

    def _deterministic_fallback_plan(self, intent: ParsedIntent, run_id: str) -> dict:
        """Deterministic plan generator without hardcoded demo email recipients or stale dates."""
        plan_id = f"plan_{uuid.uuid4().hex[:8]}"
        lower = (intent.raw_instruction or "").lower()
        start_str, end_str = _resolve_date_window(intent.entities)

        if intent.category == IntentCategory.CALENDAR and intent.action in {ActionType.UPDATE, ActionType.DELETE}:
            tool_name = (
                "cancel_calendar_event"
                if intent.action == ActionType.DELETE or "cancel" in lower
                else "reschedule_calendar_event"
            )
            action_params = dict(intent.entities)
            if tool_name == "reschedule_calendar_event":
                action_params.setdefault("new_start", start_str)
                action_params.setdefault("new_end", end_str)

            steps = [
                {
                    "step_id": "step_1",
                    "tool_name": "check_calendar_conflicts",
                    "risk_tier": RiskTier.TIER_0_SAFE.value,
                    "parameters": {"proposed_start": start_str, "proposed_end": end_str},
                    "dependencies": [],
                    "idempotency_key": "",
                    "status": StepStatus.PENDING.value,
                },
                {
                    "step_id": "step_2",
                    "tool_name": tool_name,
                    "risk_tier": RiskTier.TIER_1_CONSEQUENTIAL.value,
                    "parameters": action_params,
                    "dependencies": ["step_1"],
                    "idempotency_key": "",
                    "status": StepStatus.PENDING.value,
                },
            ]
        elif intent.category == IntentCategory.CALENDAR and intent.action == ActionType.CREATE:
            create_params = dict(intent.entities)
            create_params.setdefault("title", intent.entities.get("title") or "Scheduled Meeting")
            create_params.setdefault("start_time", start_str)
            create_params.setdefault("end_time", end_str)
            steps = [
                {
                    "step_id": "step_1",
                    "tool_name": "check_calendar_conflicts",
                    "risk_tier": RiskTier.TIER_0_SAFE.value,
                    "parameters": {"proposed_start": start_str, "proposed_end": end_str},
                    "dependencies": [],
                    "idempotency_key": "",
                    "status": StepStatus.PENDING.value,
                },
                {
                    "step_id": "step_2",
                    "tool_name": "create_calendar_event",
                    "risk_tier": RiskTier.TIER_1_CONSEQUENTIAL.value,
                    "parameters": create_params,
                    "dependencies": ["step_1"],
                    "idempotency_key": "",
                    "status": StepStatus.PENDING.value,
                },
            ]
        elif intent.category == IntentCategory.CALENDAR and intent.action == ActionType.QUERY:
            steps = [
                {
                    "step_id": "step_1",
                    "tool_name": "check_calendar_conflicts",
                    "risk_tier": RiskTier.TIER_0_SAFE.value,
                    "parameters": {"proposed_start": start_str, "proposed_end": end_str},
                    "dependencies": [],
                    "idempotency_key": "",
                    "status": StepStatus.PENDING.value,
                },
                {
                    "step_id": "step_2",
                    "tool_name": "list_calendar_events",
                    "risk_tier": RiskTier.TIER_0_SAFE.value,
                    "parameters": {},
                    "dependencies": [],
                    "idempotency_key": "",
                    "status": StepStatus.PENDING.value,
                },
            ]
        elif intent.category == IntentCategory.EMAIL and (
            intent.action in {ActionType.CREATE, ActionType.EXECUTE} or "send" in lower
        ):
            recipient = intent.entities.get("recipient") or intent.entities.get("to")
            subject = intent.entities.get("subject") or "Follow-up"
            body = intent.entities.get("body") or intent.raw_instruction
            if not recipient:
                # Never fabricate a recipient email address; query inbox context instead
                steps = [
                    {
                        "step_id": "step_1",
                        "tool_name": "search_emails",
                        "risk_tier": RiskTier.TIER_0_SAFE.value,
                        "parameters": {"query": str(intent.entities.get("person") or ""), "limit": 10},
                        "dependencies": [],
                        "idempotency_key": "",
                        "status": StepStatus.PENDING.value,
                    }
                ]
            else:
                steps = [
                    {
                        "step_id": "step_1",
                        "tool_name": "draft_email",
                        "risk_tier": RiskTier.TIER_0_SAFE.value,
                        "parameters": {"recipient": recipient, "subject": subject, "body": body},
                        "dependencies": [],
                        "idempotency_key": "",
                        "status": StepStatus.PENDING.value,
                    },
                    {
                        "step_id": "step_2",
                        "tool_name": "send_email",
                        "risk_tier": RiskTier.TIER_1_CONSEQUENTIAL.value,
                        "parameters": {
                            "recipient": recipient,
                            "subject": subject,
                            "body": body,
                            "draft_id": "$$.step_1.draft_id",
                        },
                        "dependencies": ["step_1"],
                        "idempotency_key": "",
                        "status": StepStatus.PENDING.value,
                    },
                ]
        elif intent.category == IntentCategory.EMAIL and intent.action == ActionType.QUERY:
            query = str(intent.entities.get("query") or intent.entities.get("sender") or "")
            steps = [
                {
                    "step_id": "step_1",
                    "tool_name": "search_emails",
                    "risk_tier": RiskTier.TIER_0_SAFE.value,
                    "parameters": {"query": query, "limit": 25},
                    "dependencies": [],
                    "idempotency_key": "",
                    "status": StepStatus.PENDING.value,
                }
            ]
        elif intent.category == IntentCategory.TASK and intent.action == ActionType.CREATE:
            steps = [
                {
                    "step_id": "step_1",
                    "tool_name": "create_task",
                    "risk_tier": RiskTier.TIER_0_SAFE.value,
                    "parameters": {"title": intent.raw_instruction or "Priority Deliverable", "priority": "HIGH"},
                    "dependencies": [],
                    "idempotency_key": "",
                    "status": StepStatus.PENDING.value,
                }
            ]
        elif intent.category == IntentCategory.TASK and intent.action in {ActionType.UPDATE, ActionType.DELETE}:
            steps = [
                {
                    "step_id": "step_1",
                    "tool_name": "complete_task",
                    "risk_tier": RiskTier.TIER_1_CONSEQUENTIAL.value,
                    "parameters": dict(intent.entities),
                    "dependencies": [],
                    "idempotency_key": "",
                    "status": StepStatus.PENDING.value,
                }
            ]
        elif intent.category == IntentCategory.TASK and intent.action == ActionType.QUERY:
            steps = [
                {
                    "step_id": "step_1",
                    "tool_name": "list_tasks",
                    "risk_tier": RiskTier.TIER_0_SAFE.value,
                    "parameters": {},
                    "dependencies": [],
                    "idempotency_key": "",
                    "status": StepStatus.PENDING.value,
                }
            ]
        elif intent.category == IntentCategory.CROSS_APP:
            steps = [
                {
                    "step_id": "step_1",
                    "tool_name": "search_emails",
                    "risk_tier": RiskTier.TIER_0_SAFE.value,
                    "parameters": {"query": str(intent.entities.get("sender") or intent.entities.get("topic") or "")},
                    "dependencies": [],
                    "idempotency_key": "",
                    "status": StepStatus.PENDING.value,
                },
                {
                    "step_id": "step_2",
                    "tool_name": "list_tasks",
                    "risk_tier": RiskTier.TIER_0_SAFE.value,
                    "parameters": {"status": "PENDING"},
                    "dependencies": [],
                    "idempotency_key": "",
                    "status": StepStatus.PENDING.value,
                },
                {
                    "step_id": "step_3",
                    "tool_name": "create_calendar_event",
                    "risk_tier": RiskTier.TIER_1_CONSEQUENTIAL.value,
                    "parameters": {
                        "title": f"Follow-up: {intent.entities.get('topic', 'Workspace Sync')}",
                        "start_time": start_str,
                        "end_time": end_str,
                    },
                    "dependencies": ["step_1", "step_2"],
                    "idempotency_key": "",
                    "status": StepStatus.PENDING.value,
                },
            ]
        else:
            steps = [
                {
                    "step_id": "step_1",
                    "tool_name": "list_calendar_events",
                    "risk_tier": RiskTier.TIER_0_SAFE.value,
                    "parameters": {},
                    "dependencies": [],
                    "idempotency_key": "",
                    "status": StepStatus.PENDING.value,
                }
            ]

        return {
            "plan_id": plan_id,
            "run_id": run_id,
            "objective": intent.raw_instruction or f"{intent.category.value} {intent.action.value}",
            "steps": steps,
            "current_step_index": 0,
            "is_completed": False,
        }


planner_service = DAGPlanningService()
