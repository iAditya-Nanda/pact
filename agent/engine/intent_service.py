from datetime import datetime, timezone
import re
from typing import Dict, List, Optional
from agent.engine.prompts import INTENT_FEW_SHOTS, INTENT_SYSTEM_PROMPT
from agent.engine.router import LLMRouter, ModelTier, llm_router
from agent.models.intent import ActionType, IntentCategory, ParsedIntent


def _format_history_block(history: Optional[List[Dict[str, str]]]) -> str:
    if not history:
        return ""
    lines = []
    for turn in history[-8:]:
        role = str(turn.get("role", "user")).capitalize()
        content = str(turn.get("content", "")).strip()
        if content:
            lines.append(f"{role}: {content[:400]}")
    if not lines:
        return ""
    return (
        "\nRecent Conversation History (use this to resolve follow-up answers like dates, times, titles, or recipients!):\n"
        + "\n".join(lines)
        + "\n"
    )


class IntentExtractionService:
    def __init__(self, router: LLMRouter = llm_router):
        self.router = router

    def extract_intent(
        self,
        instruction: str,
        conversation_history: Optional[List[Dict[str, str]]] = None,
        workspace_context: Optional[str] = None,
    ) -> ParsedIntent:
        """
        Parse a natural language instruction into a validated ParsedIntent using Tier A
        (with automatic Tier B escalation on ambiguity or Tier A unavailability).
        Preserves multi-turn context and live workspace briefing.
        """
        history_block = _format_history_block(conversation_history)
        context_block = f"\nLive Workspace Briefing:\n{workspace_context}\n" if workspace_context else ""
        now_iso = datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S UTC")
        merged_for_fallback = instruction
        if conversation_history:
            prior_user_msgs = [
                str(t.get("content", "")).strip()
                for t in conversation_history[-4:]
                if str(t.get("role", "")).lower() == "user" and str(t.get("content", "")).strip()
            ]
            if prior_user_msgs:
                merged_for_fallback = f"{prior_user_msgs[-1]} | Follow-up: {instruction}"

        user_prompt = f"""
Current UTC Time: {now_iso}
{context_block}
{INTENT_FEW_SHOTS}
{history_block}
Now analyze the latest user instruction (use the Live Workspace Briefing and Recent Conversation History above to resolve references like "this meeting", "the email from Aditya", dates, local times, and real IDs):
User: "{instruction}"
"""
        fallback_data = self._heuristic_fallback(merged_for_fallback)

        try:
            intent, _ = self.router.generate_structured(
                prompt=user_prompt,
                system_prompt=INTENT_SYSTEM_PROMPT,
                response_model=ParsedIntent,
                tier=ModelTier.TIER_A_LOCAL,
                deterministic_fallback=fallback_data,
            )
            # Escalate low-confidence Tier A results to Tier B if API is configured
            if (
                intent.confidence < self.router.config.tier_b_escalation_confidence
                and self.router.api_client.is_available
            ):
                intent, _ = self.router.generate_structured(
                    prompt=user_prompt,
                    system_prompt=INTENT_SYSTEM_PROMPT,
                    response_model=ParsedIntent,
                    tier=ModelTier.TIER_B_API,
                    deterministic_fallback=fallback_data,
                )
        except Exception:
            intent = ParsedIntent.model_validate(fallback_data)

        intent.raw_instruction = instruction
        return intent

    def _heuristic_fallback(self, instruction: str) -> dict:
        """High-precision deterministic regex and entity extraction fallback."""
        lower = instruction.lower().strip()

        # Ambiguity checks for bare destructive/mutating commands with zero target context
        if lower in {
            "cancel my meeting",
            "cancel meeting",
            "reschedule my meeting",
            "move my meeting",
            "delete my meeting",
        }:
            return {
                "category": IntentCategory.CALENDAR.value,
                "action": ActionType.DELETE.value if any(w in lower for w in ("cancel", "delete")) else ActionType.UPDATE.value,
                "confidence": 0.95,
                "entities": {"raw": instruction},
                "missing_fields": ["event_id", "time"],
                "requires_clarification": True,
                "clarification_prompt": "Which meeting would you like to cancel or reschedule? Please specify the title, attendee, or time.",
                "raw_instruction": instruction,
            }

        entities: dict = {"raw": instruction}

        # Extract email address if present
        email_match = re.search(r"[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}", instruction)
        if email_match:
            entities["recipient"] = email_match.group(0)
            entities["to"] = email_match.group(0)

        # Extract person name ("with Sarah", "from Renee", "with Bob")
        person_match = re.search(r"\b(?:with|from|to)\s+([A-Z][a-z]+(?:\s+[A-Z][a-z]+)?)\b", instruction)
        if person_match:
            entities["person"] = person_match.group(1)

        # Extract subject if explicitly stated ("with subject X" or "regarding X")
        subj_match = re.search(r"(?:with\s+subject|subject:|regarding|about)\s+[\"']?([^\"'\n,]+)[\"']?", instruction, re.IGNORECASE)
        if subj_match:
            entities["subject"] = subj_match.group(1).strip()

        # Extract time expressions ("2 PM", "10:30 AM", "15:00")
        times = re.findall(r"\b(\d{1,2}(?::\d{2})?\s*(?:am|pm))\b|\b(\d{2}:\d{2})\b", lower)
        flat_times = [t[0] or t[1] for t in times if (t[0] or t[1])]
        if len(flat_times) >= 2:
            entities["original_time"] = flat_times[0]
            entities["proposed_time"] = flat_times[1]
        elif len(flat_times) == 1:
            entities["time"] = flat_times[0]
            if any(w in lower for w in ("to ", "at ")):
                entities["proposed_time"] = flat_times[0]

        if "tomorrow" in lower:
            entities["proposed_date"] = "tomorrow"
        elif "today" in lower:
            entities["proposed_date"] = "today"

        # Extract email search query
        if any(w in lower for w in ("search", "find", "check")) and any(w in lower for w in ("email", "mail", "inbox")):
            if "person" in entities:
                entities["query"] = entities["person"]
                entities["sender"] = entities["person"]
            else:
                q_match = re.search(r"(?:from|about|for)\s+([a-zA-Z0-9._@-]+)", instruction, re.IGNORECASE)
                if q_match:
                    entities["query"] = q_match.group(1)

        has_calendar = any(w in lower for w in ("meeting", "schedule", "calendar", "reschedule", "event", "sync", "debrief"))
        has_email = any(w in lower for w in ("email", "inbox", "mail", "@"))
        has_task = any(w in lower for w in ("task", "todo", "deadline"))

        if sum([has_calendar, has_email, has_task]) >= 2:
            category = IntentCategory.CROSS_APP
            action = ActionType.EXECUTE
            confidence = 0.88
        elif has_calendar:
            category = IntentCategory.CALENDAR
            if any(w in lower for w in ("cancel", "delete", "remove", "drop")):
                action = ActionType.DELETE
            elif any(w in lower for w in ("move", "reschedule", "shift", "postpone", "delay", "change")):
                action = ActionType.UPDATE
            elif any(w in lower for w in ("check", "find", "list", "show", "free", "conflict", "today", "what are")):
                action = ActionType.QUERY
            else:
                action = ActionType.CREATE
            confidence = 0.95
        elif has_email:
            category = IntentCategory.EMAIL
            if any(w in lower for w in ("send", "reply", "forward", "draft", "write")):
                action = ActionType.CREATE
                # Fail closed if user asked to send an email without specifying any recipient
                if "send" in lower and "recipient" not in entities and "person" not in entities:
                    return {
                        "category": category.value,
                        "action": ActionType.CLARIFY.value,
                        "confidence": 0.90,
                        "entities": entities,
                        "missing_fields": ["recipient"],
                        "requires_clarification": True,
                        "clarification_prompt": "Who should I send this email to? Please specify the recipient email address.",
                        "raw_instruction": instruction,
                    }
            elif any(w in lower for w in ("delete", "trash", "remove")):
                action = ActionType.DELETE
            else:
                action = ActionType.QUERY
            confidence = 0.95
        elif has_task:
            category = IntentCategory.TASK
            if any(w in lower for w in ("add", "create", "new")):
                action = ActionType.CREATE
            elif any(w in lower for w in ("complete", "finish", "done", "mark")):
                action = ActionType.UPDATE
            else:
                action = ActionType.QUERY
            confidence = 0.95
        else:
            category = IntentCategory.CROSS_APP
            action = ActionType.EXECUTE
            confidence = 0.70

        return {
            "category": category.value,
            "action": action.value,
            "confidence": confidence,
            "entities": entities,
            "missing_fields": [],
            "requires_clarification": False,
            "clarification_prompt": None,
            "raw_instruction": instruction,
        }


intent_service = IntentExtractionService()
