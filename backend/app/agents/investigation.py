"""Agent 1 — Leak Investigation Agent.

Objective: find the most plausible fault and decide which extra evidence is
worth its cost. The agent chooses tool calls; `InferenceEngine` does the
arithmetic. The hidden fault never reaches this module: observations come from
the gateway, hydraulics from the nominal model.
"""
from __future__ import annotations

import datetime as dt
import json
from typing import Literal

from pydantic import BaseModel, Field

from .. import config
from ..inference.engine import InferenceEngine
from .context import ToolContext
from .llm import build_model, want_llm
from .runtime import AgentLoop, LlmDecider, PolicyDecider, ToolSpec, lc_tools

AGENT_ID = "investigation_agent"
WIDE_POSTERIOR_BITS = 2.5     # above this the policy asks for two readings per round
REASON = Field("", description="One short factual sentence for the operator log: why this call, now.")


# ───────────────────────────────────────────────────────── tool arguments ──

class TopologyArgs(BaseModel):
    scope: Literal["summary", "zone", "level"] = Field("summary", description="summary of the whole network, "
                                                         "or the elements of one zone or one level")
    zone: str | None = Field(None, description='zone id such as "L07-B", "RB-S2" or "ROOF" (scope="zone")')
    level: str | None = Field(None, description='level id such as "L07" (scope="level")')
    reason: str = REASON


class ReadingsArgs(BaseModel):
    reason: str = REASON


class BaselineArgs(BaseModel):
    sensor_ids: list[str] = Field(default_factory=list, description="telemetry sensor ids; empty = all")
    reason: str = REASON


class SimulateArgs(BaseModel):
    pipes: list[str] = Field(default_factory=list, description="explicit pipe ids to test as leak locations")
    riser: Literal["A", "B", "C", "D"] | None = Field(None, description="test everything hanging off this riser "
                                                       "side (A, B in Tower B; C, D in Tower A)")
    levels: list[str] = Field(default_factory=list, description='restrict to these levels, e.g. ["L06","L07"]')
    zone: str | None = Field(None, description="restrict to one zone id")
    all: bool = Field(False, description="test every leak-candidate pipe in the building")
    include_demand_surges: bool = Field(True, description="also test a legitimate demand surge at the fixture "
                                                           "groups in the selection")
    reason: str = REASON


class CompareArgs(BaseModel):
    hypothesis_ids: list[str] = Field(description='2-4 hypothesis ids such as "leak:P-07-D3" or "surge:D-07-3"')
    reason: str = REASON


class RankArgs(BaseModel):
    top_n: int = Field(8, ge=1, le=20)
    reason: str = REASON


class GainArgs(BaseModel):
    top_n: int = Field(8, ge=1, le=25)
    reason: str = REASON


class RequestArgs(BaseModel):
    sensor_id: str = Field(description="id of an on-demand measurement point, as listed by the tools")
    skip_if_uninformative: bool = Field(False, description="when several readings are requested in one turn: "
                                        "skip this one at no cost if an earlier reading has already made it "
                                        "uninformative")
    reason: str = REASON


class SubmitArgs(BaseModel):
    conclusion: str = Field(description="Two or three plain sentences: what the evidence supports and how "
                                        "sure it is. State no number that a tool did not return.")
    reason: str = REASON


# ───────────────────────────────────────────────────────────── session ──

