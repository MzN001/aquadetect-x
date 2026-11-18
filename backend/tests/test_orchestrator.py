"""End-to-end incident lifecycle, ground-truth separation, and event recording."""
import json
import math
import time

import numpy as np
import pytest

from app import config
from app.agents.context import ToolContext
from app.core.orchestrator import HELD_PHASES, Orchestrator, StateError
from app.core.scenarios import SCENARIOS, sample_fault
from app.sim.plant import Fault, Plant
from app.store.db import Store

TRUTH_KEYS = {"truth", "ground_truth", "fault", "position_fraction", "injected_at_min", "emitter", "leak_position"}


@pytest.fixture()
def orch():
    o = Orchestrator(live=False, store=Store(":memory:"), engine_mode="policy")
    yield o
    o.shutdown()


def run_to_plan(o: Orchestrator, scenario: str, seed: int, max_ticks: int = 220):
    o.start(scenario, seed)
    o.advance(6)
    o.inject()
    n = 0
    while o.phase in ("monitoring", "anomaly") and n < max_ticks:
        o.tick()
        n += 1
    return o.incident


def walk(obj, path=""):
    if isinstance(obj, dict):
        for k, v in obj.items():
            yield f"{path}.{k}", k, v
            yield from walk(v, f"{path}.{k}")
    elif isinstance(obj, list):
        for i, v in enumerate(obj):
            yield from walk(v, f"{path}[{i}]")


def test_scenario_samplers_are_seeded_and_match_their_description(net):
    for s in SCENARIOS:
        a, b = sample_fault(net, s["id"], 11), sample_fault(net, s["id"], 11)
        assert (a.kind, a.element_id, a.magnitude_lps, a.fraction) == (b.kind, b.element_id, b.magnitude_lps, b.fraction)
        assert a.element_id not in s["summary"] and a.element_id not in s["watch_for"]
    assert sample_fault(net, "false_alarm", 3).kind == "demand_surge"
    assert sample_fault(net, "unsafe_isolation", 3).element_id.startswith("P-RB-")
    assert net.pipe_by_id[sample_fault(net, "energy_tradeoff", 3).element_id]["level"] not in \
        {"L00", "L01", "L02", "L03", "L04", "L05"}
    assert len({sample_fault(net, "hidden_leak", s).element_id for s in range(40)}) > 15


def test_full_cycle_hidden_leak(orch, net):
    inc = run_to_plan(orch, "hidden_leak", 7)
    assert inc is not None and orch.phase == "awaiting_approval"
    assert inc["truth"] is None and inc["comparison"] is None
    f, plan = inc["investigation"], inc["plan"]
    assert f["status"] in ("localized", "ambiguous") and plan["status"] == "recommended"
    assert inc["approval"] == {"status": "pending", "intervention_id": plan["recommended_id"], "at": None}
    # the twin shows the agent's hypothesis, not the plant
    assert orch.twin["source"] == "best_fit_hypothesis" and orch.twin["suspects"]
    before = orch.plant.last.leak_lps
    assert before > 0.05
    orch.approve()
    assert orch.phase == "verifying" and orch.twin_source == "model_estimate"
    orch.advance(config.VERIFY_TICKS)
    v = orch.incident["verification"]
    assert v["status"] == "verified" and v["detector_cleared"] and orch.phase == "resolved"
    assert orch.plant.last.leak_lps == 0.0                      # the simulated action really changed the hydraulics
    assert orch.twin["source"] == "post_intervention_estimate"
    unacc = next(m for m in v["metrics"] if m["name"] == "Unaccounted flow")
    assert abs(unacc["observed_after"]) < 0.3 * abs(unacc["before"])
    assert unacc["predicted_after"] == pytest.approx(0.0, abs=0.02)
    inc = orch.reveal()
    assert inc["truth"]["kind"] == "leak" and inc["comparison"]["zone_match"]
    assert inc["comparison"]["rank_of_truth"] in (1, 2)
    assert orch.twin["source"] == "ground_truth"
    assert orch.session_summary()["revealed"] is True


