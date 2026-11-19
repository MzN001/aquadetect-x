import * as THREE from "three";
import { rng } from "./scenery";
import type { CarSpot } from "./Cars";
import type { PalmSpot, TreeSpot } from "./Vegetation";

/** The OpenStreetMap extract baked into the twin's frame (see assets/osm/bake_context.py). */
export interface ContextData {
  buildings: { id: string; poly: [number, number][]; height: number; name?: string | null; name_ar?: string | null }[];
  roads: { id: string; kind: string; width: number; path: [number, number][]; name?: string | null; name_ar?: string | null }[];
  areas?: { id: string; kind: "green" | "paved"; poly: [number, number][] }[];
  campus_footprint?: [number, number][];
}

export interface LampSpot {
  x: number;
  z: number;
  /** direction the arm reaches out over the road, radians */
  heading: number;
}

/** Streets that carry traffic: lane markings, kerbs, lamps and street trees. Service lanes get none. */
export const MAIN = new Set(["primary", "primary_link", "secondary", "secondary_link", "tertiary", "tertiary_link", "residential", "unclassified"]);
const ARTERIAL = new Set(["primary", "secondary", "tertiary"]);

/** Where the tower stands, for distance limits. */
const TOWER: [number, number] = [18, 0];
const far = (x: number, z: number, r: number) => Math.hypot(x - TOWER[0], z - TOWER[1]) > r;

export function inside(poly: [number, number][], x: number, z: number) {
  let hit = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, zi] = poly[i];
    const [xj, zj] = poly[j];
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) hit = !hit;
  }
  return hit;
}

function segmentDistance(x: number, z: number, a: [number, number], b: [number, number]) {
  const dx = b[0] - a[0];
  const dz = b[1] - a[1];
  const l2 = dx * dx + dz * dz || 1;
  const t = Math.max(0, Math.min(1, ((x - a[0]) * dx + (z - a[1]) * dz) / l2));
  return Math.hypot(x - (a[0] + t * dx), z - (a[1] + t * dz));
}

/** Walk a polyline and call back every `step` metres with the point and the direction of travel. */
function walk(path: [number, number][], step: number, start: number, at: (x: number, z: number, ux: number, uz: number) => void) {
  let next = start;
  let walked = 0;
  for (let i = 0; i < path.length - 1; i++) {
    const [x0, z0] = path[i];
    const [x1, z1] = path[i + 1];
    const len = Math.hypot(x1 - x0, z1 - z0);
    if (len < 0.01) continue;
    const ux = (x1 - x0) / len;
    const uz = (z1 - z0) / len;
    for (; next < walked + len; next += step) {
      const s = next - walked;
      at(x0 + ux * s, z0 + uz * s, ux, uz);
    }
    walked += len;
  }
}

/** Accumulates triangles with world-planar UVs, so a tiling texture lines up across every piece. */
class Builder {
  pos: number[] = [];
  uv: number[] = [];
  constructor(private tile: number) {}
  quad(a: number[], b: number[], c: number[], d: number[]) {
    // a, b, c, d counter-clockwise seen from above (normal +y)
    for (const p of [a, c, b, a, d, c]) {
      this.pos.push(p[0], p[1], p[2]);
      this.uv.push(p[0] / this.tile, p[2] / this.tile);
    }
  }
  geometry() {
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute("uv", new THREE.Float32BufferAttribute(this.uv, 2));
    g.computeVertexNormals();
    return g;
  }
}

/** A flat strip along a polyline, each piece stretched a little so joints never gap. */
function strip(out: Builder, path: [number, number][], half: number, y: number) {
  band(out, path, -half, half, y);
}

/** A flat band between two offsets from a polyline (negative is to the right of travel). */
function band(out: Builder, path: [number, number][], o0: number, o1: number, y: number) {
  const half = Math.max(Math.abs(o0), Math.abs(o1));
  for (let i = 0; i < path.length - 1; i++) {
    const [x0, z0] = path[i];
    const [x1, z1] = path[i + 1];
    const len = Math.hypot(x1 - x0, z1 - z0);
    if (len < 0.01) continue;
    const ux = (x1 - x0) / len;
    const uz = (z1 - z0) / len;
    const ex = ux * Math.min(half, 3) * 0.5;
    const ez = uz * Math.min(half, 3) * 0.5;
    const off = (o: number, sx: number, sz: number) => [sx - uz * o, y, sz + ux * o];
    out.quad(off(o1, x0 - ex, z0 - ez), off(o0, x0 - ex, z0 - ez), off(o0, x1 + ex, z1 + ez), off(o1, x1 + ex, z1 + ez));
  }
}

