"""Generate the shared hydraulic network definition for AquaDetect X.

The network is a *representative* boosted cold-water system for the 12-level
Baniyas Towers block: Tower B (the campus) and Tower A, joined by a glazed core.
It is NOT derived from campus engineering drawings.

Every element defined here keeps the same ID in three places:
  * shared/network.json   (this file's output, the contract)
  * the EPANET model      (backend/app/sim)
  * the 3D digital twin   (web/)

Topology
--------
  break tank -> variable-speed booster pump -> basement header (one plant room for the block)
      Tower B: riser A (core side) and riser B (far end), roof tie joining their heads
      Tower A: riser C (core side) and riser D (far end), roof tie joining their heads,
               fed through the basement under the core
  each level, in each tower:
      riser A -> feed valve [-> PRV on L00-L05] -> tee A -> branches D1, D4
      riser B -> feed valve [-> PRV on L00-L05] -> tee B -> branches D2, D3
      tee A -> cross-connection -> (normally closed valve) -> tee B
      Tower A mirrors this across the core: risers C and D, branches D5, D8 and D6, D7,
      and a cross-connection from tee C to tee D

Run:  python -m app.network.generate          (from backend/)
"""
from __future__ import annotations

import json
import math
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
SHARED = ROOT / "shared"

# --------------------------------------------------------------------------
# Geometry (scene frame, metres). See shared/building.json -> frame.
# --------------------------------------------------------------------------
# Tower A is Tower B mirrored across the glazed core between the wings (x -> 2 * CORE_X - x).
CORE_X = 17.875


def mirror_x(x: float) -> float:
    return round(2 * CORE_X - x, 3)


# Risers stand in service shafts, as in practice: riser A in the main core beside the lifts,
# riser B in the stair core at the far end. Each floor's tee sits in the corridor ceiling nearby.
# Tower A's risers C and D stand in the mirrored shafts.
RISERS = {"A": (14.2, -4.2), "B": (-15.6, 3.6)}       # (x, z)
TEES = {"A": (11.0, -1.8), "B": (-12.6, 1.6)}
for _b, _a in (("A", "C"), ("B", "D")):
    RISERS[_a] = (mirror_x(RISERS[_b][0]), RISERS[_b][1])
    TEES[_a] = (mirror_x(TEES[_b][0]), TEES[_b][1])
CORRIDOR_Z = -0.6       # the basement run and the roof tie follow the central corridor line
CEILING_DROP = 0.6      # mains run 0.6 m below the slab above
FIXTURE_HEIGHT = 1.0    # demand node elevation above finished floor
BASEMENT_Y = -3.0       # plant-room pipe centreline
ROOF_PIPE_OFFSET = 0.7  # roof tie height above the roof slab
SIDES = ("A", "B", "C", "D")
TOWER_A_SIDES = ("C", "D")

# The two towers. Per tower: its riser sides, the cross-connection id suffix and its sensor suffix,
# the roof zone and roof-services node, and the words added to labels (Tower B is the campus and
# keeps the plain labels it has always had).
TOWERS = [
    {"sides": ("A", "B"), "xc": "XC", "xq": "", "roof_zone": "ROOF", "roof_node": "D-RF", "roof_x": 1.5,
     "tag": ""},
    {"sides": ("C", "D"), "xc": "XCD", "xq": "-CD", "roof_zone": "ROOF-CD", "roof_node": "D-RF2",
     "roof_x": mirror_x(1.5), "tag": ", Tower A"},
]
RISER_NAME = {"A": "Riser A", "B": "Riser B", "C": "Tower A riser C", "D": "Tower A riser D"}

