"""Intervention generation, simulation over the repair horizon, and comparison.

A numerical service, not an agent. The Response Planning Agent decides which
options to simulate and which one to recommend; this module computes what each
option would do.

Objectives (lower is better), all taken from the hydraulic simulation:
    water        leaked volume over the horizon, m3
    energy       booster-pump electrical energy over the horizon, kWh
    disruption   demand that goes unserved over the horizon, m3

Normalisation for the weighted rank: water / W0, energy / E0, disruption / W0,
where W0 and E0 are the do-nothing water loss and pump energy. Unserved water
and leaked water are both volumes, so dividing both by W0 keeps them directly
comparable: one cubic metre denied to users weighs the same as one cubic metre
lost through the leak (times the weights below).

The Pareto set is reported alongside the weighted rank, so the trade-off is
never hidden inside a single score.
"""
from __future__ import annotations

from dataclasses import dataclass, field

import numpy as np

from .. import config
from ..network.model import Network, leak_node
from ..sim.epanet import HydraulicModel
from ..sim.nominal import NominalModel
from ..sim.pump import pump_power_kw

WEIGHTS = {"water": 0.4, "energy": 0.2, "disruption": 0.4}
NORMALISATION = ("water and energy divided by the do-nothing case; unserved demand divided by the "
                 "do-nothing water loss (both are volumes in m3)")
ISOLATED_FRACTION = 0.02       # leak counted as isolated below 2 % of its do-nothing volume
AFFECTED_FRACTION = 0.95       # a group is affected when it receives < 95 % of its demand


@dataclass
class LeakHypothesis:
    pipe_id: str
    emitter: float
    probability: float           # posterior probability of this element
    magnitude_lps: float


@dataclass
class Evaluation:
    """Raw horizon results of one option, per hypothesis."""
    water: list = field(default_factory=list)          # m3 per hypothesis
    energy: list = field(default_factory=list)         # kWh
    unserved: list = field(default_factory=list)       # m3
    min_pressure: list = field(default_factory=list)   # m, among served groups
    min_node: list = field(default_factory=list)
    max_pressure: list = field(default_factory=list)
    max_velocity: list = field(default_factory=list)
    affected: set = field(default_factory=set)         # demand node ids
    isolated_nodes: set = field(default_factory=set)   # demand nodes cut off from the source
    first_step: dict = field(default_factory=dict)     # snapshot at the first step, top hypothesis


