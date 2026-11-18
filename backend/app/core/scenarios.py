"""Judge scenarios.

Every scenario runs on the same simulation engine and the same two agents.
A scenario is nothing more than a seeded sampler that decides which hidden
fault the plant gets. Scenario text never reveals where the fault is.
"""
from __future__ import annotations

import numpy as np

from ..network.model import Network
from ..sim.plant import Fault

SCENARIOS = [
    {
        "id": "hidden_leak",
        "title": "Hidden leak",
        "summary": "A leak starts on one pipe somewhere in the building. Nobody is told where.",
        "watch_for": "How soon the detector fires, and how few readings the agent needs to find the pipe.",
    },
    {
        "id": "ambiguous_leak",
        "title": "Ambiguous leak",
        "summary": "A small leak whose telemetry signature fits several pipes equally well.",
        "watch_for": "The agent asking for the one reading that separates the candidates.",
    },
    {
        "id": "false_alarm",
        "title": "False alarm",
        "summary": "Water use rises sharply for a legitimate reason and looks like a leak on the main meters.",
        "watch_for": "Whether the system tells consumption from leakage and leaves the valves alone.",
    },
    {
        "id": "unsafe_isolation",
        "title": "Unsafe isolation",
        "summary": "A leak where the obvious valve closure would cut off groups that must stay in service.",
        "watch_for": "The safety validator rejecting a plan, and the agent finding a safer one.",
    },
    {
        "id": "energy_tradeoff",
        "title": "Energy trade-off",
        "summary": "A leak with more than one feasible response, each with a different water, energy and service cost.",
        "watch_for": "The side-by-side comparison of options and the reasoning behind the recommendation.",
    },
]
SCENARIO_BY_ID = {s["id"]: s for s in SCENARIOS}

UPPER = {"L05", "L06", "L07", "L08", "L09", "L10", "L11"}
NON_PRV = {"L06", "L07", "L08", "L09", "L10", "L11"}
PROTECTED_RISER_B = ["P-RB-06", "P-RB-07", "P-RB-08", "P-RB-09", "P-RB-10", "P-RB-11", "P-RB-RF"]


def sample_fault(net: Network, scenario: str, seed: int) -> Fault:
    """The hidden fault for a scenario and seed. Deterministic for a given pair."""
    rng = np.random.default_rng(int(seed) * 7919 + 104729)
    floor_pipes = [p for p in net.pipes if p["leak_candidate"] and p["kind"] in ("branch", "feed", "cross")]

    def leak(pool, lo, hi):
        pipe = pool[int(rng.integers(len(pool)))]
        return Fault("leak", pipe["id"] if isinstance(pipe, dict) else pipe, float(rng.uniform(lo, hi)),
                     fraction=float(rng.uniform(0.15, 0.85)))

    if scenario == "hidden_leak":
        return leak(floor_pipes, 0.10, 0.30)
    if scenario == "ambiguous_leak":
        return leak([p for p in floor_pipes if p["level"] in UPPER], 0.08, 0.15)
    if scenario == "false_alarm":
        pool = [n for n in net.nodes if n["kind"] == "demand" and not n["demand"]["protected"]
                and n["level"] != "ROOF"]
        node = pool[int(rng.integers(len(pool)))]
        return Fault("demand_surge", node["id"], float(rng.uniform(0.12, 0.25)))
    if scenario == "unsafe_isolation":
        return leak(PROTECTED_RISER_B, 0.12, 0.30)
    if scenario == "energy_tradeoff":
        return leak([p for p in floor_pipes if p["level"] in NON_PRV], 0.15, 0.30)
    raise ValueError(f"unknown scenario {scenario!r}")