# Where each fixture group sits on its floor, (x, z). Washrooms are stacked floor above floor beside
# the risers, which is how towers are plumbed; the other rooms sit where the floor's use puts them.
# k=1 core-side washrooms and k=4 are fed from tee A; k=2 far-end washrooms and k=3 from tee B.
# Tower A's groups k=5..8 mirror k=1..4: k=5 and k=8 from tee C, k=6 and k=7 from tee D.
SPOTS_DEFAULT = {1: (12.4, -8.6), 2: (-14.2, -7.8), 3: (-7.2, 0.9), 4: (8.4, 6.4)}
SPOTS_DEFAULT.update({k + 4: (mirror_x(x), z) for k, (x, z) in list(SPOTS_DEFAULT.items())})
SIDE_GROUPS = {"A": (1, 4), "B": (2, 3), "C": (5, 8), "D": (6, 7)}
SPOTS_LEVEL = {
    "L00": {3: (-5.5, 8.7), 4: (3.8, -8.4)},     # coffee kiosk by the lobby, kitchen at the back of house
    "L04": {3: (-13.2, 7.4), 4: (4.8, 8.2)},     # ablution rooms beside the two prayer rooms
    "L07": {3: (-1.5, 7.9), 4: (6.8, -8.3)},     # lab sinks along the windows, workshop wash-down at the back
    "L08": {3: (-8.8, -3.2), 4: (-3.0, 8.0)},    # safety shower at the lab door, lab sinks along the windows
    "L09": {3: (-8.8, -3.2), 4: (-3.0, 8.0)},
}
# runs that go out to the facade first and then along it (benches under the windows)
ALONG_FACADE = {("L07", 3), ("L08", 4), ("L09", 4)}

# --------------------------------------------------------------------------
# Hydraulic attributes
# --------------------------------------------------------------------------
ROUGHNESS_MM = 0.05     # Darcy-Weisbach absolute roughness
DIAMETER = {            # internal diameters, mm
    "suction": 80.0, "header": 80.0, "header_branch": 65.0,
    "riser_low": 65.0, "riser_high": 50.0, "roof": 40.0,
    "feed": 40.0, "cross": 32.0, "branch": 25.0,
}
# branch bore by what it serves: flush valves, ablution taps and kitchens need more than a pantry tap
BRANCH_DIA = {"washroom": 32.0, "pantry": 20.0, "lab": 25.0, "ablution": 32.0, "kitchen": 32.0, "safety": 32.0}
MINOR_K = {"suction": 1.5, "header": 2.5, "header_branch": 1.5, "riser": 0.6,
           "roof": 1.5, "feed": 3.0, "cross": 2.0, "branch": 4.0}

PRV_LEVELS = {"L00", "L01", "L02", "L03", "L04", "L05"}
PRV_SETTING_M = 28.0
RISER_VALVE_LEVELS = {1: "03", 2: "06", 3: "09"}   # sectional valve at the start of P-Rx-<level>

RESERVOIR_HEAD_M = -1.8
PUMP = {
    "curve": [[0.0, 88.0], [3.0, 76.0], [6.0, 52.0]],     # [flow L/s, head m] at full speed
    "speed": {"default": 0.92, "min": 0.78, "max": 1.0},
    "efficiency": {
        "bep_flow_lps": 3.2, "bep_efficiency": 0.66, "min_efficiency": 0.08,
        "model": "eta(Q, w) = eta_bep * (1 - ((Q / w - Q_bep) / Q_bep)^2), clipped to [min, eta_bep]",
    },
    "motor_drive_efficiency": 0.90,
}

# Daily-mean demand per fixture group, L/s
BASE_DEMAND = {"washroom": 0.014, "pantry": 0.005, "lab": 0.009, "ablution": 0.016,
               "kitchen": 0.030, "safety": 0.002, "roof": 0.015}