/** Painted dashes along a line offset from the centre: `dash` metres of paint, `gap` metres of road. */
function dashes(out: Builder, path: [number, number][], offset: number, half: number, dash: number, gap: number, y: number) {
  let run = 0;
  for (let i = 0; i < path.length - 1; i++) {
    const [x0, z0] = path[i];
    const [x1, z1] = path[i + 1];
    const len = Math.hypot(x1 - x0, z1 - z0);
    if (len < 0.01) continue;
    const ux = (x1 - x0) / len;
    const uz = (z1 - z0) / len;
    const ox = -uz * offset;
    const oz = ux * offset;
    let s = 0;
    while (s < len) {
      const phase = run % (dash + gap);
      const step = phase < dash ? Math.min(dash - phase, len - s) : Math.min(dash + gap - phase, len - s);
      if (phase < dash && step > 0.05) {
        const ax = x0 + ux * s + ox;
        const az = z0 + uz * s + oz;
        const bx = ax + ux * step;
        const bz = az + uz * step;
        const nx = -uz * half;
        const nz = ux * half;
        out.quad([ax + nx, y, az + nz], [ax - nx, y, az - nz], [bx - nx, y, bz - nz], [bx + nx, y, bz + nz]);
      }
      s += step;
      run += step;
    }
  }
}

/** Zebra crossings where two traffic streets meet, set back from the junction on each arm. */
function crossings(out: Builder, roads: ContextData["roads"], y: number) {
  const main = roads.filter((r) => MAIN.has(r.kind) && !far(r.path[0][0], r.path[0][1], 420));
  const key = (p: [number, number]) => `${Math.round(p[0] * 2)},${Math.round(p[1] * 2)}`;
  const at = new Map<string, number[]>();
  main.forEach((r, ri) => {
    for (const p of [r.path[0], r.path[r.path.length - 1]]) {
      const k = key(p);
      at.set(k, [...(at.get(k) ?? []), ri]);
    }
  });
  for (const [k, list] of at) {
    if (list.length < 2) continue;
    const [jx, jz] = k.split(",").map((v) => Number(v) / 2);
    const widest = Math.max(...list.map((i) => main[i].width));
    for (const ri of list) {
      const r = main[ri];
      const startHere = Math.hypot(r.path[0][0] - jx, r.path[0][1] - jz) < 1;
      const [a, b] = startHere ? [r.path[0], r.path[1]] : [r.path[r.path.length - 1], r.path[r.path.length - 2]];
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      const back = widest / 2 + 2.6;
      if (len < back + 4) continue;
      const ux = (b[0] - a[0]) / len;
      const uz = (b[1] - a[1]) / len;
      const cx = a[0] + ux * back;
      const cz = a[1] + uz * back;
      const across = r.width / 2 - 0.4;
      // stripes run with the traffic, laid side by side across the carriageway
      for (let o = -across; o <= across - 0.45; o += 1.0) {
        const px = cx - uz * (o + 0.25);
        const pz = cz + ux * (o + 0.25);
        const hx = -uz * 0.25;
        const hz = ux * 0.25;
        const lx = ux * 1.6;
        const lz = uz * 1.6;
        out.quad([px + hx - lx, y, pz + hz - lz], [px - hx - lx, y, pz - hz - lz], [px - hx + lx, y, pz - hz + lz], [px + hx + lx, y, pz + hz + lz]);
      }
    }
  }
}

export function buildStreets(data: ContextData) {
  const walk = new Builder(3); // pavers: 3 m texture tile
  const kerb = new Builder(3);
  const road = new Builder(8); // asphalt grain
  const lane = new Builder(8);
  const mark = new Builder(1);
  for (const r of data.roads) {
    const main = MAIN.has(r.kind);
    strip(walk, r.path, r.width / 2 + (main ? 2.6 : 1.2), 0);
    if (main) {
      // a pale kerb stone just outside the carriageway on both sides
      band(kerb, r.path, r.width / 2, r.width / 2 + 0.32, 0);
      band(kerb, r.path, -r.width / 2 - 0.32, -r.width / 2, 0);
    }
    strip(main ? road : lane, r.path, r.width / 2, 0);
    if (!main || far(r.path[0][0], r.path[0][1], 480)) continue;
    if (r.width >= 7) dashes(mark, r.path, 0, 0.08, 3, 5, 0.01);
    if (ARTERIAL.has(r.kind)) {
      // solid edge lines a little inside each kerb
      dashes(mark, r.path, r.width / 2 - 0.45, 0.06, 1000, 0, 0.01);
      dashes(mark, r.path, -(r.width / 2 - 0.45), 0.06, 1000, 0, 0.01);
    }
  }
  crossings(mark, data.roads, 0.012);
  return { walk: walk.geometry(), kerb: kerb.geometry(), road: road.geometry(), lane: lane.geometry(), mark: mark.geometry() };
}

