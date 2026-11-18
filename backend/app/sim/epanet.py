"""EPANET 2.2 steady-state solver for the AquaDetect X network.

A WNTR WaterNetworkModel is built from shared/network.json and written to an
INP file in a temp directory. Each `HydraulicModel` then opens its own EPANET
project on that file through WNTR's bundled toolkit and re-solves snapshots by
changing demands, emitter coefficients, link status and pump speed in place.

Units at this interface: flow L/s, head and pressure m, diameter mm.
"""
from __future__ import annotations

import atexit
import ctypes
import shutil
import tempfile
import threading
import warnings
from dataclasses import dataclass
from pathlib import Path

import numpy as np
import wntr
from wntr.epanet import toolkit

from ..network.model import Network, leak_node, prv_inlet

# EPANET toolkit constants (epanet2_enums.h)
EN_ELEVATION, EN_BASEDEMAND, EN_EMITTER, EN_DEMAND, EN_HEAD, EN_PRESSURE = 0, 1, 3, 9, 10, 11
EN_DIAMETER, EN_LENGTH, EN_ROUGHNESS, EN_MINORLOSS, EN_INITSTATUS, EN_INITSETTING = 0, 1, 2, 3, 4, 5
EN_FLOW, EN_STATUS, EN_ENERGY = 8, 11, 13
EN_INITFLOW = 10
EN_OPT_ACCURACY = 1
ACCURACY = 1e-4            # relative flow-change convergence target
RELAXED_ACCURACY = 1e-3    # EPANET default, used only when a solve needs a retry

_TEMPLATE_LOCK = threading.Lock()
_TEMPLATES: dict = {}
_TEMP_DIRS: list = []


def _cleanup():
    for d in _TEMP_DIRS:
        shutil.rmtree(d, ignore_errors=True)


atexit.register(_cleanup)


def _new_temp_dir() -> Path:
    d = Path(tempfile.mkdtemp(prefix="aqx_"))
    _TEMP_DIRS.append(d)
    return d


def path_point(path, distance):
    """Point at `distance` metres along a polyline."""
    remaining = distance
    for i in range(len(path) - 1):
        a, b = path[i], path[i + 1]
        seg = float(np.linalg.norm(np.subtract(b, a)))
        if remaining <= seg or i == len(path) - 2:
            t = 0.0 if seg == 0 else min(1.0, max(0.0, remaining / seg))
            return [a[j] + (b[j] - a[j]) * t for j in range(3)]
        remaining -= seg
    return list(path[-1])


def build_wntr_model(net: Network, demands_lps: dict | None = None,
                     pump_speed: float | None = None) -> wntr.network.WaterNetworkModel:
    """Build the nominal WNTR model (every pipe split at its midpoint)."""
    hyd = net.hyd
    wn = wntr.network.WaterNetworkModel()
    opt = wn.options
    with warnings.catch_warnings():
        warnings.simplefilter("ignore")     # WNTR notes that roughness units follow the head-loss formula
        opt.hydraulic.headloss = "D-W"
    opt.hydraulic.inpfile_units = "LPS"
    opt.hydraulic.demand_model = "PDA"
    opt.hydraulic.minimum_pressure = float(hyd["pda"]["minimum_pressure_m"])
    opt.hydraulic.required_pressure = float(hyd["pda"]["required_pressure_m"])
    opt.hydraulic.pressure_exponent = float(hyd["pda"]["exponent"])
    opt.hydraulic.emitter_exponent = float(hyd["leak_model"]["exponent"])
    opt.hydraulic.accuracy = ACCURACY
    opt.hydraulic.trials = 200
    opt.time.duration = 0
    opt.time.hydraulic_timestep = 3600
    opt.time.report_timestep = 3600

    demands_lps = demands_lps or {}
    for n in net.nodes:
        if n["kind"] == "reservoir":
            wn.add_reservoir(n["id"], base_head=float(n["head"]))
        else:
            base = demands_lps.get(n["id"], n["demand"]["base_lps"] if n["kind"] == "demand" else 0.0)
            wn.add_junction(n["id"], base_demand=base / 1000.0, elevation=float(n["elevation"]))

    for p in net.pipes:
        pid = p["id"]
        lk = leak_node(pid)
        mid = path_point(p["path"], p["length"] / 2.0)
        wn.add_junction(lk, base_demand=0.0, elevation=float(mid[1]))
        prv = net._prv_on.get((pid, "end"))
        end = p["to"]
        if prv:
            end = prv_inlet(prv)
            wn.add_junction(end, base_demand=0.0, elevation=float(net.node_by_id[p["to"]]["elevation"]))
        d = p["diameter_mm"] / 1000.0
        rough = p["roughness_mm"] / 1000.0
        half_len = max(p["length"] / 2.0, 0.01)
        wn.add_pipe(f"{pid}~a", p["from"], lk, length=half_len, diameter=d, roughness=rough,
                    minor_loss=p["minor_k"] / 2.0, initial_status="OPEN")
        wn.add_pipe(f"{pid}~b", lk, end, length=half_len, diameter=d, roughness=rough,
                    minor_loss=p["minor_k"] / 2.0, initial_status="OPEN")
        if prv:
            v = net.valve_by_id[prv]
            wn.add_valve(prv, end, p["to"], diameter=d, valve_type="PRV", minor_loss=0.0,
                         initial_setting=float(v["setting_m"]), initial_status="ACTIVE")

    for v in net.isolation_valves:
        if v["normal"] == "closed":
            half = "a" if v["at"] == "start" else "b"
            wn.get_link(f"{v['pipe']}~{half}").initial_status = wntr.network.LinkStatus.Closed

    pu = net.pump
    wn.add_curve("PC-1", "HEAD", [(q / 1000.0, h) for q, h in pu["curve"]])
    wn.add_pump(pu["id"], pu["from"], pu["to"], pump_type="HEAD", pump_parameter="PC-1",
                speed=float(pump_speed if pump_speed is not None else pu["speed"]["default"]))
    return wn