class InvestigationSession:
    def __init__(self, ctx: ToolContext, anomaly: dict):
        self.ctx = ctx
        self.net = ctx.net
        self.anomaly = anomaly
        window = ctx.gateway.window
        if window is None:
            raise RuntimeError("the evidence window must be frozen before an investigation starts")
        self.engine = InferenceEngine(ctx.net, ctx.nominal, ctx.sim, ctx.baseline, window)
        self.budget = float(config.INVESTIGATION_BUDGET_MIN)
        self.cost = 0.0
        self.measurements: list = []
        self.history: list = []
        self.initial_entropy: float | None = None
        self.finished = False
        self.result: dict | None = None
        self.steps = 0
        self.observed = False
        self.rank_fresh = False
        self.gain: list | None = None       # last information-gain table, valid until the posterior changes
        self.gain_reported = False          # the agent has seen the table for the current posterior
        self.widened = False
        self.compared = False
        self.final_ranked = False

    # ---------------------------------------------------------------- tools
    def get_network_topology(self, a: TopologyArgs) -> dict:
        net = self.net
        if a.scope == "zone" or (a.zone and a.scope == "summary"):
            zone = a.zone or ""
            pipes = [p for p in net.pipes if p["zone"] == zone and p["leak_candidate"]]
            if not pipes:
                return {"error": f"unknown or empty zone {zone!r}"}
            return {
                "zone": zone,
                "pipes": [{"id": p["id"], "kind": p["kind"], "label": p["label"], "length_m": p["length"]} for p in pipes],
                "fixture_groups": [{"id": n["id"], "label": n["label"], "protected": n["demand"]["protected"]}
                                   for n in net.nodes if n["kind"] == "demand" and n["zone"] == zone],
                "on_demand_points": [{"id": s["id"], "label": s["label"], "cost_min": s["cost_min"]}
                                     for s in net.on_demand if s["zone"] == zone],
                "summary": f"{zone}: {len(pipes)} candidate pipes",
            }
        if a.scope == "level":
            lv = net._norm_level(a.level or "")
            zones = sorted({p["zone"] for p in net.pipes if p["level"] == lv and p["leak_candidate"]})
            if not zones:
                return {"error": f"unknown level {a.level!r}"}
            return {"level": lv, "zones": zones,
                    "pipes": [p["id"] for p in net.pipes if p["level"] == lv and p["leak_candidate"]],
                    "summary": f"{lv}: zones {', '.join(zones)}"}
        kinds: dict = {}
        for p in net.pipes:
            if p["leak_candidate"]:
                kinds[p["kind"]] = kinds.get(p["kind"], 0) + 1
        classes: dict = {}
        for s in net.on_demand:
            c = classes.setdefault(s["class"], {"count": 0, "cost_min": s["cost_min"], "example": s["id"],
                                                "measures": s["kind"]})
            c["count"] += 1
        return {
            "layout": "One booster pump in the basement feeds the whole block from a header. Tower B (the campus) "
                      "has riser A (core side) and riser B (far end); Tower A, the other wing, has riser C (core "
                      "side) and riser D (far end), fed through the basement under the core. In each tower the "
                      "two riser heads are joined by a roof tie, so its risers form a loop. Each level of Tower B "
                      "has side A (feed from riser A, branches D1 and D4, a cross-connection that is normally "
                      "closed at side B) and side B (feed from riser B, branches D2 and D3). Tower A mirrors it: "
                      "side C (branches D5 and D8, cross-connection to side D) and side D (branches D6 and D7).",
            "levels": [lv["id"] for lv in net.levels],
            "zones": {"per level": "L<nn>-A, L<nn>-B (Tower B) and L<nn>-C, L<nn>-D (Tower A)",
                      "riser sections": "R<A|B|C|D>-S0..S3 (S0 basement-L02, S1 L03-L05, S2 L06-L08, "
                      "S3 L09-roof)", "roof ties": "ROOF (Tower B) and ROOF-CD (Tower A)"},
            "leak_candidate_pipes": len(net.leak_pipes),
            "candidates_by_kind": kinds,
            "fixture_groups": len(net.demand_nodes),
            "telemetry": [{"id": s["id"], "label": s["label"], "kind": s["kind"]} for s in net.telemetry],
            "on_demand_point_classes": classes,
            "pipe_ids": "P-R<A|B|C|D>-<nn> riser segment arriving at level nn; P-<nn>-C<A|B|C|D> feed; "
                        "P-<nn>-D<1..8> branch; P-<nn>-XC cross-connection in Tower B, P-<nn>-XCD in Tower A; "
                        "P-XT-<A|B|C|D> roof tie",
            "summary": f"{len(net.leak_pipes)} candidate pipes, {len(net.demand_nodes)} fixture groups, "
                       f"{len(net.telemetry)} telemetry sensors, {len(net.on_demand)} on-demand points",
        }

    def get_sensor_readings(self, a: ReadingsArgs) -> dict:
        rows = self.engine.reading_table()
        self.observed = True
        w = self.engine.window
        big = sorted(rows, key=lambda r: -abs(r["z"]))[:3]
        return {
            "window": {"start_min": w.start_min, "end_min": w.end_min, "ticks": w.ticks,
                       "note": "values are means over the frozen evidence window; expected = no-fault model"},
            "readings": rows,
            "summary": "; ".join(f"{r['label']} {r['residual']:+.3f} {r['unit']} (z {r['z']:+.1f})" for r in big),
            "event_data": {"largest": [{"sensor_id": r["sensor_id"], "residual": r["residual"], "z": r["z"]}
                                       for r in big]},
        }

    def get_historical_baseline(self, a: BaselineArgs) -> dict:
        net, base, eng = self.net, self.ctx.baseline, self.engine
        want = set(a.sensor_ids)
        k = base.k(eng.t_end)
        rows = []
        for j, s in enumerate(net.telemetry):
            if want and s["id"] not in want:
                continue
            ci = net.sensor_index[s["id"]]
            obs = eng.raw_observed[ci]
            exp = float(eng.mu0[ci] + base.bias[k][j])
            sd = float(base.std[k][j] / (eng.K ** 0.5))
            rows.append({"sensor_id": s["id"], "label": s["label"], "unit": s["unit"],
                         "historical_expected": round(exp, 4), "historical_sd_of_window_mean": round(sd, 4),
                         "observed": round(obs, 4), "deviation_sd": round((obs - exp) / sd, 2)})
        an = self.anomaly
        return {
            "basis": f"{base.days} simulated days of normal operation at this time of day",
            "detector": {"method": an["method"], "score": an["score"], "threshold": an["threshold"],
                         "percentile_of_normal_history": an["confidence"]},
            "sensors": rows,
            "summary": f"Detector score {an['score']:.1f} against a threshold of {an['threshold']:.1f}",
        }

    def simulate_leak_candidate(self, a: SimulateArgs) -> dict:
        net, eng = self.net, self.engine
        levels = [net._norm_level(x) for x in a.levels]
        pipes = net.select_pipes(a.pipes, a.riser, levels, a.zone, None, a.all)
        bad = [p for p in a.pipes if p not in net.pipe_by_id]
        roof = net.roof_zone_of(a.riser) if a.riser and not levels and not a.zone else None
        if roof:
            pipes = list(dict.fromkeys(pipes + net.select_pipes(zone=roof)))     # the roof tie belongs to both
        nodes = []
        if a.include_demand_surges:
            nodes = net.select_demand_nodes(None, a.riser, levels, a.zone, a.all)
            if roof:
                nodes = list(dict.fromkeys(nodes + net.select_demand_nodes(zone=roof)))
            if a.pipes and not (a.riser or levels or a.zone or a.all):
                nodes = [p["to"] for p in net.pipes if p["id"] in a.pipes and p["to"] in net.demand_index]
        if not pipes and not nodes:
            return {"error": "the selection matches no leak-candidate pipe", "unknown_pipes": bad}
        before = eng.simulations
        out = eng.simulate(pipes=pipes, nodes=nodes)
        self.rank_fresh = False
        self.gain = None
        self.gain_reported = False
        un = eng.untested()
        return {
            "added_hypotheses": len(out["added"]), "leak_candidates_in_selection": len(pipes),
            "surge_candidates_in_selection": len(nodes), "total_hypotheses": out["total"],
            "hydraulic_solves": eng.simulations - before,
            "untested_pipes": len(un["leak"]), "untested_fixture_groups": len(un["demand_surge"]),
            "prior_coverage": round(eng.coverage(), 3), "unknown_pipes": bad,
            "summary": f"{eng.simulations - before} hydraulic solves, {out['total']} hypotheses now simulated",
            "event_data": {"added": len(out["added"]), "total": out["total"], "solves": eng.simulations - before},
        }

    def rank_leak_candidates(self, a: RankArgs) -> dict:
        eng = self.engine
        if not eng.candidates:
            return {"error": "no hypothesis has been simulated yet; call simulate_leak_candidate first"}
        ranking = eng.ranking(a.top_n)
        post = eng.posterior()
        cls, pc = eng.classification()
        self.rank_fresh = True
        if self.initial_entropy is None:
            self.initial_entropy = post["entropy"]
            self._record("telemetry only")
        self._publish()
        un = eng.untested()
        top = ranking[0]
        return {
            "ranking": ranking, "zone_ranking": eng.zone_ranking(5), "entropy_bits": round(post["entropy"], 3),
            "classification": {"most_likely": cls, "probability": round(pc, 4)},
            "explained": post["explained"],
            "fit_note": "explained=false means no simulated hypothesis fits the readings (chi-square p < 0.001); "
                        "widen the candidate set" if not post["explained"] else "best hypothesis fits the readings",
            "hypotheses_simulated": len(eng.candidates),
            "untested_pipes": len(un["leak"]), "untested_fixture_groups": len(un["demand_surge"]),
            "summary": f"{top['label']} {top['probability']:.2f}; entropy {post['entropy']:.2f} bits",
            "event_data": {"top": [{"id": r["id"], "probability": r["probability"]} for r in ranking[:3]],
                           "entropy_bits": round(post["entropy"], 3), "explained": post["explained"]},
        }

    def estimate_information_gain(self, a: GainArgs) -> dict:
        eng = self.engine
        if not eng.candidates:
            return {"error": "no hypothesis has been simulated yet; call simulate_leak_candidate first"}
        gain = self._gain()
        self.gain_reported = True
        remaining = self.budget - self.cost
        rows = [{**g, "affordable": g["cost_min"] <= remaining + 1e-9} for g in gain[:a.top_n]]
        best = next((g for g in gain if g["cost_min"] <= remaining + 1e-9), None)
        return {
            "method": "expected reduction of posterior entropy over fault elements (mutual information), bits",
            "entropy_bits": round(eng.entropy(), 3), "budget_remaining_min": round(remaining, 1),
            "min_useful_bits": config.MIN_USEFUL_EIG_BITS, "points_evaluated": len(gain),
            "candidates": rows,
            "summary": (f"best: {best['label']} ({best['eig_bits']:.2f} bits for {best['cost_min']:.0f} min)"
                        if best else "no affordable point left"),
            "event_data": {"best": [{"sensor_id": g["sensor_id"], "eig_bits": g["eig_bits"],
                                     "cost_min": g["cost_min"]} for g in gain[:3]]},
        }

    def request_available_measurement(self, a: RequestArgs) -> dict:
        net, eng, gate = self.net, self.engine, self.ctx.gateway
        s = net.sensor_by_id.get(a.sensor_id)
        if s is None or s["mode"] != "on_demand":
            return {"error": f"{a.sensor_id!r} is not an available on-demand measurement point"}
        ci = net.sensor_index[a.sensor_id]
        if ci in eng.observed:
            return {"error": f"{a.sensor_id} was already read", "value": round(eng.raw_observed[ci], 4)}
        remaining = self.budget - self.cost
        if s["cost_min"] > remaining + 1e-9:
            return {"error": f"over budget: {s['label']} costs {s['cost_min']:.0f} min, "
                             f"{remaining:.0f} min remain"}
        gain_row = next((g for g in self._gain() if g["sensor_id"] == a.sensor_id), None) if eng.candidates else None
        if a.skip_if_uninformative and gain_row is not None and not _useful(gain_row):
            return {"skipped": True, "sensor_id": a.sensor_id, "label": s["label"], "cost_min": 0.0,
                    "eig_bits_now": gain_row["eig_bits"],
                    "summary": f"not read: after the previous reading it would add only "
                               f"{gain_row['eig_bits']:.2f} bits",
                    "event_data": {"sensor_id": a.sensor_id, "skipped": True}}
        h_before = eng.entropy()
        if self.initial_entropy is None and eng.candidates:
            self.initial_entropy = h_before
            self._record("telemetry only")
        reading = gate.read_on_demand(a.sensor_id)
        eng.add_observation(ci, reading.value)
        self.cost += reading.cost_min
        self.gain = None
        self.gain_reported = False
        h_after = eng.entropy()
        rec = {
            "sensor_id": a.sensor_id, "label": s["label"], "kind": s["kind"], "unit": s["unit"],
            "value": round(reading.value, 4), "expected_no_fault": round(float(eng.mu0[ci]), 4),
            "eig_bits": gain_row["eig_bits"] if gain_row else 0.0, "cost_min": reading.cost_min,
            "entropy_before_bits": round(h_before, 3), "entropy_after_bits": round(h_after, 3),
            "reason": a.reason or "", "requested_at": _now_iso(),
        }
        self.measurements.append(rec)
        self._record(f"after {a.sensor_id}")
        self._publish()
        ranking = eng.ranking(3) if eng.candidates else []
        post = eng.posterior()
        return {
            "sensor_id": a.sensor_id, "label": s["label"], "value": rec["value"], "unit": s["unit"],
            "expected_no_fault": rec["expected_no_fault"], "cost_min": reading.cost_min,
            "budget_remaining_min": round(self.budget - self.cost, 1),
            "entropy_bits": {"before": rec["entropy_before_bits"], "after": rec["entropy_after_bits"]},
            "top_after": ranking, "explained": post.get("explained", True),
            "summary": f"read {rec['value']:.3f} {s['unit']} (no-fault {rec['expected_no_fault']:.3f}); "
                       f"entropy {h_before:.2f} to {h_after:.2f} bits",
            "event_data": {"sensor_id": a.sensor_id, "value": rec["value"],
                           "expected_no_fault": rec["expected_no_fault"],
                           "entropy_before_bits": rec["entropy_before_bits"],
                           "entropy_after_bits": rec["entropy_after_bits"], "cost_min": reading.cost_min},
        }

    def compare_hypotheses(self, a: CompareArgs) -> dict:
        out = self.engine.compare(a.hypothesis_ids)
        if not out["hypotheses"]:
            return {"error": "none of these hypotheses has been simulated", "known_example": next(iter(self.engine.candidates), None)}
        self.compared = True
        sens = out["sensors"]
        sep = max(sens, key=lambda r: r["separation_sigma"]) if sens else None
        out["summary"] = (f"largest separation on {sep['sensor_id']}: {sep['separation_sigma']:.1f} sigma"
                          if sep else "no sensors compared")
        out["event_data"] = {"hypotheses": [h["id"] for h in out["hypotheses"]],
                             "most_separating": sep["sensor_id"] if sep else None}
        return out

    def submit_findings(self, a: SubmitArgs) -> dict:
        st = self.assess()
        if not st["can_stop"]:
            return {"error": "cannot stop yet: " + st["why"], "next": st.get("next")}
        self.result = self._build(st["stop_reason"], a.conclusion)
        self.finished = True
        return {"accepted": True, "status": self.result["status"], "stop_reason": st["stop_reason"],
                "recommendation": self.result["recommendation"], "summary": self.result["conclusion"],
                "event_data": {"status": self.result["status"], "stop_reason": st["stop_reason"],
                               "recommendation": self.result["recommendation"]}}

    # ------------------------------------------------------------ internals
    def _gain(self) -> list:
        if self.gain is None:
            self.gain = self.engine.information_gain()
        return self.gain

    def _record(self, after: str):
        eng = self.engine
        self.history.append({"step": len(self.history), "after": after, "entropy_bits": round(eng.entropy(), 3),
                             "top": [{"id": r["id"], "label": r["label"], "probability": r["probability"]}
                                     for r in eng.ranking(3)]})

    def _publish(self):
        """Tell the twin what the agent currently believes (never anything about the plant)."""
        eng = self.engine
        suspects = {r["element_id"]: r["probability"] for r in eng.ranking(8) if r["probability"] >= 0.01}
        self.ctx.on_belief({"suspects": suspects, "measured_points": [m["sensor_id"] for m in self.measurements],
                            "best_fit": eng.best_fit_fault()})

    def suspect_side(self) -> str | None:
        """Riser side whose base flow deviates most, or None when it is not clear-cut."""
        z = {r["sensor_id"]: r["z"] for r in self.engine.reading_table()}
        flows = {side: z.get(f"FT-R{side}", 0.0) for side in self.net.riser_sides}
        side = max(flows, key=lambda s: flows[s])
        if flows[side] < 3.0:
            return None
        return side

    def assess(self) -> dict:
        """Which stopping condition holds, if any. The runtime enforces this for both engines."""
        eng = self.engine
        if not eng.candidates:
            return {"can_stop": False, "why": "no hypothesis has been simulated", "next": "simulate_leak_candidate"}
        post = eng.posterior()
        un = eng.untested()
        untested = len(un["leak"]) + len(un["demand_surge"])
        if not post["explained"] and untested:
            return {"can_stop": False, "why": "no simulated hypothesis explains the readings and candidates remain "
                                              "untested", "next": "simulate_leak_candidate with all=true"}
        ranking = eng.ranking(2)
        top = ranking[0]
        if top["probability"] >= config.DECISIVE_ELEMENT_P:
            return {"can_stop": True, "stop_reason": "confident"}
        remaining = self.budget - self.cost
        gain = self._gain()
        useful = [g for g in gain if _useful(g)]
        affordable = [g for g in useful if g["cost_min"] <= remaining + 1e-9]
        if top["probability"] >= config.CONFIDENT_ELEMENT_P and not any(
                g["eig_bits"] >= config.WORTHWHILE_EIG_BITS for g in affordable):
            return {"can_stop": True, "stop_reason": "confident"}
        zone = eng.zone_ranking(1)[0]
        unread = [g["sensor_id"] for g in gain if g["cost_min"] <= remaining + 1e-9]
        if zone["probability"] >= config.CONFIDENT_ZONE_P and self._zone_irreducible(zone["zone"], unread):
            # the fault is pinned to one zone and nothing available can split the candidates inside it
            return {"can_stop": True, "stop_reason": "irreducible"}
        if affordable:
            return {"can_stop": False, "why": f"an informative measurement is affordable "
                                              f"({affordable[0]['label']}, {affordable[0]['eig_bits']:.2f} bits)",
                    "next": f"request_available_measurement {affordable[0]['sensor_id']}"}
        if untested:
            return {"can_stop": False, "why": "the top candidate is not confident and part of the network has not "
                                              "been simulated", "next": "simulate_leak_candidate with all=true"}
        if useful:
            return {"can_stop": True, "stop_reason": "budget"}
        if len(ranking) > 1 and eng.indistinguishable(ranking[0]["id"], ranking[1]["id"], unread):
            return {"can_stop": True, "stop_reason": "irreducible"}
        if zone["probability"] >= config.CONFIDENT_ZONE_P:
            return {"can_stop": True, "stop_reason": "confident"}
        return {"can_stop": True, "stop_reason": "no_informative_measurement"}

    def _zone_irreducible(self, zone: str, unread: list) -> bool:
        """True when the plausible candidates inside `zone` predict the same reading at every unread point."""
        eng = self.engine
        inside = [r for r in eng.ranking(12) if r["zone"] == zone and r["probability"] >= 0.03][:5]
        if len(inside) < 2:
            return False
        return all(eng.indistinguishable(a["id"], b["id"], unread)
                   for i, a in enumerate(inside) for b in inside[i + 1:])

    def force_finish(self, reason: str):
        if not self.finished:
            self.result = self._build(reason, None)
            self.finished = True

    def _build(self, stop_reason: str, conclusion: str | None) -> dict:
        """Assemble the InvestigationResult from engine state. Numbers never come from a model's prose."""
        eng = self.engine
        if not eng.candidates:
            return {
                "status": "inconclusive", "classification": "undetermined", "classification_probability": 0.0,
                "conclusion": "The investigation ended before any hypothesis was simulated.",
                "ranking": [], "zone_ranking": [], "entropy_bits": {"initial": 0.0, "final": 0.0},
                "hypotheses_tested": 0, "simulations_run": eng.simulations, "measurements": self.measurements,
                "cost_min": round(self.cost, 1), "budget_min": self.budget, "stop_reason": stop_reason,
                "recommendation": "gather_more", "posterior_history": self.history, "steps": self.steps}
        post = eng.posterior()
        ranking = eng.ranking(8)
        zones = eng.zone_ranking(6)
        cls, pc = eng.classification()
        top = ranking[0]
        explained = post["explained"]
        if cls == "demand_surge":
            if pc >= 0.8 and explained:
                status, rec = "no_leak", "no_action"
            else:
                status, rec = "inconclusive", "gather_more"
        elif not explained:
            status, rec = "inconclusive", "gather_more"
        elif top["probability"] >= config.CONFIDENT_ELEMENT_P:
            status, rec = "localized", "plan_response"
        elif zones[0]["probability"] >= 0.6:
            status, rec = "ambiguous", "plan_response"
        else:
            status, rec = "inconclusive", "gather_more"
        auto = self._conclusion(status, ranking, zones, cls, pc)
        text = (conclusion or "").strip()
        overclaim = any(w in text.lower() for w in ("certain", "definitely", "confirmed", "100%", "guaranteed"))
        if not text or len(text) > 700 or (overclaim and top["probability"] < 0.99):
            text = auto
        if self.initial_entropy is None:
            self.initial_entropy = post["entropy"]
        return {
            "status": status, "classification": cls, "classification_probability": round(pc, 4),
            "conclusion": text, "ranking": ranking, "zone_ranking": zones,
            "entropy_bits": {"initial": round(self.initial_entropy, 3), "final": round(post["entropy"], 3)},
            "hypotheses_tested": len(eng.candidates), "simulations_run": eng.simulations,
            "measurements": self.measurements, "cost_min": round(self.cost, 1), "budget_min": self.budget,
            "stop_reason": stop_reason, "recommendation": rec, "posterior_history": self.history,
            "steps": self.steps,
        }

    def _conclusion(self, status, ranking, zones, cls, pc) -> str:
        top = ranking[0]
        n = len(self.measurements)
        used = f"{n} on-demand reading{'s' if n != 1 else ''} used, {self.cost:.0f} of {self.budget:.0f} technician-minutes."
        if status == "no_leak":
            return (f"The extra flow is metered consumption: {_lc(top['label'])} "
                    f"(posterior {top['probability']:.0%}, about {top['best_magnitude_lps']:.2f} L/s). "
                    f"This is not a leak, so no intervention is warranted. {used}")
        if status == "localized":
            return (f"Most plausible fault: {_lc(top['label'])} ({top['element_id']}), posterior "
                    f"{top['probability']:.0%}, about {top['best_magnitude_lps']:.2f} L/s. {used}")
        if status == "ambiguous":
            alt = ranking[1] if len(ranking) > 1 else None
            s = (f"The fault is in zone {zones[0]['zone']} (posterior {zones[0]['probability']:.0%}), but the "
                 f"available evidence does not separate {top['element_id']} ({top['probability']:.0%})")
            if alt:
                s += f" from {alt['element_id']} ({alt['probability']:.0%})"
            return s + f". Estimated size {top['best_magnitude_lps']:.2f} L/s. {used}"
        return (f"The evidence is not conclusive: the best explanation is {_lc(top['label'])} at "
                f"{top['probability']:.0%}, with {cls.replace('_', ' ')} at {pc:.0%}. More evidence is needed. {used}")