def test_false_alarm_closes_without_touching_a_valve(orch, net):
    inc = run_to_plan(orch, "false_alarm", 7)
    assert orch.phase == "closed_no_action"
    assert inc["investigation"]["status"] == "no_leak" and inc["plan"]["status"] == "no_action"
    assert inc["approval"] is None and inc["executed"] is None
    assert orch.plant.valve_state == net.normal_valve_state
    assert orch.plant.pump_speed == net.pump["speed"]["default"]
    with pytest.raises(StateError):
        orch.approve()
    inc = orch.reveal()
    assert inc["truth"]["kind"] == "demand_surge" and inc["comparison"]["classification_correct"]


def test_unsafe_isolation_is_rejected_then_a_safe_plan_is_verified(orch, net):
    inc = run_to_plan(orch, "unsafe_isolation", 7)
    plan = inc["plan"]
    by_id = {o["id"]: o for o in plan["interventions"]}
    assert by_id["ISO-1"]["safety"]["passed"] is False
    assert plan["recommended_id"] != "ISO-1" and by_id[plan["recommended_id"]]["safety"]["passed"]
    with pytest.raises(StateError) as err:
        orch.approve("ISO-1")                                    # the operator cannot force a rejected option
    assert err.value.status == 422
    assert orch.plant.valve_state == net.normal_valve_state
    orch.approve()
    orch.advance(config.VERIFY_TICKS)
    assert orch.incident["verification"]["status"] == "verified"
    rec = orch.plant.last
    assert rec.leak_lps == 0.0 and rec.unserved_lps < 1e-6 and rec.protected_ok


def test_late_approval_of_a_correct_plan_still_verifies(orch, net):
    """Regression: the plan waited a simulated day for the operator, the chart climbed far above its
    limit, and a correct isolation was then reported as not resolved."""
    orch.start("unsafe_isolation", 7)
    orch.advance(12)
    orch.inject()
    while orch.phase in ("monitoring", "anomaly"):
        orch.tick()
    assert orch.phase == "awaiting_approval"
    orch.advance(288)
    limit = orch.baseline.threshold
    assert orch.detector.last.score > 5 * limit and orch.plant.last.leak_lps > 0.2
    inc = orch.approve()
    state = orch.detector.state
    assert state is not None and orch.detector.last is None      # the chart restarts for the new state
    dead = state.out_of_service
    assert dead == ["PT-RB-07"]                                  # the sensor inside the isolated section
    orch.advance(config.VERIFY_TICKS)
    v = inc["verification"]
    assert v["status"] == "verified" and v["detector_cleared"] and orch.phase == "resolved"
    assert orch.plant.last.leak_lps == 0.0
    unacc = next(m for m in v["metrics"] if m["name"] == "Unaccounted flow")
    assert abs(unacc["observed_after"] - unacc["predicted_after"]) < 0.5 * unacc["before"]
    done = [e for e in orch.store.events(orch.session_id) if e["node"] == "verification"][-1]
    assert max(done["data"]["chart_scores"]) < limit and len(done["data"]["chart_scores"]) == config.VERIFY_TICKS
    assert orch.twin["telemetry"]["PT-RB-07"]["z"] == 0.0
    # and the chart keeps describing a healthy building through the afternoon
    alarms = 0
    for _ in range(60):
        orch.tick()
        alarms += orch.detector.last.alarm
    assert alarms == 0


def test_a_plan_approved_at_once_verifies_by_day(orch, net):
    """The same incident approved immediately, at a time of day when the old chart spiked."""
    orch.start("unsafe_isolation", 7)
    orch.advance(12)
    orch.inject()
    while orch.phase in ("monitoring", "anomaly"):
        orch.tick()
    orch.approve()
    orch.advance(config.VERIFY_TICKS)
    assert orch.incident["verification"]["status"] == "verified"


