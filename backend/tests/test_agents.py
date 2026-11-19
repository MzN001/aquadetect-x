"""The two agents: their tools, bounds, the safety gate, and both decision engines."""
import json

import numpy as np
import pytest
from langchain_core.language_models.chat_models import BaseChatModel
from langchain_core.messages import AIMessage, ToolMessage
from langchain_core.outputs import ChatGeneration, ChatResult

from app import config
from app.agents import llm as llm_mod
from app.agents.context import ToolContext
from app.agents.investigation import (InvestigationSession, RequestArgs, SimulateArgs, SubmitArgs,
                                      investigation_tools, run_investigation)
from app.agents.response import ResponseSession, SubmitPlanArgs, ValidateArgs, ValveArgs, response_tools, run_response
from app.agents.descriptors import agent_descriptors
from app.detect.anomaly import build_anomaly_event
from app.detect.mewma import CONFIRM_TICKS
from app.optimize.planner import LeakHypothesis, Planner
from app.safety.validator import validate
from app.sim.plant import Fault, Plant


def make_ctx(net, nominal, baseline, sim, scene, events):
    def emit(**kw):
        events.append(kw)
        return kw

    return ToolContext(net=net, nominal=nominal, sim=sim, gateway=scene.gateway, baseline=baseline, emit=emit,
                       now_min=lambda: scene.t + config.TICK_MINUTES,
                       known_state=lambda: (dict(scene.plant.valve_state), scene.plant.pump_speed))


def anomaly_of(net, nominal, baseline, scene):
    hist = scene.gateway.telemetry_history(CONFIRM_TICKS)
    tel = np.array(net.telemetry_idx)
    return build_anomaly_event(net, baseline, scene.detector.last, hist,
                               [nominal.expected_channels(h[1])[tel] for h in hist], scene.t)


# ───────────────────────────────────────────────────── investigation ──

def test_investigation_tools_enforce_their_boundaries(net, nominal, baseline, sim, scene_factory):
    sc = scene_factory(Fault("leak", "P-07-D3", 0.2, fraction=0.4), seed=5, hour=12.0)
    s = InvestigationSession(make_ctx(net, nominal, baseline, sim, sc, []), anomaly_of(net, nominal, baseline, sc))
    # nothing simulated yet: ranking, gain and submission are refused
    assert "error" in s.rank_leak_candidates(type("A", (), {"top_n": 5})())
    assert "error" in s.submit_findings(SubmitArgs(conclusion="done"))
    # a measurement point that does not exist cannot be read, and telemetry is not an on-demand point
    assert "error" in s.request_available_measurement(RequestArgs(sensor_id="FQ-99-Z"))
    assert "error" in s.request_available_measurement(RequestArgs(sensor_id="FT-MAIN"))
    assert s.cost == 0.0
    out = s.simulate_leak_candidate(SimulateArgs(riser="B"))
    assert out["added_hypotheses"] > 30 and out["untested_pipes"] > 0
    # premature stop is refused while an informative reading is affordable
    refused = s.submit_findings(SubmitArgs(conclusion="It is definitely pipe X."))
    assert "error" in refused and not s.finished
    r = s.request_available_measurement(RequestArgs(sensor_id="FQ-07-B", reason="test"))
    assert r["cost_min"] == 4.0 and s.cost == 4.0
    assert r["entropy_bits"]["after"] < r["entropy_bits"]["before"]
    assert "error" in s.request_available_measurement(RequestArgs(sensor_id="FQ-07-B"))     # already read
    s.cost = s.budget - 1.0
    over = s.request_available_measurement(RequestArgs(sensor_id="BQ-07-3"))
    assert "over budget" in over["error"]


