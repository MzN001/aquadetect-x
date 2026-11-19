"use client";

import { useFrame } from "@react-three/fiber";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { Cars } from "./Cars";
import { MapLabels } from "./MapLabels";
import { cutawayPerInstance, hash, patchBuildingCutaway, rng } from "./scenery";
import { StreetLamps } from "./StreetLamps";
import { buildAreas, buildingLabels, buildStreets, inside, placeStreetLife, streetLabels, type ContextData } from "./streets";
import { asphaltTexture, grassTexture, paverTexture } from "./textures";
import { Palms, ShadeTrees } from "./Vegetation";

const GROUND_Y = -0.45;

const pair = (day: string, xray: string) => ({ day: new THREE.Color(day), xray: new THREE.Color(xray) });
/** Albedos for lit surfaces (multiplied by their textures), and the navy each sinks to in X-ray. */
const C = {
  ground: pair("#c9bfad", "#0a1525"),
  green: pair("#7fa650", "#0c1a2c"),
  paved: pair("#94918b", "#0d1b2e"),
  walk: pair("#d2c9b9", "#0c1a2c"),
  kerb: pair("#ece8e0", "#13233a"),
  road: pair("#5c5d60", "#0f1d31"),
  lane: pair("#6f6f71", "#0f1d31"),
  mark: pair("#f2f0ea", "#0f1d31"),
  /** multiplies each building's own facade colour */
  block: pair("#ffffff", "#1a2a42"),
  plant: pair("#ffffff", "#16263c"),
};
type Layer = keyof typeof C;

/** Facade and glazing tints for the neighbouring towers: limestone, render, metal panel and tinted curtain wall. */
const FACADES = ["#eee8dc", "#e6dac3", "#f3f1ec", "#dcd7cd", "#e9dfcc", "#d6d0c5", "#efe5d2", "#cfd3d6", "#e2e4e3"].map((c) => new THREE.Color(c));
const GLAZING = ["#55789a", "#4b6f86", "#60738a", "#3e5d78", "#6b8ca6", "#5b6670", "#7a6a58", "#475763", "#8a96a3"].map((c) => new THREE.Color(c));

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
    // window style: 0 punched, 1 ribbon, 2 curtain wall; and how much of each bay is glass
    const kind = (h >>> 16) % 7 < 3 ? 0 : (h >>> 16) % 7 < 6 ? 1 : 2;
    const style = [kind === 0 ? 0.42 + ((h >>> 20) % 5) * 0.06 : kind === 1 ? 0.94 : 0.97, kind === 2 ? 0.8 : 0.5 + ((h >>> 24) % 4) * 0.06, kind];
    const n = g.attributes.position.count;
    const color = new Float32Array(n * 3);
    const glazing = new Float32Array(n * 3);
    const styles = new Float32Array(n * 3);
    const centre = new Float32Array(n * 3);
    const top = new Float32Array(n).fill(GROUND_Y + b.height);
    const cx = b.poly.reduce((s, p) => s + p[0], 0) / b.poly.length;
    const cz = b.poly.reduce((s, p) => s + p[1], 0) / b.poly.length;
    const radius = Math.max(...b.poly.map(([x, z]) => Math.hypot(x - cx, z - cz)));
    for (let i = 0; i < n; i++) {
      color.set([facade.r, facade.g, facade.b], i * 3);
      glazing.set([glass.r, glass.g, glass.b], i * 3);
      styles.set(style, i * 3);
      centre.set([cx, cz, radius], i * 3);
    }
    g.setAttribute("color", new THREE.BufferAttribute(color, 3));
    g.setAttribute("aqxGlass", new THREE.BufferAttribute(glazing, 3));
    g.setAttribute("aqxStyle", new THREE.BufferAttribute(styles, 3));
    g.setAttribute("aqxCenter", new THREE.BufferAttribute(centre, 3));
    g.setAttribute("aqxTop", new THREE.BufferAttribute(top, 1));
    parts.push(g);
  }
  return parts.length ? mergeGeometries(parts, false) : null;
}

/**
 * Neighbouring towers, drawn from world position alone (no textures to load): floors of glazing between
 * solid spandrels, in one of three facade types per building; a glazed shopfront at street level; a solid
 * parapet; and lit windows at dusk. The grid settles to its average with distance so it never shimmers.
 */
