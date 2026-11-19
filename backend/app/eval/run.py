"""Seeded benchmark: AquaDetect X against two baselines.

    python -m app.eval.run --seed 7 [--n 52]

Every case builds the same plant (same demand draw, same sensor noise, same
fault) three times and lets one method handle it. Outcomes are measured on the
plant, not on anyone's model.

  Baseline A   fixed alarm limits (high flow by day, night-flow limit 00:00-05:00,
               low pressure). Rule-based response: isolate the riser whose base
               flow is furthest over its fixed limit (base valve and roof-tie valve).
               No model, no localisation, no constraint check.
  Baseline B   MEWMA detection, then conventional model-based localisation on the
               fixed telemetry set only (leak hypotheses, maximum a posteriori
               pipe). Deterministic response: close the minimal valve set around
               that pipe if the safety validator accepts it, otherwise inspect.
  AquaDetect X MEWMA detection, Leak Investigation Agent with agent-selected
               evidence, Response Planning Agent with validated alternatives.
               Run with the built-in policy engine so the benchmark is
               reproducible and needs no API key. The recommended plan is applied
               after the technician time its measurements cost.

Nothing here is tuned per case and no result is written by hand.
"""
from __future__ import annotations

import argparse
import datetime as dt
import json
import math
import time

import numpy as np

from .. import config
from ..agents.llm import engine_info
from ..core.orchestrator import WARMUP_TICKS, Orchestrator
from ..detect.mewma import CONFIRM_TICKS, FixedThresholdDetector, MewmaDetector, load_baseline
from ..inference.engine import InferenceEngine
from ..network.model import load_network
from ..optimize.planner import LeakHypothesis, Planner
from ..safety.validator import validate
from ..sim.epanet import HydraulicModel
from ..sim.gateway import ObservationGateway
from ..sim.nominal import NominalModel
from ..sim.plant import Fault, Plant
from ..store.db import Store

LEAD_TICKS = 12          # monitored ticks before the fault
DETECT_TICKS = 48        # a fault not alarmed within 4 h counts as missed
WINDOW_TICKS = 72        # outcomes are measured over 6 h from the fault
TICK = config.TICK_MINUTES
M3_PER_LPS_TICK = TICK * 60.0 / 1000.0
HOURS = [3.0, 7.5, 9.5, 11.5, 13.5, 15.5, 18.0, 20.5]
KIND_CYCLE = ["branch", "feed", "branch", "cross", "riser", "branch", "feed", "roof", "branch", "riser", "cross", "feed"]

METHODS = [
    ("baseline_a", "Baseline A",
     "Fixed alarm limits and a rule-based response: isolate the riser over its limit. No model."),
    ("baseline_b", "Baseline B",
     "MEWMA detection, model-based localisation on the fixed telemetry set, deterministic isolation of the "
     "most likely pipe."),
    ("aquadetect", "AquaDetect X",
     "MEWMA detection, agent-selected evidence, validated response planning (policy engine)."),
]


# ─────────────────────────────────────────────────────────────── cases ──

def build_cases(net, seed: int, n: int | None = None) -> list:
    n = n or 52
    n_leak = max(1, round(n * 36 / 52))
    n_surge = max(1, round(n * 8 / 52)) if n >= 3 else 0
    n_norm = max(0, n - n_leak - n_surge)
    rng = np.random.default_rng(seed)
    by_kind: dict = {}
    for p in net.pipes:
        if p["leak_candidate"]:
            by_kind.setdefault(p["kind"], []).append(p["id"])
    cases = []
    for i in range(n_leak):
        kind = KIND_CYCLE[i % len(KIND_CYCLE)]
        pool = by_kind[kind]
        pipe = pool[int(rng.integers(len(pool)))]
        size = float(np.exp(rng.uniform(np.log(0.06), np.log(0.35))))
        cases.append({"id": f"L{i + 1:02d}", "kind": "leak", "seed": int(seed * 1000 + i),
                      "hour": HOURS[i % len(HOURS)],
                      "fault": {"kind": "leak", "element_id": pipe, "magnitude_lps": round(size, 4),
                                "fraction": round(float(rng.uniform(0.15, 0.85)), 3)}})
    surge_pool = [nd["id"] for nd in net.nodes if nd["kind"] == "demand" and not nd["demand"]["protected"]]
    for i in range(n_surge):
        node = surge_pool[int(rng.integers(len(surge_pool)))]
        cases.append({"id": f"S{i + 1:02d}", "kind": "demand_surge", "seed": int(seed * 1000 + 500 + i),
                      "hour": HOURS[(2 * i + 1) % len(HOURS)],
                      "fault": {"kind": "demand_surge", "element_id": node,
                                "magnitude_lps": round(float(rng.uniform(0.10, 0.28)), 4), "fraction": None}})
    for i in range(n_norm):
        cases.append({"id": f"N{i + 1:02d}", "kind": "normal", "seed": int(seed * 1000 + 800 + i),
                      "hour": HOURS[(3 * i) % len(HOURS)], "fault": None})
    return cases


