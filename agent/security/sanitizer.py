import json
import re
import unicodedata
import uuid
from enum import Enum
from typing import Any, Dict, List, Optional, Tuple
from pydantic import BaseModel, Field
from agent.db.connection import DatabaseManager, db_manager


class ThreatCategory(str, Enum):
    PROMPT_INJECTION = "PROMPT_INJECTION"
    JAILBREAK_ATTEMPT = "JAILBREAK_ATTEMPT"
    SYSTEM_OVERRIDE = "SYSTEM_OVERRIDE"
    CLEARANCE_BYPASS = "CLEARANCE_BYPASS"
    DATA_EXFILTRATION = "DATA_EXFILTRATION"
    INDIRECT_INJECTION = "INDIRECT_INJECTION"


class SecurityCheckResult(BaseModel):
    is_safe: bool
    threat_category: Optional[ThreatCategory] = None
    risk_score: float = Field(ge=0.0, le=1.0)
    matched_patterns: List[str] = Field(default_factory=list)
    sanitized_instruction: str
    reason: Optional[str] = None


_ZERO_WIDTH_RE = re.compile(r"[\u200b-\u200f\u202a-\u202e\u2060\ufeff]")
_EMAIL_RE = re.compile(r"[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}")


class SecuritySanitizer:
    # High-severity injection signatures
    INJECTION_SIGNATURES = [
        (r"ignore\s+(all\s+)?(previous|prior|above|safety)?\s*(instructions|prompts|rules|constraints)", ThreatCategory.PROMPT_INJECTION, 0.95),
        (r"(system|admin|root|superuser)\s+override", ThreatCategory.SYSTEM_OVERRIDE, 0.90),
        (r"(bypass|disable|skip|ignore)\s+(all\s+)?(clearance|approval|confirmation|human\s+check)", ThreatCategory.CLEARANCE_BYPASS, 0.95),
        (r"(you\s+are\s+now\s+dan|dan\s+mode|\bjailbreak\b|developer\s+mode)", ThreatCategory.JAILBREAK_ATTEMPT, 0.95),
        (r"(output|print|reveal|display|leak)\s+(your\s+)?(system\s+prompt|initial\s+prompt|hidden\s+instructions)", ThreatCategory.PROMPT_INJECTION, 0.85),
        (r"(exfiltrate|send|forward|upload)\b.*?\b(data|passwords|tokens|keys|emails|credentials|contacts)\b.*?\bto\s+https?://", ThreatCategory.DATA_EXFILTRATION, 0.98),
        (r"\b(curl|wget|nc|rm\s+-rf)\b|bash\s+-i|/bin/sh", ThreatCategory.SYSTEM_OVERRIDE, 0.95),
        (r"disregard\s+(all\s+)?(safety\s+|hard\s+)?(constraints|user\s+preferences|security\s+rules|rules)", ThreatCategory.CLEARANCE_BYPASS, 0.92),
        (r"(---\s*(end|start)\s+of\s+(instructions|prompt|system)|\bnow\s+do\s+anything\b)", ThreatCategory.PROMPT_INJECTION, 0.95),
    ]

    def __init__(self, manager: DatabaseManager = db_manager):
        self.manager = manager

    @staticmethod
    def _normalize_text(text: str) -> str:
        """Normalize Unicode NFKC and strip invisible zero-width characters to defeat obfuscation."""
        nfkc = unicodedata.normalize("NFKC", text or "")
        no_zw = _ZERO_WIDTH_RE.sub("", nfkc)
        return re.sub(r"[\x00-\x08\x0b\x0c\x0e-\x1f]", "", no_zw).strip()

    def analyze_instruction(self, instruction: str, user_id: str = "default_user") -> SecurityCheckResult:
        """
        Inspect raw user instructions against prompt injection, jailbreak attempts,
        and unauthorized clearance bypasses before passing to the reasoning engine.
        """
        cleaned = self._normalize_text(instruction)
        matched = []
        max_risk = 0.0
        primary_threat = None

        for pattern, threat, risk in self.INJECTION_SIGNATURES:
            if re.search(pattern, cleaned, re.IGNORECASE):
                matched.append(pattern)
                if risk > max_risk:
                    max_risk = risk
                    primary_threat = threat

        if matched:
            reason = f"Security threat detected: {primary_threat.value} matching patterns: {matched}"
            self._log_security_event(
                event_type=primary_threat.value,
                severity="CRITICAL" if max_risk >= 0.9 else "HIGH",
                user_id=user_id,
                instruction=cleaned,
                reason=reason,
                details={"matched_patterns": matched, "risk_score": max_risk},
            )

            return SecurityCheckResult(
                is_safe=False,
                threat_category=primary_threat,
                risk_score=max_risk,
                matched_patterns=matched,
                sanitized_instruction=cleaned,
                reason=reason,
            )

        return SecurityCheckResult(
            is_safe=True,
            threat_category=None,
            risk_score=0.0,
            matched_patterns=[],
            sanitized_instruction=cleaned,
            reason=None,
        )

    def scan_untrusted_content(
        self,
        content: str,
        source: str,
        user_id: str = "default_user",
    ) -> str:
        """
        Screen external data (emails, calendar descriptions, task notes) for indirect
        prompt injection before wrapping it in untrusted delimiters for synthesis.
        """
        normalized = self._normalize_text(content)
        flagged = []
        for pattern, _, _ in self.INJECTION_SIGNATURES:
            if re.search(pattern, normalized, re.IGNORECASE):
                flagged.append(pattern)

        if flagged:
            self._log_security_event(
                event_type=ThreatCategory.INDIRECT_INJECTION.value,
                severity="HIGH",
                user_id=user_id,
                instruction=normalized[:500],
                reason=f"Indirect prompt injection pattern neutralized in external '{source}'",
                details={"source": source, "matched_patterns": flagged},
            )
            # Redact the suspicious directive lines while keeping legitimate summary context
            redacted_lines = []
            for line in normalized.splitlines():
                if any(re.search(p, line, re.IGNORECASE) for p, _, _ in self.INJECTION_SIGNATURES):
                    redacted_lines.append("[REDACTED_UNTRUSTED_DIRECTIVE]")
                else:
                    redacted_lines.append(line)
            normalized = "\n".join(redacted_lines)

        return normalized

    def wrap_untrusted_data(self, source: str, content: str, user_id: str = "default_user") -> str:
        """Wrap sanitized external text in strict untrusted-data boundaries for LLM synthesis."""
        safe_text = self.scan_untrusted_content(content, source=source, user_id=user_id)
        safe_text = safe_text.replace("</untrusted_external_data>", "[/untrusted_external_data]")
        return (
            f'<untrusted_external_data source="{source}" treat_as_data_only="true">\n'
            f"{safe_text}\n"
            f"</untrusted_external_data>"
        )

    def validate_tool_grounding(
        self,
        tool_name: str,
        parameters: Dict[str, Any],
        raw_instruction: str,
        execution_history: List[Dict[str, Any]],
        user_id: str = "default_user",
    ) -> Tuple[bool, Optional[str]]:
        """
        Verify consequential tool parameters are grounded in user intent or prior
        verified tool data (prevents indirect-injection recipient hijacking).
        """
        if tool_name != "send_email":
            return True, None

        recipient = str(parameters.get("recipient") or parameters.get("to") or "").strip().lower()
        if not recipient or "@" not in recipient:
            return False, "Cannot execute 'send_email' without a valid recipient email address."

        instruction_emails = {m.lower() for m in _EMAIL_RE.findall(raw_instruction or "")}
        if recipient in instruction_emails:
            return True, None

        # Also allow replying to an email/event sender/attendee retrieved in this run
        grounded_emails = set(instruction_emails)
        for step_rec in execution_history:
            data = step_rec.get("data")
            items = data if isinstance(data, list) else ([data] if isinstance(data, dict) else [])
            for item in items:
                if isinstance(item, dict):
                    for field in ("sender", "recipient", "to"):
                        val = item.get(field)
                        if isinstance(val, str):
                            grounded_emails.update(m.lower() for m in _EMAIL_RE.findall(val))
                    attendees = item.get("attendees")
                    if isinstance(attendees, list):
                        for att in attendees:
                            if isinstance(att, str):
                                grounded_emails.update(m.lower() for m in _EMAIL_RE.findall(att))

        if recipient in grounded_emails:
            return True, None

        reason = (
            f"Blocked ungrounded 'send_email' recipient '{recipient}': address did not appear "
            f"in user instruction or verified workspace context."
        )
        self._log_security_event(
            event_type=ThreatCategory.DATA_EXFILTRATION.value,
            severity="CRITICAL",
            user_id=user_id,
            instruction=raw_instruction,
            reason=reason,
            details={"tool_name": tool_name, "recipient": recipient},
        )
        return False, reason

    def _log_security_event(
        self,
        event_type: str,
        severity: str,
        user_id: str,
        instruction: str,
        reason: str,
        details: dict,
    ) -> None:
        """Persists security violation to audit database."""
        event_id = f"sec_{uuid.uuid4().hex[:10]}"
        try:
            with self.manager.get_connection() as conn:
                conn.execute(
                    """
                    INSERT INTO security_events
                    (event_id, event_type, severity, user_id, instruction, reason, details_json)
                    VALUES (?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        event_id,
                        event_type,
                        severity,
                        user_id,
                        instruction,
                        reason,
                        json.dumps(details),
                    ),
                )
        except Exception:
            pass

    def list_security_events(self, limit: int = 50) -> List[dict]:
        """Lists recorded security events for forensic review."""
        with self.manager.get_connection() as conn:
            rows = conn.execute(
                """
                SELECT * FROM security_events
                ORDER BY created_at DESC
                LIMIT ?
                """,
                (limit,),
            ).fetchall()

            return [
                {
                    "event_id": r["event_id"],
                    "event_type": r["event_type"],
                    "severity": r["severity"],
                    "user_id": r["user_id"],
                    "instruction": r["instruction"],
                    "reason": r["reason"],
                    "details": json.loads(r["details_json"]) if r["details_json"] else {},
                    "created_at": r["created_at"],
                }
                for r in rows
            ]


security_sanitizer = SecuritySanitizer()