def _now_iso() -> str:
    return dt.datetime.now(dt.timezone.utc).isoformat(timespec="milliseconds")


def _useful(g: dict) -> bool:
    """A reading is worth requesting when it is informative in absolute terms and for its cost."""
    return (g["eig_bits"] >= config.MIN_USEFUL_EIG_BITS
            and g["bits_per_min"] >= config.MIN_USEFUL_BITS_PER_MIN)


def _lc(label: str) -> str:
    """Lower-case only the leading letter ("Leak on L07 ..." becomes "leak on L07 ...")."""
    return label[:1].lower() + label[1:]


# ──────────────────────────────────────────────────────────── tool specs ──

def _sel_text(a: SimulateArgs, net) -> str:
    if a.all:
        return "every candidate pipe in the building"
    bits = []
    if a.pipes:
        bits.append(f"{len(a.pipes)} named pipe{'s' if len(a.pipes) != 1 else ''}" if len(a.pipes) > 2
                    else " and ".join(a.pipes))
    if a.zone:
        bits.append(f"zone {a.zone}")
    if a.levels:
        lv = [net._norm_level(x) for x in a.levels]
        bits.append("levels " + ", ".join(lv) if len(lv) > 1 else f"level {lv[0]}")
    if a.riser:
        bits.append(f"riser {a.riser} side")
    return " on ".join(bits) if bits else "the selection"


