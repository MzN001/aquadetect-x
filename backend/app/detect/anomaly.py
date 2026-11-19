"""Turns a detector alarm into the structured AnomalyEvent the agents receive."""
from __future__ import annotations

import datetime as dt
import uuid

import numpy as np

from .. import config
from ..network.model import Network
from .mewma import CONFIRM_TICKS, METHOD, Baseline, DetectorState


def window_table(net: Network, baseline: Baseline, history: list, expected: list) -> list:
    """Per telemetry sensor: window-mean observation against the baseline expectation.

    `history` is [(tick, t_min, readings)], `expected` the matching nominal expectations."""
    obs = np.mean([h[2] for h in history], axis=0)
    ks = [baseline.k(h[1]) for h in history]
    exp = np.mean([e + baseline.bias[k] for e, k in zip(expected, ks)], axis=0)
    sd = np.mean([baseline.std[k] for k in ks], axis=0) / np.sqrt(len(history))
    rows = []
    for j, s in enumerate(net.telemetry):
        rows.append({"sensor_id": s["id"], "label": s["label"], "unit": s["unit"],
                     "observed": round(float(obs[j]), 4), "expected": round(float(exp[j]), 4),
                     "residual": round(float(obs[j] - exp[j]), 4),
                     "z": round(float((obs[j] - exp[j]) / sd[j]), 2)})
    return rows


def build_anomaly_event(net: Network, baseline: Baseline, state: DetectorState, history: list,
                        expected: list, t_min: float) -> dict:
    rows = window_table(net, baseline, history, expected)
    ranked = sorted(rows, key=lambda r: -abs(r["z"]))
    affected = [r for r in ranked if abs(r["z"]) >= 2.0][:6] or ranked[:3]
    by_id = {r["sensor_id"]: r for r in rows}
    minutes = len(history) * config.TICK_MINUTES
    evidence = []
    main = by_id.get("FT-MAIN")
    if main:
        evidence.append(f"Main inflow averaged {main['observed']:.2f} L/s over the last {minutes} min, "
                        f"{main['residual']:+.2f} L/s against the model's {main['expected']:.2f} L/s.")
    # the riser base flows, the largest deviation first: they say which riser, and so which tower
    risers = sorted((r for r in rows if r["sensor_id"].startswith("FT-R")), key=lambda r: -abs(r["z"]))
    if risers:
        parts = [f"{r['label'].replace(' base flow', '')} {r['residual']:+.3f} L/s (z {r['z']:+.1f})"
                 for r in risers[:2]]
        evidence.append("Riser base flows: " + "; ".join(parts) + ".")
    pp = by_id.get("PT-PUMP")
    if pp and abs(pp["z"]) >= 2.0:
        evidence.append(f"Pump discharge pressure {pp['residual']:+.2f} m against expectation (z {pp['z']:+.1f}).")
    conf = baseline.confidence(state.score)
    evidence.append(f"Detector score {state.score:.1f} stayed above the threshold {state.threshold:.1f} for "
                    f"{CONFIRM_TICKS} consecutive ticks; {conf:.1%} of held-out normal operation scores lower.")
    return {
        "event_id": "AN-" + uuid.uuid4().hex[:8].upper(),
        "detected_at": dt.datetime.now(dt.timezone.utc).isoformat(timespec="milliseconds"),
        "sim_time_min": float(t_min),
        "clock": config.clock_label(t_min),
        "method": METHOD,
        "score": round(float(state.score), 2),
        "threshold": round(float(state.threshold), 2),
        "confidence": round(float(conf), 4),
        "affected_sensors": affected,
        "evidence": evidence,
        "window": {"start_min": float(history[0][1]), "end_min": float(history[-1][1]), "ticks": len(history)},
    }
