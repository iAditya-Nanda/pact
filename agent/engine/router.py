from enum import Enum
from typing import Any, Dict, Optional, Type, TypeVar
from pydantic import BaseModel

from agent.engine.client import (
    LocalLLMClient,
    OpenAICompatibleClient,
    api_llm_client,
    local_llm_client,
)
from agent.engine.config import EngineConfig, engine_config
from agent.models.intent import ActionType, IntentCategory, ParsedIntent

T = TypeVar("T", bound=BaseModel)


class ModelTier(str, Enum):
    TIER_A_LOCAL = "TIER_A_LOCAL"  # Fast local 3B model for classification/triage
    TIER_B_API = "TIER_B_API"      # Complex 70B+ API model for planning, recovery, synthesis


class LLMRouter:
    """
    Hybrid Two-Tier LLM Router (Option A):
    - Tier A (Local llama.cpp): low-latency extraction, triage, simple read queries.
    - Tier B (70B+ API): complex multi-step DAGs, mutating workflows, recovery, synthesis.

    Automatically degrades gracefully between tiers without fabricating write parameters.
    """

    def __init__(
        self,
        config: EngineConfig = engine_config,
        local_client: LocalLLMClient = local_llm_client,
        api_client: OpenAICompatibleClient = api_llm_client,
    ):
        self.config = config
        self.local_client = local_client
        self.api_client = api_client

    def select_tier_for_intent(self, intent: ParsedIntent) -> ModelTier:
        """Decide whether planning requires Tier B (70B+) or can stay on Tier A."""
        if intent.category == IntentCategory.CROSS_APP:
            return ModelTier.TIER_B_API
        if intent.action in {
            ActionType.CREATE,
            ActionType.UPDATE,
            ActionType.DELETE,
            ActionType.EXECUTE,
        }:
            return ModelTier.TIER_B_API
        if intent.confidence < self.config.tier_b_escalation_confidence:
            return ModelTier.TIER_B_API
        return ModelTier.TIER_A_LOCAL

    def generate_structured(
        self,
        prompt: str,
        system_prompt: str,
        response_model: Type[T],
        tier: ModelTier = ModelTier.TIER_A_LOCAL,
        deterministic_fallback: Optional[Dict[str, Any]] = None,
    ) -> tuple[T, str]:
        """
        Dispatch structured generation to the chosen tier, returning (model, engine_used).
        Falls back cleanly to the alternate tier before using any safe deterministic fallback.
        """
        if tier == ModelTier.TIER_B_API:
            if self.api_client.is_available:
                try:
                    result = self.api_client.generate_structured(
                        prompt=prompt,
                        system_prompt=system_prompt,
                        response_model=response_model,
                        model_name=self.config.tier_b_model,
                    )
                    return result, f"tier_b:{self.config.tier_b_model}"
                except Exception as exc:
                    print(f"Warning: Tier B API structured call failed, degrading to Tier A: {exc}")

            # Fallback to local Tier A if Tier B key is absent or API errored
            if self.local_client.is_available:
                result = self.local_client.generate_structured(
                    prompt=prompt,
                    system_prompt=system_prompt,
                    response_model=response_model,
                    model_name=self.config.tier_a_model,
                    mock_fallback=deterministic_fallback,
                )
                return result, f"tier_a_fallback:{self.config.tier_a_model}"
        else:
            if self.local_client.is_available:
                try:
                    result = self.local_client.generate_structured(
                        prompt=prompt,
                        system_prompt=system_prompt,
                        response_model=response_model,
                        model_name=self.config.tier_a_model,
                    )
                    return result, f"tier_a:{self.config.tier_a_model}"
                except Exception as exc:
                    print(f"Warning: Tier A local structured call failed: {exc}")

            # Escalate to Tier B if Tier A local model isn't available locally
            if self.api_client.is_available:
                try:
                    result = self.api_client.generate_structured(
                        prompt=prompt,
                        system_prompt=system_prompt,
                        response_model=response_model,
                        model_name=self.config.tier_b_model,
                    )
                    return result, f"tier_b_escalation:{self.config.tier_b_model}"
                except Exception as exc:
                    print(f"Warning: Tier B escalation failed: {exc}")

        if deterministic_fallback is not None:
            return response_model.model_validate(deterministic_fallback), "deterministic_fallback"

        raise RuntimeError(
            "No LLM runtime available (neither local Tier A GGUF nor Tier B API key configured)."
        )

    def generate_text(
        self,
        prompt: str,
        system_prompt: str = "",
        tier: ModelTier = ModelTier.TIER_B_API,
        max_tokens: int = 250,
        temperature: float = 0.2,
    ) -> str:
        """
        Generate natural language text preferring Tier B for untrusted-data synthesis,
        falling back to Tier A local llama.cpp if Tier B is unavailable.
        """
        if tier == ModelTier.TIER_B_API and self.api_client.is_available:
            try:
                return self.api_client.generate_text(
                    prompt=prompt,
                    system_prompt=system_prompt,
                    max_tokens=max_tokens,
                    temperature=temperature,
                    model_name=self.config.tier_b_model,
                )
            except Exception as exc:
                print(f"Warning: Tier B text generation failed, falling back to Tier A: {exc}")

        if self.local_client.is_available:
            return self.local_client.generate_text(
                prompt=prompt,
                system_prompt=system_prompt,
                max_tokens=max_tokens,
                temperature=temperature,
            )

        if tier == ModelTier.TIER_A_LOCAL and self.api_client.is_available:
            try:
                return self.api_client.generate_text(
                    prompt=prompt,
                    system_prompt=system_prompt,
                    max_tokens=max_tokens,
                    temperature=temperature,
                    model_name=self.config.tier_b_model,
                )
            except Exception:
                return ""

        return ""

    def health_summary(self) -> str:
        return self.config.describe_runtime()


llm_router = LLMRouter()
