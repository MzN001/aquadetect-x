"""Shared agent loop for both agents, built on LangGraph.

    decide -> run tools -> guard -> decide -> ... -> END

`decide` is pluggable:
  * LlmDecider     a chat model with the tools bound chooses the next call(s)
  * PolicyDecider  a deterministic decision procedure chooses them

Both emit the same structure (an AIMessage carrying tool calls), so the tool
node, the guard, the bounds, the event log and the stopping rules are the same
code path whichever engine is active. Every tool call is executed for real and
logged with its measured duration.
"""
from __future__ import annotations

import json
import time
import uuid
from dataclasses import dataclass
from typing import Annotated, Any, Callable, TypedDict

from langchain_core.messages import AIMessage, HumanMessage, SystemMessage, ToolMessage
from langgraph.graph import END, START, StateGraph
from langgraph.graph.message import add_messages
from pydantic import BaseModel, ValidationError


class LoopState(TypedDict):
    messages: Annotated[list, add_messages]
    steps: int
    idle: int          # consecutive decisions that called no tool


@dataclass
class ToolSpec:
    name: str
    description: str
    node: str                                   # workflow node this tool lights up
    args_model: type[BaseModel]
    fn: Callable[[Any, BaseModel], dict]        # (session, args) -> JSON-serialisable result
    call_title: Callable[[BaseModel], str]
    result_title: Callable[[BaseModel, dict], str]


class ToolCallPlan(TypedDict):
    name: str
    args: dict


def tool_call_message(calls: list, note: str = "") -> AIMessage:
    """An AIMessage carrying tool calls, as a chat model would produce."""
    return AIMessage(content=note, tool_calls=[
        {"name": c["name"], "args": c["args"], "id": f"call_{uuid.uuid4().hex[:12]}", "type": "tool_call"}
        for c in calls])


class PolicyDecider:
    """Deterministic decision procedure. `policy(session)` returns the next tool calls."""

    mode = "policy"

    def __init__(self, policy: Callable[[Any], list], session: Any):
        self.policy = policy
        self.session = session

    def decide(self, state: LoopState) -> AIMessage:
        return tool_call_message(self.policy(self.session))


class LlmDecider:
    """A chat model chooses the tool calls. Falls back to the policy on any model error."""

    mode = "llm"

    def __init__(self, model: Any, system_prompt: str, fallback: PolicyDecider,
                 on_fallback: Callable[[str], None]):
        self.model = model
        self.system = SystemMessage(system_prompt)
        self.fallback = fallback
        self.on_fallback = on_fallback
        self.failed = False

    def decide(self, state: LoopState) -> AIMessage:
        if self.failed:
            return self.fallback.decide(state)
        try:
            msg = self.model.invoke([self.system] + list(state["messages"]))
            stop = (getattr(msg, "response_metadata", None) or {}).get("stop_reason")
            if stop in ("refusal", "max_tokens"):
                raise RuntimeError(f"model stopped with stop_reason={stop}")
            if not isinstance(msg, AIMessage):
                raise RuntimeError("model returned a non-assistant message")
            return msg
        except Exception as exc:  # noqa: BLE001 - any model failure hands control to the policy
            self.failed = True
            self.on_fallback(f"{type(exc).__name__}: {exc}"[:300])
            return self.fallback.decide(state)