def investigation_tools(session: InvestigationSession) -> list:
    net = session.net
    label = net.element_label
    return [
        ToolSpec("get_network_topology",
                 "Compact description of the network: layout, zones, candidate counts, telemetry and on-demand "
                 "point classes. Use scope='zone' or 'level' to list the elements of one area.",
                 "hypothesis_simulator", TopologyArgs, InvestigationSession.get_network_topology,
                 lambda a: ("Investigation Agent read the network topology" if a.scope == "summary" and not a.zone
                            else f"Investigation Agent listed the elements of {a.zone or a.level}"),
                 lambda a, r: "Topology returned: " + r.get("summary", "")),
        ToolSpec("get_sensor_readings",
                 "Window-mean readings of the telemetry sensors and of every on-demand point read so far, with "
                 "the no-fault model expectation, residual and z-score.",
                 "sensor_monitoring", ReadingsArgs, InvestigationSession.get_sensor_readings,
                 lambda a: "Investigation Agent read the telemetry evidence window",
                 lambda a, r: "Largest deviations: " + r.get("summary", "")),
        ToolSpec("get_historical_baseline",
                 "What normal operation looks like at this time of day for the telemetry sensors (learned from "
                 "history), and how far the current readings sit from it.",
                 "sensor_monitoring", BaselineArgs, InvestigationSession.get_historical_baseline,
                 lambda a: "Investigation Agent compared the readings with the historical baseline",
                 lambda a, r: r.get("summary", "Baseline returned")),
        ToolSpec("simulate_leak_candidate",
                 "Run the hydraulic model for leak hypotheses on the selected pipes (and demand-surge hypotheses "
                 "at the fixture groups in the selection). A hypothesis must be simulated before it can be ranked.",
                 "hypothesis_simulator", SimulateArgs, InvestigationSession.simulate_leak_candidate,
                 lambda a: f"Investigation Agent selected {_sel_text(a, net)} for hydraulic testing",
                 lambda a, r: f"Hydraulic simulator ran {r['hydraulic_solves']} solves; "
                              f"{r['total_hypotheses']} hypotheses simulated so far"),
        ToolSpec("compare_hypotheses",
                 "Predicted versus observed readings for two to four simulated hypotheses, sensor by sensor.",
                 "hypothesis_simulator", CompareArgs, InvestigationSession.compare_hypotheses,
                 lambda a: "Investigation Agent compared " + " with ".join(a.hypothesis_ids[:4]),
                 lambda a, r: "Hydraulic simulator returned residuals: " + r.get("summary", "")),
        ToolSpec("rank_leak_candidates",
                 "Posterior ranking of the simulated hypotheses given all evidence so far, with zone ranking, "
                 "entropy, leak-versus-surge classification and whether any hypothesis explains the readings.",
                 "hypothesis_simulator", RankArgs, InvestigationSession.rank_leak_candidates,
                 lambda a: "Investigation Agent asked for the hypothesis ranking",
                 lambda a, r: "Ranking: " + r.get("summary", "")),
        ToolSpec("estimate_information_gain",
                 "Expected information gain (bits) and cost of every unread on-demand measurement point, best "
                 "value first.",
                 "evidence_selection", GainArgs, InvestigationSession.estimate_information_gain,
                 lambda a: "Investigation Agent asked which measurement would be most informative",
                 lambda a, r: "Evidence selection " + r.get("summary", "")),
        ToolSpec("request_available_measurement",
                 "Read one on-demand measurement point. Costs technician minutes from the budget. Only points "
                 "listed by the tools exist.",
                 "evidence_selection", RequestArgs, InvestigationSession.request_available_measurement,
                 lambda a: f"Investigation Agent requested {label(a.sensor_id)} ({a.sensor_id})",
                 lambda a, r: f"{r['label']} " + r.get("summary", "")),
        ToolSpec("submit_findings",
                 "Finish the investigation. Accepted only when a stopping condition holds: confident, budget "
                 "spent, nothing informative left, or the remaining candidates cannot be separated.",
                 "investigation_agent", SubmitArgs, InvestigationSession.submit_findings,
                 lambda a: "Investigation Agent submitted its findings",
                 lambda a, r: "Findings accepted: " + r.get("summary", "")),
    ]


