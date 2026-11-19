"""The statistical detector and the inference engine behind the investigation agent."""
import numpy as np
import pytest

from app import config
from app.detect.anomaly import build_anomaly_event
from app.detect.mewma import (CONFIRM_TICKS, FixedThresholdDetector, MewmaDetector, StateModel, chart_series,
                              simulate_normal_history, sustained_level)
from app.inference.engine import MAGNITUDE_GRID, InferenceEngine
from app.sim.demand import DemandSampler
from app.sim.gateway import ObservationGateway
from app.sim.plant import Fault, Plant


# ───────────────────────────────────────────────────────────── detector ──

def test_no_alarm_over_a_normal_week(net, nominal, baseline):
    ts, obs, exp = simulate_normal_history(net, nominal, days=7, seed=4242)
    t2 = chart_series(baseline, ts, obs, exp)     # the detector's score: each tower's chart, the highest
    # an alarm needs CONFIRM_TICKS consecutive ticks above the threshold
    assert sustained_level(t2, CONFIRM_TICKS) < baseline.threshold
    fixed = FixedThresholdDetector(net, baseline)
    assert not any(fixed.update(float(t), o) for t, o in zip(ts, obs))


def test_chart_stays_in_control_in_a_healthy_isolated_building(net, nominal, baseline):
    """After an isolation with back-feed one pressure sensor sits in the dead section and flow is
    rerouted. The learned covariance describes normal settings only and reports this healthy
    building as out of control; the statistics derived for the new state do not."""
    plan = net.isolation_plan("P-RB-07", backfeed=True)
    changes = {**{v: "closed" for v in plan["close"]}, **{v: "open" for v in plan["open"]}}
    valves, speed = {**net.normal_valve_state, **changes}, 0.89
    plant = Plant(net, demand_seed=515, keep=8)                  # no fault anywhere
    gate = ObservationGateway(plant, noise_seed=516, keep=8)
    plant.apply_valves(changes)
    plant.apply_pump_speed(speed)
    learned, restarted = MewmaDetector(baseline), MewmaDetector(baseline)
    state = StateModel(net, nominal, valves, speed)
    restarted.set_state(state)
    assert state.out_of_service == ["PT-RB-07"]
    tel = np.array(net.telemetry_idx)
    false_alarms, over, scores, zs = 0, 0, [], []
    for k in range(144):                                         # 08:00 to 20:00
        t = 480.0 + config.TICK_MINUTES * k
        plant.step(t)
        obs = gate.observe_tick()
        exp = nominal.solve(t, valves, speed).channels[tel]
        false_alarms += learned.update(t, obs, exp).alarm
        st = restarted.update(t, obs, exp)
        over += st.score > baseline.threshold
        scores.append(st.score)
        zs.append(st.z)
    plant.close()
    assert false_alarms > 0                                      # what the learned statistics would have shown
    # no alarm all day; a few lone ticks over the limit are allowed (the block's two towers share one
    # pump, so the model-derived statistics are a little looser than the learned ones)
    assert sustained_level(np.array(scores), CONFIRM_TICKS) < baseline.threshold and over <= 6
    zs = np.array(zs)
    live = state.in_service
    assert np.all(zs[:, ~live] == 0.0)                           # the dead sensor carries no evidence
    assert np.all(np.abs(zs[:, live].std(axis=0) - 1.0) < 0.25)  # and the model's variances fit the plant
    assert state.solves <= 14 * (len(net.demand_nodes) + 1)      # one Jacobian per hour of day, cached


def test_a_leak_raises_the_alarm_and_a_structured_event(net, nominal, baseline, scene_factory):
    sc = scene_factory(Fault("leak", "P-07-D3", 0.2, fraction=0.4), seed=5, hour=12.0)
    assert sc.alarm_t is not None
    assert 0 <= sc.alarm_t - 12 * 60 <= 45
    hist = sc.gateway.telemetry_history(CONFIRM_TICKS)
    tel = np.array(net.telemetry_idx)
    expected = [nominal.expected_channels(h[1])[tel] for h in hist]
    ev = build_anomaly_event(net, baseline, sc.detector.last, hist, expected, sc.t)
    assert ev["score"] > ev["threshold"] and 0.0 <= ev["confidence"] <= 1.0
    assert ev["affected_sensors"] and {"sensor_id", "observed", "expected", "residual", "z"} <= set(ev["affected_sensors"][0])
    assert any("inflow" in line.lower() for line in ev["evidence"])
    assert "P-07-D3" not in str(ev)                 # the event knows deviations, never the location


