"""Agent 2 — Response Planning Agent.

Objective: recommend the safest and most efficient response to a suspected
leak. The agent chooses which options to simulate and which to recommend; the
planner simulates them, the optimiser compares them and the deterministic
validator has the last word. Nothing here touches the plant: actions are only
applied later, after the operator approves.
"""
from __future__ import annotations

import json

import numpy as np
from pydantic import BaseModel, Field

from .. import config
from ..optimize.planner import NORMALISATION, WEIGHTS, LeakHypothesis, Planner
from ..safety.validator import validate
from .context import ToolContext
from .llm import build_model, want_llm
from .runtime import AgentLoop, LlmDecider, PolicyDecider, ToolSpec, lc_tools

AGENT_ID = "response_agent"
REASON = Field("", description="One short factual sentence for the operator log: why this call, now.")
HYDRAULIC_KINDS = ("isolate", "isolate_backfeed", "combined", "pump_trim")


# ───────────────────────────────────────────────────────── tool arguments ──

class AvailableArgs(BaseModel):
    reason: str = REASON


class ValveArgs(BaseModel):
    intervention_id: str | None = Field(None, description="id of a listed option; or compose your own below")
    close: list[str] = Field(default_factory=list, description="isolation valve ids to close")
    open: list[str] = Field(default_factory=list, description="normally-closed valve ids to open")
    reason: str = REASON


class PumpArgs(BaseModel):
    intervention_id: str | None = Field(None, description="id of a listed pump option; or give a speed")
    speed: float | None = Field(None, description="relative pump speed to simulate, e.g. 0.88")
    reason: str = REASON


class IdsArgs(BaseModel):
    intervention_ids: list[str] = Field(default_factory=list, description="option ids; empty = every option")
    reason: str = REASON


class ValidateArgs(BaseModel):
    intervention_id: str
    reason: str = REASON


class SubmitPlanArgs(BaseModel):
    recommended_id: str = Field(description="id of the option to recommend; it must have passed validate_safety")
    rationale: str = Field("", description="Two or three plain sentences grounded in the tool results.")
    tradeoffs: list[str] = Field(default_factory=list, description="Up to three short trade-off statements.")
    reason: str = REASON


# ───────────────────────────────────────────────────────────── session ──