class Planner:
    def __init__(self, net: Network, nominal: NominalModel, sim: HydraulicModel, hypotheses: list,
                 t_start_min: float, valve_state: dict, pump_speed: float,
                 horizon_h: float = config.REPAIR_HORIZON_H, step_min: int = config.HORIZON_STEP_MIN):
        self.net = net
        self.nominal = nominal
        self.sim = sim
        self.hyps: list = hypotheses
        self.t0 = float(t_start_min)
        self.valve_state = dict(valve_state)
        self.pump_speed = float(pump_speed)
        self.horizon_h = float(horizon_h)
        self.step_min = int(step_min)
        n = int(round(self.horizon_h * 60 / self.step_min))
        self.times = [self.t0 + self.step_min * (k + 0.5) for k in range(n)]
        self.dt_h = self.step_min / 60.0
        self.options: dict = {}
        self._eval: dict = {}
        self._custom = 0
        total = sum(h.probability for h in self.hyps) or 1.0
        self.weights = np.array([h.probability / total for h in self.hyps]) if self.hyps else np.array([1.0])
        self._dn_idx = np.array([net.node_index[d] for d in net.demand_nodes])
        self.simulations = 0
        self.total_demand_m3 = float(sum(nominal.dm.expected(t).sum() for t in self.times) * self.dt_h * 3.6)

    # ------------------------------------------------------------ candidates
    def generate(self, max_suspects: int = 3) -> list:
        """Candidate interventions from graph analysis of the top suspects."""
        net = self.net
        opts: list = []
        seen = set()
        k = 0
        first_iso = None
        for h in self.hyps[:max_suspects]:
            plain = net.isolation_plan(h.pipe_id, self.valve_state)
            if not plain["close"]:
                continue
            key = (tuple(plain["close"]), ())
            if key not in seen:
                seen.add(key)
                k += 1
                seg = self._segment_label(h.pipe_id)
                opt = self._option(f"ISO-{k}", "isolate", f"Isolate {seg}",
                                   self._describe_isolation(plain, seg),
                                   [{"type": "close_valve", "target": v} for v in plain["close"]])
                opts.append(opt)
                first_iso = first_iso or opt
                bf = net.isolation_plan(h.pipe_id, self.valve_state, backfeed=True)
                if bf["open"] and len(bf["lost"]) < len(plain["lost"]):
                    key_bf = (tuple(bf["close"]), tuple(bf["open"]))
                    if key_bf not in seen:
                        seen.add(key_bf)
                        actions = ([{"type": "close_valve", "target": v} for v in bf["close"]]
                                   + [{"type": "open_valve", "target": v} for v in bf["open"]])
                        opt_bf = self._option(
                            f"ISO-{k}-BF", "isolate_backfeed", f"Isolate {seg} and back-feed",
                            self._describe_isolation(bf, seg, backfeed=True), actions)
                        opts.append(opt_bf)
        lo, default = net.pump["speed"]["min"], self.pump_speed
        trims = []
        for j, step in enumerate((0.03, 0.06), start=1):
            sp = round(default - step, 3)
            if sp >= lo - 1e-9:
                o = self._option(f"TRIM-{j}", "pump_trim", f"Trim pump speed to {sp:.2f}",
                                 f"Lower the booster speed from {default:.2f} to {sp:.2f} to reduce pressure, "
                                 "leakage and pump power. No valve is operated.",
                                 [{"type": "set_pump_speed", "value": sp}])
                opts.append(o)
                trims.append(o)
        if first_iso is not None and trims:
            best_iso = next((o for o in opts if o["id"] == first_iso["id"] + "-BF"), first_iso)
            sp = trims[0]["actions"][0]["value"]
            opts.append(self._option(
                "COMBO-1", "combined", f"{best_iso['title']} and trim pump to {sp:.2f}",
                f"{best_iso['description']} Then lower the booster speed to {sp:.2f}.",
                best_iso["actions"] + [{"type": "set_pump_speed", "value": sp}]))
        top = self.hyps[0].pipe_id if self.hyps else None
        if top:
            label = net.pipe_by_id[top]["label"]
            opts.append(self._option("INSPECT", "inspect", f"Dispatch a crew to inspect {label}",
                                     "Send maintenance to confirm the leak before operating any valve. "
                                     "Hydraulics are unchanged until they arrive.",
                                     [{"type": "dispatch", "target": top, "note": "visual and acoustic check"}]))
            if first_iso is not None:
                opts.append(self._option("DEFER", "defer", "Schedule the isolation for 22:00",
                                         "Leave service untouched during occupied hours and isolate after "
                                         "22:00. The leak keeps running until then.",
                                         [{"type": "schedule", "target": first_iso["id"], "note": "22:00"}]))
        opts.append(self._option("MONITOR", "monitor", "No intervention, keep monitoring",
                                 "Take no action in the twin and keep watching the readings.", []))
        return opts

    def _option(self, oid: str, kind: str, title: str, description: str, actions: list) -> dict:
        opt = {"id": oid, "kind": kind, "title": title, "description": description, "actions": actions,
               "outcome": None, "safety": None, "pareto": False, "score": None, "rank": None}
        self.options[oid] = opt
        return opt

    def custom(self, close: list, open_: list, speed: float | None) -> dict:
        """An option composed by the agent itself."""
        self._custom += 1
        actions = ([{"type": "close_valve", "target": v} for v in close]
                   + [{"type": "open_valve", "target": v} for v in open_])
        parts = []
        if close:
            parts.append("close " + ", ".join(close))
        if open_:
            parts.append("open " + ", ".join(open_))
        if speed is not None:
            actions.append({"type": "set_pump_speed", "value": float(speed)})
            parts.append(f"pump speed {speed:.2f}")
        kind = "combined" if (close or open_) and speed is not None else "pump_trim" if speed is not None else \
            "isolate_backfeed" if open_ else "isolate"
        return self._option(f"CUSTOM-{self._custom}", kind, "Custom: " + "; ".join(parts),
                            "Valve and pump actions composed by the Response Planning Agent.", actions)

    def _segment_label(self, pipe_id: str) -> str:
        p = self.net.pipe_by_id[pipe_id]
        zone = p["zone"]
        if p["kind"] == "branch":
            return p["label"].replace("branch to", "branch,")
        if p["kind"] in ("feed", "cross"):
            return f"{p['level']} side {zone[-1]} (feed, tee and cross-connection)"
        if p["kind"] == "riser":
            sec = zone.split("-S")[-1]
            return f"riser {zone[1]} section {sec}"
        if p["kind"] == "roof":
            return "the roof tie"
        return p["label"]

    def _describe_isolation(self, plan: dict, seg: str, backfeed: bool = False) -> str:
        net = self.net
        s = f"Close {', '.join(plan['close'])} to cut {seg} off from the supply."
        if backfeed and plan["open"]:
            s += (f" Open {', '.join(plan['open'])} so the groups on the affected levels are fed from the "
                  "other riser through their cross-connections.")
        lost = plan["lost"]
        if lost:
            names = ", ".join(net.node_by_id[d]["label"] for d in lost[:4])
            more = f" and {len(lost) - 4} more" if len(lost) > 4 else ""
            s += f" Groups without supply: {names}{more}."
        else:
            s += " No fixture group loses supply."
        return s

    # ------------------------------------------------------------ simulation
    def state_for(self, opt: dict) -> tuple:
        """(valve state, pump speed) once the option's actions are applied."""
        state = dict(self.valve_state)
        speed = self.pump_speed
        for a in opt["actions"]:
            if a["type"] == "close_valve":
                state[a["target"]] = "closed"
            elif a["type"] == "open_valve":
                state[a["target"]] = "open"
            elif a["type"] == "set_pump_speed":
                speed = float(a["value"])
        return state, speed

    def evaluate(self, oid: str) -> Evaluation:
        """Simulate one option over the horizon under every retained hypothesis."""
        if oid in self._eval:
            return self._eval[oid]
        net, m = self.net, self.sim
        opt = self.options[oid]
        state, speed = self.state_for(opt)
        ev = Evaluation()
        hyps = self.hyps or [None]
        served_set = net.served_vertices(state, pump_on=speed > 0)
        ev.isolated_nodes = {d for d in net.demand_nodes if d not in served_set}
        with m.lock:
            m.set_valves(state, full=True)
            m.set_pump_speed(speed)
            for hi, h in enumerate(hyps):
                m.set_emitters({h.pipe_id: h.emitter} if h is not None else None)
                water = energy = unserved = 0.0
                min_p, min_node, max_p, max_v = 1e9, "", 0.0, 0.0
                for si, t in enumerate(self.times):
                    d = self.nominal.dm.expected(t)
                    m.set_demands(d)
                    s = m.solve()
                    self.simulations += 1
                    water += s.total_leak * self.dt_h * 3.6
                    energy += pump_power_kw(s.pump_q, s.pump_head, s.pump_speed, net.pump, net.hyd["water"]) * self.dt_h
                    short = np.maximum(d - s.delivered, 0.0)
                    unserved += float(short.sum()) * self.dt_h * 3.6
                    dp = s.node_p[self._dn_idx]
                    if s.served.any():
                        j = int(np.argmin(np.where(s.served, dp, np.inf)))
                        if dp[j] < min_p:
                            min_p, min_node = float(dp[j]), net.demand_nodes[j]
                    max_p = max(max_p, float(s.node_p.max()))
                    max_v = max(max_v, float(m.velocities(s).max()))
                    for j in np.nonzero(s.delivered < AFFECTED_FRACTION * d - 1e-9)[0]:
                        ev.affected.add(net.demand_nodes[int(j)])
                    if hi == 0 and si == 0:
                        ev.first_step = {"leak_lps": s.total_leak, "inflow_lps": s.pump_q, "pump_head_m": s.pump_head,
                                         "pump_power_kw": pump_power_kw(s.pump_q, s.pump_head, s.pump_speed,
                                                                         net.pump, net.hyd["water"]),
                                         "unserved_lps": float(short.sum())}
                ev.water.append(water)
                ev.energy.append(energy)
                ev.unserved.append(unserved)
                ev.min_pressure.append(min_p if min_p < 1e8 else 0.0)
                ev.min_node.append(min_node)
                ev.max_pressure.append(max_p)
                ev.max_velocity.append(max_v)
            m.set_emitters(None)
        self._eval[oid] = ev
        return ev

    def baseline_evaluation(self) -> Evaluation:
        if "__baseline__" not in self.options:
            self.options["__baseline__"] = {"id": "__baseline__", "kind": "monitor", "title": "Do nothing",
                                            "description": "", "actions": []}
        return self.evaluate("__baseline__")

    def _range(self, values: list) -> dict:
        v = np.asarray(values, float)
        return {"expected": round(float(v @ self.weights[:len(v)]), 4), "low": round(float(v.min()), 4),
                "high": round(float(v.max()), 4)}

    def outcome(self, oid: str) -> dict:
        """InterventionOutcome for an option (see web/src/lib/types.ts)."""
        ev, base = self.evaluate(oid), self.baseline_evaluation()
        w = self.weights[:len(ev.water)]
        iso_p = 0.0
        for i, h in enumerate(self.hyps):
            if base.water[i] > 1e-9 and ev.water[i] <= ISOLATED_FRACTION * base.water[i]:
                iso_p += h.probability
        i_min = int(np.argmin(ev.min_pressure))
        water, energy = self._range(ev.water), self._range(ev.energy)
        affected = sorted(ev.affected | ev.isolated_nodes)
        levels = sorted({self.net.node_by_id[d]["level"] for d in affected if self.net.node_by_id[d]["level"]})
        return {
            "horizon_h": self.horizon_h,
            "water_loss_m3": water,
            "pump_energy_kwh": energy,
            "unserved_demand_m3": round(float(np.asarray(ev.unserved) @ w), 4),
            "affected_nodes": affected,
            "affected_levels": levels,
            "min_pressure_m": round(float(ev.min_pressure[i_min]), 2),
            "min_pressure_node": ev.min_node[i_min],
            "max_pressure_m": round(float(max(ev.max_pressure)), 2),
            "max_velocity_mps": round(float(max(ev.max_velocity)), 3),
            "leak_isolated_probability": round(float(min(iso_p, 1.0)), 4),
            "delta_water_m3": round(water["expected"] - self._range(base.water)["expected"], 4),
            "delta_energy_kwh": round(energy["expected"] - self._range(base.energy)["expected"], 4),
        }

    def baseline_outcome(self) -> dict:
        return self.outcome("__baseline__")

    # ------------------------------------------------------------ comparison
    def compare(self, ids: list) -> list:
        """Pareto flags, weighted normalised score and rank for feasible, simulated options."""
        base = self.baseline_outcome()
        w0 = max(base["water_loss_m3"]["expected"], 1e-6)
        e0 = max(base["pump_energy_kwh"]["expected"], 1e-6)
        rows = []
        for oid in ids:
            opt = self.options[oid]
            if opt.get("outcome") is None:
                opt["outcome"] = self.outcome(oid)
            if opt.get("safety") is not None and not opt["safety"]["passed"]:
                continue
            o = opt["outcome"]
            obj = (o["water_loss_m3"]["expected"], o["pump_energy_kwh"]["expected"], o["unserved_demand_m3"])
            score = (WEIGHTS["water"] * obj[0] / w0 + WEIGHTS["energy"] * obj[1] / e0
                     + WEIGHTS["disruption"] * obj[2] / w0)
            rows.append({"id": oid, "objectives": obj, "score": round(float(score), 4)})
        for r in rows:
            r["pareto"] = not any(self._dominates(o["objectives"], r["objectives"]) for o in rows if o is not r)
        order = {"isolate_backfeed": 0, "isolate": 1, "combined": 2, "pump_trim": 3, "inspect": 4, "defer": 5,
                 "monitor": 6}
        rows.sort(key=lambda r: (r["score"], order.get(self.options[r["id"]]["kind"], 9), r["id"]))
        for i, r in enumerate(rows, start=1):
            opt = self.options[r["id"]]
            opt["pareto"], opt["score"], opt["rank"] = bool(r["pareto"]), r["score"], i
            r["rank"] = i
        return rows

    @staticmethod
    def _dominates(a: tuple, b: tuple, tol: float = 1e-4) -> bool:
        return all(x <= y + tol for x, y in zip(a, b)) and any(x < y - tol for x, y in zip(a, b))

    # --------------------------------------------------------- twin helpers
    def predict_first_step(self, oid: str) -> dict:
        return dict(self.evaluate(oid).first_step)

    def leak_vertex_served(self, oid: str, pipe_id: str) -> bool:
        state, speed = self.state_for(self.options[oid])
        return leak_node(pipe_id) in self.net.served_vertices(state, pump_on=speed > 0)