/** Parks and lawns, and paved ground (car parks, squares), as flat shapes. */
export function buildAreas(data: ContextData) {
  const parts: Record<"green" | "paved", THREE.BufferGeometry[]> = { green: [], paved: [] };
  for (const a of data.areas ?? []) {
    if (a.poly.length < 3) continue;
    const shape = new THREE.Shape(a.poly.map(([x, z]) => new THREE.Vector2(x, -z)));
    const g = new THREE.ShapeGeometry(shape);
    g.rotateX(-Math.PI / 2);
    const p = g.attributes.position;
    const uv = new Float32Array(p.count * 2);
    for (let i = 0; i < p.count; i++) {
      uv[i * 2] = p.getX(i) / 6;
      uv[i * 2 + 1] = p.getZ(i) / 6;
    }
    g.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
    parts[a.kind].push(g);
  }
  const merge = (list: THREE.BufferGeometry[]) => {
    if (!list.length) return null;
    const pos: number[] = [];
    const uv: number[] = [];
    for (const g of list) {
      const gi = g.index ? g.toNonIndexed() : g;
      pos.push(...(gi.attributes.position.array as Float32Array));
      uv.push(...(gi.attributes.uv.array as Float32Array));
    }
    const out = new THREE.BufferGeometry();
    out.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
    out.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
    out.computeVertexNormals();
    return out;
  };
  return { green: merge(parts.green), paved: merge(parts.paved) };
}

/**
 * What stands along the streets: round-crowned shade trees on the sidewalks (as on the building's own
 * street front in the university's photograph), date palms among them on the main streets, street lamps,
 * and cars parked along the service lanes. Nothing stands in a carriageway or a building.
 */
export function placeStreetLife(data: ContextData) {
  const r = rng(20251118);
  const polys = data.buildings.map((b) => b.poly);
  // the tower's plot, with its podium and planters
  polys.push([
    [-22, -14],
    [58, -14],
    [58, 19],
    [-22, 19],
  ]);
  const near = (x: number, z: number, d: number) => polys.filter((p) => p.some(([px, pz]) => Math.abs(px - x) < d + 60 && Math.abs(pz - z) < d + 60));
  const inBuilding = (x: number, z: number, pad: number) =>
    near(x, z, pad).some((p) => [[0, 0], [pad, 0], [-pad, 0], [0, pad], [0, -pad]].some(([ox, oz]) => inside(p, x + ox, z + oz)));
  const roadsNear = (x: number, z: number) =>
    data.roads.filter((rd) => rd.path.some(([px, pz]) => Math.abs(px - x) < 160 && Math.abs(pz - z) < 160));
  const roadClear = (x: number, z: number, margin: number, skip?: string) =>
    roadsNear(x, z).every(
      (rd) => rd.id === skip || rd.path.every((a, i) => i === rd.path.length - 1 || segmentDistance(x, z, a, rd.path[i + 1]) >= rd.width / 2 + margin),
    );

  const palms: PalmSpot[] = [];
  const trees: TreeSpot[] = [];
  const cars: CarSpot[] = [];
  const lamps: LampSpot[] = [];
  const taken: [number, number][] = [];
  const free = (x: number, z: number, d: number) => taken.every(([tx, tz]) => Math.abs(tx - x) > d || Math.abs(tz - z) > d || Math.hypot(tx - x, tz - z) >= d);

  // the building's own street front: a row of shade trees along the podium, the entrance left clear
  for (const x of [-27, -19, -11, -3, 33, 41, 49, 58]) {
    const z = 21.2;
    if (!roadClear(x, z, 0.8)) continue;
    trees.push({ x, z, h: 2.6 + r() * 0.6, s: 1.05 + r() * 0.25, rot: r() * Math.PI * 2, tone: r() });
    taken.push([x, z]);
  }

  for (const rd of data.roads) {
    if (!MAIN.has(rd.kind)) continue;
    // lamps first, at the kerb, every 26 m on alternate sides of the arterials
    if (ARTERIAL.has(rd.kind) || rd.kind.endsWith("_link")) {
      let side = 1;
      walk(rd.path, 26, 6 + r() * 8, (px, pz, ux, uz) => {
        side = -side;
        const off = rd.width / 2 + 0.7;
        const x = px - uz * off * side;
        const z = pz + ux * off * side;
        if (far(x, z, 430) || inBuilding(x, z, 1) || !roadClear(x, z, 0.4, rd.id)) return;
        // the arm reaches back over the carriageway
        lamps.push({ x, z, heading: Math.atan2(ux * side, uz * side) });
        taken.push([x, z]);
      });
    }
    const off = rd.width / 2 + 1.6;
    walk(rd.path, 10, r() * 6, (px, pz, ux, uz) => {
      for (const s of [1, -1]) {
        const x = px - uz * off * s;
        const z = pz + ux * off * s;
        if (far(x, z, 380) || !free(x, z, 6.5) || inBuilding(x, z, 2.2) || !roadClear(x, z, 0.9)) continue;
        taken.push([x, z]);
        if (r() < 0.62) trees.push({ x, z, h: 2.5 + r() * 0.9, s: 0.95 + r() * 0.4, rot: r() * Math.PI * 2, tone: r() });
        else palms.push({ x, z, h: 7 + r() * 3, s: 0.88 + r() * 0.26, rot: r() * Math.PI * 2, lean: [(r() - 0.5) * 0.09, (r() - 0.5) * 0.09], tone: r() });
      }
    });
  }

  // a few shade trees inside the parks
  for (const a of data.areas ?? []) {
    if (a.kind !== "green") continue;
    const xs = a.poly.map((p) => p[0]);
    const zs = a.poly.map((p) => p[1]);
    const [x0, x1, z0, z1] = [Math.min(...xs), Math.max(...xs), Math.min(...zs), Math.max(...zs)];
    for (let k = 0; k < 14; k++) {
      const x = x0 + r() * (x1 - x0);
      const z = z0 + r() * (z1 - z0);
      if (far(x, z, 420) || !inside(a.poly, x, z) || !free(x, z, 7) || inBuilding(x, z, 2)) continue;
      taken.push([x, z]);
      trees.push({ x, z, h: 2.8 + r() * 1.2, s: 1.1 + r() * 0.5, rot: r() * Math.PI * 2, tone: r() });
    }
  }

  // parallel parking along the service lanes close to the tower, one side of the lane
  for (const rd of data.roads) {
    if (rd.kind !== "service") continue;
    const off = rd.width / 2 - 1.05;
    walk(rd.path, 6.2, r() * 4, (px, pz, ux, uz) => {
      if (r() < 0.3) return;
      const x = px - uz * off;
      const z = pz + ux * off;
      if (far(x, z, 260) || inBuilding(x, z, 2.6) || !roadClear(x, z, 3.5, rd.id) || !free(x, z, 3.2)) return;
      cars.push({ x, z, heading: -Math.atan2(uz, ux) + (r() - 0.5) * 0.04, paint: Math.floor(r() * 1000) });
    });
  }
  return { palms, trees, cars, lamps };
}