function blockMaterial(glow: { value: number }) {
  const m = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.86, metalness: 0, envMapIntensity: 0.6 });
  m.onBeforeCompile = (shader) => {
    shader.uniforms.uAqxGround = { value: GROUND_Y };
    shader.uniforms.uAqxGlow = glow;
    shader.vertexShader = shader.vertexShader
      .replace(
        "#include <common>",
        `#include <common>
attribute vec3 aqxGlass;
attribute vec3 aqxStyle;
attribute float aqxTop;
varying vec3 vAqxGlass;
varying vec3 vAqxStyle;
varying float vAqxTop;
varying vec3 vAqxNormal;`,
      )
      .replace(
        "#include <beginnormal_vertex>",
        `#include <beginnormal_vertex>
vAqxNormal = normalize(mat3(modelMatrix) * objectNormal);
vAqxGlass = aqxGlass;
vAqxStyle = aqxStyle;
vAqxTop = aqxTop;`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        "#include <common>",
        `#include <common>
varying vec3 vAqxGlass;
varying vec3 vAqxStyle;
varying float vAqxTop;
varying vec3 vAqxNormal;
uniform float uAqxGround;
uniform float uAqxGlow;
float aqxBand(float x, float w, float a, float b) {
  float f = fract(x);
  return smoothstep(a - w, a + w, f) * (1.0 - smoothstep(b - w, b + w, f));
}
float aqxHash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }`,
      )
      .replace(
        "#include <color_fragment>",
        `#include <color_fragment>
vec3 aqxN = normalize(vAqxNormal);
float aqxSide = 1.0 - smoothstep(0.4, 0.6, abs(aqxN.y));
vec2 aqxTan = normalize(vec2(-aqxN.z, aqxN.x) + 1e-5);
float aqxH = vAqxWorld.y - uAqxGround;
float aqxU = dot(vAqxWorld.xz, aqxTan) / 2.8;
float aqxV = aqxH / 3.6;
float aqxWu = fwidth(aqxU) * 0.75 + 1e-4;
float aqxWv = fwidth(aqxV) * 0.75 + 1e-4;
float aqxColW = vAqxStyle.x;
float aqxRowH = vAqxStyle.y;
float aqxRow0 = 0.86 - aqxRowH;
float aqxWin = aqxBand(aqxV, aqxWv, aqxRow0, 0.86) * aqxBand(aqxU, aqxWu, 0.5 - aqxColW * 0.5, 0.5 + aqxColW * 0.5);
aqxWin = mix(aqxWin, aqxColW * aqxRowH, smoothstep(0.18, 0.45, max(aqxWu, aqxWv)));
float aqxUpper = step(4.6, aqxH) * step(vAqxWorld.y, vAqxTop - 1.5);
// street level: a tall glazed shopfront between piers
float aqxShop = (1.0 - step(4.6, aqxH)) * step(0.55, aqxH) * step(aqxH, 3.9) * aqxBand(aqxU * 0.5, aqxWu * 0.5, 0.05, 0.95);
aqxWin = aqxSide * max(aqxWin * aqxUpper, aqxShop);
// a slab edge line at every floor, and a darker coping on the parapet
float aqxSlab = aqxSide * aqxUpper * (1.0 - smoothstep(0.0, 0.03 + aqxWv, abs(fract(aqxV) - 0.03)));
float aqxCoping = aqxSide * smoothstep(vAqxTop - 0.45, vAqxTop - 0.4, vAqxWorld.y);
float aqxR = aqxHash(floor(vec2(aqxU, aqxV)));
vec3 aqxGlassC = vAqxGlass * diffuse * (0.78 + 0.36 * aqxR);
diffuseColor.rgb *= 1.0 - 0.12 * aqxSlab - 0.18 * aqxCoping;
diffuseColor.rgb = mix(diffuseColor.rgb, aqxGlassC, aqxWin);
diffuseColor.rgb *= mix(0.9, 1.0, aqxSide);
float aqxLit = step(0.55, aqxHash(floor(vec2(aqxU, aqxV)) + 7.0)) * mix(0.5, 1.0, smoothstep(0.3, 0.8, fract(aqxV)));
vec3 aqxWarm = mix(vec3(1.0, 0.78, 0.5), vec3(0.78, 0.92, 1.0), step(0.7, aqxHash(floor(vec2(aqxU, aqxV)) + 3.0)));`,
      )
      .replace(
        "#include <roughnessmap_fragment>",
        `#include <roughnessmap_fragment>
roughnessFactor = mix(roughnessFactor, 0.14, aqxWin);`,
      )
      .replace(
        "#include <metalnessmap_fragment>",
        `#include <metalnessmap_fragment>
metalnessFactor = mix(metalnessFactor, 0.5, aqxWin);`,
      )
      .replace(
        "#include <emissivemap_fragment>",
        `#include <emissivemap_fragment>
totalEmissiveRadiance += aqxWin * max(aqxLit, aqxShop) * aqxWarm * uAqxGlow * (0.4 + 0.6 * aqxR) * 0.8;`,
      );
    // after the facade code, so its attribute declarations come first in the vertex shader
    patchBuildingCutaway(shader);
  };
  m.customProgramCacheKey = () => "aqx-blocks-3";
  return m;
}

