"use client";

import { useFrame } from "@react-three/fiber";
import { useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { DAY, XRAY, hash, patchCutaway, rng } from "./scenery";
import { Cars, type CarSpot } from "./Cars";
import { Palms, ShadeTrees, type PalmSpot, type TreeSpot } from "./Vegetation";

interface ContextData {
  buildings: { id: string; poly: [number, number][]; height: number }[];
  roads: { id: string; kind: string; width: number; path: [number, number][] }[];
  campus_footprint?: [number, number][];
}

const GROUND_Y = -0.45;

const pair = (day: string, xray: string) => ({ day: new THREE.Color(day), xray: new THREE.Color(xray) });
const C = {
  walk: pair("#cbc6bb", "#0c1a2c"),
  road: pair("#5b6067", "#0f1d31"),
  lane: pair("#6a6e74", "#0f1d31"),
  mark: pair("#eeebe3", "#0f1d31"),
  /** multiplies each building's own facade colour */
  block: pair("#ffffff", "#1a2a42"),
};

/** Facade and glazing tints for the neighbouring towers: limestone, render and tinted curtain wall. */
const FACADES = ["#efe8da", "#e6dac3", "#f3f0ea", "#dcd6cb", "#eadfcb", "#d8d1c4", "#f0e6d2"].map((c) => new THREE.Color(c));
const GLAZING = ["#55789a", "#4b6f86", "#5f7d93", "#3e5d78", "#6b8ca6", "#4a6a7f"].map((c) => new THREE.Color(c));

/** Streets that get lane markings and palms; service lanes and car parks get neither. */
const MAIN = new Set(["secondary", "secondary_link", "residential", "unclassified", "tertiary", "primary"]);

function buildBlocks(data: ContextData) {
  const parts: THREE.BufferGeometry[] = [];
  for (const b of data.buildings) {
    if (b.poly.length < 3) continue;
    const shape = new THREE.Shape(b.poly.map(([x, z]) => new THREE.Vector2(x, -z)));
    const g = new THREE.ExtrudeGeometry(shape, { depth: b.height, bevelEnabled: false });
    g.rotateX(-Math.PI / 2);
    g.translate(0, GROUND_Y, 0);
    const h = hash(b.id);
    const facade = FACADES[h % FACADES.length];
    const glass = GLAZING[(h >>> 8) % GLAZING.length];
    const n = g.attributes.position.count;
    const color = new Float32Array(n * 3);
    const glazing = new Float32Array(n * 3);
    const top = new Float32Array(n).fill(GROUND_Y + b.height);
    for (let i = 0; i < n; i++) {
      color.set([facade.r, facade.g, facade.b], i * 3);
      glazing.set([glass.r, glass.g, glass.b], i * 3);
    }
    g.setAttribute("color", new THREE.BufferAttribute(color, 3));
    g.setAttribute("aqxGlass", new THREE.BufferAttribute(glazing, 3));
    g.setAttribute("aqxTop", new THREE.BufferAttribute(top, 1));
    parts.push(g);
  }
  return parts.length ? mergeGeometries(parts, false) : null;
}

/**
 * Neighbouring towers drawn with floors of glazing between solid spandrels, from world position alone
 * (no textures to load). The grid settles to its average with distance so it never shimmers.
 */
function blockMaterial() {
  const m = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.86, metalness: 0, envMapIntensity: 0.55 });
  m.onBeforeCompile = (shader) => {
    patchCutaway(shader);
    shader.uniforms.uAqxGround = { value: GROUND_Y };
    shader.vertexShader = shader.vertexShader
      .replace(
        "#include <common>",
        `#include <common>
attribute vec3 aqxGlass;
attribute float aqxTop;
varying vec3 vAqxGlass;
varying float vAqxTop;
varying vec3 vAqxNormal;`,
      )
      .replace(
        "#include <beginnormal_vertex>",
        `#include <beginnormal_vertex>
vAqxNormal = normalize(mat3(modelMatrix) * objectNormal);
vAqxGlass = aqxGlass;
vAqxTop = aqxTop;`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        "#include <common>",
        `#include <common>
varying vec3 vAqxGlass;
varying float vAqxTop;
varying vec3 vAqxNormal;
uniform float uAqxGround;
float aqxBand(float x, float w, float a, float b) {
  float f = fract(x);
  return smoothstep(a - w, a + w, f) * (1.0 - smoothstep(b - w, b + w, f));
}`,
      )
      .replace(
        "#include <color_fragment>",
        `#include <color_fragment>
vec3 aqxN = normalize(vAqxNormal);
float aqxSide = 1.0 - smoothstep(0.4, 0.6, abs(aqxN.y));
vec2 aqxTan = normalize(vec2(-aqxN.z, aqxN.x) + 1e-5);
float aqxU = dot(vAqxWorld.xz, aqxTan) / 2.8;
float aqxV = (vAqxWorld.y - uAqxGround) / 3.6;
float aqxWu = fwidth(aqxU) * 0.75 + 1e-4;
float aqxWv = fwidth(aqxV) * 0.75 + 1e-4;
float aqxWin = aqxBand(aqxV, aqxWv, 0.3, 0.86) * aqxBand(aqxU, aqxWu, 0.1, 0.9);
aqxWin = mix(aqxWin, 0.44, smoothstep(0.18, 0.45, max(aqxWu, aqxWv)));
aqxWin *= aqxSide * step(4.4, vAqxWorld.y - uAqxGround) * step(vAqxWorld.y, vAqxTop - 1.4);
float aqxR = fract(sin(dot(floor(vec2(aqxU, aqxV)), vec2(12.9898, 78.233))) * 43758.5453);
vec3 aqxGlassC = vAqxGlass * diffuse * (0.8 + 0.34 * aqxR);
diffuseColor.rgb = mix(diffuseColor.rgb, aqxGlassC, aqxWin);
diffuseColor.rgb *= mix(0.9, 1.0, aqxSide);`,
      )
      .replace(
        "#include <roughnessmap_fragment>",
        `#include <roughnessmap_fragment>
roughnessFactor = mix(roughnessFactor, 0.16, aqxWin);`,
      )
      .replace(
        "#include <metalnessmap_fragment>",
        `#include <metalnessmap_fragment>
metalnessFactor = mix(metalnessFactor, 0.5, aqxWin);`,
      );
  };
  m.customProgramCacheKey = () => "aqx-blocks";
  return m;
}

