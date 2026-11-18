"""The nominal (no-fault) model the operator and the agents are allowed to use.

It knows the network definition, the expected demand pattern and whatever valve
and pump commands have been issued. It knows nothing about the plant's fault,
its as-built roughness or its actual demand.
"""
from __future__ import annotations

from dataclasses import dataclass

import numpy as np

from .. import config
from ..network.model import Network
from .demand import DemandModel
from .epanet import HydraulicModel, Solution
from .pump import pump_efficiency, pump_power_kw

TICKS_PER_DAY = 1440 // config.TICK_MINUTES


@dataclass
class DayTable:
    """Nominal state for each of the 288 ticks of a day at normal settings."""
    channels: np.ndarray     # [288, n_sensors]
    pipe_q: np.ndarray       # [288, n_pipes]
    pipe_v: np.ndarray
    node_p: np.ndarray       # [288, n_nodes]
    pump_q: np.ndarray
    pump_head: np.ndarray
    pump_power: np.ndarray
    demand: np.ndarray       # total expected demand


class NominalModel:
    def __init__(self, net: Network):
        self.net = net
        self.dm = DemandModel(net)
        self.model = HydraulicModel(net, label="nominal")
        self._table: DayTable | None = None

    # ---------------------------------------------------------- day table
    @property
    def table(self) -> DayTable:
        if self._table is None:
            self._table = self._build_table()
        return self._table

    def _build_table(self) -> DayTable:
        net, m = self.net, self.model
        n = TICKS_PER_DAY
        ch = np.zeros((n, len(net.sensors)))
        pq = np.zeros((n, len(net.pipes)))
        pv = np.zeros((n, len(net.pipes)))
        npr = np.zeros((n, len(net.nodes)))
        q, h, pw, dem = np.zeros(n), np.zeros(n), np.zeros(n), np.zeros(n)
        with m.lock:
            m.reset()
            for k in range(n):
                t = k * config.TICK_MINUTES
                d = self.dm.expected(t)
                m.set_demands(d)
                s = m.solve()
                ch[k], pq[k], pv[k], npr[k] = s.channels, s.pipe_qa, m.velocities(s), s.node_p
                q[k], h[k], dem[k] = s.pump_q, s.pump_head, d.sum()
                pw[k] = pump_power_kw(s.pump_q, s.pump_head, s.pump_speed, net.pump, net.hyd["water"])
        return DayTable(ch, pq, pv, npr, q, h, pw, dem)

    @staticmethod
    def tick_of_day(t_min: float) -> int:
        return int(round(t_min / config.TICK_MINUTES)) % TICKS_PER_DAY

    def expected_channels(self, t_min: float) -> np.ndarray:
        """Expected value of every channel at normal settings."""
        return self.table.channels[self.tick_of_day(t_min)]

    # ------------------------------------------------------------- solves
    def solve(self, t_min: float, valve_state: dict | None = None, pump_speed: float | None = None,
              emitters: dict | None = None, extra_demand: dict | None = None,
              demand: np.ndarray | None = None) -> Solution:
        """Solve the model at expected demand with the given commands and an optional hypothesis."""
        m = self.model
        with m.lock:
            d = self.dm.expected(t_min) if demand is None else np.asarray(demand, float).copy()
            if extra_demand:
                d = d.copy()
                for nid, q in extra_demand.items():
                    d[self.net.demand_index[nid]] += q
            m.set_demands(d)
            m.set_valves(valve_state, full=True)
            m.set_pump_speed(self.net.pump["speed"]["default"] if pump_speed is None else pump_speed)
            m.set_emitters(emitters)
            return m.solve()

    def is_default(self, valve_state: dict | None, pump_speed: float | None) -> bool:
        if pump_speed is not None and abs(pump_speed - self.net.pump["speed"]["default"]) > 1e-9:
            return False
        normal = self.net.normal_valve_state
        return not valve_state or all(normal.get(k) == v for k, v in valve_state.items())

    def power_kw(self, sol: Solution) -> float:
        return pump_power_kw(sol.pump_q, sol.pump_head, sol.pump_speed, self.net.pump, self.net.hyd["water"])

    def efficiency(self, sol: Solution) -> float:
        return pump_efficiency(sol.pump_q, sol.pump_speed, self.net.pump)

    def close(self):
        self.model.close()