def test_policy_investigation_localises_a_leak_with_few_readings(net, nominal, baseline, sim, scene_factory):
    sc = scene_factory(Fault("leak", "P-07-D3", 0.2, fraction=0.4), seed=5, hour=12.0)
    events = []
    result, session, used = run_investigation(make_ctx(net, nominal, baseline, sim, sc, events),
                                              anomaly_of(net, nominal, baseline, sc), "policy")
    assert used["mode"] == "policy"
    assert result["status"] == "localized" and result["classification"] == "leak"
    assert result["ranking"][0]["element_id"] == "P-07-D3"
    assert result["recommendation"] == "plan_response"
    assert 1 <= len(result["measurements"]) <= 8 and result["cost_min"] <= result["budget_min"]
    assert result["steps"] <= config.INVESTIGATION_MAX_STEPS
    assert result["entropy_bits"]["final"] < result["entropy_bits"]["initial"]
    assert all(m["eig_bits"] >= config.MIN_USEFUL_EIG_BITS for m in result["measurements"])
    # every tool call has a result with a measured duration, in order
    calls = [e for e in events if e["type"] == "tool_call"]
    results = [e for e in events if e["type"] == "tool_result"]
    assert len(calls) == len(results) > 8
    assert all(e["duration_ms"] is not None and e["duration_ms"] >= 0 for e in results)
    assert {e["tool"] for e in calls} >= {"get_sensor_readings", "simulate_leak_candidate", "rank_leak_candidates",
                                          "estimate_information_gain", "request_available_measurement",
                                          "submit_findings"}
    # the trace is real: the readings in the result are exactly the ones the tool calls returned
    read = [e["data"]["sensor_id"] for e in results
            if e["tool"] == "request_available_measurement" and not e["data"].get("skipped")]
    assert read == [m["sensor_id"] for m in result["measurements"]]
    asked = [e["data"]["args"]["sensor_id"] for e in calls if e["tool"] == "request_available_measurement"]
    assert set(read) <= set(asked)


def test_policy_investigation_recognises_a_demand_surge(net, nominal, baseline, sim, scene_factory):
    sc = scene_factory(Fault("demand_surge", "D-05-2", 0.18), seed=9, hour=13.5)
    result, _s, _u = run_investigation(make_ctx(net, nominal, baseline, sim, sc, []),
                                       anomaly_of(net, nominal, baseline, sc), "policy")
    assert result["status"] == "no_leak" and result["classification"] == "demand_surge"
    assert result["recommendation"] == "no_action"
    assert result["ranking"][0]["element_id"] == "D-05-2"


def test_evidence_changes_the_investigation(net, nominal, baseline, sim, scene_factory):
    """Telemetry alone leaves the answer open; the readings the agent asks for close it."""
    sc = scene_factory(Fault("leak", "P-06-D1", 0.12, fraction=0.6), seed=7, hour=10.0)
    result, _s, _u = run_investigation(make_ctx(net, nominal, baseline, sim, sc, []),
                                       anomaly_of(net, nominal, baseline, sc), "policy")
    first, last = result["posterior_history"][0], result["posterior_history"][-1]
    assert first["after"] == "telemetry only"
    assert first["top"][0]["probability"] < 0.5
    assert last["top"][0]["probability"] > 0.85
    assert last["entropy_bits"] < 0.5 * first["entropy_bits"]


# ───────────────────────────────────────────────────────── LLM engine ──

class ScriptedModel(BaseChatModel):
    """A chat-model double that reads the tool results and answers with tool calls, the way a
    language model would. It exercises the real message loop without any network access."""

    fail_at: int = -1
    turns: int = 0

    @property
    def _llm_type(self) -> str:
        return "scripted"

    def bind_tools(self, tools, **kwargs):
        object.__setattr__(self, "bound_tools", [t["function"]["name"] for t in tools])
        return self

    def _call(self, name, **args):
        return AIMessage(content="", tool_calls=[{"name": name, "args": args, "id": f"t{self.turns}", "type": "tool_call"}])

    def _generate(self, messages, stop=None, run_manager=None, **kwargs):
        object.__setattr__(self, "turns", self.turns + 1)
        if self.turns == self.fail_at:
            raise RuntimeError("simulated provider outage")
        tools_seen = [m for m in messages if isinstance(m, ToolMessage)]
        last = json.loads(tools_seen[-1].content) if tools_seen else {}
        last_name = tools_seen[-1].name if tools_seen else None
        if last_name is None:
            msg = self._call("get_sensor_readings", reason="look at the evidence")
        elif last_name == "get_sensor_readings":
            msg = self._call("simulate_leak_candidate", all=True, reason="test the whole building")
        elif last_name in ("simulate_leak_candidate", "request_available_measurement"):
            msg = self._call("estimate_information_gain", top_n=5, reason="what separates the candidates")
        elif last_name == "estimate_information_gain":
            ok = [c for c in last.get("candidates", []) if c["affordable"] and c["eig_bits"] >= 0.25]
            if ok:
                msg = self._call("request_available_measurement", sensor_id=ok[0]["sensor_id"], reason="best value")
            else:
                msg = self._call("submit_findings", conclusion="The evidence points to one pipe.", reason="done")
        elif last_name == "submit_findings" and "error" in last:
            nxt = last.get("next") or ""
            if nxt.startswith("request_available_measurement"):
                msg = self._call("request_available_measurement", sensor_id=nxt.split()[-1], reason="as asked")
            else:
                msg = self._call("simulate_leak_candidate", all=True, reason="as asked")
        else:
            msg = self._call("submit_findings", conclusion="The evidence points to one pipe.", reason="done")
        return ChatResult(generations=[ChatGeneration(message=msg)])