/** One label per named street near the tower, at the point of that street closest to the tower. */
export function streetLabels(data: ContextData, limit = 6) {
  const best = new Map<string, { x: number; z: number; d: number; ar?: string | null; rank: number }>();
  const rank = (k: string) => (k.startsWith("primary") ? 0 : k.startsWith("secondary") ? 1 : k.startsWith("tertiary") ? 2 : 3);
  for (const r of data.roads) {
    if (!r.name || !MAIN.has(r.kind)) continue;
    for (let i = 0; i < r.path.length - 1; i++) {
      const [x0, z0] = r.path[i];
      const [x1, z1] = r.path[i + 1];
      const x = (x0 + x1) / 2;
      const z = (z0 + z1) / 2;
      const d = Math.hypot(x - TOWER[0], z - TOWER[1]);
      if (d < 40) continue;
      const cur = best.get(r.name);
      if (!cur || d < cur.d) best.set(r.name, { x, z, d, ar: r.name_ar, rank: rank(r.kind) });
    }
  }
  return [...best.entries()]
    .filter(([, v]) => v.d < 320)
    .sort((a, b) => a[1].rank - b[1].rank || a[1].d - b[1].d)
    .slice(0, limit)
    .map(([name, v]) => ({ name, ar: v.ar ?? null, x: v.x, z: v.z }));
}

/** Named buildings near the tower, labelled at their roof. */
export function buildingLabels(data: ContextData, limit = 4) {
  return data.buildings
    .filter((b) => b.name)
    .map((b) => {
      const x = b.poly.reduce((s, p) => s + p[0], 0) / b.poly.length;
      const z = b.poly.reduce((s, p) => s + p[1], 0) / b.poly.length;
      return { name: b.name!, ar: b.name_ar ?? null, x, z, y: b.height, d: Math.hypot(x - TOWER[0], z - TOWER[1]) };
    })
    // not right beside the tower, where a label would sit on top of it
    .filter((b) => b.d > 90 && b.d < 460 && !/car wash|lube|oasis|bakery/i.test(b.name))
    .sort((a, b) => a.d - b.d)
    .slice(0, limit);
}
