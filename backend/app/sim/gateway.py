"""Observation gateway: the only path from the plant to anything else.

It hands out what instruments would report and nothing more:
  * telemetry      noisy readings of the 11 always-on sensors, every tick
  * pump power     the booster's electrical input as its drive reports it
  * on-demand read one noisy reading of a manual / clamp-on point, averaged
                   over the frozen evidence window, at a cost in technician minutes

The plant reference is private. Fault location, true flows and true pressures
never leave through this class.
"""
from __future__ import annotations

from collections import deque
from dataclasses import dataclass

import numpy as np

from .. import config
from ..network.model import Network

__all__ = ["ObservationGateway", "Reading", "EvidenceWindow"]


@dataclass(frozen=True)
class Reading:
    sensor_id: str
    value: float
    unit: str
    cost_min: float
    repeated: bool = False


@dataclass(frozen=True)
class EvidenceWindow:
    start_min: float
    end_min: float
    ticks: int
    telemetry_mean: np.ndarray      # window mean of the noisy telemetry (len = n telemetry)
    pump_speed: float
    valve_state: dict


class ObservationGateway:
    def __init__(self, plant, noise_seed: int, keep: int = 600):
        self.__plant = plant
        self._net: Network = plant.net
        self._rng = np.random.default_rng(noise_seed)
        self._rng_od = np.random.default_rng(noise_seed + 7919)
        net = self._net
        self._tel_idx = np.array(net.telemetry_idx)
        self._abs = np.array([s["noise"]["abs"] for s in net.sensors])
        self._rel = np.array([s["noise"]["rel"] for s in net.sensors])
        self._tel_log: deque = deque(maxlen=keep)       # (tick, t_min, noisy telemetry vector)
        self._power_log: deque = deque(maxlen=keep)
        self._window_true: np.ndarray | None = None
        self._window: EvidenceWindow | None = None
        self._od_cache: dict = {}
        self.cost_spent_min = 0.0

    # ------------------------------------------------------------ per tick
    def observe_tick(self) -> np.ndarray:
        """Sample the telemetry sensors for the plant's latest tick (once per tick)."""
        rec = self.__plant.last
        if self._tel_log and self._tel_log[-1][0] == rec.tick:
            return self._tel_log[-1][2]
        true = rec.channels[self._tel_idx]
        sigma = self._abs[self._tel_idx] + self._rel[self._tel_idx] * np.abs(true)
        noisy = true + sigma * self._rng.standard_normal(len(true))
        power = rec.pump_power_kw * (1.0 + 0.01 * self._rng.standard_normal())
        self._tel_log.append((rec.tick, rec.t_min, noisy))
        self._power_log.append((rec.tick, max(power, 0.0)))
        return noisy

    def telemetry(self) -> np.ndarray:
        """Latest noisy telemetry vector (network.telemetry order)."""
        return self._tel_log[-1][2]

    def telemetry_history(self, ticks: int) -> list:
        """[(tick, t_min, readings)] for the most recent `ticks` ticks."""
        return list(self._tel_log)[-ticks:]

    def pump_power_kw(self) -> float:
        return self._power_log[-1][1] if self._power_log else 0.0

    def pump_power_mean(self, ticks: int) -> float:
        vals = [p for _, p in list(self._power_log)[-ticks:]]
        return float(np.mean(vals)) if vals else 0.0

    # ----------------------------------------------------- evidence window
    def freeze_window(self, ticks: int = config.EVIDENCE_WINDOW_TICKS) -> EvidenceWindow:
        """Fix the evidence window for an investigation: the last `ticks` ticks.

        Local loggers on the manual-read points keep recording; an on-demand
        read returns that point's average over this same window."""
        plant = self.__plant
        recs = list(plant.records)[-ticks:]
        tel = list(self._tel_log)[-len(recs):]
        self._window_true = np.mean([r.channels for r in recs], axis=0)
        self._window = EvidenceWindow(
            start_min=recs[0].t_min, end_min=recs[-1].t_min, ticks=len(recs),
            telemetry_mean=np.mean([t[2] for t in tel], axis=0),
            pump_speed=plant.pump_speed, valve_state=dict(plant.valve_state))
        self._od_cache = {}
        self.cost_spent_min = 0.0
        return self._window

    @property
    def window(self) -> EvidenceWindow | None:
        return self._window

    def available_points(self) -> list:
        """On-demand measurement points that exist, with their cost."""
        return [{"sensor_id": s["id"], "kind": s["kind"], "class": s["class"], "label": s["label"],
                 "unit": s["unit"], "cost_min": s["cost_min"], "level": s["level"], "zone": s["zone"],
                 "read": s["id"] in self._od_cache} for s in self._net.on_demand]

    def read_on_demand(self, sensor_id: str) -> Reading:
        """Read one on-demand point. Raises KeyError for a point that does not exist."""
        s = self._net.sensor_by_id.get(sensor_id)
        if s is None or s["mode"] != "on_demand":
            raise KeyError(f"no on-demand measurement point named {sensor_id!r}")
        if self._window_true is None:
            raise RuntimeError("no evidence window is frozen")
        if sensor_id in self._od_cache:
            return Reading(sensor_id, self._od_cache[sensor_id], s["unit"], 0.0, repeated=True)
        i = self._net.sensor_index[sensor_id]
        true = float(self._window_true[i])
        sigma = self._abs[i] + self._rel[i] * abs(true)
        value = true + sigma * float(self._rng_od.standard_normal())
        self._od_cache[sensor_id] = value
        self.cost_spent_min += float(s["cost_min"])
        return Reading(sensor_id, value, s["unit"], float(s["cost_min"]))
