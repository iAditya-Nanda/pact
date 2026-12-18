import asyncio
import atexit
import json
import re
import threading
import time
from pathlib import Path
from typing import Dict, Any, Optional, Type, TypeVar
import httpx
from pydantic import BaseModel
from agent.engine.config import EngineConfig, engine_config

T = TypeVar("T", bound=BaseModel)


def clean_json_string(text: str) -> str:
    """Strip markdown codeblocks and extract the outermost JSON object if wrapped in prose."""
    cleaned = text.strip()
    match = re.search(r"```(?:json)?\s*([\s\S]*?)\s*```", cleaned)
    if match:
        cleaned = match.group(1).strip()

    if not cleaned.startswith("{"):
        brace_match = re.search(r"\{[\s\S]*\}", cleaned)
        if brace_match:
            cleaned = brace_match.group(0).strip()
    return cleaned


class LocalLLMClient:
    """
    Tier A local inference client backed by in-process llama.cpp (thread-safe).
    """

    def __init__(self, config: EngineConfig = engine_config):
        self.config = config
        self._llm = None
        self._initialized = False
        self._init_lock = threading.Lock()
        self._infer_lock = threading.Lock()
        atexit.register(self._cleanup)

    def _cleanup(self) -> None:
        """Safely release pure C++ llama.cpp model context on process teardown."""
        if self._llm is not None:
            try:
                del self._llm
                self._llm = None
            except Exception:
                pass

    @property
    def is_available(self) -> bool:
        return self._get_llm() is not None

    def _get_llm(self):
        """Lazy-load the in-process pure C++ llama.cpp runtime."""
        if self._initialized:
            return self._llm

        with self._init_lock:
            if self._initialized:
                return self._llm
            model_path = Path(self.config.model_path)
            if model_path.exists():
                try:
                    from llama_cpp import Llama

                    self._llm = Llama(
                        model_path=str(model_path),
                        n_gpu_layers=self.config.n_gpu_layers,
                        n_ctx=self.config.n_ctx,
                        verbose=False,
                    )
                except Exception:
                    self._llm = None
            self._initialized = True
        return self._llm

    def generate_structured(
        self,
        prompt: str,
        system_prompt: str,
        response_model: Type[T],
        model_name: Optional[str] = None,
        mock_fallback: Optional[Dict[str, Any]] = None,
    ) -> T:
        """Execute llama.cpp token generation with constrained JSON schema parsing."""
        llm = self._get_llm()
        schema = response_model.model_json_schema()

        if llm is not None:
            try:
                messages = [
                    {
                        "role": "system",
                        "content": f"{system_prompt}\nYou MUST output valid JSON conforming to this schema: {json.dumps(schema)}",
                    },
                    {"role": "user", "content": prompt},
                ]
                with self._infer_lock:
                    output = llm.create_chat_completion(
                        messages=messages,
                        temperature=self.config.temperature,
                        response_format={"type": "json_object", "schema": schema},
                    )
                raw_content = output["choices"][0]["message"]["content"]
                parsed_data = json.loads(self._clean_json_string(raw_content))
                return response_model.model_validate(parsed_data)
            except Exception as e:
                if mock_fallback is not None:
                    return response_model.model_validate(mock_fallback)
                raise RuntimeError(f"llama.cpp in-process inference error: {e}") from e

        if mock_fallback is not None:
            return response_model.model_validate(mock_fallback)

        raise RuntimeError(
            f"Pure C++ llama.cpp model not available at '{self.config.model_path}' and no fallback provided."
        )

    async def generate_structured_async(
        self,
        prompt: str,
        system_prompt: str,
        response_model: Type[T],
        model_name: Optional[str] = None,
        mock_fallback: Optional[Dict[str, Any]] = None,
    ) -> T:
        """Run llama.cpp generation in a worker thread so the FastAPI event loop stays responsive."""
        return await asyncio.to_thread(
            self.generate_structured,
            prompt,
            system_prompt,
            response_model,
            model_name,
            mock_fallback,
        )

    def generate_text(
        self,
        prompt: str,
        system_prompt: str = "",
        max_tokens: int = 250,
        temperature: float = 0.2,
    ) -> str:
        """Generate natural language text from in-process llama.cpp."""
        llm = self._get_llm()
        if llm is not None:
            try:
                messages = []
                if system_prompt:
                    messages.append({"role": "system", "content": system_prompt})
                messages.append({"role": "user", "content": prompt})
                with self._infer_lock:
                    output = llm.create_chat_completion(
                        messages=messages,
                        temperature=temperature,
                        max_tokens=max_tokens,
                    )
                return output["choices"][0]["message"]["content"].strip()
            except Exception as e:
                print(f"Warning: Local LLM text generation failed: {e}")
        return ""

    def _clean_json_string(self, text: str) -> str:
        return clean_json_string(text)