def test_fixed_thresholds_miss_a_daytime_leak_the_chart_catches(net, nominal, baseline):
    from app.sim.gateway import ObservationGateway
    from app.sim.plant import Plant
    plant = Plant(net, demand_seed=21)
    gate = ObservationGateway(plant, noise_seed=22)
    chart, fixed = MewmaDetector(baseline), FixedThresholdDetector(net, baseline)
    tel = np.array(net.telemetry_idx)
    chart_hit = fixed_hit = False
    for k in range(48):
        t = 9 * 60 + k * 5.0
        if k == 12:
            plant.inject(Fault("leak", "P-05-D2", 0.15, fraction=0.5), t)
        plant.step(t)
        obs = gate.observe_tick()
        chart_hit |= chart.update(t, obs, nominal.expected_channels(t)[tel]).alarm and k >= 12
        fixed_hit |= fixed.update(t, obs)
    plant.close()
    assert chart_hit and not fixed_hit


# ──────────────────────────────────────────────────────────── inference ──

def test_demand_covariance_matches_monte_carlo(net, nominal, baseline, sim, scene_factory):
    sc = scene_factory(Fault("leak", "P-07-D3", 0.2, fraction=0.4), seed=5, hour=12.0)
    eng = InferenceEngine(net, nominal, sim, baseline, sc.window)
    # Monte-Carlo: window means of the stochastic demand pushed through the same model
    sampler = DemandSampler(nominal.dm, seed=77)
    draws = []
    with sim.lock:
        eng._prepare_model()
        for _ in range(220):
            d = np.mean([sampler.sample(sc.window.end_min - k * config.TICK_MINUTES) for k in range(eng.K)], axis=0)
            sim.set_demands(d)
            draws.append(sim.solve(channels_only=True).channels)
        sim.set_demands(eng.d_mean)
    mc_sd = np.std(np.array(draws), axis=0, ddof=1)
    demand_sd = np.sqrt(eng.demand_var)            # first-order propagation through the model Jacobian
    for sid in ("FT-MAIN", "FT-RA", "FT-RB", "FQ-07-B", "DM-07-3", "BQ-03-1"):
        i = net.sensor_index[sid]
        assert demand_sd[i] == pytest.approx(mc_sd[i], rel=0.25), sid


def test_true_pipe_wins_once_the_decisive_readings_are_in(net, nominal, baseline, sim, scene_factory):
    sc = scene_factory(Fault("leak", "P-07-D3", 0.2, fraction=0.4), seed=5, hour=12.0)
    eng = InferenceEngine(net, nominal, sim, baseline, sc.window)
    eng.simulate(pipes=net.leak_pipes, nodes=net.demand_nodes)
    assert len(eng.candidates) == len(net.leak_pipes) + len(net.demand_nodes)
    post = eng.posterior()
    assert post["explained"]
    assert post["p"].sum() == pytest.approx(1.0)
    before = eng.entropy()
    # telemetry alone cannot separate the leaking branch from a surge at the same fixture group
    assert eng.top()["probability"] < 0.85
    for sid in ("FQ-07-B", "BQ-07-3", "DM-07-3"):
        eng.add_observation(net.sensor_index[sid], sc.gateway.read_on_demand(sid).value)
    top = eng.top()
    assert top["id"] == "leak:P-07-D3" and top["probability"] > 0.95
    assert eng.entropy() < before
    assert eng.classification()[0] == "leak"
    true_leak = sc.plant.last.leak_lps
    assert top["best_magnitude_lps"] == pytest.approx(true_leak, rel=0.12)
    assert eng.posterior()["explained"]