/** A flat strip along a polyline, each piece stretched a little so joints never gap. */
function strip(out: number[], path: [number, number][], half: number, y: number) {
  for (let i = 0; i < path.length - 1; i++) {
    const [x0, z0] = path[i];
    const [x1, z1] = path[i + 1];
    const len = Math.hypot(x1 - x0, z1 - z0);
    if (len < 0.01) continue;
    const nx = (-(z1 - z0) / len) * half;
    const nz = ((x1 - x0) / len) * half;
    const ex = ((x1 - x0) / len) * Math.min(half, 3) * 0.5;
    const ez = ((z1 - z0) / len) * Math.min(half, 3) * 0.5;
    const a = [x0 - ex + nx, y, z0 - ez + nz];
    const b = [x0 - ex - nx, y, z0 - ez - nz];
    const c = [x1 + ex - nx, y, z1 + ez - nz];
    const d = [x1 + ex + nx, y, z1 + ez + nz];
    // wound to face up, so the strip is not culled when seen from above
    out.push(...a, ...c, ...b, ...a, ...d, ...c);
  }
}

/** A dashed centre line: 3 m of paint, 5 m of road. */
function dashes(out: number[], path: [number, number][], y: number) {
  const DASH = 3;
  const PERIOD = 8;
  const half = 0.08;
  let run = 0;
  for (let i = 0; i < path.length - 1; i++) {
    const [x0, z0] = path[i];
    const [x1, z1] = path[i + 1];
    const len = Math.hypot(x1 - x0, z1 - z0);
    if (len < 0.01) continue;
    const ux = (x1 - x0) / len;
    const uz = (z1 - z0) / len;
    let s = 0;
    while (s < len) {
      const phase = run % PERIOD;
      const step = phase < DASH ? Math.min(DASH - phase, len - s) : Math.min(PERIOD - phase, len - s);
      if (phase < DASH && step > 0.05) {
        const ax = x0 + ux * s;
        const az = z0 + uz * s;
        const bx = ax + ux * step;
        const bz = az + uz * step;
        const nx = -uz * half;
        const nz = ux * half;
        out.push(ax + nx, y, az + nz, bx - nx, y, bz - nz, ax - nx, y, az - nz, ax + nx, y, az + nz, bx + nx, y, bz + nz, bx - nx, y, bz - nz);
      }
      s += step;
      run += step;
    }
  }
}

