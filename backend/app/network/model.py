"""In-memory view of shared/network.json plus the hydraulic graph used for
connectivity, valve-segment and isolation analysis.

Hydraulic representation (identical in the EPANET model):
  pipe P        ->  half-pipes "P~a" (from -> LK~P) and "P~b" (LK~P -> to)
  leak junction ->  "LK~P" (zero demand; carries the emitter when P leaks)
  PRV on a pipe ->  "P~b" ends at "PI~<prv id>", the PRV link runs PI -> to
  valve at start/end of P -> closing it closes half a / half b
"""
from __future__ import annotations

import json
import re
from dataclasses import dataclass, field
from functools import lru_cache
from pathlib import Path

from .. import config


def leak_node(pipe_id: str) -> str:
    return f"LK~{pipe_id}"


def prv_inlet(valve_id: str) -> str:
    return f"PI~{valve_id}"


@dataclass(frozen=True)
class Edge:
    id: str
    u: str
    v: str
    kind: str                 # "half" | "prv" | "pump"
    pipe: str | None = None
    half: str | None = None   # "a" | "b"
    valve: str | None = None  # isolation valve able to close this edge
    directed: bool = False    # PRVs and the pump only pass flow u -> v


@dataclass
class Network:
    raw: dict
    nodes: list = field(default_factory=list)
    pipes: list = field(default_factory=list)
    valves: list = field(default_factory=list)
    sensors: list = field(default_factory=list)
    pump: dict = field(default_factory=dict)

    def __post_init__(self):
        r = self.raw
        self.nodes, self.pipes, self.valves, self.sensors = r["nodes"], r["pipes"], r["valves"], r["sensors"]
        self.pump = r["pumps"][0]
        self.levels = r["levels"]
        self.hyd = r["hydraulics"]
        self.constraints = r["hydraulics"]["constraints"]
        self.node_index = {n["id"]: i for i, n in enumerate(self.nodes)}
        self.pipe_index = {p["id"]: i for i, p in enumerate(self.pipes)}
        self.node_by_id = {n["id"]: n for n in self.nodes}
        self.pipe_by_id = {p["id"]: p for p in self.pipes}
        self.valve_by_id = {v["id"]: v for v in self.valves}
        self.sensor_by_id = {s["id"]: s for s in self.sensors}
        self.sensor_index = {s["id"]: i for i, s in enumerate(self.sensors)}
        self.demand_nodes = [n["id"] for n in self.nodes if n["kind"] == "demand"]
        self.demand_index = {nid: i for i, nid in enumerate(self.demand_nodes)}
        self.protected_nodes = [n["id"] for n in self.nodes
                                if n["kind"] == "demand" and n["demand"]["protected"]]
        self.isolation_valves = [v for v in self.valves if v["type"] == "isolation"]
        self.prvs = [v for v in self.valves if v["type"] == "prv"]
        self.leak_pipes = [p["id"] for p in self.pipes if p["leak_candidate"]]
        self.telemetry = [s for s in self.sensors if s["mode"] == "telemetry"]
        self.on_demand = [s for s in self.sensors if s["mode"] == "on_demand"]
        self.telemetry_idx = [self.sensor_index[s["id"]] for s in self.telemetry]
        self.on_demand_idx = [self.sensor_index[s["id"]] for s in self.on_demand]
        self.reservoir = next(n["id"] for n in self.nodes if n["kind"] == "reservoir")
        self.normal_valve_state = {v["id"]: ("closed" if v["normal"] == "closed" else "open")
                                   for v in self.isolation_valves}
        # valves and PRVs indexed by host pipe and end
        self._iso_on = {}
        self._prv_on = {}
        for v in self.valves:
            (self._prv_on if v["type"] == "prv" else self._iso_on)[(v["pipe"], v["at"])] = v["id"]
        self.edges = self._build_edges()
        self.edge_by_id = {e.id: e for e in self.edges}
        self.adj = {}
        for e in self.edges:
            self.adj.setdefault(e.u, []).append((e, e.v, True))
            self.adj.setdefault(e.v, []).append((e, e.u, False))
        self.vertices = list(self.adj.keys())
        self.zone_of_element = {p["id"]: p["zone"] for p in self.pipes}
        self.zone_of_element.update({n["id"]: n["zone"] for n in self.nodes})

    # ------------------------------------------------------------------ graph
    def _build_edges(self) -> list:
        edges = []
        for p in self.pipes:
            pid, lk = p["id"], leak_node(p["id"])
            prv = self._prv_on.get((pid, "end"))
            end = prv_inlet(prv) if prv else p["to"]
            edges.append(Edge(f"{pid}~a", p["from"], lk, "half", pid, "a", self._iso_on.get((pid, "start"))))
            edges.append(Edge(f"{pid}~b", lk, end, "half", pid, "b", self._iso_on.get((pid, "end"))))
            if prv:
                edges.append(Edge(prv, end, p["to"], "prv", pid, None, None, True))
        pu = self.pump
        edges.append(Edge(pu["id"], pu["from"], pu["to"], "pump", None, None, None, True))
        return edges

    def served_vertices(self, valve_state: dict, pump_on: bool = True, respect_prv: bool = True) -> set:
        """Vertices hydraulically connected to the break tank.

        `valve_state` maps isolation valve id -> "open" | "closed" (missing = normal).
        With respect_prv=True a PRV only passes flow in its forward direction.
        """
        state = self.normal_valve_state if not valve_state else {**self.normal_valve_state, **valve_state}
        seen = {self.reservoir}
        stack = [self.reservoir]
        while stack:
            u = stack.pop()
            for e, w, forward in self.adj.get(u, ()):
                if w in seen:
                    continue
                if e.valve and state.get(e.valve) == "closed":
                    continue
                if e.kind == "pump" and (not pump_on or not forward):
                    continue
                if e.kind == "prv" and respect_prv and not forward:
                    continue
                seen.add(w)
                stack.append(w)
        return seen

    def segment(self, vertex: str) -> tuple:
        """Vertices reachable from `vertex` without passing any isolation valve,
        and the valves on the boundary of that region (whatever their state)."""
        seen = {vertex}
        stack = [vertex]
        boundary = set()
        while stack:
            u = stack.pop()
            for e, w, _ in self.adj.get(u, ()):
                if e.kind == "pump":
                    continue
                if e.valve:
                    boundary.add(e.valve)
                    continue
                if w not in seen:
                    seen.add(w)
                    stack.append(w)
        return seen, boundary

    def far_side(self, valve_id: str, segment: set) -> str | None:
        """Vertex on the far side of a boundary valve (the end not inside `segment`)."""
        for e in self.edges:
            if e.valve == valve_id:
                if e.u in segment and e.v not in segment:
                    return e.v
                if e.v in segment and e.u not in segment:
                    return e.u
        return None

    def required_closures(self, segment: set, boundary: set, valve_state: dict) -> list:
        """Boundary valves that must be shut to cut `segment` off from the source.

        A boundary valve is required when its far side can still reach the break
        tank with every boundary valve shut. PRVs are not trusted to hold back
        flow here (respect_prv=False), which is the conservative choice.
        """
        state = {**self.normal_valve_state, **(valve_state or {})}
        all_shut = {**state, **{v: "closed" for v in boundary}}
        fed = self.served_vertices(all_shut, respect_prv=False)
        need = []
        for v in sorted(boundary):
            far = self.far_side(v, segment)
            if far is not None and far in fed and state.get(v) != "closed":
                need.append(v)
        return need

    def isolation_plan(self, pipe_id: str, valve_state: dict | None = None, backfeed: bool = False) -> dict:
        """Minimal valve set isolating the segment that holds LK~pipe.

        Returns the valves to close, optional normally-closed valves to open for
        back-feed, and the demand groups that lose supply either way.
        """
        state = {**self.normal_valve_state, **(valve_state or {})}
        seg, boundary = self.segment(leak_node(pipe_id))
        close = self.required_closures(seg, boundary, state)
        after = {**state, **{v: "closed" for v in close}}
        served = self.served_vertices(after)
        lost = [d for d in self.demand_nodes if d not in served]
        result = {
            "pipe": pipe_id, "segment_vertices": sorted(seg), "boundary": sorted(boundary),
            "close": close, "open": [], "lost": lost,
            "lost_in_segment": [d for d in lost if d in seg],
            "isolatable": bool(close) or leak_node(pipe_id) not in self.served_vertices(state),
        }
        if not backfeed or not lost:
            return result
        opens, closes, cur_lost = [], list(close), list(lost)
        improved = True
        while improved and cur_lost:
            improved = False
            for v in self.isolation_valves:
                vid = v["id"]
                if state.get(vid) != "closed" or vid in boundary or vid in opens:
                    continue
                trial_open = opens + [vid]
                trial_state = {**state, **{o: "open" for o in trial_open}}
                trial_close = self.required_closures(seg, boundary, trial_state)
                trial_after = {**trial_state, **{c: "closed" for c in trial_close}}
                trial_served = self.served_vertices(trial_after)
                if leak_node(pipe_id) in self.served_vertices(trial_after, respect_prv=False):
                    continue
                trial_lost = [d for d in self.demand_nodes if d not in trial_served]
                if len(trial_lost) < len(cur_lost):
                    opens, closes, cur_lost = trial_open, trial_close, trial_lost
                    improved = True
        result.update({"close": closes, "open": opens, "lost": cur_lost,
                       "lost_in_segment": [d for d in cur_lost if d in seg]})
        return result

    # ------------------------------------------------------------- selectors
    def select_pipes(self, pipes=None, riser=None, levels=None, zone=None, kinds=None, all_=False) -> list:
        """Resolve a candidate selector to leak-candidate pipe ids."""
        if all_:
            return list(self.leak_pipes)
        out = []
        want = set(pipes or [])
        lv = {self._norm_level(x) for x in (levels or [])}
        for p in self.pipes:
            if not p["leak_candidate"]:
                continue
            if p["id"] in want:
                out.append(p["id"])
                continue
            if riser is None and not lv and zone is None and not kinds:
                continue
            if riser is not None and self.side_of_pipe(p["id"]) != riser:
                continue
            if lv and p["level"] not in lv:
                continue
            if zone is not None and p["zone"] != zone:
                continue
            if kinds and p["kind"] not in kinds:
                continue
            out.append(p["id"])
        return out

    def select_demand_nodes(self, nodes=None, riser=None, levels=None, zone=None, all_=False) -> list:
        if all_:
            return list(self.demand_nodes)
        out = []
        want = set(nodes or [])
        lv = {self._norm_level(x) for x in (levels or [])}
        for nid in self.demand_nodes:
            n = self.node_by_id[nid]
            if nid in want:
                out.append(nid)
                continue
            if riser is None and not lv and zone is None:
                continue
            if riser is not None and self.side_of_node(nid) != riser:
                continue
            if lv and n["level"] not in lv:
                continue
            if zone is not None and n["zone"] != zone:
                continue
            out.append(nid)
        return out

    @staticmethod
    def _norm_level(x) -> str:
        if isinstance(x, int):
            return f"L{x:02d}"
        s = str(x).strip().upper()
        if s.isdigit():
            return f"L{int(s):02d}"
        return s

    def side_of_pipe(self, pipe_id: str) -> str | None:
        """Riser side a pipe hangs off ("A"/"B" in Tower B, "C"/"D" in Tower A), from its zone name."""
        zone = self.pipe_by_id[pipe_id]["zone"]
        return self._side_from_zone(zone)

    def side_of_node(self, node_id: str) -> str | None:
        return self._side_from_zone(self.node_by_id[node_id]["zone"] or "")

    @staticmethod
    def _side_from_zone(zone: str) -> str | None:
        """ "RA-S1" and "L07-A" are side A; the roof and plant zones belong to no single side."""
        m = re.fullmatch(r"R([A-D])-S\d|L\d\d-([A-D])", zone or "")
        return (m.group(1) or m.group(2)) if m else None

    @property
    def riser_sides(self) -> list:
        """The riser sides present in this network, in order."""
        return sorted({p["riser"] for p in self.pipes if p["kind"] == "riser" and p["riser"]})

    def roof_zone_of(self, side: str) -> str | None:
        """Zone of the roof tie on a riser side: the tie belongs to both risers of its tower."""
        tie = self.pipe_by_id.get(f"P-XT-{side}")
        return tie["zone"] if tie else None

    def tower_of_side(self, side: str | None) -> str | None:
        """Tower B (the campus) has risers A and B; Tower A has risers C and D."""
        return {"A": "B", "B": "B", "C": "A", "D": "A"}.get(side or "")

    def tower_of_zone(self, zone: str | None) -> str | None:
        """Tower a zone lies in; None for the plant room, which serves the whole block."""
        side = self._side_from_zone(zone or "")
        if side:
            return self.tower_of_side(side)
        for s in self.riser_sides:          # a roof zone belongs to the tower whose risers it joins
            if zone and self.roof_zone_of(s) == zone:
                return self.tower_of_side(s)
        return None

    def element_label(self, element_id: str) -> str:
        if element_id in self.pipe_by_id:
            return self.pipe_by_id[element_id]["label"]
        if element_id in self.node_by_id:
            return self.node_by_id[element_id]["label"]
        if element_id in self.valve_by_id:
            return self.valve_by_id[element_id]["label"]
        if element_id in self.sensor_by_id:
            return self.sensor_by_id[element_id]["label"]
        return element_id


@lru_cache(maxsize=4)
def load_network(path: str | None = None) -> Network:
    p = Path(path) if path else config.SHARED_DIR / "network.json"
    return Network(json.loads(p.read_text(encoding="utf-8")))


@lru_cache(maxsize=2)
def load_building() -> dict:
    return json.loads((config.SHARED_DIR / "building.json").read_text(encoding="utf-8"))
