"""Pump efficiency and electrical power.

    P_electrical [kW] = rho * g * Q * H / (eta_pump(Q, w) * eta_drive) / 1000

with Q in m3/s, H in m. eta_pump follows a parabola around the best-efficiency
point, shifted with speed by the affinity laws (efficiency is evaluated at the
equivalent full-speed flow Q / w).
"""
from __future__ import annotations


def pump_efficiency(q_lps: float, speed: float, pump: dict) -> float:
    eff = pump["efficiency"]
    if speed <= 0:
        return eff["min_efficiency"]
    q_eq = q_lps / speed
    x = (q_eq - eff["bep_flow_lps"]) / eff["bep_flow_lps"]
    eta = eff["bep_efficiency"] * (1.0 - x * x)
    return float(min(eff["bep_efficiency"], max(eff["min_efficiency"], eta)))


def pump_power_kw(q_lps: float, head_m: float, speed: float, pump: dict, water: dict) -> float:
    """Electrical input power of the booster pump, kW."""
    if q_lps <= 0 or head_m <= 0 or speed <= 0:
        return 0.0
    eta = pump_efficiency(q_lps, speed, pump) * pump["motor_drive_efficiency"]
    hydraulic_w = water["density_kg_m3"] * water["g_m_s2"] * (q_lps / 1000.0) * head_m
    return float(hydraulic_w / eta / 1000.0)