def test_isolating_the_wrong_section_is_not_verified(orch, net):
    """The verdict follows the plant: if the leak is not inside what was isolated, it says so."""
    inc = run_to_plan(orch, "unsafe_isolation", 7)
    plan = inc["plan"]
    opt = next(o for o in plan["interventions"] if o["id"] == plan["recommended_id"])
    valves = dict(orch.valve_state)
    for a in opt["actions"]:
        if a["type"] in ("close_valve", "open_valve"):
            valves[a["target"]] = "closed" if a["type"] == "close_valve" else "open"
    served = net.served_vertices(valves)
    elsewhere = "P-04-D2"
    assert elsewhere in net.leak_pipes and net.pipe_by_id[elsewhere]["from"] in served
    old = orch.plant.fault
    orch.plant.clear_fault()                                     # the diagnosis is wrong: the leak is elsewhere
    orch.plant.inject(Fault("leak", elsewhere, old.magnitude_lps, fraction=0.5), orch.t_min)
    orch.advance(config.EVIDENCE_WINDOW_TICKS)
    orch.approve()
    orch.advance(config.VERIFY_TICKS)
    v = inc["verification"]
    assert orch.plant.last.leak_lps > 0.15
    assert v["status"] == "not_resolved" and orch.phase == "not_resolved"


def test_live_clock_is_held_while_agents_work_and_a_decision_is_pending(monkeypatch):
    """A live run must not burn simulated hours while the agents compute or the operator reads.
    Between the start of the investigation and the operator's decision the clock moves by the
    technician time of the readings and by nothing else, whatever the speed setting."""
    monkeypatch.setattr(config, "TICK_SECONDS", 0.02)
    o = Orchestrator(live=True, store=Store(":memory:"), pacing_ms=5, engine_mode="policy")

    def wait_for(cond, seconds=90.0):
        end = time.time() + seconds
        while time.time() < end:
            if cond():
                return True
            time.sleep(0.01)
        return False

    try:
        o.start("hidden_leak", 7)
        o.set_speed(8)
        assert wait_for(lambda: o.tick_no >= 6)
        o.inject()
        assert wait_for(lambda: o.phase == "awaiting_approval")
        events = o.store.events(o.session_id)
        t_start = next(e["sim_time_min"] for e in events if e["title"].startswith("Leak Investigation Agent started"))
        cost = o.incident["investigation"]["cost_min"]
        charged = math.ceil(cost / config.TICK_MINUTES) * config.TICK_MINUTES
        assert cost > 0 and o.last_t - t_start == charged
        charge = [e for e in events if e["title"].startswith("Readings took")]
        assert len(charge) == 1 and charge[0]["data"]["ticks"] * config.TICK_MINUTES == charged
        held_at, ticks = o.last_t, o.tick_no
        time.sleep(0.6)                                          # 240 tick periods at this speed
        assert o.phase in HELD_PHASES and o.last_t == held_at and o.tick_no == ticks
        o.approve()
        assert wait_for(lambda: o.phase in ("resolved", "not_resolved"))
        assert o.incident["verification"]["status"] == "verified"
        assert wait_for(lambda: o.tick_no > ticks + config.VERIFY_TICKS + 3)     # the clock runs again
    finally:
        o.shutdown()


def test_operator_can_reject_and_nothing_changes(orch, net):
    run_to_plan(orch, "energy_tradeoff", 7)
    inc = orch.reject()
    assert orch.phase == "closed_no_action" and inc["approval"]["status"] == "rejected"
    assert orch.plant.valve_state == net.normal_valve_state and inc["executed"] is None
    assert orch.plant.last.leak_lps > 0.05