function geometry(positions: number[]) {
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  return g;
}

function buildStreets(data: ContextData) {
  const walk: number[] = [];
  const road: number[] = [];
  const lane: number[] = [];
  const mark: number[] = [];
  for (const r of data.roads) {
    const main = MAIN.has(r.kind);
    strip(walk, r.path, r.width / 2 + (main ? 2.4 : 1.2), 0);
    strip(main ? road : lane, r.path, r.width / 2, 0);
    if (main && r.width >= 7) dashes(mark, r.path, 0);
  }
  return { walk: geometry(walk), road: geometry(road), lane: geometry(lane), mark: geometry(mark) };
}

function inside(poly: [number, number][], x: number, z: number) {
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

/**
 * What stands along the streets near the tower: round-crowned shade trees on the sidewalks (as on the
 * building's own street front in the university's photograph), date palms among them on the main
 * streets, and cars parked along the service lanes. Nothing stands in a carriageway or a building.
 */
function placeStreetLife(data: ContextData) {
  const r = rng(20251118);
  const polys = data.buildings.map((b) => b.poly);
  // the tower's plot, with its podium and planters
  polys.push([
    [-22, -14],
    [58, -14],
    [58, 19],
    [-22, 19],
  ]);
  const inBuilding = (x: number, z: number, pad: number) =>
    polys.some((p) => [[0, 0], [pad, 0], [-pad, 0], [0, pad], [0, -pad]].some(([ox, oz]) => inside(p, x + ox, z + oz)));
  const roadClear = (x: number, z: number, margin: number, skip?: string) =>
    data.roads.every(
      (rd) => rd.id === skip || rd.path.every((a, i) => i === rd.path.length - 1 || segmentDistance(x, z, a, rd.path[i + 1]) >= rd.width / 2 + margin),
    );

  const palms: PalmSpot[] = [];
  const trees: TreeSpot[] = [];
  const cars: CarSpot[] = [];
  const taken: [number, number][] = [];
  const free = (x: number, z: number, d: number) => taken.every(([tx, tz]) => Math.hypot(tx - x, tz - z) >= d);

  // the building's own street front: a row of shade trees along the podium, the entrance left clear
  for (const x of [-27, -19, -11, -3, 33, 41, 49, 58]) {
    const z = 21.2;
    if (!roadClear(x, z, 0.8)) continue;
    trees.push({ x, z, h: 2.6 + r() * 0.6, s: 1.05 + r() * 0.25, rot: r() * Math.PI * 2, tone: r() });
    taken.push([x, z]);
  }

  for (const rd of data.roads) {
    if (!MAIN.has(rd.kind)) continue;
    const off = rd.width / 2 + 1.5;
    walk(rd.path, 10, r() * 6, (px, pz, ux, uz) => {
      for (const side of [1, -1]) {
        const x = px - uz * off * side;
        const z = pz + ux * off * side;
        if (Math.hypot(x - 18, z) > 230 || !free(x, z, 7) || inBuilding(x, z, 2.2) || !roadClear(x, z, 0.9)) continue;
        taken.push([x, z]);
        if (r() < 0.62) trees.push({ x, z, h: 2.5 + r() * 0.9, s: 0.95 + r() * 0.4, rot: r() * Math.PI * 2, tone: r() });
        else
          palms.push({ x, z, h: 7 + r() * 3, s: 0.88 + r() * 0.26, rot: r() * Math.PI * 2, lean: [(r() - 0.5) * 0.09, (r() - 0.5) * 0.09], tone: r() });
      }
    });
  }

  // parallel parking along the service lanes close to the tower, one side of the lane
  for (const rd of data.roads) {
    if (rd.kind !== "service") continue;
    const off = rd.width / 2 - 1.05;
    walk(rd.path, 6.2, r() * 4, (px, pz, ux, uz) => {
      if (r() < 0.3) return;
      const x = px - uz * off;
      const z = pz + ux * off;
      if (Math.hypot(x - 18, z) > 150 || inBuilding(x, z, 2.6) || !roadClear(x, z, 3.5, rd.id) || !free(x, z, 3.2)) return;
      cars.push({ x, z, heading: -Math.atan2(uz, ux) + (r() - 0.5) * 0.04, paint: Math.floor(r() * 1000) });
    });
  }
  return { palms, trees, cars };
}

/**
 * Streets, neighbouring blocks, street trees and parked cars around the tower, from OpenStreetMap, in the twin's own frame.
 * Massing only: it keeps the tower where it really stands once the map fades out.
 */
export function CityContext({ night, visible = true }: { night: boolean; visible?: boolean }) {
  const [data, setData] = useState<ContextData | null>(null);
  const k = useRef(night ? 1 : 0);
  const ground = useRef<THREE.MeshBasicMaterial>(null);
  const shadow = useRef<THREE.ShadowMaterial>(null);
  const paint = useRef<Record<"walk" | "road" | "lane" | "mark", THREE.MeshBasicMaterial | null>>({ walk: null, road: null, lane: null, mark: null });
  // Built by hand so the cutaway and the facade grid are in place before the shader is first compiled.
  const blocks = useMemo(() => blockMaterial(), []);
  useEffect(() => () => blocks.dispose(), [blocks]);

  useEffect(() => {
    let alive = true;
    fetch("/data/context.json")
      .then((r) => r.json())
      .then((d) => alive && setData(d))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  const geo = useMemo(() => (data ? { blocks: buildBlocks(data), streets: buildStreets(data), life: placeStreetLife(data) } : null), [data]);
  useEffect(
    () => () => {
      geo?.blocks?.dispose();
      if (geo) for (const g of Object.values(geo.streets)) g.dispose();
    },
    [geo],
  );

  useFrame((_, dt) => {
    k.current = THREE.MathUtils.damp(k.current, night ? 1 : 0, 3.2, Math.min(dt, 0.05));
    const kk = k.current;
    if (ground.current) {
      ground.current.color.copy(DAY.ground).lerp(XRAY.ground, kk);
      // In X-ray the ground stops hiding what is below it, so the basement plant room shows through.
      const solid = kk < 0.5;
      if (ground.current.depthWrite !== solid) {
        ground.current.depthWrite = solid;
        ground.current.needsUpdate = true;
      }
    }
    for (const key of ["walk", "road", "lane", "mark"] as const) paint.current[key]?.color.copy(C[key].day).lerp(C[key].xray, kk);
    blocks.color.copy(C.block.day).lerp(C.block.xray, kk);
    blocks.envMapIntensity = 0.55 * (1 - kk);
    if (shadow.current) shadow.current.opacity = 0.3 * (1 - kk);
  });

  const layer = (key: "walk" | "road" | "lane" | "mark", g: THREE.BufferGeometry, y: number, offset: number) => (
    <mesh geometry={g} position-y={GROUND_Y + y} renderOrder={-2} raycast={() => {}}>
      <meshBasicMaterial
        ref={(m) => {
          paint.current[key] = m;
        }}
        color={C[key].day}
        toneMapped={false}
        polygonOffset
        polygonOffsetFactor={-offset}
        polygonOffsetUnits={-offset}
      />
    </mesh>
  );

  return (
    <group>
      <mesh rotation-x={-Math.PI / 2} position-y={GROUND_Y - 0.01} renderOrder={-3} raycast={() => {}}>
        <circleGeometry args={[1400, 64]} />
        <meshBasicMaterial ref={ground} color={DAY.ground} toneMapped={false} />
      </mesh>
      {geo && visible && (
        <>
          {layer("walk", geo.streets.walk, 0.01, 1)}
          {layer("lane", geo.streets.lane, 0.02, 2)}
          {layer("road", geo.streets.road, 0.02, 2)}
          {layer("mark", geo.streets.mark, 0.03, 3)}
          {geo.blocks && <mesh geometry={geo.blocks} material={blocks} castShadow receiveShadow raycast={() => {}} />}
          <ShadeTrees spots={geo.life.trees} groundY={GROUND_Y} cutaway night={night} />
          <Palms spots={geo.life.palms} groundY={GROUND_Y} cutaway night={night} />
          <Cars spots={geo.life.cars} groundY={GROUND_Y + 0.02} night={night} />
        </>
      )}
      <mesh rotation-x={-Math.PI / 2} position-y={GROUND_Y + 0.05} receiveShadow raycast={() => {}}>
        <planeGeometry args={[560, 560]} />
        <shadowMaterial ref={shadow} transparent opacity={0.3} color="#1d2836" depthWrite={false} />
      </mesh>
    </group>
  );
}