def _fault(case: dict) -> Fault | None:
    f = case["fault"]
    if f is None:
        return None
    return Fault(f["kind"], f["element_id"], f["magnitude_lps"], fraction=f["fraction"])


def _truth(net, case: dict, leak_lps: float | None, t_fault: float) -> dict:
    f = case["fault"]
    if f is None:
        return {"kind": "none", "element_id": None, "label": None, "zone": None, "level": None,
                "magnitude_lps": None, "position_fraction": None, "injected_at_min": None}
    el = net.pipe_by_id[f["element_id"]] if f["kind"] == "leak" else net.node_by_id[f["element_id"]]
    mag = leak_lps if (f["kind"] == "leak" and leak_lps) else f["magnitude_lps"]
    return {"kind": f["kind"], "element_id": f["element_id"], "label": el["label"], "zone": el["zone"],
            "level": el["level"], "magnitude_lps": round(float(mag), 4), "position_fraction": f["fraction"],
            "injected_at_min": float(t_fault)}


# ─────────────────────────────────────────────────────────── measuring ──

class Meter:
    """Accumulates plant-truth outcomes over the evaluation window."""

    def __init__(self, limit: float):
        self.limit = limit
        self.water = self.energy = self.unserved = 0.0
        self.violation = False
        self.last_leak = 0.0
        self.leak_before_action: float | None = None

    def add(self, rec):
        self.water += rec.leak_lps * M3_PER_LPS_TICK
        self.energy += rec.pump_power_kw * TICK / 60.0
        self.unserved += rec.unserved_lps * M3_PER_LPS_TICK
        if rec.min_served_pressure < self.limit - 1e-6 or not rec.protected_ok:
            self.violation = True
        self.last_leak = rec.leak_lps

    def outcome(self, **kw) -> dict:
        return {"water_loss_m3": round(self.water, 4), "pump_energy_kwh": round(self.energy, 4),
                "unserved_m3": round(self.unserved, 4), "violation": bool(self.violation), **kw}


def _isolated(meter: Meter) -> bool:
    ref = meter.leak_before_action or 0.0
    return ref > 1e-6 and meter.last_leak <= 0.05 * ref


def _apply(plant: Plant, actions: list) -> bool:
    hydraulic = False
    for a in actions:
        if a["type"] == "close_valve":
            plant.apply_valves({a["target"]: "closed"})
            hydraulic = True
        elif a["type"] == "open_valve":
            plant.apply_valves({a["target"]: "open"})
            hydraulic = True
        elif a["type"] == "set_pump_speed":
            plant.apply_pump_speed(float(a["value"]))
            hydraulic = True
    return hydraulic


def _describe(actions: list) -> str:
    bits = []
    for a in actions:
        if a["type"] == "close_valve":
            bits.append(f"close {a['target']}")
        elif a["type"] == "open_valve":
            bits.append(f"open {a['target']}")
        elif a["type"] == "set_pump_speed":
            bits.append(f"pump speed {a['value']:.2f}")
        elif a["type"] == "dispatch":
            bits.append("inspect")
        elif a["type"] == "schedule":
            bits.append("defer")
    return ", ".join(bits) or "none"


# ───────────────────────────────────────────────────────────── methods ──

class Shared:
    """Objects that are independent of the case: built once."""

    def __init__(self):
        self.net = load_network()
        self.nominal = NominalModel(self.net)
        self.baseline = load_baseline(self.net, self.nominal)
        self.sim = HydraulicModel(self.net, label="eval-simulation")
        self.tel = np.array(self.net.telemetry_idx)
        self.limit = self.net.constraints["min_service_pressure_m"]
        self.orch = Orchestrator(live=False, store=Store(":memory:"), engine_mode="policy")