class ResponseSession:
    def __init__(self, ctx: ToolContext, finding: dict, emitter_for=None):
        self.ctx = ctx
        self.net = ctx.net
        self.finding = finding
        valve_state, speed = ctx.known_state()
        rec = finding.get("recommendation", "gather_more")
        self.mode = {"plan_response": "plan", "no_action": "no_action"}.get(rec, "needs_investigation")
        hyps = []
        if self.mode != "no_action":
            leaks = [r for r in finding.get("ranking", []) if r["kind"] == "leak"]
            keep = [r for r in leaks[:3] if r["probability"] >= 0.03] or leaks[:1]
            for r in keep:
                pid, q = r["element_id"], r["best_magnitude_lps"]
                c = emitter_for(pid, q) if emitter_for else self._emitter(pid, q)
                hyps.append(LeakHypothesis(pid, c, r["probability"], q))
        self.planner = Planner(ctx.net, ctx.nominal, ctx.sim, hyps, ctx.now_min(), valve_state, speed)
        self.listed = False
        self.simulated: set = set()
        self.validated: dict = {}
        self.compared = False
        self.finished = False
        self.result: dict | None = None
        self.steps = 0
        self.submit_refusals = 0

    def _emitter(self, pipe_id: str, q: float) -> float:
        nom = self.ctx.nominal
        with nom.model.lock:
            nom.solve(self.ctx.now_min())
            p = max(nom.model.leak_node_pressure(pipe_id), 1.0)
        return float(q / np.sqrt(p))

    # ---------------------------------------------------------------- tools
    def _ids(self, ids: list) -> list:
        opts = self.planner.options
        if not ids:
            return [k for k in opts if k != "__baseline__"]
        return [i for i in ids if i in opts and i != "__baseline__"]

    def get_available_interventions(self, a: AvailableArgs) -> dict:
        pl, net = self.planner, self.net
        if not self.listed:
            if self.mode == "no_action":
                top = self.finding["ranking"][0] if self.finding.get("ranking") else None
                where = top["label"].replace("Demand surge at ", "") if top else "the building"
                pl._option("MONITOR", "monitor", "No intervention; notify facilities",
                           f"The investigation found metered consumption at {where}, not a leak. Keep service "
                           "untouched and let facilities confirm the unusual use.", [])
            elif self.mode == "needs_investigation":
                zone = self.finding["zone_ranking"][0]["zone"] if self.finding.get("zone_ranking") else "the building"
                pl._option("INSPECT", "inspect", f"Dispatch a crew to survey zone {zone}",
                           "The evidence is not conclusive. Send maintenance to survey the most likely zone "
                           "before any valve is operated.", [{"type": "dispatch", "target": zone,
                                                              "note": "survey, no hydraulic action"}])
                pl._option("MONITOR", "monitor", "No intervention, keep monitoring",
                           "Take no action in the twin and keep watching the readings.", [])
            else:
                pl.generate()
            self.listed = True
        opts = [pl.options[i] for i in self._ids([])]
        c = net.constraints
        return {
            "situation": {"mode": self.mode, "status": self.finding.get("status"),
                          "classification": self.finding.get("classification"),
                          "suspects": [{"pipe_id": h.pipe_id, "label": net.pipe_by_id[h.pipe_id]["label"],
                                        "probability": h.probability, "leak_lps": h.magnitude_lps}
                                       for h in pl.hyps]},
            "horizon_h": pl.horizon_h,
            "hard_constraints": {"min_service_pressure_m": c["min_service_pressure_m"],
                                 "max_pressure_m": c["max_pressure_m"], "max_velocity_mps": c["max_velocity_mps"],
                                 "pump_speed_range": [c["pump_speed_min"], c["pump_speed_max"]],
                                 "protected_groups": [net.node_by_id[d]["label"] for d in net.protected_nodes]},
            "current_pump_speed": pl.pump_speed,
            "options": [{"id": o["id"], "kind": o["kind"], "title": o["title"], "description": o["description"],
                         "actions": o["actions"]} for o in opts],
            "summary": f"{len(opts)} option{'s' if len(opts) != 1 else ''}: " + ", ".join(o["id"] for o in opts),
            "event_data": {"options": [o["id"] for o in opts]},
        }

    def _simulate(self, oid: str) -> dict:
        pl, net = self.planner, self.net
        opt = pl.options[oid]
        opt["outcome"] = pl.outcome(oid)
        self.simulated.add(oid)
        o, base = opt["outcome"], pl.baseline_outcome()
        first, first0 = pl.predict_first_step(oid), pl.predict_first_step("__baseline__")
        lost = [net.node_by_id[d]["label"] for d in o["affected_nodes"]]
        return {
            "id": oid, "title": opt["title"],
            "leak_lps": {"now": round(first0.get("leak_lps", 0.0), 4), "after": round(first.get("leak_lps", 0.0), 4)},
            "inflow_lps_after": round(first.get("inflow_lps", 0.0), 4),
            "pump_power_kw": {"now": round(first0.get("pump_power_kw", 0.0), 3),
                              "after": round(first.get("pump_power_kw", 0.0), 3)},
            "leak_isolated_probability": o["leak_isolated_probability"],
            "groups_without_supply": lost,
            "min_service_pressure_m": o["min_pressure_m"],
            "water_loss_m3": o["water_loss_m3"], "do_nothing_water_loss_m3": base["water_loss_m3"],
            "summary": (f"leak {first0.get('leak_lps', 0.0):.3f} to {first.get('leak_lps', 0.0):.3f} L/s, "
                        f"{len(lost)} group{'s' if len(lost) != 1 else ''} without supply, "
                        f"lowest service pressure {o['min_pressure_m']:.1f} m"),
            "event_data": {"id": oid, "leak_lps_after": round(first.get("leak_lps", 0.0), 4),
                           "affected_groups": len(lost), "min_pressure_m": o["min_pressure_m"],
                           "leak_isolated_probability": o["leak_isolated_probability"]},
        }

    def simulate_valve_action(self, a: ValveArgs) -> dict:
        pl, net = self.planner, self.net
        if a.intervention_id:
            if a.intervention_id not in pl.options:
                return {"error": f"unknown option {a.intervention_id!r}"}
            return self._simulate(a.intervention_id)
        if not a.close and not a.open:
            return {"error": "give an intervention_id, or valves to close or open"}
        unknown = [v for v in a.close + a.open if v not in net.valve_by_id]
        if unknown:
            return {"error": "these valves do not exist: " + ", ".join(unknown)}
        opt = pl.custom(a.close, a.open, None)
        return self._simulate(opt["id"])

    def simulate_pump_adjustment(self, a: PumpArgs) -> dict:
        pl = self.planner
        if a.intervention_id:
            if a.intervention_id not in pl.options:
                return {"error": f"unknown option {a.intervention_id!r}"}
            return self._simulate(a.intervention_id)
        if a.speed is None:
            return {"error": "give an intervention_id or a speed"}
        opt = pl.custom([], [], float(a.speed))
        return self._simulate(opt["id"])

    def evaluate_water_loss(self, a: IdsArgs) -> dict:
        pl = self.planner
        rows = []
        for oid in self._ids(a.intervention_ids):
            opt = pl.options[oid]
            opt["outcome"] = opt["outcome"] or pl.outcome(oid)
            o = opt["outcome"]
            rows.append({"id": oid, "water_loss_m3": o["water_loss_m3"], "delta_vs_do_nothing_m3": o["delta_water_m3"],
                         "leak_isolated_probability": o["leak_isolated_probability"]})
        base = pl.baseline_outcome()
        best = min(rows, key=lambda r: r["water_loss_m3"]["expected"]) if rows else None
        return {"horizon_h": pl.horizon_h, "do_nothing_m3": base["water_loss_m3"], "options": rows,
                "spread": "low/high are the range across the retained leak hypotheses",
                "summary": (f"do nothing loses {base['water_loss_m3']['expected']:.2f} m³ over {pl.horizon_h:.0f} h; "
                            f"best is {best['id']} at {best['water_loss_m3']['expected']:.2f} m³") if best else "",
                "event_data": {"do_nothing_m3": base["water_loss_m3"]["expected"],
                               "options": {r["id"]: r["water_loss_m3"]["expected"] for r in rows}}}

    def evaluate_pumping_energy(self, a: IdsArgs) -> dict:
        pl = self.planner
        rows = []
        for oid in self._ids(a.intervention_ids):
            opt = pl.options[oid]
            opt["outcome"] = opt["outcome"] or pl.outcome(oid)
            o = opt["outcome"]
            rows.append({"id": oid, "pump_energy_kwh": o["pump_energy_kwh"],
                         "delta_vs_do_nothing_kwh": o["delta_energy_kwh"]})
        base = pl.baseline_outcome()
        best = min(rows, key=lambda r: r["pump_energy_kwh"]["expected"]) if rows else None
        return {"horizon_h": pl.horizon_h, "do_nothing_kwh": base["pump_energy_kwh"], "options": rows,
                "model": "P = rho g Q H / (eta_pump(Q, speed) * eta_drive), integrated over the horizon",
                "embedded_energy_note": f"Upstream (desalination and supply) energy of lost water is not part of "
                                        f"the optimisation; at an assumed {config.EMBEDDED_ENERGY_KWH_PER_M3:.1f} "
                                        f"kWh/m³ the do-nothing loss embodies about "
                                        f"{base['water_loss_m3']['expected'] * config.EMBEDDED_ENERGY_KWH_PER_M3:.1f} kWh.",
                "summary": (f"do nothing uses {base['pump_energy_kwh']['expected']:.2f} kWh; lowest is "
                            f"{best['id']} at {best['pump_energy_kwh']['expected']:.2f} kWh") if best else "",
                "event_data": {"do_nothing_kwh": base["pump_energy_kwh"]["expected"],
                               "options": {r["id"]: r["pump_energy_kwh"]["expected"] for r in rows}}}

    def check_pressure_constraints(self, a: IdsArgs) -> dict:
        pl, c = self.planner, self.net.constraints
        rows = []
        for oid in self._ids(a.intervention_ids):
            opt = pl.options[oid]
            opt["outcome"] = opt["outcome"] or pl.outcome(oid)
            o = opt["outcome"]
            rows.append({"id": oid, "min_service_pressure_m": o["min_pressure_m"],
                         "at": o["min_pressure_node"], "max_pressure_m": o["max_pressure_m"],
                         "max_velocity_mps": o["max_velocity_mps"],
                         "service_pressure_ok": o["min_pressure_m"] >= c["min_service_pressure_m"] - 1e-6,
                         "max_pressure_ok": o["max_pressure_m"] <= c["max_pressure_m"] + 1e-6,
                         "velocity_ok": o["max_velocity_mps"] <= c["max_velocity_mps"] + 1e-6})
        bad = [r["id"] for r in rows if not (r["service_pressure_ok"] and r["max_pressure_ok"] and r["velocity_ok"])]
        return {"limits": {"min_service_pressure_m": c["min_service_pressure_m"],
                           "max_pressure_m": c["max_pressure_m"], "max_velocity_mps": c["max_velocity_mps"]},
                "options": rows,
                "summary": ("all options inside the pressure and velocity limits" if not bad
                            else "outside limits: " + ", ".join(bad)),
                "event_data": {"outside_limits": bad}}

    def validate_safety(self, a: ValidateArgs) -> dict:
        pl = self.planner
        if a.intervention_id not in pl.options or a.intervention_id == "__baseline__":
            return {"error": f"unknown option {a.intervention_id!r}"}
        opt = pl.options[a.intervention_id]
        result = validate(self.net, pl, opt)
        opt["safety"] = result
        if result["passed"]:
            opt["outcome"] = opt["outcome"] or pl.outcome(a.intervention_id)
        self.validated[a.intervention_id] = result
        self.compared = False
        out = {"id": a.intervention_id, "title": opt["title"], "passed": result["passed"],
               "checks": [{"id": ch["id"], "passed": ch["passed"], "detail": ch["detail"]} for ch in result["checks"]],
               "violations": result["violations"],
               "summary": ("passed all checks" if result["passed"] else result["violations"][0]),
               "event_data": {"id": a.intervention_id, "passed": result["passed"],
                              "failed_checks": [ch["id"] for ch in result["checks"] if not ch["passed"]]}}
        if not result["passed"]:
            out["rejected"] = True
        return out

    def compare_interventions(self, a: IdsArgs) -> dict:
        pl = self.planner
        ids = [i for i in self._ids(a.intervention_ids)]
        feasible = [i for i in ids if i in self.validated and self.validated[i]["passed"]]
        unvalidated = [i for i in ids if i not in self.validated]
        if not feasible:
            return {"error": "no option has passed validate_safety yet", "unvalidated": unvalidated}
        rows = pl.compare(feasible)
        self.compared = True
        table = []
        for r in rows:
            o = pl.options[r["id"]]["outcome"]
            table.append({"rank": r["rank"], "id": r["id"], "title": pl.options[r["id"]]["title"],
                          "pareto_efficient": r["pareto"], "score": r["score"],
                          "water_loss_m3": o["water_loss_m3"]["expected"],
                          "pump_energy_kwh": o["pump_energy_kwh"]["expected"],
                          "unserved_demand_m3": o["unserved_demand_m3"],
                          "affected_groups": len(o["affected_nodes"]),
                          "leak_isolated_probability": o["leak_isolated_probability"]})
        rejected = [{"id": i, "reason": self.validated[i]["violations"][0]}
                    for i in ids if i in self.validated and not self.validated[i]["passed"]]
        return {"objective": {"weights": WEIGHTS, "normalisation": NORMALISATION,
                              "note": "lower score is better; only options that passed safety are ranked"},
                "ranking": table, "rejected_by_safety": rejected, "not_yet_validated": unvalidated,
                "summary": f"best feasible: {table[0]['id']} (score {table[0]['score']:.3f}); "
                           f"{sum(1 for t in table if t['pareto_efficient'])} Pareto-efficient, "
                           f"{len(rejected)} rejected by safety",
                "event_data": {"ranking": [{"id": t["id"], "score": t["score"], "pareto": t["pareto_efficient"]}
                                           for t in table], "rejected": [r["id"] for r in rejected]}}

    def submit_plan(self, a: SubmitPlanArgs) -> dict:
        pl = self.planner
        oid = a.recommended_id
        if oid not in pl.options or oid == "__baseline__":
            return {"error": f"unknown option {oid!r}", "options": self._ids([])}
        if oid not in self.validated:
            self.validated[oid] = validate(self.net, pl, pl.options[oid])
            pl.options[oid]["safety"] = self.validated[oid]
        if not self.validated[oid]["passed"]:
            self.submit_refusals += 1
            return {"rejected": True, "error": f"{oid} failed safety validation and cannot be recommended",
                    "violations": self.validated[oid]["violations"],
                    "summary": f"{oid} cannot be recommended: {self.validated[oid]['violations'][0]}",
                    "event_data": {"id": oid, "passed": False}}
        self.result = self._build(oid, a.rationale, a.tradeoffs)
        self.finished = True
        return {"accepted": True, "recommended_id": oid, "status": self.result["status"],
                "summary": self.result["rationale"],
                "event_data": {"recommended_id": oid, "status": self.result["status"]}}

    # ------------------------------------------------------------ internals
    def force_finish(self, reason: str):
        """Close with the best validated option, or with monitoring if nothing was validated."""
        if self.finished:
            return
        pl = self.planner
        if not self.listed:
            self.get_available_interventions(AvailableArgs())
        ok = [i for i, r in self.validated.items() if r["passed"]]
        if not ok:
            pick = "MONITOR" if "MONITOR" in pl.options else self._ids([])[0]
            self.validated[pick] = validate(self.net, pl, pl.options[pick])
            pl.options[pick]["safety"] = self.validated[pick]
            ok = [pick]
        rows = pl.compare(ok)
        self.result = self._build(rows[0]["id"], "", [])
        self.finished = True

    def _build(self, oid: str, rationale: str, tradeoffs: list) -> dict:
        pl, net = self.planner, self.net
        ids = self._ids([])
        feasible = [i for i in ids if i in self.validated and self.validated[i]["passed"]]
        for i in feasible:
            pl.options[i]["outcome"] = pl.options[i]["outcome"] or pl.outcome(i)
        if feasible:
            pl.compare(feasible)
        base = pl.baseline_outcome()
        chosen = pl.options[oid]
        o = chosen["outcome"] or pl.outcome(oid)
        chosen["outcome"] = o
        status = {"plan": "recommended", "no_action": "no_action"}.get(self.mode, "needs_investigation")
        rejected = [{"id": i, "title": pl.options[i]["title"], "reason": self.validated[i]["violations"][0]}
                    for i in ids if i in self.validated and not self.validated[i]["passed"]]
        auto_rat, auto_tr = self._explain(oid, o, base, rejected, feasible)
        text = (rationale or "").strip()
        if not text or len(text) > 700:
            text = auto_rat
        extra = [t.strip() for t in (tradeoffs or []) if isinstance(t, str) and 0 < len(t.strip()) <= 240][:3]
        return {
            "status": status, "recommended_id": oid, "rationale": text,
            "tradeoffs": auto_tr + [t for t in extra if t not in auto_tr],
            "interventions": [pl.options[i] for i in ids], "baseline": base,
            "objective": {"weights": dict(WEIGHTS), "normalisation": NORMALISATION},
            "rejected": rejected, "steps": self.steps,
        }

    def _explain(self, oid, o, base, rejected, feasible) -> tuple:
        pl, net = self.planner, self.net
        chosen = pl.options[oid]
        n_aff = len(o["affected_nodes"])
        if self.mode == "no_action":
            return ("The investigation attributes the extra flow to metered consumption, not a leak, so no valve "
                    "or pump action is recommended. Facilities should confirm the unusual use."), []
        if self.mode == "needs_investigation":
            return ("The evidence does not localise a fault well enough to justify operating a valve. A survey of "
                    "the most likely zone is recommended before any hydraulic action."), []
        aff = ("every fixture group stays in service" if n_aff == 0 else
               f"{n_aff} fixture group{'s' if n_aff != 1 else ''} lose{'s' if n_aff == 1 else ''} supply "
               f"({', '.join(net.node_by_id[d]['label'] for d in o['affected_nodes'][:3])}"
               f"{' and more' if n_aff > 3 else ''})")
        rat = (f"{chosen['title']}. Over the next {pl.horizon_h:.0f} h the expected water loss falls from "
               f"{base['water_loss_m3']['expected']:.2f} to {o['water_loss_m3']['expected']:.2f} m³ and pump energy "
               f"goes from {base['pump_energy_kwh']['expected']:.2f} to {o['pump_energy_kwh']['expected']:.2f} kWh; "
               f"{aff}. Lowest service pressure stays at {o['min_pressure_m']:.1f} m against a minimum of "
               f"{net.constraints['min_service_pressure_m']:.0f} m.")
        if o["leak_isolated_probability"] > 0:
            rat += f" Probability that this cuts off the leak: {o['leak_isolated_probability']:.0%}."
        tr = []
        for i in feasible:
            if i == oid:
                continue
            alt = pl.options[i]
            ao = alt["outcome"]
            if not alt.get("pareto") and alt["kind"] not in ("pump_trim", "isolate", "isolate_backfeed"):
                continue
            tr.append(f"{alt['id']} ({alt['title']}): {ao['water_loss_m3']['expected']:.2f} m³ lost, "
                      f"{ao['pump_energy_kwh']['expected']:.2f} kWh, {ao['unserved_demand_m3']:.2f} m³ unserved"
                      f"{'' if alt.get('pareto') else ' (dominated)'}.")
            if len(tr) >= 3:
                break
        return rat, tr


