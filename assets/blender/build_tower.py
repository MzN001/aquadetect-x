"""Build the Baniyas Towers block (Liwa University Abu Dhabi campus) and export a GLB.

A reference-based architectural approximation, NOT a survey. Dimensions come from
shared/building.json (OpenStreetMap footprint, 12 documented levels). The facade
composition follows the university's own exterior photograph: a gently bowed street
front with ribbon glazing between stone spandrels, glazed end walls between slim
stone piers (with a side entrance on Tower B), and a dark glazed core joining the
two wings.

Geometry is authored in the twin's scene frame (X along the block, Y up, Z towards
the street) and converted to Blender's Z-up frame, so the exported glTF lines up
with shared/network.json without any further transform.

Run headless:
    blender --background --python assets/blender/build_tower.py -- --out web/public/models/baniyas-tower.glb
or from a live Blender session (this is how it is driven through the Blender MCP):
    runpy.run_path(".../build_tower.py", init_globals={"AQX_ARGS": {...}})
"""
import json
import math
import sys
from pathlib import Path

import bmesh
import bpy

# --------------------------------------------------------------------------- args
ARGS = dict(globals().get("AQX_ARGS", {}))
if "--" in sys.argv:
    extra = sys.argv[sys.argv.index("--") + 1:]
    for i in range(0, len(extra) - 1, 2):
        ARGS[extra[i].lstrip("-")] = extra[i + 1]

ROOT = Path(ARGS.get("root") or Path(__file__).resolve().parents[2])
OUT = Path(ARGS.get("out") or ROOT / "web" / "public" / "models" / "baniyas-tower.glb")
SCENE_NAME = ARGS.get("scene", "AquaDetect_Tower")

B = json.loads((ROOT / "shared" / "building.json").read_text(encoding="utf-8"))
LEVELS = B["levels"]
ROOF_Y = B["roof_elevation"]
X0, X1 = B["wing"]["x_min"], B["wing"]["x_max"]          # Tower B plate
XA1 = B["tower_a"]["x_max"]                               # far end of Tower A
ZB = B["wing"]["z_min"]                                   # back line

# --------------------------------------------------------------------- parameters
CORE_HALF = 1.6            # half width of the glazed core between the wings
Z_END = 10.6               # front line at the ends of each wing
BOW = 1.4                  # how far the street front bows out at mid-span
PANELS = 22                # curtain-wall panels per wing front
SPANDREL_BELOW = 0.55      # spandrel reaches this far below the floor level
SILL = 0.95                # ... and this far above it
BAND_T = 0.30              # stone band thickness
GLASS_SET = 0.20           # glass sits this far behind the stone face
PARAPET = 1.1
STONE_BAY = 5.6            # width of the solid stone bay at the free end of each street front
GROUND_Y = -0.45           # street level; the building stands on a low plinth

WINGS = {
    "TowerB": (X0, X1 - CORE_HALF),
    "TowerA": (X1 + CORE_HALF, XA1),
}

MATERIALS = {
    "Stone": (0.86, 0.81, 0.72, 1.0, 0.85, 0.0),
    "Glass": (0.09, 0.12, 0.14, 1.0, 0.12, 0.55),
    "Metal": (0.12, 0.12, 0.12, 1.0, 0.45, 0.6),
    "Slab": (0.80, 0.77, 0.70, 1.0, 0.90, 0.0),
    "CoreGlass": (0.05, 0.06, 0.07, 1.0, 0.10, 0.7),
    "Paving": (0.78, 0.74, 0.67, 1.0, 0.95, 0.0),
    "Hedge": (0.42, 0.43, 0.36, 1.0, 1.0, 0.0),
}


# ------------------------------------------------------------------------ helpers
def material(name):
    mat = bpy.data.materials.get(name)
    if mat is None:
        mat = bpy.data.materials.new(name)
    r, g, b, a, rough, metal = MATERIALS[name]
    mat.diffuse_color = (r, g, b, a)
    mat.use_nodes = True
    bsdf = next((n for n in mat.node_tree.nodes if n.type == "BSDF_PRINCIPLED"), None)
    if bsdf:
        bsdf.inputs["Base Color"].default_value = (r, g, b, a)
        bsdf.inputs["Roughness"].default_value = rough
        bsdf.inputs["Metallic"].default_value = metal
    return mat