# 24 hourly multipliers per category (normalised to mean 1.0 below)
RAW_PATTERNS = {
    "washroom": [0.05, 0.04, 0.04, 0.04, 0.05, 0.10, 0.35, 0.90, 1.60, 2.10, 2.40, 2.50,
                 2.30, 2.00, 1.70, 1.60, 1.70, 1.90, 1.80, 1.40, 0.90, 0.45, 0.15, 0.08],
    "pantry":   [0.03, 0.03, 0.03, 0.03, 0.03, 0.08, 0.40, 1.20, 1.80, 1.90, 2.00, 2.60,
                 3.00, 2.40, 1.60, 1.50, 1.60, 1.70, 1.40, 1.00, 0.60, 0.25, 0.08, 0.04],
    "lab":      [0.02, 0.02, 0.02, 0.02, 0.02, 0.02, 0.10, 0.60, 1.80, 2.60, 2.80, 2.70,
                 2.00, 2.40, 2.60, 2.30, 1.80, 1.00, 0.60, 0.30, 0.10, 0.04, 0.02, 0.02],
    "ablution": [0.03, 0.03, 0.03, 0.03, 0.15, 0.40, 0.15, 0.20, 0.40, 0.50, 0.70, 1.60,
                 4.20, 2.20, 0.90, 3.60, 1.40, 3.20, 1.60, 3.00, 1.00, 0.30, 0.08, 0.04],
    "kitchen":  [0.05, 0.05, 0.05, 0.05, 0.08, 0.30, 1.20, 2.20, 2.40, 2.00, 2.20, 2.80,
                 3.00, 2.40, 1.60, 1.20, 1.10, 1.20, 1.10, 0.80, 0.50, 0.30, 0.10, 0.06],
    "safety":   [1.0] * 24,
    "roof":     [0.70, 0.70, 0.70, 0.70, 0.70, 0.80, 0.90, 1.00, 1.10, 1.20, 1.30, 1.30,
                 1.30, 1.30, 1.30, 1.20, 1.20, 1.10, 1.00, 0.90, 0.90, 0.80, 0.80, 0.70],
}

# Demand groups per level: k -> (label, category, protected)
#   k=1 side A back, k=4 side A front, k=2 side B back, k=3 side B front
DEFAULT_GROUPS = {
    1: ("Washrooms, core side", "washroom", False),
    2: ("Washrooms, far end", "washroom", False),
    3: ("Drinking fountains", "pantry", False),
    4: ("Pantry", "pantry", False),
}
LEVEL_GROUPS = {
    "L00": {3: ("Coffee kiosk", "pantry", False), 4: ("Cafeteria kitchen", "kitchen", True)},
    "L04": {3: ("Ablution, women's prayer room", "ablution", False),
            4: ("Ablution, men's prayer room", "ablution", False)},
    "L07": {3: ("Engineering lab sinks", "lab", False), 4: ("Workshop wash-down", "lab", False)},
    "L08": {3: ("Safety showers and eyewash", "safety", True), 4: ("Health lab sinks", "lab", False)},
    "L09": {3: ("Safety showers and eyewash", "safety", True), 4: ("Health lab sinks", "lab", False)},
}
# Tower A is not the campus and its floor uses are not published: every level gets the default rooms.
TOWER_A_GROUPS = {k + 4: g for k, g in DEFAULT_GROUPS.items()}

SENSOR_SPEC = {
    # kind/mode -> (noise_abs, noise_rel, cost_min)
    "telemetry_flow": (0.002, 0.005, 0.0),
    "telemetry_pressure": (0.03, 0.0, 0.0),
    "riser_clamp": (0.004, 0.02, 8.0),
    "feed_meter": (0.002, 0.015, 4.0),
    "branch_clamp": (0.004, 0.02, 6.0),
    "cross_clamp": (0.004, 0.02, 6.0),
    "sub_meter": (0.001, 0.015, 3.0),
}


# --------------------------------------------------------------------------
# helpers
# --------------------------------------------------------------------------
def r3(p):
    return [round(float(v), 3) for v in p]


def path_length(path):
    return sum(math.dist(path[i], path[i + 1]) for i in range(len(path) - 1))


def point_at(path, d):
    """Point at distance d (m) from the start of a polyline."""
    d = max(0.0, min(d, path_length(path)))
    for i in range(len(path) - 1):
        seg = math.dist(path[i], path[i + 1])
        if d <= seg or i == len(path) - 2:
            t = 0.0 if seg == 0 else min(1.0, d / seg)
            return [path[i][j] + (path[i + 1][j] - path[i][j]) * t for j in range(3)]
        d -= seg
    return list(path[-1])