# ──────────────────────────────────────────────────────────── tool specs ──

def response_tools(session: ResponseSession) -> list:
    pl = session.planner

    def name(oid):
        return pl.options[oid]["title"] if oid in pl.options else oid

    def acts(a: ValveArgs) -> str:
        if a.intervention_id:
            return f"{a.intervention_id} ({name(a.intervention_id)})"
        bits = []
        if a.close:
            bits.append("closing " + ", ".join(a.close))
        if a.open:
            bits.append("opening " + ", ".join(a.open))
        return " and ".join(bits) or "a valve action"

    def ids_text(a: IdsArgs) -> str:
        return ", ".join(a.intervention_ids) if a.intervention_ids else "every option"

    return [
        ToolSpec("get_available_interventions",
                 "List the candidate interventions for the suspected fault (from graph analysis of the valves), "
                 "with the situation, horizon and hard constraints.",
                 "intervention_simulator", AvailableArgs, ResponseSession.get_available_interventions,
                 lambda a: "Response Planning Agent asked which interventions are available",
                 lambda a, r: "Intervention simulator listed " + r.get("summary", "")),
        ToolSpec("simulate_valve_action",
                 "Simulate a valve intervention in the hydraulic model: a listed option, or your own set of valves "
                 "to close and open. Returns leak flow, groups without supply and service pressure.",
                 "intervention_simulator", ValveArgs, ResponseSession.simulate_valve_action,
                 lambda a: f"Response Planning Agent evaluated {acts(a)}",
                 lambda a, r: f"Intervention simulator: {r.get('id', '')} " + r.get("summary", "")),
        ToolSpec("simulate_pump_adjustment",
                 "Simulate a change of booster-pump speed: a listed option, or a relative speed of your choice.",
                 "intervention_simulator", PumpArgs, ResponseSession.simulate_pump_adjustment,
                 lambda a: ("Response Planning Agent evaluated " +
                            (f"{a.intervention_id} ({name(a.intervention_id)})" if a.intervention_id
                             else f"pump speed {a.speed}")),
                 lambda a, r: f"Intervention simulator: {r.get('id', '')} " + r.get("summary", "")),
        ToolSpec("evaluate_water_loss",
                 "Leaked volume over the repair horizon for the given options, against doing nothing.",
                 "optimizer", IdsArgs, ResponseSession.evaluate_water_loss,
                 lambda a: f"Response Planning Agent asked for the water loss of {ids_text(a)}",
                 lambda a, r: "Water-energy optimiser: " + r.get("summary", "")),
        ToolSpec("evaluate_pumping_energy",
                 "Booster-pump electrical energy over the repair horizon for the given options.",
                 "optimizer", IdsArgs, ResponseSession.evaluate_pumping_energy,
                 lambda a: f"Response Planning Agent asked for the pump energy of {ids_text(a)}",
                 lambda a, r: "Water-energy optimiser: " + r.get("summary", "")),
        ToolSpec("check_pressure_constraints",
                 "Lowest service pressure, highest pressure and highest velocity of the given options against "
                 "the limits.",
                 "safety_validation", IdsArgs, ResponseSession.check_pressure_constraints,
                 lambda a: f"Response Planning Agent checked pressure limits for {ids_text(a)}",
                 lambda a, r: "Pressure check: " + r.get("summary", "")),
        ToolSpec("validate_safety",
                 "Run the deterministic safety validator on one option. An option that fails can never be "
                 "recommended.",
                 "safety_validation", ValidateArgs, ResponseSession.validate_safety,
                 lambda a: f"Response Planning Agent sent {a.intervention_id} to the safety validator",
                 lambda a, r: (f"Safety validator passed {r.get('id')}" if r.get("passed")
                               else f"Safety validator rejected {r.get('id')}: " + r.get("summary", ""))),
        ToolSpec("compare_interventions",
                 "Rank the options that passed safety: Pareto set and weighted normalised score over water loss, "
                 "pump energy and unserved demand.",
                 "optimizer", IdsArgs, ResponseSession.compare_interventions,
                 lambda a: "Response Planning Agent asked for the comparison of feasible options",
                 lambda a, r: "Water-energy optimiser: " + r.get("summary", "")),
        ToolSpec("submit_plan",
                 "Recommend one option and finish. Refused if the option has not passed validate_safety.",
                 "response_agent", SubmitPlanArgs, ResponseSession.submit_plan,
                 lambda a: f"Response Planning Agent proposed {a.recommended_id}",
                 lambda a, r: (f"Plan ready for operator approval: {name(r.get('recommended_id'))}"
                               if r.get("accepted") else r.get("summary", "Plan refused"))),
    ]