/** Air-handling units, plant rooms and water tanks on the neighbours' roofs. */
function rooftopPlant(data: ContextData) {
  const r = rng(77);
  const items: { x: number; z: number; y: number; w: number; h: number; d: number; rot: number; tone: number }[] = [];
  for (const b of data.buildings) {
    const xs = b.poly.map((p) => p[0]);
    const zs = b.poly.map((p) => p[1]);
    const [x0, x1, z0, z1] = [Math.min(...xs), Math.max(...xs), Math.min(...zs), Math.max(...zs)];
    const area = (x1 - x0) * (z1 - z0);
    if (area < 160) continue;
    // align with the longest edge
    let best = 0;
    let rot = 0;
    for (let i = 0; i < b.poly.length; i++) {
      const [ax, az] = b.poly[i];
      const [bx, bz] = b.poly[(i + 1) % b.poly.length];
      const len = Math.hypot(bx - ax, bz - az);
      if (len > best) {
        best = len;
        rot = -Math.atan2(bz - az, bx - ax);
      }
    }
    const count = Math.min(7, 2 + Math.floor(area / 420));
    for (let k = 0, tries = 0; k < count && tries < 40; tries++) {
      const x = x0 + r() * (x1 - x0);
      const z = z0 + r() * (z1 - z0);
      if (![[0, 0], [3, 0], [-3, 0], [0, 3], [0, -3]].every(([ox, oz]) => inside(b.poly, x + ox, z + oz))) continue;
      const big = r() < 0.3;
      items.push({
        x,
        z,
        y: GROUND_Y + b.height,
        w: big ? 4 + r() * 3 : 1.6 + r() * 1.4,
        h: big ? 2.6 + r() * 1.2 : 1 + r() * 0.8,
        d: big ? 3 + r() * 2 : 1.2 + r() * 1.2,
        rot,
        tone: r(),
      });
      k++;
    }
  }
  return items;
}

function RooftopPlant({ data, night }: { data: ContextData; night: boolean }) {
  const ref = useRef<THREE.InstancedMesh>(null);
  const items = useMemo(() => rooftopPlant(data), [data]);
  const k = useRef(night ? 1 : 0);
  const mat = useMemo(() => {
    const m = new THREE.MeshStandardMaterial({ color: "#ffffff", roughness: 0.6, metalness: 0.25 });
    m.onBeforeCompile = cutawayPerInstance({ near: 95, coneNear: 12, coneFar: 46, lift: 0 });
    m.customProgramCacheKey = () => "aqx-cutaway-roof";
    return m;
  }, []);
  const geo = useMemo(() => new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0), []);
  useEffect(
    () => () => {
      mat.dispose();
      geo.dispose();
    },
    [mat, geo],
  );
  useLayoutEffect(() => {
    const mesh = ref.current;
    if (!mesh) return;
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const up = new THREE.Vector3(0, 1, 0);
    const p = new THREE.Vector3();
    const s = new THREE.Vector3();
    const c = new THREE.Color();
    items.forEach((it, i) => {
      m.compose(p.set(it.x, it.y, it.z), q.setFromAxisAngle(up, it.rot), s.set(it.w, it.h, it.d));
      mesh.setMatrixAt(i, m);
      mesh.setColorAt(i, c.setHSL(0.58, 0.04, 0.62 + it.tone * 0.22));
    });
    mesh.count = items.length;
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    mesh.computeBoundingSphere();
  }, [items]);
  useFrame((_, dt) => {
    k.current = THREE.MathUtils.damp(k.current, night ? 1 : 0, 3.2, Math.min(dt, 0.05));
    mat.color.copy(C.plant.day).lerp(C.plant.xray, k.current);
  });
  return <instancedMesh key={items.length} ref={ref} args={[geo, mat, Math.max(1, items.length)]} castShadow receiveShadow raycast={() => {}} />;
}

/**
 * The city around the tower, from OpenStreetMap, in the twin's own frame: streets with sidewalks, kerbs,
 * markings and crossings; parks and car parks; neighbouring towers; street trees, lamps and parked cars;
 * and the names of the streets and landmarks. Massing and scenery only: positions of trees, cars and
 * lamps, and the facades of the neighbours, are illustrative.
 */