class Part:
    """One exported mesh. Collects prisms authored in the scene frame."""

    def __init__(self, name, mat):
        self.name, self.mat, self.bm = name, mat, bmesh.new()

    def prism(self, poly, y0, y1, top=True, bottom=True):
        """Extrude a footprint polygon [(x, z), ...] between two heights."""
        pts = [(x, -z) for x, z in poly]                     # scene XZ -> Blender XY
        n = len(pts)
        area = sum(pts[i][0] * pts[(i + 1) % n][1] - pts[(i + 1) % n][0] * pts[i][1] for i in range(n))
        if area < 0:
            pts.reverse()
        lo = [self.bm.verts.new((x, y, y0)) for x, y in pts]
        hi = [self.bm.verts.new((x, y, y1)) for x, y in pts]
        if top:
            self.bm.faces.new(hi)
        if bottom:
            self.bm.faces.new(list(reversed(lo)))
        for i in range(n):
            j = (i + 1) % n
            self.bm.faces.new((lo[i], lo[j], hi[j], hi[i]))

    def box(self, xa, xb, za, zb, y0, y1, **kw):
        self.prism([(xa, za), (xb, za), (xb, zb), (xa, zb)], y0, y1, **kw)

    def finish(self, collection):
        bmesh.ops.remove_doubles(self.bm, verts=self.bm.verts, dist=1e-4)
        mesh = bpy.data.meshes.new(self.name)
        self.bm.to_mesh(mesh)
        self.bm.free()
        mesh.materials.append(material(self.mat))
        obj = bpy.data.objects.new(self.name, mesh)
        collection.objects.link(obj)
        return obj


def front_z(x, xa, xb):
    """Street-front line of a wing: a shallow convex arc between its two ends."""
    c, h = (xa + xb) / 2, (xb - xa) / 2
    return Z_END + BOW * (1 - ((x - c) / h) ** 2)


def front_points(xa, xb, n=PANELS):
    return [(xa + (xb - xa) * i / n, front_z(xa + (xb - xa) * i / n, xa, xb)) for i in range(n + 1)]


def bands():
    """(y0, y1) of every stone band and glass ribbon, bottom to top."""
    stone, glass = [(0.0, 0.25)], []
    for i, lv in enumerate(LEVELS):
        top = lv["elevation"] + lv["height"]
        g0 = 0.25 if i == 0 else lv["elevation"] + SILL
        g1 = top - SPANDREL_BELOW
        glass.append((g0, g1, lv["id"]))
        s1 = top + SILL if i < len(LEVELS) - 1 else ROOF_Y + PARAPET
        stone.append((g1, s1))
    return stone, glass