def test_ground_truth_never_leaves_before_reveal(orch, net):
    orch.start("hidden_leak", 23)
    orch.advance(6)
    reply = orch.inject()
    true_id = orch.plant.fault.element_id
    assert net.pipe_by_id[true_id]["kind"] != "cross"            # (cross pipes appear in closed_pipes by design)
    assert set(reply) == {"ok", "injected", "sim_time_min", "clock"}   # no location, no size
    with pytest.raises(StateError):
        orch.inject()                                            # only one hidden fault per run
    # before any investigation: the location appears nowhere, and the twin is the no-fault table
    orch.advance(1)
    snap = orch.snapshot()
    assert true_id not in json.dumps(snap)
    k = orch.nominal.tick_of_day(orch.last_t)
    assert snap["twin"]["source"] == "model_estimate"
    assert np.allclose(snap["twin"]["pipe_q"], np.round(orch.nominal.table.pipe_q[k], 4))
    with pytest.raises(StateError):
        orch.reveal()                                            # nothing to reveal until an investigation finished
    while orch.phase in ("monitoring", "anomaly"):
        orch.tick()
    inc, events = orch.incident, orch.store.events(orch.session_id)
    assert inc["truth"] is None and inc["comparison"] is None
    payloads = [orch.snapshot(), events, orch.store.get_session(orch.session_id)]
    for payload in payloads:
        for path, key, value in walk(payload):
            if key in TRUTH_KEYS:
                assert value is None, f"{path} carries ground truth before reveal"
    # tools that describe the network or the readings never mention the faulty element
    for e in events:
        if e["tool"] in ("get_network_topology", "get_sensor_readings", "get_historical_baseline"):
            assert true_id not in json.dumps(e)
    assert true_id not in json.dumps(inc["anomaly"])
    # the agents' context has no route to the plant
    ctx = orch._context()
    assert not any(isinstance(v, Plant) for v in vars(ctx).values())
    assert ctx.sim is not orch.plant.model and ctx.nominal.model is not orch.plant.model
    public = {a for a in dir(ctx.gateway) if not a.startswith("_")}
    assert public == {"observe_tick", "telemetry", "telemetry_history", "pump_power_kw", "pump_power_mean",
                      "freeze_window", "window", "available_points", "read_on_demand", "cost_spent_min"}
    assert not hasattr(ctx.gateway, "plant")
    # after reveal the truth is there
    inc = orch.reveal()
    assert inc["truth"]["element_id"] == true_id


def test_events_are_recorded_once_and_are_the_replay_source(orch):
    seen = []
    orch.bus.publish = lambda kind, payload: seen.append((kind, payload))      # capture the live feed
    run_to_plan(orch, "hidden_leak", 11)
    orch.approve()
    orch.advance(config.VERIFY_TICKS)
    orch.reveal()
    live = [p for k, p in seen if k == "workflow"]
    stored = orch.store.events(orch.session_id)
    assert stored == live                                        # replay reads exactly what was streamed
    assert [e["seq"] for e in stored] == list(range(1, len(stored) + 1))
    assert all(a["t_ms"] <= b["t_ms"] for a, b in zip(stored, stored[1:]))
    nodes = {e["node"] for e in stored}
    assert nodes == {"sensor_monitoring", "anomaly_detection", "investigation_agent", "hypothesis_simulator",
                     "evidence_selection", "response_agent", "intervention_simulator", "optimizer",
                     "safety_validation", "human_approval", "twin_execution", "verification"}
    calls = [e for e in stored if e["type"] == "tool_call"]
    results = [e for e in stored if e["type"] == "tool_result"]
    assert len(calls) == len(results) and all(r["duration_ms"] is not None for r in results)
    for c, r in zip(calls, results):
        assert c["tool"] == r["tool"] and c["seq"] < r["seq"] and c["status"] == "running"
    assert orch.store.list_sessions()[0]["event_count"] == len(stored)
    rec = orch.store.get_session(orch.session_id)
    assert rec["incident"]["verification"] is not None and rec["revealed"] is True


def test_pump_energy_and_readings_come_from_the_model(orch, net):
    orch.start("hidden_leak", 3)
    orch.advance(12)
    tw = orch.twin
    w = net.hyd["water"]
    hydraulic_kw = w["density_kg_m3"] * w["g_m_s2"] * tw["pump"]["flow_lps"] / 1000.0 * tw["pump"]["head_m"] / 1000.0
    assert tw["pump"]["power_kw"] == pytest.approx(
        hydraulic_kw / (tw["pump"]["efficiency"] * net.pump["motor_drive_efficiency"]), rel=1e-3)
    assert 0.1 < tw["pump"]["efficiency"] < 0.7
    assert tw["totals"]["energy_kwh_today"] == pytest.approx(
        sum(orch.history()["pump_power_kw"]) * config.TICK_MINUTES / 60.0, rel=1e-3)
    assert len(tw["pipe_q"]) == len(net.pipes) and len(tw["node_p"]) == len(net.nodes)
    assert set(tw["telemetry"]) == {s["id"] for s in net.telemetry}
    assert not tw["detector"]["alarm"] and tw["detector"]["score"] < tw["detector"]["threshold"]