export function CityContext({ night, visible = true, glow = 0 }: { night: boolean; visible?: boolean; glow?: number }) {
  const [data, setData] = useState<ContextData | null>(null);
  const k = useRef(night ? 1 : 0);
  const [glowU] = useState(() => ({ value: glow }));
  const tex = useMemo(() => ({ asphalt: asphaltTexture(), ground: asphaltTexture(), pavers: paverTexture(), grass: grassTexture() }), []);
  const mats = useMemo(() => {
    const lit = (key: Layer, map?: THREE.Texture, roughness = 0.95) =>
      new THREE.MeshStandardMaterial({ color: C[key].day, ...(map ? { map } : {}), roughness, metalness: 0, envMapIntensity: 0.25 });
    const offset = (m: THREE.MeshStandardMaterial, o: number) => {
      m.polygonOffset = true;
      m.polygonOffsetFactor = -o;
      m.polygonOffsetUnits = -o;
      return m;
    };
    tex.ground.repeat.set(140, 140);
    return {
      ground: lit("ground", tex.ground),
      green: offset(lit("green", tex.grass, 1), 1),
      paved: offset(lit("paved", tex.asphalt, 0.92), 1),
      walk: offset(lit("walk", tex.pavers, 0.9), 2),
      kerb: offset(lit("kerb", undefined, 0.85), 3),
      road: offset(lit("road", tex.asphalt, 0.88), 4),
      lane: offset(lit("lane", tex.asphalt, 0.9), 4),
      mark: offset(lit("mark", undefined, 0.7), 5),
      block: blockMaterial(glowU),
    } as Record<Layer, THREE.MeshStandardMaterial>;
  }, [tex, glowU]);
  useEffect(
    () => () => {
      Object.values(mats).forEach((m) => m.dispose());
      Object.values(tex).forEach((t) => t.dispose());
    },
    [mats, tex],
  );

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

  const geo = useMemo(
    () =>
      data
        ? {
            blocks: buildBlocks(data),
            streets: buildStreets(data),
            areas: buildAreas(data),
            life: placeStreetLife(data),
            labels: { streets: streetLabels(data), places: buildingLabels(data) },
          }
        : null,
    [data],
  );
  useEffect(
    () => () => {
      geo?.blocks?.dispose();
      if (geo) for (const g of [...Object.values(geo.streets), geo.areas.green, geo.areas.paved]) g?.dispose();
    },
    [geo],
  );

  useFrame((_, dt) => {
    const d = Math.min(dt, 0.05);
    k.current = THREE.MathUtils.damp(k.current, night ? 1 : 0, 3.2, d);
    glowU.value = THREE.MathUtils.damp(glowU.value, glow, 2.4, d);
    const kk = k.current;
    for (const key of Object.keys(C) as Layer[]) mats[key]?.color.copy(C[key].day).lerp(C[key].xray, kk);
    mats.block.envMapIntensity = 0.6 * (1 - kk);
    // In X-ray the ground stops hiding what is below it, so the basement plant room shows through.
    const solid = kk < 0.5;
    if (mats.ground.depthWrite !== solid) {
      mats.ground.depthWrite = solid;
      mats.ground.needsUpdate = true;
    }
  });

  const layer = (m: THREE.Material, g: THREE.BufferGeometry | null, y: number) =>
    g && <mesh geometry={g} material={m} position-y={GROUND_Y + y} receiveShadow renderOrder={-2} raycast={() => {}} />;

  return (
    <group>
      <mesh rotation-x={-Math.PI / 2} position-y={GROUND_Y - 0.01} material={mats.ground} receiveShadow renderOrder={-3} raycast={() => {}}>
        <circleGeometry args={[1400, 64]} />
      </mesh>
      {geo && data && visible && (
        <>
          {layer(mats.green, geo.areas.green, 0.01)}
          {layer(mats.paved, geo.areas.paved, 0.01)}
          {layer(mats.walk, geo.streets.walk, 0.02)}
          {layer(mats.kerb, geo.streets.kerb, 0.025)}
          {layer(mats.lane, geo.streets.lane, 0.03)}
          {layer(mats.road, geo.streets.road, 0.03)}
          {layer(mats.mark, geo.streets.mark, 0.04)}
          {geo.blocks && <mesh geometry={geo.blocks} material={mats.block} castShadow receiveShadow raycast={() => {}} />}
          <RooftopPlant data={data} night={night} />
          <ShadeTrees spots={geo.life.trees} groundY={GROUND_Y} cutaway night={night} />
          <Palms spots={geo.life.palms} groundY={GROUND_Y} cutaway night={night} />
          <Cars spots={geo.life.cars} groundY={GROUND_Y + 0.03} night={night} />
          <StreetLamps spots={geo.life.lamps} groundY={GROUND_Y + 0.02} glow={glow} night={night} />
          {!night && <MapLabels streets={geo.labels.streets} places={geo.labels.places} groundY={GROUND_Y} />}
        </>
      )}
    </group>
  );
}