# ───────────────────────────────────────────────────────────── policy ──

def response_policy(s: ResponseSession) -> list:
    pl = s.planner
    if not s.listed:
        return [{"name": "get_available_interventions", "args": {
            "reason": "See which responses the valve layout allows for the suspected fault."}}]
    ids = s._ids([])
    if s.mode != "plan":
        pick = "MONITOR" if s.mode == "no_action" else "INSPECT"
        if pick not in s.validated:
            return [{"name": "validate_safety", "args": {
                "intervention_id": pick, "reason": "Even a no-action plan goes through the validator."}}]
        return [{"name": "submit_plan", "args": {"recommended_id": pick, "rationale": "", "tradeoffs": [],
                                                  "reason": "No hydraulic action is justified by the findings."}}]
    todo = [i for i in ids if pl.options[i]["kind"] in HYDRAULIC_KINDS and i not in s.simulated]
    if todo:
        calls = []
        for i in todo:
            if pl.options[i]["kind"] == "pump_trim":
                calls.append({"name": "simulate_pump_adjustment", "args": {
                    "intervention_id": i, "reason": "Check what pressure management alone would achieve."}})
            else:
                calls.append({"name": "simulate_valve_action", "args": {
                    "intervention_id": i, "reason": "Check whether this cuts off the leak and who loses supply."}})
        return calls
    if any(pl.options[i]["outcome"] is None for i in ids):
        return [
            {"name": "evaluate_water_loss", "args": {"reason": "Compare leaked volume over the repair horizon."}},
            {"name": "evaluate_pumping_energy", "args": {"reason": "Compare pump energy over the same horizon."}},
            {"name": "check_pressure_constraints", "args": {"reason": "Screen every option against the pressure limits."}},
        ]
    pending = [i for i in ids if i not in s.validated]
    if pending:
        return [{"name": "validate_safety", "args": {
            "intervention_id": i, "reason": "Only validated options may be compared and recommended."}}
            for i in pending]
    if not s.compared:
        return [{"name": "compare_interventions", "args": {"reason": "Rank the feasible options on water, energy and disruption."}}]
    feasible = sorted((i for i in ids if s.validated[i]["passed"]), key=lambda i: pl.options[i]["rank"] or 99)
    best = feasible[0]
    return [{"name": "submit_plan", "args": {
        "recommended_id": best, "rationale": "", "tradeoffs": [],
        "reason": f"Best feasible option on the weighted objective (score {pl.options[best]['score']:.3f})."}}]