# ───────────────────────────────────────────────────────────── policy ──

def investigation_policy(s: InvestigationSession) -> list:
    """Deterministic decision procedure over the same tools the language model gets."""
    eng = s.engine
    if not s.observed:
        return [
            {"name": "get_sensor_readings", "args": {"reason": "Start from what the telemetry shows."}},
            {"name": "get_historical_baseline", "args": {"reason": "Check how unusual these readings are for this hour."}},
            {"name": "get_network_topology", "args": {"reason": "Know which candidates and measurement points exist."}},
        ]
    if not eng.candidates:
        side = s.suspect_side()
        if side:
            return [{"name": "simulate_leak_candidate", "args": {
                "riser": side, "include_demand_surges": True,
                "reason": f"Riser {side} base flow deviates most, so test that side and the roof tie first."}}]
        return [{"name": "simulate_leak_candidate", "args": {
            "all": True, "reason": "The base flows do not single out one riser, so test the whole building."}}]
    if not s.rank_fresh:
        return [{"name": "rank_leak_candidates", "args": {"reason": "Score the simulated hypotheses against the readings."}}]
    post = eng.posterior()
    un = eng.untested()
    widen_first = not post["explained"] and (un["leak"] or un["demand_surge"])
    if not widen_first and not s.gain_reported and eng.top()["probability"] < config.DECISIVE_ELEMENT_P:
        return [{"name": "estimate_information_gain", "args": {
            "reason": f"Top candidate is at {eng.top()['probability']:.0%}; find the reading that separates the rest."}}]
    st = s.assess()
    if not st["can_stop"]:
        nxt = st.get("next", "")
        if nxt.startswith("simulate_leak_candidate"):
            s.widened = True
            return [{"name": "simulate_leak_candidate", "args": {"all": True, "reason": st["why"].capitalize() + "."}}]
        remaining = s.budget - s.cost
        picks = [g for g in s.gain if _useful(g) and g["cost_min"] <= remaining + 1e-9]
        pick = picks[0]
        calls = [{"name": "request_available_measurement", "args": {
            "sensor_id": pick["sensor_id"],
            "reason": f"Highest information per minute: {pick['eig_bits']:.2f} bits for {pick['cost_min']:.0f} min."}}]
        if eng.entropy() > WIDE_POSTERIOR_BITS:
            # the candidates are still spread over several zones: take a second reading in the same round
            second = next((g for g in picks[1:] if g["zone"] != pick["zone"] and g["eig_bits"] >= 0.5
                           and pick["cost_min"] + g["cost_min"] <= remaining + 1e-9), None)
            if second:
                calls.append({"name": "request_available_measurement", "args": {
                    "sensor_id": second["sensor_id"], "skip_if_uninformative": True,
                    "reason": f"Posterior still spans several zones ({eng.entropy():.1f} bits); "
                              f"next-best reading elsewhere, {second['eig_bits']:.2f} bits."}})
        return calls
    if not s.final_ranked:
        s.final_ranked = True
        calls = [{"name": "rank_leak_candidates", "args": {"reason": "Final ranking before reporting."}}]
        ids = [r["id"] for r in eng.ranking(3) if r["probability"] >= 0.02][:3]
        if len(ids) >= 2:
            calls.append({"name": "compare_hypotheses", "args": {
                "hypothesis_ids": ids, "reason": "Show how the leading candidates differ sensor by sensor."}})
        return calls
    return [{"name": "submit_findings", "args": {"conclusion": "", "reason": {
        "confident": "The posterior is confident enough to plan a response.",
        "budget": "The measurement budget is spent.",
        "irreducible": "The remaining candidates cannot be separated with the available points.",
        "no_informative_measurement": "No remaining measurement would change the picture.",
    }.get(st["stop_reason"], "Stopping condition reached.")}}]