def _template(net: Network) -> Path:
    """INP file of the nominal model, written once per process."""
    key = id(net)
    with _TEMPLATE_LOCK:
        if key not in _TEMPLATES:
            d = _new_temp_dir()
            inp = d / "aqx.inp"
            wntr.network.write_inpfile(build_wntr_model(net), str(inp), units="LPS", version=2.2)
            _TEMPLATES[key] = inp
        return _TEMPLATES[key]


@dataclass
class Solution:
    """One steady-state snapshot. Arrays follow network.json ordering."""
    node_p: np.ndarray          # pressure at every node, m (0 where cut off from the source)
    node_h: np.ndarray          # head, m
    node_served: np.ndarray     # bool, node hydraulically connected to the break tank
    delivered: np.ndarray       # delivered demand per demand node, L/s
    required: np.ndarray        # requested demand per demand node, L/s
    served: np.ndarray          # bool per demand node
    pipe_qa: np.ndarray         # flow in the upstream half of each pipe, L/s (from -> to)
    pipe_qb: np.ndarray         # flow in the downstream half
    leak_q: np.ndarray          # emitter outflow per pipe, L/s
    channels: np.ndarray        # every measurement channel (network.sensors order)
    pump_q: float
    pump_head: float
    pump_speed: float
    code: int                   # EPANET return code of the solve (0 = clean)

    @property
    def inflow(self) -> float:
        return self.pump_q

    @property
    def total_leak(self) -> float:
        return float(self.leak_q.sum())

    @property
    def total_delivered(self) -> float:
        return float(self.delivered.sum())

    @property
    def unserved(self) -> float:
        return float(np.maximum(self.required - self.delivered, 0.0).sum())