class AgentLoop:
    def __init__(self, *, agent_id: str, agent_node: str, tools: list, session: Any, decider: Any,
                 emit: Callable[..., dict], max_steps: int, finish_tool: str):
        self.agent_id = agent_id
        self.agent_node = agent_node
        self.tools = {t.name: t for t in tools}
        self.session = session
        self.decider = decider
        self.emit = emit
        self.max_steps = max_steps
        self.finish_tool = finish_tool
        self.graph = self._build()

    # ---------------------------------------------------------------- nodes
    def _decide(self, state: LoopState) -> dict:
        return {"messages": [self.decider.decide(state)]}

    def _run_tools(self, state: LoopState) -> dict:
        last = state["messages"][-1]
        calls = getattr(last, "tool_calls", None) or []
        if not calls:
            nudge = HumanMessage(
                f"No tool was called. Call a tool, or call {self.finish_tool} to finish with what you have.")
            return {"messages": [nudge], "idle": state.get("idle", 0) + 1}
        out = []
        for call in calls:
            out.append(self._run_one(call))
            if self.session.finished:
                # anything after the finishing call is moot, but every tool_use needs a result
                for rest in calls[len(out):]:
                    out.append(ToolMessage(json.dumps({"skipped": "the agent already finished"}),
                                           tool_call_id=rest["id"], name=rest["name"]))
                break
        return {"messages": out, "idle": 0}

    def _run_one(self, call: dict) -> ToolMessage:
        name, raw_args, call_id = call["name"], call.get("args") or {}, call["id"]
        spec = self.tools.get(name)
        if spec is None:
            self.emit(node=self.agent_node, actor=self.agent_id, type="error", tool=name, status="failed",
                      title=f"Unknown tool requested: {name}", detail="The tool does not exist.")
            return ToolMessage(json.dumps({"error": f"unknown tool {name}",
                                           "available": sorted(self.tools)}), tool_call_id=call_id, name=name)
        try:
            args = spec.args_model.model_validate(raw_args)
        except ValidationError as exc:
            msg = "; ".join(f"{'.'.join(str(p) for p in e['loc'])}: {e['msg']}" for e in exc.errors())[:400]
            self.emit(node=spec.node, actor=self.agent_id, type="error", tool=name, status="failed",
                      title=f"{name} rejected: invalid arguments", detail=msg)
            return ToolMessage(json.dumps({"error": "invalid arguments", "detail": msg}),
                               tool_call_id=call_id, name=name)
        reason = (getattr(args, "reason", "") or "").strip() or None
        self.emit(node=spec.node, actor=self.agent_id, type="tool_call", tool=name, status="running",
                  title=spec.call_title(args), detail=reason, edge=[self.agent_node, spec.node],
                  data={"args": args.model_dump(exclude={"reason"}, exclude_defaults=True)})
        t0 = time.perf_counter()
        try:
            result = spec.fn(self.session, args)
            status = "rejected" if result.get("rejected") else "failed" if result.get("error") else "ok"
        except Exception as exc:  # noqa: BLE001 - a failing tool must not kill the loop
            result = {"error": f"{type(exc).__name__}: {exc}"[:300]}
            status = "failed"
        duration = (time.perf_counter() - t0) * 1000.0
        title = spec.result_title(args, result) if status != "failed" else \
            f"{name} failed: {result.get('error', 'error')}"
        self.emit(node=spec.node, actor=self.agent_id, type="tool_result", tool=name, status=status,
                  title=title, detail=result.get("summary"), duration_ms=round(duration, 2),
                  edge=[spec.node, self.agent_node], data=result.get("event_data"))
        payload = {k: v for k, v in result.items() if k != "event_data"}
        return ToolMessage(json.dumps(payload, separators=(",", ":"), default=str), tool_call_id=call_id, name=name)

    def _guard(self, state: LoopState) -> dict:
        return {"steps": state.get("steps", 0) + 1}

    def _route(self, state: LoopState) -> str:
        if self.session.finished:
            return "end"
        if state.get("steps", 0) >= self.max_steps:
            return "force"
        if state.get("idle", 0) >= 2:
            return "force"
        return "decide"

    def _force(self, state: LoopState) -> dict:
        reason = "step_limit" if state.get("steps", 0) >= self.max_steps else "error"
        self.session.force_finish(reason)
        self.emit(node=self.agent_node, actor=self.agent_id, type="decision", status="ok",
                  title=f"Loop closed by the guard ({reason.replace('_', ' ')})",
                  detail="Results are assembled from the evidence gathered so far.")
        return {}

    def _build(self):
        g = StateGraph(LoopState)
        g.add_node("decide", self._decide)
        g.add_node("tools", self._run_tools)
        g.add_node("guard", self._guard)
        g.add_node("force", self._force)
        g.add_edge(START, "decide")
        g.add_edge("decide", "tools")
        g.add_edge("tools", "guard")
        g.add_conditional_edges("guard", self._route, {"decide": "decide", "force": "force", "end": END})
        g.add_edge("force", END)
        return g.compile()

    # ------------------------------------------------------------------ run
    def run(self, kickoff: str) -> dict:
        final = self.graph.invoke({"messages": [HumanMessage(kickoff)], "steps": 0, "idle": 0},
                                  config={"recursion_limit": 6 * self.max_steps + 20})
        self.session.steps = int(final.get("steps", 0))
        return final


def lc_tools(specs: list) -> list:
    """Tool definitions for a chat model, built from the same specs the loop executes.

    The OpenAI function format is used because every LangChain chat model accepts
    it; ChatAnthropic converts it to Anthropic's `input_schema` form."""
    out = []
    for s in specs:
        schema = s.args_model.model_json_schema()
        schema.pop("title", None)
        out.append({"type": "function",
                    "function": {"name": s.name, "description": s.description, "parameters": schema}})
    return out