def test_surge_is_told_apart_from_a_leak_by_the_sub_meter(net, nominal, baseline, sim, scene_factory):
    sc = scene_factory(Fault("demand_surge", "D-05-2", 0.18), seed=9, hour=13.5)
    eng = InferenceEngine(net, nominal, sim, baseline, sc.window)
    eng.simulate(pipes=net.leak_pipes, nodes=net.demand_nodes)
    for sid in ("FQ-05-B", "DM-05-2"):
        eng.add_observation(net.sensor_index[sid], sc.gateway.read_on_demand(sid).value)
    top = eng.top()
    assert top["id"] == "surge:D-05-2" and top["probability"] > 0.95
    assert eng.classification() == ("demand_surge", pytest.approx(1.0, abs=0.02))


def test_information_gain_is_zero_when_useless_positive_when_useful_and_bounded(net, nominal, baseline, sim,
                                                                               scene_factory):
    sc = scene_factory(Fault("leak", "P-07-D3", 0.2, fraction=0.4), seed=5, hour=12.0)
    eng = InferenceEngine(net, nominal, sim, baseline, sc.window)
    # two hypotheses only: the branch leak and a surge at the same fixture group
    eng.simulate(pipes=["P-07-D3"], nodes=["D-07-3"])
    h = eng.entropy()
    assert 0.0 < h <= 1.0
    gain = {g["sensor_id"]: g for g in eng.information_gain()}
    assert len(gain) == len(net.on_demand)
    assert max(g["eig_bits"] for g in gain.values()) <= h + 1e-4      # values are rounded to 4 places
    # a meter on another level cannot tell them apart; nor can the branch flow (both raise it equally)
    assert gain["FQ-02-A"]["eig_bits"] == pytest.approx(0.0, abs=1e-3)
    assert gain["BQ-07-3"]["eig_bits"] < 0.02
    # the sub-meter reads consumption only, so it separates them almost completely
    assert gain["DM-07-3"]["eig_bits"] > 0.9 * h
    assert gain["DM-07-3"]["bits_per_min"] == pytest.approx(gain["DM-07-3"]["eig_bits"] / 3.0, rel=1e-3)
    # reading it collapses the uncertainty by about what was predicted
    eng.add_observation(net.sensor_index["DM-07-3"], sc.gateway.read_on_demand("DM-07-3").value)
    assert eng.entropy() < 0.05


def test_poor_fit_is_flagged_when_the_true_element_is_not_among_the_candidates(net, nominal, baseline, sim,
                                                                               scene_factory):
    sc = scene_factory(Fault("leak", "P-07-D3", 0.25, fraction=0.4), seed=5, hour=12.0)
    eng = InferenceEngine(net, nominal, sim, baseline, sc.window)
    eng.simulate(pipes=net.select_pipes(riser="A"), nodes=[])        # the leak is on side B
    assert not eng.posterior()["explained"]
    eng.simulate(pipes=net.leak_pipes, nodes=net.demand_nodes)
    assert eng.posterior()["explained"]
    assert eng.zone_ranking(3)[0]["zone"].endswith("-B") or eng.zone_ranking(3)[0]["zone"].startswith("RB")


def test_riser_segments_in_one_section_are_indistinguishable(net, nominal, baseline, sim, scene_factory):
    sc = scene_factory(Fault("leak", "P-RB-07", 0.2, fraction=0.5), seed=7, hour=12.0)
    eng = InferenceEngine(net, nominal, sim, baseline, sc.window)
    eng.simulate(pipes=["P-RB-06", "P-RB-07", "P-RB-08", "P-07-D3"], nodes=[])
    unread = [s["id"] for s in net.on_demand]
    assert eng.indistinguishable("leak:P-RB-06", "leak:P-RB-07", unread)
    assert eng.indistinguishable("leak:P-RB-07", "leak:P-RB-08", unread)
    assert not eng.indistinguishable("leak:P-RB-07", "leak:P-07-D3", unread)


def test_magnitude_grid_covers_the_scenario_range():
    assert MAGNITUDE_GRID[0] <= 0.03 and MAGNITUDE_GRID[-1] >= 0.6
    assert np.all(np.diff(MAGNITUDE_GRID) > 0)