class OpenAICompatibleClient:
    """
    Tier B hosted 70B+ API client supporting Groq, OpenRouter, Together, OpenAI,
    Gemini OpenAI-compatible endpoints, and self-hosted vLLM.
    """

    RETRYABLE_STATUS_CODES = {429, 500, 502, 503, 504}

    def __init__(self, config: EngineConfig = engine_config):
        self.config = config

    @property
    def is_available(self) -> bool:
        return self.config.is_tier_b_configured

    def _build_headers(self) -> Dict[str, str]:
        if not self.config.tier_b_api_key:
            raise RuntimeError("Tier B API key is not configured.")
        headers = {
            "Authorization": f"Bearer {self.config.tier_b_api_key}",
            "Content-Type": "application/json",
        }
        if "openrouter.ai" in (self.config.tier_b_base_url or ""):
            headers["HTTP-Referer"] = "http://localhost:3000"
            headers["X-Title"] = "PACT Executive Agent"
        return headers

    def _endpoint_url(self) -> str:
        base = self.config.tier_b_base_url.rstrip("/")
        return f"{base}/chat/completions"

    def _post_with_retry(self, payload: Dict[str, Any]) -> Dict[str, Any]:
        headers = self._build_headers()
        url = self._endpoint_url()
        last_err: Optional[Exception] = None

        for attempt in range(self.config.tier_b_max_retries + 1):
            try:
                with httpx.Client(timeout=self.config.tier_b_timeout_s) as client:
                    resp = client.post(url, headers=headers, json=payload)

                if resp.status_code in self.RETRYABLE_STATUS_CODES and attempt < self.config.tier_b_max_retries:
                    time.sleep(0.5 * (2**attempt))
                    continue

                resp.raise_for_status()
                return resp.json()
            except (httpx.TimeoutException, httpx.TransportError, httpx.HTTPStatusError) as exc:
                last_err = exc
                status = getattr(getattr(exc, "response", None), "status_code", None)
                if status and status not in self.RETRYABLE_STATUS_CODES:
                    break
                if attempt < self.config.tier_b_max_retries:
                    time.sleep(0.5 * (2**attempt))
                    continue
                break

        raise RuntimeError(f"Tier B API call failed after retries: {last_err}") from last_err

    def generate_structured(
        self,
        prompt: str,
        system_prompt: str,
        response_model: Type[T],
        model_name: Optional[str] = None,
    ) -> T:
        schema = response_model.model_json_schema()
        target_model = model_name or self.config.tier_b_model
        base_payload = {
            "model": target_model,
            "temperature": self.config.temperature,
            "messages": [
                {
                    "role": "system",
                    "content": (
                        f"{system_prompt}\n"
                        f"Return ONLY valid JSON matching this JSON Schema:\n{json.dumps(schema)}"
                    ),
                },
                {"role": "user", "content": prompt},
            ],
        }
        payload = {**base_payload, "response_format": {"type": "json_object"}}
        last_err: Optional[Exception] = None
        for attempt in range(self.config.tier_b_max_retries + 1):
            try:
                data = self._post_with_retry(payload)
            except Exception as exc:
                # Some OpenRouter free models return 400 if response_format is specified; retry plain JSON prompt
                if "400" in str(exc):
                    data = self._post_with_retry(base_payload)
                else:
                    raise

            raw_content = (data["choices"][0]["message"].get("content") or "").strip()
            if raw_content:
                cleaned = clean_json_string(raw_content)
                return response_model.model_validate(json.loads(cleaned))
            last_err = RuntimeError("Tier B API returned empty message content.")
            if attempt < self.config.tier_b_max_retries:
                time.sleep(0.5)
        raise last_err or RuntimeError("Tier B API returned empty message content.")

    def generate_text(
        self,
        prompt: str,
        system_prompt: str = "",
        max_tokens: int = 400,
        temperature: float = 0.2,
        model_name: Optional[str] = None,
    ) -> str:
        messages = []
        if system_prompt:
            messages.append({"role": "system", "content": system_prompt})
        messages.append({"role": "user", "content": prompt})

        payload = {
            "model": model_name or self.config.tier_b_model,
            "temperature": temperature,
            "max_tokens": max(max_tokens, 400),
            "messages": messages,
        }
        data = self._post_with_retry(payload)
        return (data["choices"][0]["message"].get("content") or "").strip()


local_llm_client = LocalLLMClient()
api_llm_client = OpenAICompatibleClient()