# -------------------------------------------------------------------------- build
def build_wing(parts, name, xa, xb, end_wall_at):
    stone, glass, metal = parts[f"{name}_Stone"], parts[f"{name}_Glass"], parts[f"{name}_Mullions"]
    s_bands, g_bands = bands()
    pier = 0.9

    # ---- street front, free end: a flat stone bay with three columns of small square windows.
    # In the official photograph this bay reads as a solid bookend before the ribbon glazing starts.
    bay = (xa, xa + STONE_BAY) if end_wall_at == "low" else (xb - STONE_BAY, xb)
    arc = (xa + STONE_BAY, xb) if end_wall_at == "low" else (xa, xb - STONE_BAY)
    fp = front_points(*arc, n=PANELS - 3)
    front = ([(xa, Z_END)] + fp) if end_wall_at == "low" else (fp + [(xb, Z_END)])
    step = STONE_BAY / 3.0
    bay_windows = [(bay[0] + step * (k + 0.5) - 0.72, bay[0] + step * (k + 0.5) + 0.72) for k in range(3)]
    bay_piers = [(bay[0], bay_windows[0][0]), (bay_windows[0][1], bay_windows[1][0]),
                 (bay_windows[1][1], bay_windows[2][0]), (bay_windows[2][1], bay[1])]
    for y0, y1 in s_bands:
        stone.box(bay[0], bay[1], Z_END - BAND_T, Z_END, y0, y1)
    for i, (g0, g1, _) in enumerate(g_bands):
        w0, w1 = (g0 + 0.2, g1 - 0.6) if i == 0 else (g0 + 0.25, g1 - 0.25)
        for x0_, x1_ in bay_piers:
            stone.box(x0_, x1_, Z_END - BAND_T, Z_END, g0, g1)
        for x0_, x1_ in bay_windows:
            stone.box(x0_, x1_, Z_END - BAND_T, Z_END, g0, w0)
            stone.box(x0_, x1_, Z_END - BAND_T, Z_END, w1, g1)
            glass.box(x0_, x1_, Z_END - GLASS_SET - 0.06, Z_END - GLASS_SET, w0, w1)

    # ---- street front: stone spandrels following the arc, ribbon glazing between
    for y0, y1 in s_bands:
        for (xa_, za_), (xb_, zb_) in zip(fp, fp[1:]):
            stone.prism([(xa_, za_), (xb_, zb_), (xb_, zb_ - BAND_T), (xa_, za_ - BAND_T)], y0, y1)
        # a slim ledge at the head of each band gives the horizontal shadow line
        for (xa_, za_), (xb_, zb_) in zip(fp, fp[1:]):
            stone.prism([(xa_, za_ + 0.09), (xb_, zb_ + 0.09), (xb_, zb_), (xa_, za_)], y1 - 0.07, y1,
                        bottom=True)
    for g0, g1, _ in g_bands:
        for (xa_, za_), (xb_, zb_) in zip(fp, fp[1:]):
            glass.prism([(xa_, za_ - GLASS_SET), (xb_, zb_ - GLASS_SET),
                         (xb_, zb_ - GLASS_SET - 0.06), (xa_, za_ - GLASS_SET - 0.06)], g0, g1)
        for x, z in fp[1:-1]:
            metal.box(x - 0.035, x + 0.035, z - GLASS_SET - 0.02, z - 0.04, g0, g1)
    # a solid pier closes the glazing where it meets the core
    px = (arc[1] - pier) if end_wall_at == "low" else arc[0]
    stone.box(px, px + pier, Z_END - 0.5, Z_END + 0.02, 0.0, ROOF_Y + PARAPET)

    # ---- rear elevation: the same ribbon system on a flat plane
    n = PANELS
    xs = [xa + (xb - xa) * i / n for i in range(n + 1)]
    for y0, y1 in s_bands:
        stone.box(xa, xb, ZB, ZB + BAND_T, y0, y1)
    for g0, g1, _ in g_bands:
        glass.box(xa, xb, ZB + GLASS_SET, ZB + GLASS_SET + 0.06, g0, g1)
        for x in xs[1:-1]:
            metal.box(x - 0.035, x + 0.035, ZB + 0.04, ZB + GLASS_SET + 0.02, g0, g1)
    for x in (xa, xb - pier):
        stone.box(x, x + pier, ZB - 0.02, ZB + 0.5, 0.0, ROOF_Y + PARAPET)

    # ---- free end: mostly glass, as on the campus: three tall glazed bays per level between slim
    # stone piers, each bay split by mullions. Tower B's end, which faces a street, has a side
    # entrance in its middle bay: full-height glass doors under a projecting canopy.
    xe = xa if end_wall_at == "low" else xb
    out = -1.0 if end_wall_at == "low" else 1.0               # outward direction along x
    inner = xe + BAND_T if end_wall_at == "low" else xe - BAND_T
    lo, hi = min(xe, inner), max(xe, inner)
    zf = Z_END
    windows = [(ZB + 1.3, -4.1), (-3.2, 3.2), (4.1, zf - 1.3)]
    piers = [(ZB, windows[0][0]), (windows[0][1], windows[1][0]), (windows[1][1], windows[2][0]), (windows[2][1], zf)]
    entrance = name == "TowerB"
    gx = xe + GLASS_SET if end_wall_at == "low" else xe - GLASS_SET - 0.06
    mx0, mx1 = (xe + 0.04, xe + GLASS_SET) if end_wall_at == "low" else (xe - GLASS_SET, xe - 0.04)
    for k, (y0, y1) in enumerate(s_bands):
        if entrance and k == 0:                             # the plinth band stops at the doors
            stone.box(lo, hi, ZB, windows[1][0], y0, y1)
            stone.box(lo, hi, windows[1][1], zf, y0, y1)
        else:
            stone.box(lo, hi, ZB, zf, y0, y1)
    for i, (g0, g1, _) in enumerate(g_bands):
        for za_, zb_ in piers:
            stone.box(lo, hi, za_, zb_, g0, g1)
        for j, (za_, zb_) in enumerate(windows):
            door = entrance and i == 0 and j == 1
            w0, w1 = (0.0, g1 - 0.08) if door else (g0 + 0.12, g1 - 0.1)
            glass.box(gx, gx + 0.06, za_, zb_, w0, w1)
            if not door:
                stone.box(lo, hi, za_, zb_, g0, w0)
            stone.box(lo, hi, za_, zb_, w1, g1)
            n = max(2, round((zb_ - za_) / 1.6))
            for m in range(1, n):
                z = za_ + (zb_ - za_) * m / n
                metal.box(mx0, mx1, z - 0.035, z + 0.035, w0, w1)
            if door:
                metal.box(mx0, mx1, za_, zb_, 3.3, 3.42)          # door head
    if entrance:
        cz0, cz1 = windows[1][0] - 1.0, windows[1][1] + 1.0
        reach = 3.4
        x_out = xe + out * reach
        metal.box(min(xe, x_out), max(xe, x_out), cz0, cz1, 4.2, 4.45)              # canopy
        f0 = x_out if out < 0 else x_out - 0.12
        metal.box(f0, f0 + 0.12, cz0, cz1, 3.95, 4.2)                               # fascia
        for z in (cz0 + 0.45, cz1 - 0.45):
            c0 = x_out + 0.3 if out < 0 else x_out - 0.52
            metal.box(c0, c0 + 0.22, z - 0.11, z + 0.11, 0.0, 4.2)                  # columns

    # ---- roof: slab, parapet return, projecting visor over the street front
    roof = parts[f"{name}_Roof"]
    outline = front + [(xb, ZB), (xa, ZB)]
    roof.prism(outline, ROOF_Y - 0.3, ROOF_Y)
    for i in range(len(front) - 1):
        (xa_, za_), (xb_, zb_) = front[i], front[i + 1]
        roof.prism([(xa_, za_ + 1.5), (xb_, zb_ + 1.5), (xb_, zb_ - 0.9), (xa_, za_ - 0.9)],
                   ROOF_Y + PARAPET + 0.25, ROOF_Y + PARAPET + 0.5)
    cx = (xa + xb) / 2
    plant = parts[f"{name}_RoofPlant"]
    plant.box(cx - 8.0, cx + 8.0, -7.5, 2.5, ROOF_Y, ROOF_Y + 2.9)
    for k in range(1, 6):                                   # louvre lines
        plant.box(cx - 8.06, cx + 8.06, -7.56, 2.56, ROOF_Y + k * 0.48, ROOF_Y + k * 0.48 + 0.06)

    # ---- structure visible in X-ray: floor plates and a column grid
    inset = [(x, z - 0.45) for x, z in front] + [(xb - 0.3, ZB + 0.45), (xa + 0.3, ZB + 0.45)]
    inset[0] = (xa + 0.3, inset[0][1])
    inset[len(front) - 1] = (xb - 0.3, inset[len(front) - 1][1])
    for lv in LEVELS:
        slab = parts[f"{name}_Slab_{lv['id']}"]
        slab.prism(inset, lv["elevation"] - 0.3, lv["elevation"])
    cols = parts[f"{name}_Columns"]
    for k in range(5):
        x = cx - 14.3 + k * 7.15
        for z in (-5.5, 5.5):
            cols.box(x - 0.3, x + 0.3, z - 0.3, z + 0.3, 0.0, ROOF_Y - 0.3)