def point_from_end(path, d):
    return point_at(path, path_length(path) - d)


def build():
    building = json.loads((SHARED / "building.json").read_text(encoding="utf-8"))
    levels = building["levels"]
    roof_y = building["roof_elevation"] + ROOF_PIPE_OFFSET

    nodes, pipes, valves, sensors = [], [], [], []
    node_pos = {}

    def add_node(nid, kind, pos, level=None, zone=None, label=None, **extra):
        node_pos[nid] = pos
        nodes.append({"id": nid, "kind": kind, "pos": r3(pos), "elevation": round(pos[1], 3),
                      "level": level, "zone": zone, "label": label or nid, **extra})

    def add_pipe(pid, a, b, kind, dia, k, level, zone, label, path=None, riser=None, leak=True):
        path = path or [node_pos[a], node_pos[b]]
        pipes.append({
            "id": pid, "from": a, "to": b, "kind": kind, "path": [r3(p) for p in path],
            "mid": r3(point_at(path, path_length(path) / 2)),
            "length": round(path_length(path), 3), "diameter_mm": dia,
            "roughness_mm": ROUGHNESS_MM, "minor_k": k,
            "level": level, "zone": zone, "riser": riser, "leak_candidate": leak, "label": label,
        })
        return path

    def pipe_path(pid):
        return next(p["path"] for p in pipes if p["id"] == pid)

    def add_valve(vid, pipe, at, label, level, zone, vtype="isolation", normal="open", offset=0.7, **extra):
        path = pipe_path(pipe)
        off = min(offset, path_length(path) * 0.35)
        pos = point_at(path, off) if at == "start" else point_from_end(path, off)
        valves.append({"id": vid, "type": vtype, "pipe": pipe, "at": at, "normal": normal,
                       "pos": r3(pos), "level": level, "zone": zone, "label": label, **extra})

    def add_sensor(sid, kind, spec, target_type, target, label, level, zone, mode, at=None, offset=1.3):
        na, nr, cost = SENSOR_SPEC[spec]
        if target_type == "pipe":
            path = pipe_path(target)
            off = min(offset, path_length(path) * 0.45)
            pos = point_at(path, off) if at != "end" else point_from_end(path, off)
        else:
            pos = node_pos[target]
        sensors.append({"id": sid, "kind": kind, "class": spec, "mode": mode,
                        "target": {"type": target_type, "id": target}, "at": at,
                        "pos": r3(pos), "level": level, "zone": zone, "label": label,
                        "unit": "m" if kind == "pressure" else "L/s",
                        "noise": {"abs": na, "rel": nr}, "cost_min": cost})

    # ---------------------------------------------------------------- plant
    add_node("RES", "reservoir", [4.0, RESERVOIR_HEAD_M, -5.5], zone="PLANT",
             label="Break tank", head=RESERVOIR_HEAD_M)
    add_node("J-PIN", "junction", [9.0, BASEMENT_Y, -5.5], zone="PLANT", label="Pump suction")
    add_node("J-POUT", "junction", [10.6, BASEMENT_Y, -5.5], zone="PLANT", label="Pump discharge")
    (ax, az), (bx, bz) = RISERS["A"], RISERS["B"]
    add_node("J-HDR", "junction", [ax, BASEMENT_Y, -5.5], zone="PLANT", label="Header tee")
    add_node("J-A-BASE", "junction", [ax, BASEMENT_Y, az], zone="RA-S0", label="Riser A base")
    add_node("J-B-BASE", "junction", [bx, BASEMENT_Y, bz], zone="RB-S0", label="Riser B base")

    add_pipe("P-SUC", "RES", "J-PIN", "suction", DIAMETER["suction"], MINOR_K["suction"], None, "PLANT",
             "Pump suction", path=[[5.5, BASEMENT_Y, -5.5], node_pos["J-PIN"]], leak=False)
    add_pipe("P-HDR", "J-POUT", "J-HDR", "header", DIAMETER["header"], MINOR_K["header"], None, "PLANT",
             "Discharge header", leak=False)
    add_pipe("P-HA", "J-HDR", "J-A-BASE", "header", DIAMETER["header_branch"], MINOR_K["header_branch"],
             None, "PLANT", "Header to riser A", leak=False)
    add_pipe("P-HB", "J-HDR", "J-B-BASE", "header", DIAMETER["header_branch"], MINOR_K["header_branch"],
             None, "PLANT", "Header to riser B",
             path=[node_pos["J-HDR"], [ax + 1.2, BASEMENT_Y, -5.5], [ax + 1.2, BASEMENT_Y, CORRIDOR_Z],
                   [bx, BASEMENT_Y, CORRIDOR_Z], node_pos["J-B-BASE"]], leak=False)

    pump = {"id": "PU-1", "from": "J-PIN", "to": "J-POUT",
            "pos": r3([9.8, BASEMENT_Y, -5.5]), "zone": "PLANT",
            "label": "Booster pump (variable speed)", **PUMP}

    add_valve("V-RA-0", "P-HA", "end", "Riser A base valve", None, "PLANT")
    add_valve("V-RB-0", "P-HB", "end", "Riser B base valve", None, "PLANT")

    # Tower A is fed from the same header, through the basement under the core
    (cx, cz), (dx, dz) = RISERS["C"], RISERS["D"]
    hz = -6.2           # a little behind the Tower B header run, so the two do not overlap
    add_node("J-HDR2", "junction", [cx, BASEMENT_Y, hz], zone="PLANT", label="Header tee, Tower A")
    add_node("J-C-BASE", "junction", [cx, BASEMENT_Y, cz], zone="RC-S0", label="Tower A riser C base")
    add_node("J-D-BASE", "junction", [dx, BASEMENT_Y, dz], zone="RD-S0", label="Tower A riser D base")
    add_pipe("P-HX", "J-HDR", "J-HDR2", "header", DIAMETER["header_branch"], MINOR_K["header_branch"],
             None, "PLANT", "Header to Tower A, under the core",
             path=[node_pos["J-HDR"], [ax, BASEMENT_Y, hz], node_pos["J-HDR2"]], leak=False)
    add_pipe("P-HC", "J-HDR2", "J-C-BASE", "header", DIAMETER["header_branch"], MINOR_K["header_branch"],
             None, "PLANT", "Header to riser C", leak=False)
    add_pipe("P-HD", "J-HDR2", "J-D-BASE", "header", DIAMETER["header_branch"], MINOR_K["header_branch"],
             None, "PLANT", "Header to riser D",
             path=[node_pos["J-HDR2"], [cx + 1.2, BASEMENT_Y, hz], [cx + 1.2, BASEMENT_Y, CORRIDOR_Z],
                   [dx, BASEMENT_Y, CORRIDOR_Z], node_pos["J-D-BASE"]], leak=False)
    add_valve("V-RC-0", "P-HC", "end", "Tower A riser C base valve", None, "PLANT")
    add_valve("V-RD-0", "P-HD", "end", "Tower A riser D base valve", None, "PLANT")

    # --------------------------------------------------------------- risers
    def section(code):  # riser section index by level code
        n = int(code)
        return 0 if n <= 2 else 1 if n <= 5 else 2 if n <= 8 else 3

    for side in SIDES:
        rx, rz = RISERS[side]
        prev = f"J-{side}-BASE"
        for lv in levels:
            code = lv["id"][1:]
            y = lv["elevation"] + lv["height"] - CEILING_DROP
            nid = f"J-{side}-{code}"
            zone = f"R{side}-S{section(code)}"
            add_node(nid, "junction", [rx, y, rz], level=lv["id"], zone=zone,
                     label=f"{RISER_NAME[side]} tee, {lv['name']}")
            dia = DIAMETER["riser_low"] if int(code) <= 5 else DIAMETER["riser_high"]
            lower = "basement" if prev.endswith("BASE") else f"L{int(code) - 1:02d}"
            add_pipe(f"P-R{side}-{code}", prev, nid, "riser", dia, MINOR_K["riser"], lv["id"], zone,
                     f"{RISER_NAME[side]}, {lower} to {lv['id']}", riser=side)
            prev = nid
        top = f"J-{side}-RF"
        add_node(top, "junction", [rx, roof_y, rz], level="ROOF", zone=f"R{side}-S3",
                 label=f"{RISER_NAME[side]} head")
        add_pipe(f"P-R{side}-RF", prev, top, "riser", DIAMETER["riser_high"], MINOR_K["riser"], "ROOF",
                 f"R{side}-S3", f"{RISER_NAME[side]}, L11 to roof", riser=side)
        for idx, code in RISER_VALVE_LEVELS.items():
            add_valve(f"V-R{side}-{idx}", f"P-R{side}-{code}", "start",
                      f"{RISER_NAME[side]} sectional valve {idx}", f"L{code}", f"R{side}-S{idx}")

    # ------------------------------------------------------------------ roof
    # each tower's roof services hang off a tie joining its two riser heads
    for tw in TOWERS:
        rn, rzone = tw["roof_node"], tw["roof_zone"]
        add_node(rn, "demand", [tw["roof_x"], roof_y, CORRIDOR_Z], level="ROOF", zone=rzone,
                 label="Roof services" + tw["tag"],
                 demand={"base_lps": BASE_DEMAND["roof"], "category": "roof", "protected": False})
        for side in tw["sides"]:
            rx, rz = RISERS[side]
            add_pipe(f"P-XT-{side}", f"J-{side}-RF", rn, "roof", DIAMETER["roof"], MINOR_K["roof"],
                     "ROOF", rzone, f"Roof tie, riser {side} side" + tw["tag"], riser=None,
                     path=[[rx, roof_y, rz], [rx, roof_y, CORRIDOR_Z], node_pos[rn]])
            add_valve(f"V-XT-{side}", f"P-XT-{side}", "start", f"Roof tie valve {side}" + tw["tag"], "ROOF",
                      rzone)

    # ---------------------------------------------------------------- floors
    for lv in levels:
        lid, code = lv["id"], lv["id"][1:]
        y = lv["elevation"] + lv["height"] - CEILING_DROP
        yf = lv["elevation"] + FIXTURE_HEIGHT
        groups = {**DEFAULT_GROUPS, **LEVEL_GROUPS.get(lid, {}), **TOWER_A_GROUPS}

        for tw in TOWERS:
            tag = tw["tag"]
            for side in tw["sides"]:
                zone = f"{lid}-{side}"
                tee = f"N-{code}-{side}"
                rx, rz = RISERS[side]
                tx, tz = TEES[side]
                add_node(tee, "junction", [tx, y, tz], level=lid, zone=zone,
                         label=f"{lid} tee {side}{tag}")
                feed = f"P-{code}-C{side}"
                add_pipe(feed, f"J-{side}-{code}", tee, "feed", DIAMETER["feed"], MINOR_K["feed"], lid, zone,
                         f"{lid} feed {side}{tag}", riser=side, path=[[rx, y, rz], [rx, y, tz], [tx, y, tz]])
                add_valve(f"V-{code}-C{side}", feed, "start", f"{lid} feed valve {side}{tag}", lid, zone)
                if lid in PRV_LEVELS:
                    add_valve(f"PRV-{code}-{side}", feed, "end", f"{lid} pressure-reducing valve {side}{tag}",
                              lid, zone, vtype="prv", normal="active", offset=0.9, setting_m=PRV_SETTING_M)
                add_sensor(f"FQ-{code}-{side}", "flow", "feed_meter", "pipe", feed,
                           f"{lid} feed meter {side}{tag}", lid, zone, "on_demand", at="start", offset=1.6)

                for k in SIDE_GROUPS[side]:
                    label, cat, protected = groups[k]
                    dx, dz = SPOTS_LEVEL.get(lid, {}).get(k, SPOTS_DEFAULT[k])
                    dn = f"D-{code}-{k}"
                    dpos = [dx, yf, dz]
                    add_node(dn, "demand", dpos, level=lid, zone=zone, label=f"{lid} {label}{tag}",
                             demand={"base_lps": BASE_DEMAND[cat], "category": cat, "protected": protected})
                    br = f"P-{code}-D{k}"
                    # along the corridor and into the room, or out to the facade and along the windows;
                    # then down to fixture height
                    turn = [tx, y, dz] if (lid, k) in ALONG_FACADE else [dx, y, tz]
                    route = [[tx, y, tz], turn, [dx, y, dz], dpos]
                    route = [pt for i, pt in enumerate(route) if i == 0 or pt != route[i - 1]]
                    add_pipe(br, tee, dn, "branch", BRANCH_DIA[cat], MINOR_K["branch"], lid, zone,
                             f"{lid} branch to {label.lower()}{tag}", path=route, riser=side)
                    add_valve(f"V-{code}-D{k}", br, "start", f"{lid} branch valve {k}{tag}", lid, zone, offset=1.2)
                    add_sensor(f"BQ-{code}-{k}", "flow", "branch_clamp", "pipe", br,
                               f"{lid} branch {k} clamp-on flow{tag}", lid, zone, "on_demand", at="start",
                               offset=2.6)
                    add_sensor(f"DM-{code}-{k}", "consumption", "sub_meter", "node", dn,
                               f"{lid} sub-meter, {label.lower()}{tag}", lid, zone, "on_demand")

            # cross-connection: fed from the core-side tee, normally closed at the far-end tee
            s1, s2 = tw["sides"]
            xc = f"P-{code}-{tw['xc']}"
            (t1x, t1z), (t2x, t2z) = TEES[s1], TEES[s2]
            add_pipe(xc, f"N-{code}-{s1}", f"N-{code}-{s2}", "cross", DIAMETER["cross"], MINOR_K["cross"], lid,
                     f"{lid}-{s1}", f"{lid} cross-connection{tag}",
                     path=[[t1x, y, t1z], [t1x, y, CORRIDOR_Z], [t2x, y, CORRIDOR_Z], [t2x, y, t2z]])
            add_valve(f"V-{code}-{tw['xc']}", xc, "end", f"{lid} cross-connection valve{tag}", lid, f"{lid}-{s1}",
                      normal="closed", offset=1.0)
            add_sensor(f"XQ-{code}{tw['xq']}", "flow", "cross_clamp", "pipe", xc,
                       f"{lid} cross-connection clamp-on flow{tag}", lid, f"{lid}-{s1}", "on_demand", at="start",
                       offset=2.0)

    # ------------------------------------------------------------- telemetry
    add_sensor("FT-MAIN", "flow", "telemetry_flow", "pipe", "P-HDR", "Main inflow", None, "PLANT",
               "telemetry", at="start", offset=1.6)
    add_sensor("PT-PUMP", "pressure", "telemetry_pressure", "node", "J-POUT", "Pump discharge pressure",
               None, "PLANT", "telemetry")
    for side in SIDES:
        add_sensor(f"FT-R{side}", "flow", "telemetry_flow", "pipe", f"P-R{side}-00",
                   f"{RISER_NAME[side]} base flow", None, f"R{side}-S0", "telemetry", at="start", offset=2.0)
        for code in ("03", "07", "11"):
            add_sensor(f"PT-R{side}-{code}", "pressure", "telemetry_pressure", "node", f"J-{side}-{code}",
                       f"{RISER_NAME[side]} pressure, L{code}", f"L{code}", f"R{side}-S{section(code)}",
                       "telemetry")
        for idx, code in RISER_VALVE_LEVELS.items():
            add_sensor(f"RQ-{side}-{idx}", "flow", "riser_clamp", "pipe", f"P-R{side}-{code}",
                       f"{RISER_NAME[side]} clamp-on flow below L{code}", f"L{code}", f"R{side}-S{idx}",
                       "on_demand", at="start", offset=1.5)
    add_sensor("FT-XT", "flow", "telemetry_flow", "pipe", "P-XT-A", "Roof tie flow", "ROOF", "ROOF",
               "telemetry", at="start", offset=3.0)
    add_sensor("DM-RF", "consumption", "sub_meter", "node", "D-RF", "Roof services sub-meter",
               "ROOF", "ROOF", "on_demand")
    add_sensor("FT-XT2", "flow", "telemetry_flow", "pipe", "P-XT-C", "Roof tie flow, Tower A", "ROOF", "ROOF-CD",
               "telemetry", at="start", offset=3.0)
    add_sensor("DM-RF2", "consumption", "sub_meter", "node", "D-RF2", "Roof services sub-meter, Tower A",
               "ROOF", "ROOF-CD", "on_demand")

    # --------------------------------------------------------------- patterns
    patterns = {}
    for cat, raw in RAW_PATTERNS.items():
        mean = sum(raw) / len(raw)
        patterns[cat] = [round(v / mean, 4) for v in raw]

    total_demand = sum(n["demand"]["base_lps"] for n in nodes if n["kind"] == "demand")
    net = {
        "schema": "aquadetect.network/1",
        "meta": {
            "name": "Baniyas Towers A and B — representative boosted cold-water network",
            "disclaimer": building["disclaimer"],
            "units": {"length": "m", "diameter": "mm", "flow": "L/s", "pressure": "m (head)",
                      "elevation": "m above ground", "power": "kW", "energy": "kWh"},
            "counts": {
                "nodes": len(nodes), "pipes": len(pipes), "valves": len(valves), "sensors": len(sensors),
                "leak_candidates": sum(1 for p in pipes if p["leak_candidate"]),
                "demand_nodes": sum(1 for n in nodes if n["kind"] == "demand"),
                "telemetry_sensors": sum(1 for s in sensors if s["mode"] == "telemetry"),
                "on_demand_points": sum(1 for s in sensors if s["mode"] == "on_demand"),
            },
            "mean_demand_lps": round(total_demand, 4),
            "total_pipe_length_m": round(sum(p["length"] for p in pipes), 1),
        },
        "levels": [{**lv, "pipe_y": round(lv["elevation"] + lv["height"] - CEILING_DROP, 3)} for lv in levels],
        "hydraulics": {
            "solver": "EPANET 2.2 (via WNTR)",
            "headloss": "D-W",
            "flow_units": "LPS",
            "demand_model": "PDA",
            "pda": {"minimum_pressure_m": 0.0, "required_pressure_m": 10.0, "exponent": 0.5},
            "reservoir_head_m": RESERVOIR_HEAD_M,
            "leak_model": {"type": "emitter", "equation": "q = C * p^0.5", "exponent": 0.5,
                           "location": "junction at the pipe midpoint in the investigation model"},
            "constraints": {"min_service_pressure_m": 10.0, "max_pressure_m": 80.0,
                            "max_velocity_mps": 2.5,
                            "pump_speed_min": PUMP["speed"]["min"], "pump_speed_max": PUMP["speed"]["max"]},
            "tick_minutes": 5,
            "water": {"density_kg_m3": 998.2, "g_m_s2": 9.80665},
        },
        "demand_patterns": patterns,
        "nodes": nodes,
        "pipes": pipes,
        "pumps": [pump],
        "valves": valves,
        "sensors": sensors,
    }
    return net


def main():
    net = build()
    text = json.dumps(net, indent=1)
    # shared/ is the source; backend/shared/ is the copy a deployed backend carries
    for out in (SHARED / "network.json", ROOT / "backend" / "shared" / "network.json"):
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_bytes(text.encode("utf-8"))
        print(f"wrote {out.relative_to(ROOT)}")
    c = net["meta"]["counts"]
    print("counts:", json.dumps(c))
    print("mean demand", net["meta"]["mean_demand_lps"], "L/s | pipe length", net["meta"]["total_pipe_length_m"], "m")


if __name__ == "__main__":
    main()