@pytest.fixture()
def scripted():
    holder = {}

    def install(**kw):
        holder["model"] = ScriptedModel(**kw)
        llm_mod.set_model_factory(lambda: holder["model"])
        return holder["model"]

    yield install
    llm_mod.set_model_factory(None)


def test_llm_engine_drives_the_same_loop_through_tool_calls(net, nominal, baseline, sim, scene_factory, scripted):
    model = scripted()
    assert llm_mod.want_llm() and llm_mod.engine_info()["mode"] == "llm"
    sc = scene_factory(Fault("leak", "P-07-D3", 0.2, fraction=0.4), seed=5, hour=12.0)
    events = []
    result, session, used = run_investigation(make_ctx(net, nominal, baseline, sim, sc, events),
                                              anomaly_of(net, nominal, baseline, sc))
    assert used == {"mode": "llm", "fallback": None}
    assert model.turns >= 5 and "request_available_measurement" in model.bound_tools
    # the model's own choice (test everything at once) is what ran, not the policy's riser-first choice
    first_sim = next(e for e in events if e["type"] == "tool_call" and e["tool"] == "simulate_leak_candidate")
    assert first_sim["data"]["args"] == {"all": True}
    assert result["status"] == "localized" and result["ranking"][0]["element_id"] == "P-07-D3"
    # numbers in the result come from the engine, and the model's unsupported wording is not trusted blindly
    assert result["ranking"][0]["probability"] == pytest.approx(session.engine.top()["probability"])
    assert result["steps"] <= config.INVESTIGATION_MAX_STEPS


def test_llm_failure_falls_back_to_the_policy_and_finishes(net, nominal, baseline, sim, scene_factory, scripted):
    scripted(fail_at=3)
    sc = scene_factory(Fault("leak", "P-07-D3", 0.2, fraction=0.4), seed=5, hour=12.0)
    events = []
    result, _s, used = run_investigation(make_ctx(net, nominal, baseline, sim, sc, events),
                                         anomaly_of(net, nominal, baseline, sc))
    assert used["mode"] == "policy" and "simulated provider outage" in used["fallback"]
    assert any(e["type"] == "error" and "policy took over" in e["title"] for e in events)
    assert result["status"] == "localized" and result["ranking"][0]["element_id"] == "P-07-D3"


def test_anthropic_request_follows_the_current_api(monkeypatch):
    """Offline check of the request the adapter would send: model id, adaptive thinking with an
    effort level, refusal fallback, and none of the parameters this model rejects."""
    monkeypatch.setenv("ANTHROPIC_API_KEY", "sk-ant-not-a-real-key")
    monkeypatch.setattr(config, "LLM_PROVIDER", "anthropic")
    monkeypatch.setattr(config, "LLM_MODEL", "")
    from langchain_core.messages import HumanMessage
    model = llm_mod.build_model()
    bound = model.bind_tools([{"type": "function", "function": {
        "name": "noop", "description": "d", "parameters": {"type": "object", "properties": {}}}}])
    payload = model._get_request_payload([HumanMessage("hi")], **bound.kwargs)
    assert payload["model"] == "claude-sonnet-5-5" and payload["max_tokens"] == 16000
    assert payload["output_config"] == {"effort": "low"}
    assert payload["thinking"]["type"] == "adaptive"
    assert payload["fallbacks"] == "default" and "server-side-fallback-2026-07-01" in payload["betas"]
    for banned in ("temperature", "top_p", "top_k"):
        assert payload.get(banned) is None
    assert "tool_choice" not in payload or payload["tool_choice"] in (None, {"type": "auto"})


