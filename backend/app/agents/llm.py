"""Reasoning-engine selection and the chat-model adapter.

AQX_ENGINE = auto | llm | policy
    auto    use a language model when credentials are configured, else the built-in policy
    llm     require a language model (falls back to the policy if it cannot be built)
    policy  always use the built-in deterministic policy

Default provider is Anthropic through `langchain_anthropic.ChatAnthropic`, which
wraps the official Anthropic SDK. Request parameters follow the current API:
  * model `claude-sonnet-5-5` (override with AQX_LLM_MODEL)
  * thinking is adaptive and always on for this model; depth is set with
    `output_config.effort` (AQX_LLM_EFFORT, default "low" for a latency-sensitive
    tool loop). No sampling parameters and no forced tool choice are sent: this
    model rejects both.
  * server-side refusal fallback is enabled by default
    (`betas=["server-side-fallback-2026-07-01"]`, `fallbacks="default"`);
    set AQX_LLM_FALLBACKS=off to disable it.

A test double can be injected with `set_model_factory` so the loop is testable
without network access.
"""
from __future__ import annotations

import os
import threading
import time
from collections import deque
from typing import Any, Callable

from .. import config

DEFAULT_MODEL = "claude-sonnet-5-5"
_factory_override: Callable[[], Any] | None = None


def set_model_factory(factory: Callable[[], Any] | None) -> None:
    """Install (or clear) a factory returning a chat model. Used by tests."""
    global _factory_override
    _factory_override = factory


def _has_anthropic_credentials() -> bool:
    return bool(os.environ.get("ANTHROPIC_API_KEY") or os.environ.get("ANTHROPIC_AUTH_TOKEN"))


def _has_credentials(provider: str) -> bool:
    if provider == "anthropic":
        return _has_anthropic_credentials()
    if provider == "openai":
        return bool(os.environ.get("OPENAI_API_KEY"))
    return False


def model_name() -> str:
    return config.LLM_MODEL or DEFAULT_MODEL


def want_llm() -> bool:
    if _factory_override is not None:
        return config.ENGINE != "policy"
    if config.ENGINE == "policy":
        return False
    return _has_credentials(config.LLM_PROVIDER)


_llm_runs: deque = deque()
_llm_runs_lock = threading.Lock()


def take_llm_run() -> bool:
    """Count one incident against AQX_LLM_MAX_RUNS_PER_HOUR. False once this hour's runs are used."""
    cap = config.LLM_MAX_RUNS_PER_HOUR
    if cap <= 0:
        return True
    now = time.monotonic()
    with _llm_runs_lock:
        while _llm_runs and now - _llm_runs[0] >= 3600:
            _llm_runs.popleft()
        if len(_llm_runs) >= cap:
            return False
        _llm_runs.append(now)
        return True


def build_model() -> Any:
    """Construct the chat model. Raises if the provider package or credentials are missing."""
    if _factory_override is not None:
        return _factory_override()
    provider = config.LLM_PROVIDER
    if provider == "anthropic":
        from langchain_anthropic import ChatAnthropic

        kwargs: dict = dict(
            model=model_name(),
            max_tokens=16000,
            effort=os.environ.get("AQX_LLM_EFFORT", "low"),
            timeout=float(os.environ.get("AQX_LLM_TIMEOUT_S", "120")),
            max_retries=2,
        )
        if os.environ.get("AQX_LLM_FALLBACKS", "default").strip().lower() != "off":
            kwargs["betas"] = ["server-side-fallback-2026-07-01"]
            kwargs["model_kwargs"] = {"fallbacks": "default"}
        return ChatAnthropic(**kwargs)
    if provider == "openai":
        try:
            from langchain_openai import ChatOpenAI  # optional dependency, not installed by default
        except ImportError as exc:
            raise RuntimeError("AQX_LLM_PROVIDER=openai needs the langchain-openai package") from exc
        if not config.LLM_MODEL:
            raise RuntimeError("set AQX_LLM_MODEL when AQX_LLM_PROVIDER=openai")
        return ChatOpenAI(model=config.LLM_MODEL, timeout=120, max_retries=2)
    raise RuntimeError(f"unknown AQX_LLM_PROVIDER {provider!r}")


def engine_info(mode: str | None = None, note: str | None = None) -> dict:
    """EngineInfo payload describing which reasoning engine chooses the tool calls."""
    llm = want_llm() if mode is None else mode == "llm"
    if llm:
        provider = "test-double" if _factory_override is not None else config.LLM_PROVIDER
        model = "scripted" if _factory_override is not None else model_name()
        return {"mode": "llm", "provider": provider, "model": model,
                "note": note or "A language model chooses each tool call. Tools, limits and safety checks "
                                "are enforced by the backend."}
    if note is None:
        if config.ENGINE == "policy":
            note = "Built-in decision policy (AQX_ENGINE=policy). The same tools run; a deterministic " \
                   "procedure chooses the calls."
        else:
            note = "Built-in decision policy: no LLM credentials are configured. The same tools run; a " \
                   "deterministic procedure chooses the calls."
    return {"mode": "policy", "provider": None, "model": None, "note": note}


def default_pacing_ms() -> int:
    """Delay between workflow events in live runs so the UI can be followed."""
    if config.PACING_MS >= 0:
        return config.PACING_MS
    return 0 if want_llm() else 550
