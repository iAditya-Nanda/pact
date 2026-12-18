import os
from pathlib import Path
from typing import Optional
from dotenv import load_dotenv
from pydantic import BaseModel, Field

_REPO_ROOT = Path(__file__).resolve().parent.parent.parent
# Load root .env and optional agent/.env without overriding explicit shell env vars
load_dotenv(_REPO_ROOT / ".env", override=False)
load_dotenv(_REPO_ROOT / "agent" / ".env", override=False)

DEFAULT_MODEL_PATH = str(
    _REPO_ROOT
    / "models"
    / "qwen2.5-3b-instruct-q4_k_m.gguf"
)

# Default OpenAI-compatible endpoints for common 70B+ free/hosted API providers
PROVIDER_DEFAULT_BASE_URLS = {
    "groq": "https://api.groq.com/openai/v1",
    "openrouter": "https://openrouter.ai/api/v1",
    "together": "https://api.together.xyz/v1",
    "openai": "https://api.openai.com/v1",
    "gemini": "https://generativelanguage.googleapis.com/v1beta/openai",
}

PROVIDER_DEFAULT_TIER_B_MODELS = {
    "groq": "llama-3.3-70b-versatile",
    "openrouter": "openrouter/free",
    "together": "meta-llama/Llama-3.3-70B-Instruct-Turbo",
    "openai": "gpt-4o",
    "gemini": "gemini-2.5-pro",
}


def _resolve_tier_b_credentials() -> tuple[str, str, str]:
    """
    Resolve (api_key, base_url, default_model) from explicit PACT_TIER_B_* vars
    or well-known provider keys in priority order.
    """
    explicit_key = os.getenv("PACT_TIER_B_API_KEY", "").strip()
    explicit_url = os.getenv("PACT_TIER_B_BASE_URL", "").strip()
    explicit_model = os.getenv("PACT_TIER_B_MODEL", os.getenv("TIER_B_MODEL", "")).strip()

    provider_key_env_map = [
        ("groq", "GROQ_API_KEY"),
        ("openrouter", "OPENROUTER_API_KEY"),
        ("together", "TOGETHER_API_KEY"),
        ("gemini", "GEMINI_API_KEY"),
        ("openai", "OPENAI_API_KEY"),
    ]

    detected_provider = "groq"
    detected_key = explicit_key
    if not detected_key:
        for prov, env_name in provider_key_env_map:
            val = os.getenv(env_name, "").strip()
            if val:
                detected_provider = prov
                detected_key = val
                break

    base_url = explicit_url or PROVIDER_DEFAULT_BASE_URLS[detected_provider]
    model = explicit_model or PROVIDER_DEFAULT_TIER_B_MODELS[detected_provider]
    return detected_key, base_url, model


class EngineConfig(BaseModel):
    """Configuration for PACT's Option A Hybrid Two-Tier LLM architecture."""

    # Tier A: Fast Local Small Model (llama.cpp GGUF)
    tier_a_provider: str = Field(
        default_factory=lambda: os.getenv("PACT_TIER_A_PROVIDER", "local"),
        description="Tier A provider: 'local' (llama.cpp) or 'openai_compatible'",
    )
    model_path: str = Field(
        default_factory=lambda: os.getenv("LLAMA_MODEL_PATH", DEFAULT_MODEL_PATH),
        description="Local pure C++ GGUF model path for in-process llama.cpp inference",
    )
    tier_a_model: str = Field(
        default_factory=lambda: os.getenv("PACT_TIER_A_MODEL", os.getenv("TIER_A_MODEL", "qwen2.5-3b-instruct")),
        description="Fast local model for intent classification, triage, and simple queries",
    )
    n_gpu_layers: int = Field(
        default_factory=lambda: int(os.getenv("LLAMA_GPU_LAYERS", "-1")),
        description="Number of layers to offload to GPU (-1 = all)",
    )
    n_ctx: int = Field(
        default_factory=lambda: int(os.getenv("LLAMA_CTX_SIZE", "4096")),
        description="Context window token size for llama.cpp",
    )
    temperature: float = Field(
        default=0.1,
        description="Low temperature for deterministic structured outputs",
    )

    # Tier B: Complex 70B+ API Model (OpenAI-compatible REST endpoint)
    tier_b_provider: str = Field(
        default_factory=lambda: os.getenv("PACT_TIER_B_PROVIDER", "openai_compatible"),
        description="Tier B provider: 'openai_compatible' (70B+ API) or 'local'",
    )
    tier_b_model: str = Field(
        default_factory=lambda: _resolve_tier_b_credentials()[2],
        description="Complex 70B+ reasoning model for DAG planning, recovery, and synthesis",
    )
    tier_b_base_url: str = Field(
        default_factory=lambda: _resolve_tier_b_credentials()[1],
        description="Base URL for OpenAI-compatible Tier B API",
    )
    tier_b_api_key: Optional[str] = Field(
        default_factory=lambda: _resolve_tier_b_credentials()[0] or None,
        description="API key for Tier B hosted 70B+ model",
    )
    tier_b_timeout_s: float = Field(
        default_factory=lambda: float(os.getenv("PACT_TIER_B_TIMEOUT_S", "30.0")),
        description="HTTP timeout in seconds for Tier B API calls",
    )
    tier_b_max_retries: int = Field(
        default_factory=lambda: int(os.getenv("PACT_TIER_B_MAX_RETRIES", "2")),
        description="Max transient retries for Tier B API calls",
    )
    tier_b_escalation_confidence: float = Field(
        default=0.85,
        description="Confidence threshold below which Tier A escalates to Tier B",
    )

    def reload_runtime_env(self) -> None:
        """Refresh API credentials from environment variables only if not explicitly configured."""
        key, base_url, model = _resolve_tier_b_credentials()
        if not self.tier_b_api_key and key:
            self.tier_b_api_key = key
            self.tier_b_base_url = base_url
            if not self.tier_b_model:
                self.tier_b_model = model

    @property
    def is_tier_b_configured(self) -> bool:
        return bool(self.tier_b_api_key and self.tier_b_api_key.strip())

    def describe_runtime(self) -> str:
        tier_a_status = f"Tier A: llama.cpp ({self.tier_a_model})"
        if self.is_tier_b_configured:
            tier_b_status = f"Tier B: API ({self.tier_b_model})"
        else:
            tier_b_status = f"Tier B: unconfigured ({self.tier_b_model}, awaiting API key)"
        return f"{tier_a_status} | {tier_b_status}"


engine_config = EngineConfig()