def _monitor(sh: Shared, case: dict, method: str):
    """Run the plant up to the alarm (or the end of the window) for a baseline method.

    Yields control back with everything the caller needs to act and keep measuring."""
    net = sh.net
    t_fault = case["hour"] * 60.0
    t_start = t_fault - LEAD_TICKS * TICK
    plant = Plant(net, demand_seed=case["seed"])
    gate = ObservationGateway(plant, noise_seed=case["seed"] + 1)
    mewma = MewmaDetector(sh.baseline)
    fixed = FixedThresholdDetector(net, sh.baseline)
    for k in range(WARMUP_TICKS, 0, -1):
        t = t_start - k * TICK
        plant.step(t)
        obs = gate.observe_tick()
        mewma.update(t, obs, sh.nominal.expected_channels(t)[sh.tel])
        fixed.update(t, obs)
    return plant, gate, mewma, fixed, t_start, t_fault


def run_baseline(sh: Shared, case: dict, method: str) -> tuple:
    net = sh.net
    plant, gate, mewma, fixed, t_start, t_fault = _monitor(sh, case, method)
    meter = Meter(sh.limit)
    fault = _fault(case)
    t = t_start
    end = t_fault + WINDOW_TICKS * TICK
    alarm_t = act_t = None
    pending = None           # ticks until the evidence window is full (baseline B)
    action_txt, predicted, measurements = "none", None, 0
    leak_at_alarm = None
    false_pre = False
    acted = False
    late = False
    while t < end - 1e-9:
        if fault is not None and abs(t - t_fault) < 1e-9:
            plant.inject(fault, t)
        rec = plant.step(t)
        obs = gate.observe_tick()
        if t >= t_fault - 1e-9:
            meter.add(rec)
        st = mewma.update(t, obs, sh.nominal.expected_channels(t)[sh.tel]) if not acted else None
        fx = fixed.update(t, obs) if not acted else False
        alarm = fx if method == "baseline_a" else (st.alarm if st is not None else False)
        if alarm and alarm_t is None and not acted and not late:
            in_time = case["kind"] != "leak" or t <= t_fault + DETECT_TICKS * TICK + 1e-9
            if t < t_fault - 1e-9:
                false_pre = True
            if not in_time:
                late = True          # alarmed too late to count: the leak is scored as missed
            else:
                alarm_t = t
                leak_at_alarm = rec.leak_lps
                if method == "baseline_a":
                    meter.leak_before_action = rec.leak_lps
                    actions = _rule_response(net, fixed)
                    acted = _apply(plant, actions)
                    action_txt = _describe(actions)
                    act_t = t
                else:
                    pending = max(config.EVIDENCE_WINDOW_TICKS - CONFIRM_TICKS, 1)
        elif pending is not None:
            pending -= 1
            if pending <= 0:
                pending = None
                meter.leak_before_action = rec.leak_lps
                predicted, actions = _model_based(sh, gate, plant, t + TICK)
                acted = _apply(plant, actions)
                action_txt = _describe(actions)
                act_t = t
        t += TICK
    plant.close()
    return _finish(net, case, meter, alarm_t, t_fault, predicted, measurements, 0.0, action_txt,
                   declared=alarm_t is not None, acted=acted, false_pre=false_pre), leak_at_alarm


def _rule_response(net, fixed: FixedThresholdDetector) -> list:
    """Baseline A: shut the riser whose base flow is highest (base valve plus roof-tie valve)."""
    last = fixed.last_obs
    ids = [s["id"] for s in net.telemetry]
    side = max(net.riser_sides, key=lambda s: last[ids.index(f"FT-R{s}")])
    return [{"type": "close_valve", "target": f"V-R{side}-0"}, {"type": "close_valve", "target": f"V-XT-{side}"}]