SYSTEM_PROMPT = """You are the Response Planning Agent of AquaDetect X. You work on a simulated cold-water network \
of a 12-level building. The Leak Investigation Agent has handed you its findings.

Your objective: recommend the safest and most efficient response. Efficient means little water lost, little \
pump energy and little disruption to the people in the building, over the next {horizon:.0f} hours.

How to work
- Nothing you do changes the building. You simulate options; an operator approves or rejects your recommendation.
- Start from get_available_interventions. Simulate every option that could matter (valve actions, pump \
adjustments, and combinations you compose yourself), then compare water loss, pump energy and pressure.
- Every option you might recommend has to pass validate_safety. The validator is deterministic and final: if \
it rejects an option, revise the plan and choose or compose another one. Never argue with it.
- If the findings say the anomaly is metered consumption, recommend no intervention. If they are inconclusive, \
recommend an inspection rather than a valve action.
- Finish with submit_plan: the option id, a short rationale grounded in the tool results, and the trade-offs \
against the alternatives. State no number that a tool did not return.
- Give every call a one-sentence `reason` for the operator log. You have {max_steps} steps.

You may call several independent tools in one turn."""


def run_response(ctx: ToolContext, finding: dict, emitter_for=None, engine_mode: str | None = None) -> tuple:
    """Run the agent. Returns (ResponsePlan dict, session, engine mode actually used)."""
    session = ResponseSession(ctx, finding, emitter_for)
    tools = response_tools(session)
    policy = PolicyDecider(response_policy, session)
    mode = engine_mode or ("llm" if want_llm() else "policy")
    used = {"mode": mode, "fallback": None}
    decider = policy
    if mode == "llm":
        def on_fallback(msg: str):
            used["mode"], used["fallback"] = "policy", msg
            ctx.emit(node="response_agent", actor=AGENT_ID, type="error", status="failed",
                     title="Language model unavailable; the built-in policy took over", detail=msg)
        try:
            model = build_model().bind_tools(lc_tools(tools))
            decider = LlmDecider(model, SYSTEM_PROMPT.format(horizon=config.REPAIR_HORIZON_H,
                                                             max_steps=config.RESPONSE_MAX_STEPS),
                                 policy, on_fallback)
        except Exception as exc:  # noqa: BLE001
            on_fallback(f"{type(exc).__name__}: {exc}"[:300])
    loop = AgentLoop(agent_id=AGENT_ID, agent_node="response_agent", tools=tools, session=session,
                     decider=decider, emit=ctx.emit, max_steps=config.RESPONSE_MAX_STEPS, finish_tool="submit_plan")
    kickoff = "Investigation findings:\n" + json.dumps({
        "status": finding.get("status"), "classification": finding.get("classification"),
        "classification_probability": finding.get("classification_probability"),
        "conclusion": finding.get("conclusion"), "recommendation": finding.get("recommendation"),
        "ranking": finding.get("ranking", [])[:4], "zone_ranking": finding.get("zone_ranking", [])[:3],
        "stop_reason": finding.get("stop_reason")}, separators=(",", ":"))
    loop.run(kickoff)
    if not session.finished:
        session.force_finish("error")
    session.result["steps"] = session.steps
    return session.result, session, used
