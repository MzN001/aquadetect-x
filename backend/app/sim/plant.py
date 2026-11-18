"""The plant: the hidden "real building".

Only this module knows where a fault is. Nothing here is handed to the agents;
the single exit is `ObservationGateway` (gateway.py).
"""
from __future__ import annotations

from collections import deque
from dataclasses import dataclass, field

import numpy as np

from .. import config
from ..network.model import Network
from .demand import DemandModel, DemandSampler
from .epanet import HydraulicModel, Solution, path_point
from .pump import pump_efficiency, pump_power_kw


@dataclass
class Fault:
    kind: str                       # "leak" | "demand_surge"
    element_id: str                 # pipe id (leak) or demand node id (surge)
    magnitude_lps: float            # target size when injected
    fraction: float | None = None   # leak position along the pipe, 0..1
    emitter: float | None = None    # EPANET emitter coefficient, L/s per m^0.5
    injected_at_min: float | None = None


@dataclass
class PlantRecord:
    """True state of one tick. Private to the simulator."""
    tick: int
    t_min: float
    channels: np.ndarray            # true value of every measurement channel
    inflow: float
    pump_head: float
    pump_speed: float
    pump_power_kw: float
    pump_eff: float
    leak_lps: float
    surge_lps: float
    required_lps: float
    delivered_lps: float
    unserved_lps: float
    min_served_pressure: float
    max_pressure: float
    max_velocity: float
    protected_ok: bool
    solution: Solution = field(repr=False, default=None)


def building_roughness(net: Network, seed: int = config.BUILDING_SEED, cv: float = config.ROUGHNESS_CV) -> dict:
    """Seeded roughness multipliers of the as-built pipework (about +/- 8 %)."""
    rng = np.random.default_rng(seed)
    return {p["id"]: float(np.clip(1.0 + cv * rng.standard_normal(), 0.75, 1.25)) for p in net.pipes}


def building_diameters(net: Network, seed: int = config.BUILDING_SEED + 1, cv: float = config.DIAMETER_CV) -> dict:
    """Seeded internal-diameter multipliers (manufacturing tolerance and scaling, about +/- 1.5 %).

    At building flow rates the friction factor barely depends on roughness, so
    roughness alone would leave plant and model hydraulically identical. Bore
    tolerance is what actually separates an as-built system from its design model."""
    rng = np.random.default_rng(seed)
    return {p["id"]: float(np.clip(1.0 + cv * rng.standard_normal(), 0.95, 1.05)) for p in net.pipes}


class Plant:
    def __init__(self, net: Network, demand_seed: int, keep: int = 600):
        self.net = net
        self.model = HydraulicModel(net, roughness_scale=building_roughness(net),
                                    diameter_scale=building_diameters(net), label="plant")
        self.dm = DemandModel(net)
        self.sampler = DemandSampler(self.dm, demand_seed)
        self.fault: Fault | None = None
        self.valve_state = dict(net.normal_valve_state)
        self.pump_speed = float(net.pump["speed"]["default"])
        self.records: deque = deque(maxlen=keep)
        self.tick = 0
        self._dn_idx = np.array([net.node_index[d] for d in net.demand_nodes])
        self._protected = np.array([net.node_by_id[d]["demand"]["protected"] for d in net.demand_nodes])
        self._last_demand = self.dm.expected(config.START_MINUTE)

    # ------------------------------------------------------------- faults
    def inject(self, fault: Fault, t_min: float) -> Fault:
        """Create the hidden fault. A leak's emitter coefficient is sized so that
        it discharges `magnitude_lps` at the pressure present when it starts."""
        if self.fault is not None:
            raise RuntimeError("a fault is already active")
        if fault.kind == "leak":
            pipe = self.net.pipe_by_id[fault.element_id]
            frac = 0.5 if fault.fraction is None else float(fault.fraction)
            fault.fraction = frac
            self._move_leak_node(pipe, frac)
            self._configure(self._last_demand)
            self.model.solve()
            p = max(self.model.leak_node_pressure(fault.element_id), 1.0)
            fault.emitter = fault.magnitude_lps / np.sqrt(p)
        fault.injected_at_min = t_min
        self.fault = fault
        return fault

    def _move_leak_node(self, pipe: dict, frac: float):
        m = self.model
        with m.lock:
            m.split[pipe["id"]] = frac
            m._customise()

    def clear_fault(self):
        self.fault = None

    # ------------------------------------------------------------ controls
    def apply_valves(self, changes: dict):
        self.valve_state.update(changes)

    def apply_pump_speed(self, speed: float):
        self.pump_speed = float(speed)

    # ---------------------------------------------------------------- step
    def _configure(self, demand: np.ndarray):
        m = self.model
        m.set_demands(demand)
        m.set_valves(self.valve_state, full=True)
        m.set_pump_speed(self.pump_speed)
        if self.fault is not None and self.fault.kind == "leak" and self.fault.emitter:
            m.set_emitters({self.fault.element_id: self.fault.emitter})
        else:
            m.set_emitters(None)

    def step(self, t_min: float) -> PlantRecord:
        """Advance one tick: draw demand, solve, store the true state."""
        net = self.net
        demand = self.sampler.sample(t_min)
        surge = 0.0
        if self.fault is not None and self.fault.kind == "demand_surge":
            i = net.demand_index[self.fault.element_id]
            demand = demand.copy()
            demand[i] += self.fault.magnitude_lps
            surge = self.fault.magnitude_lps
        self._last_demand = demand
        self._configure(demand)
        sol = self.model.solve()
        vel = self.model.velocities(sol)
        power = pump_power_kw(sol.pump_q, sol.pump_head, sol.pump_speed, net.pump, net.hyd["water"])
        dp = sol.node_p[self._dn_idx]
        served = sol.served
        min_p = float(dp[served].min()) if served.any() else 0.0
        limit = net.constraints["min_service_pressure_m"]
        protected_ok = bool(np.all(served[self._protected]) and np.all(dp[self._protected] >= limit - 1e-6))
        rec = PlantRecord(
            tick=self.tick, t_min=t_min, channels=sol.channels.copy(), inflow=sol.pump_q,
            pump_head=sol.pump_head, pump_speed=sol.pump_speed, pump_power_kw=power,
            pump_eff=pump_efficiency(sol.pump_q, sol.pump_speed, net.pump),
            leak_lps=sol.total_leak, surge_lps=surge, required_lps=float(demand.sum()),
            delivered_lps=sol.total_delivered, unserved_lps=sol.unserved,
            min_served_pressure=min_p, max_pressure=float(sol.node_p.max()),
            max_velocity=float(vel.max()), protected_ok=protected_ok, solution=sol)
        self.records.append(rec)
        self.tick += 1
        return rec

    @property
    def last(self) -> PlantRecord | None:
        return self.records[-1] if self.records else None

    def leak_position(self) -> list | None:
        if self.fault is None or self.fault.kind != "leak":
            return None
        p = self.net.pipe_by_id[self.fault.element_id]
        return path_point(p["path"], p["length"] * (self.fault.fraction or 0.5))

    def close(self):
        self.model.close()