# ─────────────────────────────────────────────────── response + safety ──

def riser_finding(net):
    def hyp(pid, p):
        el = net.pipe_by_id[pid]
        return {"id": f"leak:{pid}", "kind": "leak", "element_id": pid, "label": f"Leak on {el['label']}",
                "zone": el["zone"], "level": el["level"], "probability": p, "best_magnitude_lps": 0.2,
                "fit": {"chi2": 5.0, "dof": 10, "rms_z": 0.7}}
    return {"status": "ambiguous", "classification": "leak", "classification_probability": 1.0,
            "conclusion": "riser section", "recommendation": "plan_response", "stop_reason": "irreducible",
            "ranking": [hyp("P-RB-07", 0.6), hyp("P-RB-08", 0.4)], "zone_ranking": [{"zone": "RB-S2", "probability": 1.0}]}


def static_ctx(net, nominal, baseline, sim, events):
    def emit(**kw):
        events.append(kw)
        return kw
    return ToolContext(net=net, nominal=nominal, sim=sim, gateway=None, baseline=baseline, emit=emit,
                       now_min=lambda: 10 * 60.0,
                       known_state=lambda: (dict(net.normal_valve_state), net.pump["speed"]["default"]))


def test_unsafe_isolation_is_rejected_and_the_agent_revises(net, nominal, baseline, sim):
    events = []
    plan, session, used = run_response(static_ctx(net, nominal, baseline, sim, events), riser_finding(net),
                                       engine_mode="policy")
    by_id = {o["id"]: o for o in plan["interventions"]}
    # the obvious closure cuts off a protected group and fails validation
    assert by_id["ISO-1"]["safety"]["passed"] is False
    assert any("Safety showers" in v for v in by_id["ISO-1"]["safety"]["violations"])
    assert {"id": "ISO-1"}.items() <= plan["rejected"][0].items()
    rejected = [e for e in events if e["type"] == "tool_result" and e["status"] == "rejected"]
    assert rejected and "ISO-1" in rejected[0]["title"]
    # the recommendation is a validated alternative that keeps everyone in service
    rec = by_id[plan["recommended_id"]]
    assert plan["status"] == "recommended" and rec["safety"]["passed"]
    assert rec["kind"] in ("isolate_backfeed", "combined")
    assert rec["outcome"]["affected_nodes"] == [] and rec["outcome"]["leak_isolated_probability"] == pytest.approx(1.0)
    assert rec["outcome"]["water_loss_m3"]["expected"] < 0.05 * plan["baseline"]["water_loss_m3"]["expected"]
    assert rec["outcome"]["min_pressure_m"] >= net.constraints["min_service_pressure_m"]
    assert plan["steps"] <= config.RESPONSE_MAX_STEPS
    # real alternatives were simulated, and they differ
    simulated = [o for o in plan["interventions"] if o["outcome"]]
    assert len(simulated) >= 5
    assert len({round(o["outcome"]["pump_energy_kwh"]["expected"], 3) for o in simulated}) >= 4


def test_a_rejected_option_can_never_be_submitted(net, nominal, baseline, sim):
    s = ResponseSession(static_ctx(net, nominal, baseline, sim, []), riser_finding(net))
    s.get_available_interventions(type("A", (), {})())
    assert s.validate_safety(ValidateArgs(intervention_id="ISO-1"))["rejected"] is True
    refused = s.submit_plan(SubmitPlanArgs(recommended_id="ISO-1", rationale="It is fine."))
    assert refused["rejected"] and not s.finished
    # an option the agent composes itself goes through the same gate
    out = s.simulate_valve_action(ValveArgs(close=["V-RB-2", "V-RB-3"]))
    custom = out["id"]
    assert s.submit_plan(SubmitPlanArgs(recommended_id=custom))["rejected"]
    assert "error" in s.simulate_valve_action(ValveArgs(close=["V-DOES-NOT-EXIST"]))
    assert s.submit_plan(SubmitPlanArgs(recommended_id="ISO-1-BF"))["accepted"] and s.finished