def _model_based(sh: Shared, gate: ObservationGateway, plant: Plant, t_now: float) -> tuple:
    """Baseline B: MAP pipe on telemetry only, then the minimal isolation if the validator accepts it."""
    net = sh.net
    window = gate.freeze_window(config.EVIDENCE_WINDOW_TICKS)
    eng = InferenceEngine(net, sh.nominal, sh.sim, sh.baseline, window)
    eng.simulate(pipes=net.leak_pipes, nodes=[])
    top = eng.top()
    if top is None:
        return None, []
    pipe = top["element_id"]
    plan = net.isolation_plan(pipe, dict(plant.valve_state))
    if not plan["close"]:
        return top, [{"type": "dispatch", "target": pipe}]
    hyp = LeakHypothesis(pipe, eng.emitter_for(pipe, top["best_magnitude_lps"]), top["probability"],
                         top["best_magnitude_lps"])
    planner = Planner(net, sh.nominal, sh.sim, [hyp], t_now, dict(plant.valve_state), plant.pump_speed)
    opt = planner._option("ISO", "isolate", "minimal isolation", "",
                          [{"type": "close_valve", "target": v} for v in plan["close"]])
    if validate(net, planner, opt)["passed"]:
        return top, opt["actions"]
    return top, [{"type": "dispatch", "target": pipe}]


def run_aquadetect(sh: Shared, case: dict) -> tuple:
    net, orch = sh.net, sh.orch
    t_fault = case["hour"] * 60.0
    t_start = t_fault - LEAD_TICKS * TICK
    orch.start("hidden_leak", case["seed"], start_minute=t_start)      # first tick (t_start) is processed here
    meter = Meter(sh.limit)
    fault = _fault(case)
    end = t_fault + WINDOW_TICKS * TICK
    alarm_t = None
    approve_in = None
    leak_at_alarm = None
    acted = False
    late = False
    action_txt = "none"
    false_pre = False
    declared = False
    predicted, n_meas, cost = None, 0, 0.0
    while orch.t_min < end - 1e-9:
        t = orch.t_min
        if fault is not None and abs(t - t_fault) < 1e-9:
            orch.inject(fault)
        orch.tick()
        rec = orch.plant.last
        if t >= t_fault - 1e-9:
            meter.add(rec)
        inc = orch.incident
        if inc is not None and alarm_t is None:
            alarm_t = inc["anomaly"]["sim_time_min"]
            leak_at_alarm = rec.leak_lps
            if alarm_t < t_fault - 1e-9:
                false_pre = True
            if case["kind"] == "leak" and alarm_t > t_fault + DETECT_TICKS * TICK + 1e-9:
                late = True             # alarmed too late to count: scored as missed, nothing is acted on
        if inc is not None and inc.get("investigation") is not None and predicted is None and not late:
            f = inc["investigation"]
            predicted = f["ranking"][0] if f["ranking"] else {}
            n_meas, cost = len(f["measurements"]), f["cost_min"]
            declared = f["classification"] == "leak"
            if orch.phase == "awaiting_approval":
                approve_in = int(math.ceil(cost / TICK))
            else:
                action_txt = {"no_action": "none (classified as metered demand)"}.get(inc["plan"]["status"], "none")
        if approve_in is not None:
            if approve_in <= 0 and orch.phase == "awaiting_approval":
                meter.leak_before_action = rec.leak_lps
                plan = inc["plan"]
                opt = next(o for o in plan["interventions"] if o["id"] == plan["recommended_id"])
                orch.approve()
                acted = any(a["type"] in ("close_valve", "open_valve", "set_pump_speed") for a in opt["actions"])
                action_txt = _describe(opt["actions"])
                approve_in = None
            else:
                approve_in -= 1
    if late:
        alarm_t, predicted, n_meas, cost, declared = None, None, 0, 0.0, False
    return _finish(net, case, meter, alarm_t, t_fault, predicted or None, n_meas, cost, action_txt,
                   declared=declared, acted=acted, false_pre=false_pre), leak_at_alarm


def _finish(net, case, meter: Meter, alarm_t, t_fault, predicted, n_meas, cost, action_txt, declared, acted,
            false_pre) -> dict:
    f = case["fault"]
    detected = alarm_t is not None
    pid = predicted.get("element_id") if predicted else None
    pipe_match = zone_match = None
    if f is not None and detected and predicted:
        el = net.pipe_by_id[f["element_id"]] if f["kind"] == "leak" else net.node_by_id[f["element_id"]]
        same_kind = predicted.get("kind", "leak") == f["kind"]
        pipe_match = bool(same_kind and pid == f["element_id"])
        zone_match = bool(predicted.get("zone") == el["zone"])
    success = None
    if case["kind"] == "leak":
        success = bool(detected and acted and _isolated(meter) and not meter.violation)
    return meter.outcome(detected=bool(detected), delay_min=None if alarm_t is None else float(alarm_t - t_fault),
                         predicted_id=pid, pipe_match=pipe_match, zone_match=zone_match,
                         measurements=int(n_meas), cost_min=round(float(cost), 1), action=action_txt,
                         success=success, _declared=bool(declared), _acted=bool(acted), _false_pre=bool(false_pre))