SYSTEM_PROMPT = """You are the Leak Investigation Agent of AquaDetect X. You work on a simulated cold-water \
network of a 12-level building. An anomaly detector has flagged abnormal hydraulics and handed you the event.

Your objective: find the most plausible fault and decide which additional evidence is worth its cost. The fault \
is either a leak on one pipe or a legitimate demand surge at one fixture group (metered consumption, not a leak).

How to work
- You cannot see the true fault. Use only what the tools return.
- A hypothesis has to be simulated before it can be ranked. You choose what to simulate: one riser side, some \
levels, a zone, named pipes, or everything. If the ranking reports explained=false, no simulated hypothesis fits \
the readings, so widen the candidate set.
- When several candidates remain plausible, ask for the expected information gain of the unread measurement \
points and request the one that best separates them for its cost. Only points the tools list exist. You have \
{budget:.0f} technician-minutes and {max_steps} steps.
- Finish with submit_findings. It is accepted when the top candidate reaches {decisive:.0%}, or {confident:.0%} \
with no single affordable reading still expected to be decisive; when nothing informative is affordable; or when \
the remaining candidates cannot be separated. If it is refused, do what it asks next.
- Never claim more certainty than the numbers show. State no number that a tool did not return.
- Give every call a one-sentence `reason` for the operator log. Keep it factual.

You may call several independent tools in one turn."""