def test_validator_hard_constraints(net, nominal, sim):
    hyp = LeakHypothesis("P-09-D3", 0.03, 0.9, 0.2)
    planner = Planner(net, nominal, sim, [hyp], 10 * 60.0, dict(net.normal_valve_state), net.pump["speed"]["default"])

    def check(actions):
        opt = planner._option(f"T{len(planner.options)}", "isolate", "t", "", actions)
        return validate(net, planner, opt)

    def failed(res):
        return {c["id"] for c in res["checks"] if not c["passed"]}

    assert "valves_exist" in failed(check([{"type": "close_valve", "target": "V-NOPE"}]))
    assert "valves_exist" in failed(check([{"type": "close_valve", "target": "PRV-03-A"}]))       # not an isolation valve
    assert "actions_consistent" in failed(check([{"type": "close_valve", "target": "V-07-CB"},
                                                 {"type": "open_valve", "target": "V-07-CB"}]))
    assert "actions_consistent" in failed(check([{"type": "open_valve", "target": "V-07-CB"}]))   # already open
    assert "pump_speed" in failed(check([{"type": "set_pump_speed", "value": 0.5}]))
    # slow enough to starve the top levels, though inside the drive's range
    assert "service_pressure" in failed(check([{"type": "set_pump_speed", "value": net.constraints["pump_speed_min"]}]))
    # closing the branch of the L09 safety showers isolates a protected group
    res = check([{"type": "close_valve", "target": "V-09-D3"}])
    assert failed(res) == {"protected_groups"} and not res["passed"]
    # a harmless, effective action passes every check
    ok = check([{"type": "close_valve", "target": "V-07-D2"}])
    assert ok["passed"] and len(ok["checks"]) == 7


def test_demand_surge_finding_leads_to_no_action(net, nominal, baseline, sim):
    finding = {"status": "no_leak", "classification": "demand_surge", "classification_probability": 1.0,
               "conclusion": "metered", "recommendation": "no_action", "stop_reason": "confident",
               "ranking": [{"id": "surge:D-05-2", "kind": "demand_surge", "element_id": "D-05-2",
                            "label": "Demand surge at L05 Washrooms, far end", "zone": "L05-B", "level": "L05",
                            "probability": 1.0, "best_magnitude_lps": 0.18, "fit": {"chi2": 4, "dof": 10, "rms_z": 0.6}}],
               "zone_ranking": [{"zone": "L05-B", "probability": 1.0}]}
    plan, _s, _u = run_response(static_ctx(net, nominal, baseline, sim, []), finding, engine_mode="policy")
    assert plan["status"] == "no_action" and plan["recommended_id"] == "MONITOR"
    assert all(a["type"] not in ("close_valve", "open_valve", "set_pump_speed")
               for o in plan["interventions"] for a in o["actions"])


def test_exactly_two_agents_with_bounded_loops(net):
    agents = agent_descriptors(net)
    assert [a["id"] for a in agents] == ["investigation_agent", "response_agent"]
    names = [{t["name"] for t in a["tools"]} for a in agents]
    assert {"get_network_topology", "get_sensor_readings", "get_historical_baseline", "simulate_leak_candidate",
            "compare_hypotheses", "rank_leak_candidates", "estimate_information_gain",
            "request_available_measurement"} <= names[0]
    assert {"get_available_interventions", "simulate_valve_action", "simulate_pump_adjustment", "evaluate_water_loss",
            "evaluate_pumping_energy", "check_pressure_constraints", "compare_interventions",
            "validate_safety"} <= names[1]
    assert not names[0] & names[1]
    assert all(a["limits"]["max_steps"] <= 24 and a["stopping_conditions"] for a in agents)