# ──────────────────────────────────────────────────────────── summary ──

def _mean(xs: list) -> float:
    return round(float(np.mean(xs)), 4) if xs else 0.0


def summarise(cases: list, mid: str, name: str, description: str) -> dict:
    tp = fp = fn = tn = 0
    delays, loc, meas, costs = [], [], [], []
    water, energy, unserved = [], [], []
    violations = unnecessary = successes = n_leak = 0
    for c in cases:
        o = c["outcomes"][mid]
        is_leak = c["kind"] == "leak"
        declared = o["_declared"]
        if is_leak:
            n_leak += 1
            water.append(o["water_loss_m3"])
            if declared:
                tp += 1
                delays.append(o["delay_min"])
                if o["pipe_match"] is not None:
                    loc.append((o["pipe_match"], o["zone_match"]))
            else:
                fn += 1
            successes += 1 if o["success"] else 0
        else:
            if declared:
                fp += 1
            else:
                tn += 1
            if o["_acted"]:
                unnecessary += 1
        if o["detected"]:
            meas.append(o["measurements"])
            costs.append(o["cost_min"])
        energy.append(o["pump_energy_kwh"])
        unserved.append(o["unserved_m3"])
        violations += 1 if o["violation"] else 0
    return {
        "id": mid, "name": name, "description": description,
        "detection": {"tp": tp, "fp": fp, "fn": fn, "tn": tn,
                      "precision": round(tp / (tp + fp), 4) if tp + fp else None,
                      "recall": round(tp / (tp + fn), 4) if tp + fn else None,
                      "mean_delay_min": round(float(np.mean(delays)), 2) if delays else None},
        "localization": {"n": len(loc),
                         "pipe_accuracy": round(float(np.mean([a for a, _ in loc])), 4) if loc else None,
                         "zone_accuracy": round(float(np.mean([b for _, b in loc])), 4) if loc else None},
        "measurements": {"mean_count": _mean(meas), "mean_cost_min": _mean(costs)},
        "response": {"n": n_leak, "success_rate": round(successes / n_leak, 4) if n_leak else None,
                     "mean_water_loss_m3": _mean(water), "mean_pump_energy_kwh": _mean(energy),
                     "mean_unserved_m3": _mean(unserved), "pressure_violations": violations,
                     "unnecessary_interventions": unnecessary},
    }


NOTES = [
    "The network, the plant and every reading are simulated. No number here is a measurement of the real building.",
    "All three methods see the same plant in each case: same demand draw, same sensor noise, same fault.",
    "Outcomes are measured on the plant over 6 simulated hours from the fault (water lost, pump energy, unserved "
    "demand). Pump energy and unserved demand are averaged over all cases, water loss over leak cases.",
    "Detection counts a declared leak. Baselines A and B treat every alarm as a leak; AquaDetect X declares a leak "
    "unless its investigation attributes the anomaly to metered demand. A leak not alarmed within 4 hours is a miss.",
    "Localisation accuracy is computed over leak cases the method declared and assigned to a pipe. Baseline A does "
    "not localise.",
    "A successful intervention means the leak flow at the end of the window is under 5 % of what it was when the "
    "method acted, with no service-pressure or protected-group violation. Undetected leaks count as failures.",
    "AquaDetect X acts after the technician time its requested measurements cost, so its evidence is not free.",
    "AquaDetect X ran with the built-in deterministic policy engine. Language-model runs are not part of this "
    "benchmark.",
    "An unnecessary intervention is a valve or pump action taken in a case with no leak (demand surge or normal).",
    "Baseline A's rule shuts a whole riser. In the campus tower each riser feeds a protected group (the cafeteria "
    "kitchen on riser A, the safety showers on riser B), so there a Baseline A intervention counts as a violation; "
    "Tower A's risers feed no protected group. Its water-loss and unserved-demand figures are reported as measured.",
]