class HydraulicModel:
    """A private EPANET project with the AquaDetect X network loaded."""

    def __init__(self, net: Network, split: dict | None = None, roughness_scale: dict | None = None,
                 diameter_scale: dict | None = None, label: str = "model"):
        self.net = net
        self.label = label
        self.lock = threading.RLock()
        self.split = dict(split or {})
        self._dir = _new_temp_dir()
        self._en = toolkit.ENepanet(str(_template(net)), str(self._dir / "aqx.rpt"), str(self._dir / "aqx.bin"))
        self._en.ENopen()
        self._lib = self._en.ENlib
        self._ph = self._en._project
        self._declare()
        self._lib.EN_setstatusreport(self._ph, 0)
        self._lib.EN_setreport(self._ph, b"MESSAGES NO")
        self._index()
        self._apply_as_built(roughness_scale or {}, diameter_scale or {})
        self._customise()
        self._en.ENopenH()
        self._val = ctypes.c_double()
        self._ref = ctypes.byref(self._val)
        self._t = ctypes.c_long()
        self._tref = ctypes.byref(self._t)
        # desired state
        self.demands = np.array([net.node_by_id[d]["demand"]["base_lps"] for d in net.demand_nodes], float)
        self.emitters: dict = {}
        self.valve_state = dict(net.normal_valve_state)
        self.pump_speed = float(net.pump["speed"]["default"])
        # state currently loaded in EPANET
        self._cur_dem = np.full(len(net.demand_nodes), np.nan)
        self._cur_emit: dict = {}
        self._cur_valve = dict(net.normal_valve_state)
        self._cur_speed = self.pump_speed
        self._served_cache: dict = {}
        self.solve_count = 0
        self.retry_count = 0

    # ----------------------------------------------------------------- setup
    def _declare(self):
        lib = self._lib
        h, i, d = ctypes.c_uint64, ctypes.c_int, ctypes.c_double
        lib.EN_setnodevalue.argtypes = [h, i, i, d]
        lib.EN_setlinkvalue.argtypes = [h, i, i, d]
        lib.EN_getnodevalue.argtypes = [h, i, i, ctypes.c_void_p]
        lib.EN_getlinkvalue.argtypes = [h, i, i, ctypes.c_void_p]
        lib.EN_initH.argtypes = [h, i]
        lib.EN_runH.argtypes = [h, ctypes.c_void_p]
        lib.EN_setstatusreport.argtypes = [h, i]
        lib.EN_setreport.argtypes = [h, ctypes.c_char_p]
        lib.EN_setoption.argtypes = [h, i, d]

    def _index(self):
        net, en = self.net, self._en
        ni, li = en.ENgetnodeindex, en.ENgetlinkindex
        self._node_idx = [ni(n["id"]) for n in net.nodes]
        self._is_res = np.array([n["kind"] == "reservoir" for n in net.nodes])
        self._dem_idx = [ni(d) for d in net.demand_nodes]
        self._lk_idx = {p["id"]: ni(leak_node(p["id"])) for p in net.pipes}
        self._qa_idx = [li(f"{p['id']}~a") for p in net.pipes]
        self._qb_idx = [li(f"{p['id']}~b") for p in net.pipes]
        self._pump_idx = li(net.pump["id"])
        self._pin, self._pout = ni(net.pump["from"]), ni(net.pump["to"])
        self._valve_link = {}
        for v in net.isolation_valves:
            half = "a" if v["at"] == "start" else "b"
            self._valve_link[v["id"]] = li(f"{v['pipe']}~{half}")
        self._area = np.array([np.pi * (p["diameter_mm"] / 1000.0) ** 2 / 4.0 for p in net.pipes])
        # measurement channels
        self._chan = []
        for s in net.sensors:
            t = s["target"]
            if s["kind"] == "flow":
                half = "b" if s["at"] == "end" else "a"
                self._chan.append(("link", li(f"{t['id']}~{half}"), net.pipe_index[t["id"]], half))
            elif s["kind"] == "pressure":
                self._chan.append(("pressure", ni(t["id"]), net.node_index[t["id"]], None))
            else:
                self._chan.append(("demand", ni(t["id"]), net.demand_index[t["id"]], None))
        self._node_vertex = [n["id"] for n in net.nodes]
        self._lk_vertex = {p["id"]: leak_node(p["id"]) for p in net.pipes}

    def _apply_as_built(self, roughness_scale: dict, diameter_scale: dict):
        """As-built deviations of the plant from the design model (diameter first:
        EPANET rescales the minor-loss term when a diameter changes)."""
        en, net = self._en, self.net
        for pid, scale in diameter_scale.items():
            p = net.pipe_by_id[pid]
            d = p["diameter_mm"] * float(scale)
            for half in "ab":
                idx = en.ENgetlinkindex(f"{pid}~{half}")
                self._set_link(idx, EN_DIAMETER, d)
                self._set_link(idx, EN_MINORLOSS, p["minor_k"] / 2.0)
            self._area[net.pipe_index[pid]] = np.pi * (d / 1000.0) ** 2 / 4.0
        for pid, scale in roughness_scale.items():
            p = net.pipe_by_id[pid]
            for half in "ab":
                self._set_link(en.ENgetlinkindex(f"{pid}~{half}"), EN_ROUGHNESS, p["roughness_mm"] * float(scale))

    def _customise(self):
        """Move leak junctions to this project's split fractions."""
        en, net = self._en, self.net
        for pid, frac in self.split.items():
            p = net.pipe_by_id[pid]
            frac = float(min(0.95, max(0.05, frac)))
            ia, ib = en.ENgetlinkindex(f"{pid}~a"), en.ENgetlinkindex(f"{pid}~b")
            self._set_link(ia, EN_LENGTH, max(p["length"] * frac, 0.01))
            self._set_link(ib, EN_LENGTH, max(p["length"] * (1.0 - frac), 0.01))
            self._set_link(ia, EN_MINORLOSS, p["minor_k"] * frac)
            self._set_link(ib, EN_MINORLOSS, p["minor_k"] * (1.0 - frac))
            pos = path_point(p["path"], p["length"] * frac)
            self._set_node(en.ENgetnodeindex(leak_node(pid)), EN_ELEVATION, float(pos[1]))

    def _set_node(self, idx, code, value):
        err = self._lib.EN_setnodevalue(self._ph, idx, code, float(value))
        if err >= 100:
            raise RuntimeError(f"EPANET error {err} setting node value {code}")

    def _set_link(self, idx, code, value):
        err = self._lib.EN_setlinkvalue(self._ph, idx, code, float(value))
        if err >= 100:
            raise RuntimeError(f"EPANET error {err} setting link value {code}")

    def close(self):
        with self.lock:
            try:
                self._en.ENcloseH()
                self._en.ENclose()
            except Exception:
                pass

    # ----------------------------------------------------------------- state
    def reset(self):
        """Back to normal operation: no leaks, valves normal, default speed."""
        self.emitters = {}
        self.valve_state = dict(self.net.normal_valve_state)
        self.pump_speed = float(self.net.pump["speed"]["default"])

    def set_demands(self, demands):
        self.demands = np.asarray(demands, float)

    def set_emitters(self, emitters: dict | None):
        self.emitters = {k: float(v) for k, v in (emitters or {}).items() if v and v > 0}

    def set_valves(self, state: dict | None, full: bool = False):
        if full or state is None:
            self.valve_state = dict(self.net.normal_valve_state)
        if state:
            self.valve_state.update(state)

    def set_pump_speed(self, speed: float):
        self.pump_speed = float(speed)

    def _served(self) -> set:
        key = (tuple(sorted(v for v, s in self.valve_state.items() if s == "closed")), self.pump_speed > 0)
        hit = self._served_cache.get(key)
        if hit is None:
            hit = self.net.served_vertices(self.valve_state, pump_on=self.pump_speed > 0)
            if len(self._served_cache) > 256:
                self._served_cache.clear()
            self._served_cache[key] = hit
        return hit

    def _apply(self, served: set):
        net = self.net
        # valves
        for vid, st in self.valve_state.items():
            if self._cur_valve.get(vid) != st:
                self._set_link(self._valve_link[vid], EN_INITSTATUS, 0.0 if st == "closed" else 1.0)
                self._cur_valve[vid] = st
        # pump speed
        if self._cur_speed != self.pump_speed:
            self._set_link(self._pump_idx, EN_INITSETTING, self.pump_speed)
            self._cur_speed = self.pump_speed
        # demands: groups cut off from the source cannot draw water
        dem = self.demands.copy()
        for i, d in enumerate(net.demand_nodes):
            if d not in served:
                dem[i] = 0.0
        changed = np.nonzero(dem != self._cur_dem)[0]
        for i in changed:
            self._set_node(self._dem_idx[i], EN_BASEDEMAND, dem[i])
        self._cur_dem = dem
        # emitters: a leak in an isolated section has nothing feeding it
        want = {pid: c for pid, c in self.emitters.items() if self._lk_vertex[pid] in served}
        for pid in set(self._cur_emit) - set(want):
            self._set_node(self._lk_idx[pid], EN_EMITTER, 0.0)
        for pid, c in want.items():
            if self._cur_emit.get(pid) != c:
                self._set_node(self._lk_idx[pid], EN_EMITTER, c)
        self._cur_emit = want

    # ----------------------------------------------------------------- solve
    def _run(self, init_flag: int) -> int:
        err = self._lib.EN_initH(self._ph, init_flag)
        if err >= 100:
            raise RuntimeError(f"EPANET error {err} in EN_initH ({self.label})")
        code = self._lib.EN_runH(self._ph, self._tref)
        if code >= 100:
            raise RuntimeError(f"EPANET error {code} in EN_runH ({self.label})")
        return int(code)

    def _retry(self) -> int:
        """EPANET occasionally fails to balance at near-zero night flows (the pump
        status oscillates). Retry at EPANET's default accuracy, then from a warm
        start taken at four times the demand. Codes 4/5 (pump or valve cannot
        deliver) are physical conditions and are not retried."""
        self.retry_count += 1
        lib, ph = self._lib, self._ph
        lib.EN_setoption(ph, EN_OPT_ACCURACY, RELAXED_ACCURACY)
        try:
            code = self._run(EN_INITFLOW)
            if code in (1, 2):
                dem = self._cur_dem
                for i in np.nonzero(dem > 0)[0]:
                    self._set_node(self._dem_idx[i], EN_BASEDEMAND, dem[i] * 4.0)
                self._run(EN_INITFLOW)
                for i in np.nonzero(dem > 0)[0]:
                    self._set_node(self._dem_idx[i], EN_BASEDEMAND, dem[i])
                code = self._run(0)
        finally:
            lib.EN_setoption(ph, EN_OPT_ACCURACY, ACCURACY)
        return code

    def solve(self, channels_only: bool = False) -> Solution:
        net = self.net
        with self.lock:
            served = self._served()
            self._apply(served)
            lib, ph, ref, val = self._lib, self._ph, self._ref, self._val
            code = self._run(EN_INITFLOW)
            if code in (1, 2):
                code = self._retry()
            self.solve_count += 1
            getn, getl = lib.EN_getnodevalue, lib.EN_getlinkvalue

            n_nodes, n_pipes, n_dem = len(net.nodes), len(net.pipes), len(net.demand_nodes)
            node_p = np.zeros(n_nodes)
            node_h = np.zeros(n_nodes)
            qa = np.zeros(n_pipes)
            qb = np.zeros(n_pipes)
            delivered = np.zeros(n_dem)
            leak_q = np.zeros(n_pipes)
            chan = np.zeros(len(net.sensors))

            getl(ph, self._pump_idx, EN_FLOW, ref)
            pump_q = val.value
            getn(ph, self._pout, EN_HEAD, ref)
            h_out = val.value
            getn(ph, self._pin, EN_HEAD, ref)
            pump_head = h_out - val.value

            for pid in self._cur_emit:
                getn(ph, self._lk_idx[pid], EN_DEMAND, ref)
                leak_q[net.pipe_index[pid]] = max(val.value, 0.0)

            node_served = np.array([v in served for v in self._node_vertex])
            served_dem = np.array([d in served for d in net.demand_nodes])

            if channels_only:
                for k, (kind, idx, j, _half) in enumerate(self._chan):
                    if kind == "link":
                        getl(ph, idx, EN_FLOW, ref)
                        chan[k] = val.value
                    elif kind == "pressure":
                        if node_served[j]:
                            getn(ph, idx, EN_PRESSURE, ref)
                            chan[k] = val.value
                    else:
                        if served_dem[j]:
                            getn(ph, idx, EN_DEMAND, ref)
                            chan[k] = val.value
                            delivered[j] = val.value
            else:
                for j, idx in enumerate(self._node_idx):
                    if self._is_res[j]:
                        getn(ph, idx, EN_HEAD, ref)
                        node_h[j] = val.value
                        continue
                    getn(ph, idx, EN_HEAD, ref)
                    node_h[j] = val.value
                    if node_served[j]:
                        getn(ph, idx, EN_PRESSURE, ref)
                        node_p[j] = val.value
                for j, idx in enumerate(self._qa_idx):
                    getl(ph, idx, EN_FLOW, ref)
                    qa[j] = val.value
                for j, idx in enumerate(self._qb_idx):
                    getl(ph, idx, EN_FLOW, ref)
                    qb[j] = val.value
                for j, idx in enumerate(self._dem_idx):
                    if served_dem[j]:
                        getn(ph, idx, EN_DEMAND, ref)
                        delivered[j] = val.value
                for k, (kind, _idx, j, half) in enumerate(self._chan):
                    if kind == "link":
                        chan[k] = qb[j] if half == "b" else qa[j]
                    elif kind == "pressure":
                        chan[k] = node_p[j]
                    else:
                        chan[k] = delivered[j]

            return Solution(node_p=node_p, node_h=node_h, node_served=node_served, delivered=delivered,
                            required=self.demands.copy(), served=served_dem, pipe_qa=qa, pipe_qb=qb,
                            leak_q=leak_q, channels=chan, pump_q=pump_q, pump_head=pump_head,
                            pump_speed=self.pump_speed, code=int(code))

    # ------------------------------------------------------------- utilities
    def velocities(self, sol: Solution) -> np.ndarray:
        """Largest velocity of the two halves of each pipe, m/s."""
        q = np.maximum(np.abs(sol.pipe_qa), np.abs(sol.pipe_qb)) / 1000.0
        return q / self._area

    def leak_node_pressure(self, pipe_id: str) -> float:
        """Pressure at LK~pipe from the most recent solve."""
        with self.lock:
            self._lib.EN_getnodevalue(self._ph, self._lk_idx[pipe_id], EN_PRESSURE, self._ref)
            return float(self._val.value)

    def pump_energy_epanet(self) -> float:
        """EPANET's own pump power (kW) for the most recent solve, using its default
        75 % global efficiency. Used only to cross-check the power formula in tests."""
        with self.lock:
            self._lib.EN_getlinkvalue(self._ph, self._pump_idx, EN_ENERGY, self._ref)
            return float(self._val.value)