def run_investigation(ctx: ToolContext, anomaly: dict, engine_mode: str | None = None) -> tuple:
    """Run the agent. Returns (InvestigationResult dict, session, engine mode actually used)."""
    session = InvestigationSession(ctx, anomaly)
    tools = investigation_tools(session)
    policy = PolicyDecider(investigation_policy, session)
    mode = engine_mode or ("llm" if want_llm() else "policy")
    used = {"mode": mode, "fallback": None}
    decider = policy
    if mode == "llm":
        def on_fallback(msg: str):
            used["mode"], used["fallback"] = "policy", msg
            ctx.emit(node="investigation_agent", actor=AGENT_ID, type="error", status="failed",
                     title="Language model unavailable; the built-in policy took over", detail=msg)
        try:
            model = build_model().bind_tools(lc_tools(tools))
            decider = LlmDecider(model, SYSTEM_PROMPT.format(
                budget=config.INVESTIGATION_BUDGET_MIN, max_steps=config.INVESTIGATION_MAX_STEPS,
                confident=config.CONFIDENT_ELEMENT_P, decisive=config.DECISIVE_ELEMENT_P), policy, on_fallback)
        except Exception as exc:  # noqa: BLE001
            on_fallback(f"{type(exc).__name__}: {exc}"[:300])
    loop = AgentLoop(agent_id=AGENT_ID, agent_node="investigation_agent", tools=tools, session=session,
                     decider=decider, emit=ctx.emit, max_steps=config.INVESTIGATION_MAX_STEPS,
                     finish_tool="submit_findings")
    kickoff = "Anomaly event:\n" + json.dumps({
        "event_id": anomaly["event_id"], "clock": anomaly["clock"], "method": anomaly["method"],
        "score": anomaly["score"], "threshold": anomaly["threshold"],
        "affected_sensors": anomaly["affected_sensors"], "evidence": anomaly["evidence"]}, separators=(",", ":"))
    loop.run(kickoff)
    if not session.finished:
        session.force_finish("error")
    session.result["steps"] = session.steps
    return session.result, session, used