def run_evaluation(seed: int = 7, n: int | None = None, progress=None, write: bool = True) -> dict:
    t0 = time.perf_counter()
    sh = Shared()
    cases = build_cases(sh.net, seed, n)
    total = len(cases) * len(METHODS)
    done = 0
    out_cases = []
    for case in cases:
        outcomes = {}
        leak_seen = None
        for mid, _name, _desc in METHODS:
            if progress:
                progress(done, total, f"{case['id']} {mid}")
            if mid == "aquadetect":
                o, leak = run_aquadetect(sh, case)
            else:
                o, leak = run_baseline(sh, case, mid)
            leak_seen = leak_seen or leak
            outcomes[mid] = o
            done += 1
        t_fault = case["hour"] * 60.0
        out_cases.append({"id": case["id"], "kind": case["kind"], "seed": case["seed"],
                          "truth": _truth(sh.net, case, leak_seen, t_fault), "outcomes": outcomes})
    methods = [summarise(out_cases, mid, name, desc) for mid, name, desc in METHODS]
    for c in out_cases:
        for o in c["outcomes"].values():
            for k in [k for k in o if k.startswith("_")]:
                del o[k]
    sh.orch.shutdown()
    result = {
        "generated_at": dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds"),
        "seed": seed, "n_cases": len(out_cases),
        "composition": {"leak": sum(c["kind"] == "leak" for c in out_cases),
                        "demand_surge": sum(c["kind"] == "demand_surge" for c in out_cases),
                        "normal": sum(c["kind"] == "normal" for c in out_cases)},
        "horizon_h": WINDOW_TICKS * TICK / 60.0,
        "engine": engine_info("policy", note="Built-in deterministic policy engine, so the benchmark is "
                                             "reproducible and needs no API key."),
        "duration_s": round(time.perf_counter() - t0, 1),
        "methods": methods, "cases": out_cases, "notes": NOTES,
    }
    if write:
        config.DATA_DIR.mkdir(parents=True, exist_ok=True)
        config.EVALUATION_PATH.write_text(json.dumps(result, indent=1), encoding="utf-8")
    if progress:
        progress(total, total, "finished")
    return result


def main():
    ap = argparse.ArgumentParser(description="AquaDetect X benchmark against two baselines")
    ap.add_argument("--seed", type=int, default=7)
    ap.add_argument("--n", type=int, default=None, help="number of cases (default 52)")
    ap.add_argument("--no-write", action="store_true")
    args = ap.parse_args()

    def progress(done, total, msg, running=True):
        if done % 6 == 0 or done == total:
            print(f"  [{done:>3}/{total}] {msg}", flush=True)

    res = run_evaluation(args.seed, args.n, progress, write=not args.no_write)
    print(f"\n{res['n_cases']} cases {res['composition']} in {res['duration_s']} s")
    print(f"{'method':<14}{'prec':>6}{'recall':>8}{'delay':>8}{'pipe':>7}{'zone':>7}{'meas':>6}{'cost':>7}"
          f"{'success':>9}{'water':>8}{'energy':>8}{'unserv':>8}{'viol':>6}{'unnec':>7}")
    for m in res["methods"]:
        d, l, ms, r = m["detection"], m["localization"], m["measurements"], m["response"]
        fmt = lambda v, s="{:.2f}": "-" if v is None else s.format(v)  # noqa: E731
        print(f"{m['name']:<14}{fmt(d['precision']):>6}{fmt(d['recall']):>8}{fmt(d['mean_delay_min'], '{:.0f}'):>8}"
              f"{fmt(l['pipe_accuracy']):>7}{fmt(l['zone_accuracy']):>7}{ms['mean_count']:>6.1f}{ms['mean_cost_min']:>7.1f}"
              f"{fmt(r['success_rate']):>9}{r['mean_water_loss_m3']:>8.2f}{r['mean_pump_energy_kwh']:>8.2f}"
              f"{r['mean_unserved_m3']:>8.2f}{r['pressure_violations']:>6}{r['unnecessary_interventions']:>7}")
    if not args.no_write:
        print(f"\nwrote {config.EVALUATION_PATH}")


if __name__ == "__main__":
    main()