def build_core(parts):
    core, fin, metal = parts["Core_Glass"], parts["Core_Fin"], parts["Core_Bands"]
    xa, xb = X1 - CORE_HALF, X1 + CORE_HALF
    top = ROOF_Y + 3.2
    core.box(xa, xb, ZB + 1.6, Z_END - 2.2, 0.0, top)
    for lv in LEVELS[1:]:
        metal.box(xa - 0.03, xb + 0.03, ZB + 1.57, Z_END - 2.17, lv["elevation"] - 0.12, lv["elevation"] + 0.12)
    metal.box(xa - 0.03, xb + 0.03, ZB + 1.57, Z_END - 2.17, top - 0.25, top)
    # the tall blade beside the core, lit warm in the official night photograph
    fin.box(xb - 0.02, xb + 0.38, Z_END - 2.4, Z_END + 1.3, 0.0, top + 0.8)


def build_ground(parts):
    paving, metal = parts["Podium"], parts["Canopy"]
    stone, hedge = parts["Planters_Stone"], parts["Planters_Hedge"]
    xa, xb = X0 - 1.6, XA1 + 1.6
    paving.box(xa, xb, ZB - 1.4, Z_END + BOW + 4.6, GROUND_Y, 0.0)
    for k in range(1, 3):                                   # two steps down to the street
        paving.box(xa - 0.35 * k, xb + 0.35 * k, ZB - 1.4, Z_END + BOW + 4.6 + 0.4 * k,
                   GROUND_Y, 0.0 - 0.15 * k)
    # a landing and two steps in front of the side entrance on Tower B's free end
    lx = X0 - 1.6
    paving.box(lx - 4.0, lx, -5.2, 5.2, GROUND_Y, 0.0)
    for k in range(1, 3):
        paving.box(lx - 4.0 - 0.35 * k, lx, -5.2 - 0.35 * k, 5.2 + 0.35 * k, GROUND_Y, 0.0 - 0.15 * k)
    # entrance canopy at the core
    z0, z1 = Z_END - 2.0, Z_END + BOW + 3.0
    metal.box(X1 - 7.0, X1 + 7.0, z0, z1, 4.3, 4.55)
    metal.box(X1 - 7.0, X1 + 7.0, z1 - 0.12, z1, 4.05, 4.3)
    for x in (X1 - 6.6, X1 - 2.2, X1 + 2.2, X1 + 6.6):
        metal.box(x - 0.11, x + 0.11, z1 - 0.5, z1 - 0.28, 0.0, 4.3)
    # planters along the street front
    for xc in (-12.0, -3.5, 5.0, 30.0, 38.5, 47.0):
        z = Z_END + BOW + 2.2
        stone.box(xc - 2.6, xc + 2.6, z, z + 1.3, 0.0, 0.55)
        hedge.box(xc - 2.4, xc + 2.4, z + 0.15, z + 1.15, 0.55, 1.25)


