"""Bake the urban context around the campus into the twin's scene frame.

Source: OpenStreetMap (© OpenStreetMap contributors, ODbL). The script fetches a small
map extract around the campus, converts building footprints and streets into the
scene frame defined in shared/building.json, and writes web/public/data/context.json.

Heights are massing estimates: `height` or `building:levels` × 3.5 m where OSM has the tag,
otherwise 6 to 14 levels picked from the way id (stable between runs). Nothing here is survey data.

    python assets/osm/bake_context.py            # downloads the extract
    python assets/osm/bake_context.py --osm f    # reuse a saved .osm file
"""
from __future__ import annotations

import argparse
import json
import math
import urllib.request
import xml.etree.ElementTree as ET
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
BUILDING = json.loads((ROOT / "shared" / "building.json").read_text(encoding="utf-8"))
OUT = ROOT / "web" / "public" / "data" / "context.json"

LAT0 = BUILDING["geo"]["wing_center"]["lat"]
LON0 = BUILDING["geo"]["wing_center"]["lon"]
BX = math.radians(BUILDING["geo"]["x_axis_bearing_deg"])
BZ = math.radians(BUILDING["geo"]["z_axis_bearing_deg"])
X_GEO = (math.sin(BX), math.cos(BX))      # (east, north) components of scene +X
Z_GEO = (math.sin(BZ), math.cos(BZ))      # ... of scene +Z
CAMPUS_WAY = str(BUILDING["geo"]["osm_way"])
BBOX = (54.3694, 24.4800, 54.3822, 24.4914)   # lon/lat min, lon/lat max (about 1.3 km square)
RADIUS = 600.0
LEVEL_H = 3.5
ROAD_WIDTH = {"primary": 18.0, "primary_link": 7.0, "secondary": 14.0, "secondary_link": 7.0, "tertiary": 10.0,
              "tertiary_link": 7.0, "residential": 8.0, "unclassified": 8.0, "service": 5.5}
# open ground that is not a building or a road: drawn so the streets are not islands in sand
GREEN = {("leisure", "park"), ("leisure", "garden"), ("leisure", "pitch"), ("landuse", "grass"),
         ("landuse", "recreation_ground"), ("landuse", "village_green"), ("natural", "scrub"), ("landuse", "meadow")}
PAVED = {("amenity", "parking"), ("highway", "pedestrian"), ("place", "square"), ("amenity", "marketplace")}


def to_scene(lat, lon):
    e = (lon - LON0) * 111320.0 * math.cos(math.radians(LAT0))
    n = (lat - LAT0) * 110574.0
    return (e * X_GEO[0] + n * X_GEO[1], e * Z_GEO[0] + n * Z_GEO[1])


def area(poly):
    return abs(sum(poly[i][0] * poly[(i + 1) % len(poly)][1] - poly[(i + 1) % len(poly)][0] * poly[i][1]
                   for i in range(len(poly)))) / 2


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--osm")
    args = ap.parse_args()
    if args.osm:
        raw = Path(args.osm).read_bytes()
    else:
        url = "https://api.openstreetmap.org/api/0.6/map?bbox=" + ",".join(map(str, BBOX))
        req = urllib.request.Request(url, headers={"User-Agent": "context-bake-script/0.1"})
        raw = urllib.request.urlopen(req, timeout=90).read()
    root = ET.fromstring(raw)
    nodes = {n.get("id"): to_scene(float(n.get("lat")), float(n.get("lon"))) for n in root.findall("node")}

    buildings, roads, areas, campus = [], [], [], None
    for w in root.findall("way"):
        tags = {t.get("k"): t.get("v") for t in w.findall("tag")}
        pts = [nodes[nd.get("ref")] for nd in w.findall("nd") if nd.get("ref") in nodes]
        if "building" in tags and len(pts) >= 4:
            poly = pts[:-1] if pts[0] == pts[-1] else pts
            if w.get("id") == CAMPUS_WAY:
                campus = poly
                continue
            cx = sum(p[0] for p in poly) / len(poly)
            cz = sum(p[1] for p in poly) / len(poly)
            if math.hypot(cx - 17.9, cz) > RADIUS or area(poly) < 30:
                continue
            try:
                levels = int(float(tags.get("building:levels", "")))
                source = "osm"
            except ValueError:
                # untagged: a stable estimate between 6 and 14 levels, so the skyline is not one flat height
                levels, source = 6 + int(w.get("id")) * 2654435761 % 2**32 % 9, "default"
            height = levels * LEVEL_H
            try:
                height = float(tags["height"].split()[0])
                source = "osm-height"
            except (KeyError, ValueError, IndexError):
                pass
            buildings.append({
                "id": w.get("id"), "poly": [[round(x, 1), round(z, 1)] for x, z in poly],
                "height": round(height, 1), "levels": levels, "height_source": source,
                "name": tags.get("name:en") or tags.get("name"), "name_ar": tags.get("name:ar"),
            })
        elif tags.get("highway") in ROAD_WIDTH and len(pts) >= 2:
            if min(math.hypot(x - 17.9, z) for x, z in pts) > RADIUS:
                continue
            roads.append({
                "id": w.get("id"), "kind": tags["highway"], "name": tags.get("name:en") or tags.get("name"),
                "name_ar": tags.get("name:ar"), "width": ROAD_WIDTH[tags["highway"]],
                "path": [[round(x, 1), round(z, 1)] for x, z in pts],
            })
        elif len(pts) >= 4 and pts[0] == pts[-1]:
            kind = "green" if any((k, tags.get(k)) in GREEN for k in ("leisure", "landuse", "natural")) else                    "paved" if any((k, tags.get(k)) in PAVED for k in ("amenity", "highway", "place")) else None
            poly = pts[:-1]
            if kind and area(poly) >= 40 and min(math.hypot(x - 17.9, z) for x, z in poly) <= RADIUS:
                areas.append({"id": w.get("id"), "kind": kind, "poly": [[round(x, 1), round(z, 1)] for x, z in poly]})

    out = {
        "attribution": "© OpenStreetMap contributors (ODbL)",
        "note": "Massing only. Heights are estimates from OSM level tags or a default.",
        "origin": {"lat": LAT0, "lon": LON0},
        "campus_footprint": [[round(x, 2), round(z, 2)] for x, z in campus] if campus else None,
        "buildings": buildings,
        "roads": roads,
        "areas": areas,
    }
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(out, separators=(",", ":")), encoding="utf-8")
    print(f"wrote {OUT.relative_to(ROOT)}: {len(buildings)} buildings, {len(roads)} roads, {len(areas)} areas")
    print("campus footprint in scene frame:", out["campus_footprint"])


if __name__ == "__main__":
    main()
