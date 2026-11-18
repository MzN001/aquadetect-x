"""Deterministic safety validator.

Hard constraints. Nothing here is negotiable by an agent: a plan that fails any
check cannot be recommended or executed. The validator reads the option's
actions and the hydraulic evaluation produced by the planner's simulation; it
contains no learned component and no randomness.

Checks
    valves_exist          every valve named exists and is an isolation valve
    actions_consistent    no valve is both opened and closed; no no-op changes
    pump_speed            requested speed inside the drive's limits
    service_pressure      every fixture group still connected keeps >= minimum pressure
    max_pressure          no node above the system's pressure limit
    max_velocity          no pipe above the velocity limit
    protected_groups      protected groups stay connected and above minimum pressure
"""
from __future__ import annotations

from ..network.model import Network
from ..optimize.planner import Evaluation, Planner


def _check(cid, label, passed, value, limit, unit, detail) -> dict:
    return {"id": cid, "label": label, "passed": bool(passed),
            "value": None if value is None else round(float(value), 3),
            "limit": None if limit is None else round(float(limit), 3), "unit": unit, "detail": detail}


def validate(net: Network, planner: Planner, option: dict, evaluation: Evaluation | None = None) -> dict:
    """Return a SafetyResult for one intervention."""
    c = net.constraints
    actions = option["actions"]
    closes = [a["target"] for a in actions if a["type"] == "close_valve"]
    opens = [a["target"] for a in actions if a["type"] == "open_valve"]
    speeds = [a["value"] for a in actions if a["type"] == "set_pump_speed"]
    checks = []

    # 1. valves exist and can be operated
    unknown = [v for v in closes + opens if v not in net.valve_by_id]
    not_iso = [v for v in closes + opens if v in net.valve_by_id and net.valve_by_id[v]["type"] != "isolation"]
    ok = not unknown and not not_iso
    detail = "All valves named exist and are isolation valves." if ok else \
        ("Unknown valves: " + ", ".join(unknown) if unknown else "") + \
        (" Not isolation valves: " + ", ".join(not_iso) if not_iso else "")
    checks.append(_check("valves_exist", "Valves exist", ok, len(closes) + len(opens), None, "valves", detail.strip()))

    # 2. consistent state changes
    both = sorted(set(closes) & set(opens))
    dup = sorted({v for v in closes if closes.count(v) > 1} | {v for v in opens if opens.count(v) > 1})
    state = planner.valve_state
    noop = [v for v in closes if state.get(v) == "closed"] + [v for v in opens if state.get(v) == "open"]
    ok2 = not both and not dup and not noop and len(speeds) <= 1
    if ok2:
        detail = "Every valve changes state exactly once."
    else:
        bits = []
        if both:
            bits.append("opened and closed in the same plan: " + ", ".join(both))
        if dup:
            bits.append("listed twice: " + ", ".join(dup))
        if noop:
            bits.append("already in the requested state: " + ", ".join(sorted(set(noop))))
        if len(speeds) > 1:
            bits.append("more than one pump speed requested")
        detail = "Inconsistent actions: " + "; ".join(bits) + "."
    checks.append(_check("actions_consistent", "Consistent valve changes", ok2, None, None, "", detail))

    # 3. pump speed limits
    lo, hi = c["pump_speed_min"], c["pump_speed_max"]
    if speeds:
        sp = float(speeds[0])
        ok3 = lo - 1e-9 <= sp <= hi + 1e-9
        checks.append(_check("pump_speed", "Pump speed within limits", ok3, sp, lo, "relative speed",
                             f"Requested {sp:.2f}; the drive allows {lo:.2f} to {hi:.2f}."))
    else:
        checks.append(_check("pump_speed", "Pump speed within limits", True, planner.pump_speed, lo,
                             "relative speed", "Pump speed is not changed."))

    static_ok = all(ch["passed"] for ch in checks)
    if not static_ok:
        # Hydraulics of an ill-formed plan are meaningless; report the remaining checks as not evaluated.
        for cid, label, unit in (("service_pressure", "Minimum service pressure", "m"),
                                 ("max_pressure", "Maximum pressure", "m"),
                                 ("max_velocity", "Maximum velocity", "m/s"),
                                 ("protected_groups", "Protected groups in service", "groups")):
            checks.append(_check(cid, label, False, None, None, unit, "Not evaluated: the plan is not well formed."))
        return _result(checks)

    ev = evaluation or planner.evaluate(option["id"])

    # 4. service pressure at groups that are still connected
    p_min = min(ev.min_pressure) if ev.min_pressure else 0.0
    node = ev.min_node[ev.min_pressure.index(p_min)] if ev.min_pressure else ""
    lim = c["min_service_pressure_m"]
    ok4 = p_min >= lim - 1e-6
    where = f" at {net.node_by_id[node]['label']}" if node in net.node_by_id else ""
    checks.append(_check("service_pressure", "Minimum service pressure", ok4, p_min, lim, "m",
                         f"Lowest pressure at a connected fixture group over the horizon is {p_min:.1f} m{where}; "
                         f"the minimum is {lim:.0f} m."))

    # 5. maximum pressure
    p_max = max(ev.max_pressure) if ev.max_pressure else 0.0
    ok5 = p_max <= c["max_pressure_m"] + 1e-6
    checks.append(_check("max_pressure", "Maximum pressure", ok5, p_max, c["max_pressure_m"], "m",
                         f"Highest pressure in the network is {p_max:.1f} m; the limit is {c['max_pressure_m']:.0f} m."))

    # 6. maximum velocity
    v_max = max(ev.max_velocity) if ev.max_velocity else 0.0
    ok6 = v_max <= c["max_velocity_mps"] + 1e-6
    checks.append(_check("max_velocity", "Maximum velocity", ok6, v_max, c["max_velocity_mps"], "m/s",
                         f"Highest pipe velocity is {v_max:.2f} m/s; the limit is {c['max_velocity_mps']:.1f} m/s."))

    # 7. protected groups
    hit = sorted(set(net.protected_nodes) & (ev.isolated_nodes | ev.affected))
    ok7 = not hit
    if ok7:
        detail = "All protected groups stay connected and fully served: " + \
            ", ".join(net.node_by_id[d]["label"] for d in net.protected_nodes) + "."
    else:
        detail = "Protected groups would lose supply or pressure: " + \
            ", ".join(net.node_by_id[d]["label"] for d in hit) + "."
    checks.append(_check("protected_groups", "Protected groups in service", ok7, len(hit), 0, "groups", detail))
    return _result(checks)


def _result(checks: list) -> dict:
    """Each failed check's detail is a self-contained sentence, so it doubles as the violation text."""
    failed = [ch for ch in checks if not ch["passed"]]
    violations = [ch["detail"] for ch in failed if not ch["detail"].startswith("Not evaluated")]
    return {"passed": not failed, "checks": checks, "violations": violations or [ch["detail"] for ch in failed]}