def main():
    scene = bpy.data.scenes.get(SCENE_NAME) or bpy.data.scenes.new(SCENE_NAME)
    for obj in list(scene.collection.all_objects):
        bpy.data.objects.remove(obj, do_unlink=True)
    scene.unit_settings.system = "METRIC"

    names = {"Core_Glass": "CoreGlass", "Core_Fin": "Stone", "Core_Bands": "Metal", "Podium": "Paving",
             "Canopy": "Metal", "Planters_Stone": "Stone", "Planters_Hedge": "Hedge"}
    for wing in WINGS:
        names.update({f"{wing}_Stone": "Stone", f"{wing}_Glass": "Glass", f"{wing}_Mullions": "Metal",
                      f"{wing}_Roof": "Stone", f"{wing}_RoofPlant": "Metal", f"{wing}_Columns": "Slab"})
        names.update({f"{wing}_Slab_{lv['id']}": "Slab" for lv in LEVELS})
    parts = {n: Part(n, m) for n, m in names.items()}

    build_wing(parts, "TowerB", *WINGS["TowerB"], end_wall_at="low")
    build_wing(parts, "TowerA", *WINGS["TowerA"], end_wall_at="high")
    build_core(parts)
    build_ground(parts)

    objs = [p.finish(scene.collection) for p in parts.values()]
    tris = sum(sum(len(poly.vertices) - 2 for poly in o.data.polygons) for o in objs)

    OUT.parent.mkdir(parents=True, exist_ok=True)
    # Export this scene only, whatever else is open in the session.
    window = bpy.context.window
    if window:
        window.scene = scene
    override = {"scene": scene, "view_layer": scene.view_layers[0]}
    if window:
        override["window"] = window
    with bpy.context.temp_override(**override):
        bpy.ops.export_scene.gltf(
            filepath=str(OUT), export_format="GLB", use_active_scene=True, use_selection=False,
            export_apply=True, export_yup=True, export_cameras=False, export_lights=False,
            export_texcoords=False, export_animations=False,
        )
    return {"objects": len(objs), "triangles": tris, "out": str(OUT), "bytes": OUT.stat().st_size,
            "scene": scene.name}


RESULT = main()
print("AQX_TOWER", json.dumps(RESULT))
