"""End-to-end smoke run of one scenario, in process and without pacing.

    python -m app.smoke [scenario] [seed] [--events]

start -> inject -> detect -> investigate -> plan -> approve the recommendation
-> verify -> reveal, then a compact summary. Use `all` to run the four scenarios.
"""
from __future__ import annotations

import sys
import time

from . import config
from .core.orchestrator import Orchestrator
from .core.scenarios import SCENARIOS
from .store.db import Store


def run(scenario: str = "hidden_leak", seed: int = 7, show_events: bool = False, orch: Orchestrator | None = None,
        max_wait_ticks: int = 200) -> dict:
    own = orch is None
    orch = orch or Orchestrator(live=False, store=Store(":memory:"))
    t0 = time.perf_counter()
    orch.start(scenario, seed)
    orch.advance(6)
    injected_at = orch.inject()["sim_time_min"]
    waited = 0
    while orch.incident is None and waited < max_wait_ticks:
        orch.tick()
        waited += 1
    extra = 0
    while orch.incident is not None and orch.phase == "anomaly" and extra < 12:
        orch.tick()          # the investigation starts once the evidence window has filled
        extra += 1
    out = {"scenario": scenario, "seed": seed, "detected": orch.incident is not None,
           "engine": orch.engine["mode"]}
    print(f"\n=== {scenario} (seed {seed}, engine {orch.engine['mode']}) ===")
    if orch.incident is None:
        print(f"  not detected within {max_wait_ticks} ticks")
        if own:
            orch.shutdown()
        return out
    inc = orch.incident
    an, f, plan = inc["anomaly"], inc["investigation"], inc["plan"]
    print(f"  detected at {an['clock']}, {an['sim_time_min'] - injected_at:.0f} min after the fault began "
          f"(score {an['score']} / threshold {an['threshold']})")
    if f is None:
        print("  investigation did not produce a result; phase", orch.phase)
        if own:
            orch.shutdown()
        return out
    top = f["ranking"][0] if f["ranking"] else None
    print(f"  investigation: {f['status']} / {f['classification']} ({f['classification_probability']:.2f}), "
          f"stop={f['stop_reason']}, steps={f['steps']}, sims={f['simulations_run']}, "
          f"measurements={len(f['measurements'])} ({f['cost_min']:.0f} min)")
    if top:
        print(f"    top: {top['id']} p={top['probability']:.3f} q={top['best_magnitude_lps']:.3f} L/s | "
              f"zone {f['zone_ranking'][0]['zone']} p={f['zone_ranking'][0]['probability']:.3f}")
    print("    evidence:", ", ".join(f"{m['sensor_id']}({m['eig_bits']:.2f}b)" for m in f["measurements"]) or "none")
    print(f"    conclusion: {f['conclusion']}")
    if plan is not None:
        rec = next((o for o in plan["interventions"] if o["id"] == plan["recommended_id"]), None)
        print(f"  plan: {plan['status']}, recommended {plan['recommended_id']} ({rec['title'] if rec else '-'}), "
              f"steps={plan['steps']}")
        for o in plan["interventions"]:
            oc, sf = o["outcome"], o["safety"]
            if oc is None:
                continue
            print(f"    {o['id']:<10} {'PASS' if sf and sf['passed'] else 'FAIL' if sf else '----'} "
                  f"water {oc['water_loss_m3']['expected']:.2f} m3  energy {oc['pump_energy_kwh']['expected']:.2f} kWh  "
                  f"unserved {oc['unserved_demand_m3']:.2f} m3  minP {oc['min_pressure_m']:.1f} m  "
                  f"iso {oc['leak_isolated_probability']:.2f}  "
                  f"{'pareto ' if o['pareto'] else ''}{'rank ' + str(o['rank']) if o['rank'] else ''}")
        for r in plan["rejected"]:
            print(f"    rejected {r['id']}: {r['reason']}")
        print(f"    rationale: {plan['rationale']}")
    if orch.phase == "awaiting_approval":
        orch.approve()
        orch.advance(config.VERIFY_TICKS)
        v = orch.incident["verification"]
        print(f"  verification: {v['status']} (restarted chart in control: {v['detector_cleared']})")
        for m in v["metrics"]:
            print(f"    {m['name']:<22} before {m['before']:.3f}  predicted {m['predicted_after']:.3f}  "
                  f"observed {m['observed_after']:.3f} {m['unit']}")
    inc = orch.reveal()
    t, c = inc["truth"], inc["comparison"]
    print(f"  truth: {t['kind']} at {t['element_id']} ({t['zone']}), {t['magnitude_lps']} L/s | {c['verdict']}")
    print(f"  phase {orch.phase}; rank of truth {c['rank_of_truth']}; events {orch.session_summary()['event_count']}; "
          f"wall {time.perf_counter() - t0:.1f}s")
    if show_events:
        for e in orch.store.events(orch.session_id):
            dur = f" [{e['duration_ms']:.0f} ms]" if e["duration_ms"] is not None else ""
            print(f"    {e['seq']:>3} {e['node']:<22} {e['type']:<11} {e['status']:<8} {e['title']}{dur}")
    out.update({"phase": orch.phase, "pipe_match": c["pipe_match"], "zone_match": c["zone_match"],
                "classification_correct": c["classification_correct"],
                "measurements": len(f["measurements"]), "plan": plan["recommended_id"] if plan else None,
                "verification": inc["verification"]["status"] if inc.get("verification") else None})
    if own:
        orch.shutdown()
    return out


def main(argv: list) -> int:
    args = [a for a in argv if not a.startswith("--")]
    show = "--events" in argv
    scenario = args[0] if args else "hidden_leak"
    seed = int(args[1]) if len(args) > 1 else 7
    if scenario == "all":
        orch = Orchestrator(live=False, store=Store(":memory:"))
        for s in SCENARIOS:
            run(s["id"], seed, show, orch)
        orch.shutdown()
    else:
        run(scenario, seed, show)
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
