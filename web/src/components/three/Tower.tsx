"use client";

import { useGLTF } from "@react-three/drei";
import { useFrame } from "@react-three/fiber";
import { useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";

export const TOWER_URL = "/models/baniyas-tower.glb";

type Role = "stone" | "roof" | "glass" | "metal" | "plant" | "core" | "paving" | "hedge" | "slab" | "columns";

function roleOf(name: string): Role {
  if (name.includes("_Slab_")) return "slab";
  if (name.endsWith("_Columns")) return "columns";
  if (name.endsWith("_Glass")) return name.startsWith("Core") ? "core" : "glass";
  if (name.endsWith("_RoofPlant")) return "plant";
  if (name.endsWith("_Mullions") || name === "Core_Bands" || name === "Canopy") return "metal";
  if (name.endsWith("_Roof")) return "roof";
  if (name === "Podium") return "paving";
  if (name === "Planters_Hedge") return "hedge";
  return "stone";
}

/**
 * Materials matched to the university's own photograph of the building: pale grey cladding panels,
 * green-teal glazing in dark frames with a dark sill strip under every ribbon, a dark glazed core
 * between the wings, pale concrete roofs and planted hedges. The cladding carries a clear coat and the
 * glass is close to a mirror, so the facade picks up the dusk sky the way the real one does.
 */
const SOLID: Record<Role, { color: string; roughness: number; metalness: number; env: number; coat?: number }> = {
  stone: { color: "#dedad2", roughness: 0.4, metalness: 0.05, env: 0.62, coat: 0.55 },
  roof: { color: "#cfcac2", roughness: 0.95, metalness: 0, env: 0.2 },
  glass: { color: "#6fa9a6", roughness: 0.025, metalness: 0.9, env: 1.95 },
  metal: { color: "#3a4047", roughness: 0.28, metalness: 0.75, env: 1.05 },
  plant: { color: "#b5bac0", roughness: 0.5, metalness: 0.6, env: 0.8 },
  core: { color: "#26343d", roughness: 0.03, metalness: 0.9, env: 1.75 },
  paving: { color: "#d4ccbe", roughness: 0.96, metalness: 0, env: 0.2 },
  hedge: { color: "#4f7a33", roughness: 0.98, metalness: 0, env: 0.2 },
  slab: { color: "#dbe7f7", roughness: 1, metalness: 0, env: 0 },
  columns: { color: "#dbe7f7", roughness: 1, metalness: 0, env: 0 },
};

/** World position and normal for the facade details below. */
function withWorld(shader: THREE.WebGLProgramParametersWithUniforms) {
  shader.vertexShader = shader.vertexShader
    .replace(
      "#include <common>",
      `#include <common>
varying vec3 vAqxPos;
varying vec3 vAqxNrm;`,
    )
    .replace(
      "#include <project_vertex>",
      `#include <project_vertex>
vAqxPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
vAqxNrm = normalize(mat3(modelMatrix) * objectNormal);`,
    );
  shader.fragmentShader = shader.fragmentShader.replace(
    "#include <common>",
    `#include <common>
varying vec3 vAqxPos;
varying vec3 vAqxNrm;
float aqxLine(float x, float hw) {
  float w = fwidth(x) + 1e-4;
  float f = abs(fract(x + 0.5) - 0.5);
  return (1.0 - smoothstep(hw, hw + w, f)) * (1.0 - smoothstep(0.08, 0.2, w));
}`,
  );
}

/** The healing sweep after a verified fix: progress 0..1 (below 0 when idle) and the height it starts from. */
interface Heal {
  p: { value: number };
  y: { value: number };
}

/** A green band of light that spreads up and down the facade from the repaired floor, and fades. */
function healing(shader: THREE.WebGLProgramParametersWithUniforms, heal: Heal) {
  shader.uniforms.uAqxHeal = heal.p;
  shader.uniforms.uAqxHealY = heal.y;
  shader.fragmentShader = shader.fragmentShader
    .replace(
      "#include <common>",
      `#include <common>
uniform float uAqxHeal;
uniform float uAqxHealY;`,
    )
    .replace(
      "#include <emissivemap_fragment>",
      `#include <emissivemap_fragment>
float aqxHR = uAqxHeal * 64.0;
float aqxHOn = step(0.0, uAqxHeal) * (1.0 - smoothstep(0.7, 1.0, uAqxHeal));
float aqxHDy = abs(vAqxPos.y - uAqxHealY);
float aqxHBand = exp(-(aqxHDy - aqxHR) * (aqxHDy - aqxHR) / 2.2) * aqxHOn;
float aqxHWash = (1.0 - smoothstep(aqxHR - 0.5, aqxHR + 0.5, aqxHDy)) * aqxHOn * 0.22;
totalEmissiveRadiance += vec3(0.16, 1.0, 0.5) * (aqxHBand * 2.2 + aqxHWash);`,
    );
}

/** Cladding panels: 1.5 m by 1.25 m, joints drawn from world position, each panel a shade apart. */
function cladding(m: THREE.MeshStandardMaterial, heal: Heal) {
  m.onBeforeCompile = (shader) => {
    withWorld(shader);
    healing(shader, heal);
    shader.fragmentShader = shader.fragmentShader.replace(
      "#include <color_fragment>",
      `#include <color_fragment>
vec3 aqxN = normalize(vAqxNrm);
float aqxSide = 1.0 - smoothstep(0.4, 0.6, abs(aqxN.y));
vec2 aqxTan = normalize(vec2(-aqxN.z, aqxN.x) + 1e-5);
float aqxU = dot(vAqxPos.xz, aqxTan) / 1.5;
float aqxV = vAqxPos.y / 1.25;
float aqxJoint = max(aqxLine(aqxU, 0.008), aqxLine(aqxV, 0.01)) * aqxSide;
float aqxShade = fract(sin(dot(floor(vec2(aqxU, aqxV)), vec2(12.9898, 78.233))) * 43758.5453);
diffuseColor.rgb *= (0.97 + 0.04 * aqxShade * aqxSide) * (1.0 - 0.12 * aqxJoint);`,
    );
  };
  m.customProgramCacheKey = () => "aqx-cladding";
}

/**
 * Ribbon glazing: a dark sill strip at the foot of every upper-floor ribbon, as in the photograph, and at
 * dusk the offices behind it lit, bay by bay, mostly cool white with a few warm and a few dark.
 */
function glazing(m: THREE.MeshStandardMaterial, levels: number[], glow: { value: number }, heal: Heal) {
  m.onBeforeCompile = (shader) => {
    withWorld(shader);
    healing(shader, heal);
    shader.uniforms.uAqxLevels = { value: levels };
    shader.uniforms.uAqxGlow = glow;
    shader.fragmentShader = shader.fragmentShader
      .replace(
        "#include <common>",
        `#include <common>
uniform float uAqxLevels[${levels.length}];
uniform float uAqxGlow;`,
      )
      .replace(
        "#include <color_fragment>",
        `#include <color_fragment>
float aqxSill = 0.0;
for (int i = 1; i < ${levels.length}; i++) {
  float b0 = uAqxLevels[i] + 0.95;
  aqxSill = max(aqxSill, step(b0, vAqxPos.y) * step(vAqxPos.y, b0 + 0.42));
}
diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.035, 0.045, 0.05), aqxSill);
vec3 aqxGN = normalize(vAqxNrm);
vec2 aqxGT = normalize(vec2(-aqxGN.z, aqxGN.x) + 1e-5);
vec2 aqxCell = vec2(floor(dot(vAqxPos.xz, aqxGT) / 1.6), floor(vAqxPos.y / 3.8));
float aqxRnd = fract(sin(dot(aqxCell, vec2(12.9898, 78.233))) * 43758.5453);
vec3 aqxRoom = mix(vec3(0.62, 0.98, 0.93), vec3(1.0, 0.84, 0.6), step(0.84, aqxRnd)) * step(0.28, aqxRnd);
// ceiling lights: brighter towards the top of each storey
aqxRoom *= mix(0.45, 1.0, smoothstep(0.25, 0.85, fract(vAqxPos.y / 3.8)));`,
      )
      .replace(
        "#include <roughnessmap_fragment>",
        `#include <roughnessmap_fragment>
roughnessFactor = mix(roughnessFactor, 0.35, aqxSill);`,
      )
      .replace(
        "#include <emissivemap_fragment>",
        `#include <emissivemap_fragment>
totalEmissiveRadiance += aqxRoom * (0.45 + 0.55 * aqxRnd) * uAqxGlow * 1.05 * (1.0 - aqxSill);`,
      );
  };
  m.customProgramCacheKey = () => `aqx-glazing-${levels.length}-glow`;
}

/** How much of each surface remains once the facade is switched to X-ray. */
const GHOST: Record<Role, number> = {
  stone: 0.034,
  roof: 0.034,
  glass: 0.012,
  metal: 0.04,
  plant: 0.04,
  core: 0.07,
  paving: 0.08,
  hedge: 0.03,
  slab: 0.05,
  columns: 0.045,
};

/** The structure drawn in X-ray: a cool white, like lines on a blueprint. */
const LINE = new THREE.Color("#dce8fb");

interface TowerProps {
  /** false = solid building, true = X-ray. Animated internally. */
  xray: boolean;
  /** Level id to emphasise, or null. */
  level?: string | null;
  shadows?: boolean;
  /** 0 by day, 1 at dusk: lit offices, the amber light on the core, the sign. Animated internally. */
  glow?: number;
  /** bumped to play the healing sweep once, from height y */
  heal?: { n: number; y: number };
}

/** The amber light lines on both edges of the glazed core, lit warm in the university's night photograph. */
const CORE_LIGHTS: [number, number, number][] = [
  [19.47, 25.8, 11.96],
  [16.24, 25.4, 8.48],
];

/** The university's name over the entrance canopy, painted once onto a transparent canvas. */
function signTexture() {
  const c = document.createElement("canvas");
  c.width = 1024;
  c.height = 160;
  const g = c.getContext("2d")!;
  g.fillStyle = "#ffffff";
  g.textBaseline = "middle";
  g.font = "600 74px 'Segoe UI', 'Helvetica Neue', Arial, sans-serif";
  g.textAlign = "left";
  g.fillText("LIWA UNIVERSITY", 24, 84);
  g.font = "600 78px 'Segoe UI', Tahoma, 'Geeza Pro', Arial, sans-serif";
  g.textAlign = "right";
  g.direction = "rtl";
  g.fillText("جامعة ليوا", 1000, 86);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}

/**
 * The university's shield, in a 100 x 125 box, inset by d: a flat top, straight sides, and two curves
 * meeting in a point. Insetting the same outline gives the border and the band the letters follow.
 */
function shieldPath(d: number) {
  const L = d;
  const R = 100 - d;
  const S = 66;
  const B = 125 - d * 1.62;
  const p = new Path2D();
  p.moveTo(L, d);
  p.lineTo(R, d);
  p.lineTo(R, S);
  p.bezierCurveTo(R, S + (B - S) * 0.5, 50 + (R - 50) * 0.42, B - (B - S) * 0.16, 50, B);
  p.bezierCurveTo(50 - (50 - L) * 0.42, B - (B - S) * 0.16, L, S + (B - S) * 0.5, L, S);
  p.closePath();
  return p;
}

/** The shield with its L and U: each letter runs down the shield's side, round its lower edge and up
 * again near the middle, the L only half way, the U to the top. */
function drawShield(g: CanvasRenderingContext2D, x: number, y: number, s: number) {
  g.save();
  g.translate(x, y);
  g.scale(s, s);
  const ring = new Path2D();
  ring.addPath(shieldPath(0));
  ring.addPath(shieldPath(8.5));
  g.fill(ring, "evenodd");
  const band = new Path2D();
  band.addPath(shieldPath(18));
  band.addPath(shieldPath(26.5));
  g.save();
  g.clip(band, "evenodd");
  g.fillRect(0, 26.5, 44, 110);
  g.fillRect(56, 26.5, 44, 110);
  g.restore();
  g.fillRect(18, 18.5, 8.5, 8);
  g.fillRect(73.5, 18.5, 8.5, 8);
  g.save();
  g.clip(shieldPath(18));
  g.fillRect(35.5, 57, 8.5, 80);
  g.fillRect(56, 18.5, 8.5, 110);
  g.restore();
  g.restore();
}

/** Crest canvas: 1024 x 1856, so the sign is 0.55 times as wide as it is tall. */
const CREST_ASPECT = 1024 / 1856;

/** The crest as it stands on the university's facade: the shield, then the name in Arabic and English
 * and the founding year, in the facade's cream. */
function crestTexture() {
  const c = document.createElement("canvas");
  c.width = 1024;
  c.height = 1856;
  const g = c.getContext("2d")!;
  g.fillStyle = "#f4e9cc";
  drawShield(g, 142, 60, 7.4);
  g.textAlign = "center";
  g.textBaseline = "alphabetic";
  g.direction = "rtl";
  g.font = "500 190px 'Segoe UI', 'Geeza Pro', Tahoma, Arial, sans-serif";
  g.fillText("جامعة ليوا", 512, 1290);
  g.direction = "ltr";
  g.font = "400 128px Georgia, 'Times New Roman', serif";
  g.fillText("Liwa University", 512, 1530);
  g.font = "400 92px Georgia, 'Times New Roman', serif";
  g.fillText("Est 1993 منذ", 512, 1712);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}

/** The blade beside the core (see build_tower.py): its two side faces, and its top, 4 m above the roofs. */
const BLADE = { x0: 19.455, x1: 19.855, zMid: 10.05, top: 51.2 };
const CREST_W = 3.4;
const CREST_H = CREST_W / CREST_ASPECT;
const CREST_Y = BLADE.top - 0.3 - CREST_H / 2;
/** Tower A's side face of the blade is open only above Tower A's roof: there, the shield alone. */
const SHIELD_V = 1040 / 1856;
const SHIELD_W = 2.7;
const SHIELD_H = (SHIELD_W * 1040) / 1024;
const SHIELD_Y = BLADE.top - 0.15 - SHIELD_H / 2; // its point stays clear of Tower A's parapet

/** A plane showing only the shield, the top of the crest canvas. */
function shieldGeometry() {
  const g = new THREE.PlaneGeometry(SHIELD_W, SHIELD_H);
  const uv = g.attributes.uv;
  for (let i = 0; i < uv.count; i++) uv.setY(i, 1 - SHIELD_V + uv.getY(i) * SHIELD_V);
  return g;
}

function Decorations({ glow, xray }: { glow: number; xray: boolean }) {
  const lit = useRef(glow);
  const k = useRef(xray ? 1 : 0);
  const tex = useMemo(() => signTexture(), []);
  const crest = useMemo(() => crestTexture(), []);
  const shieldGeo = useMemo(() => shieldGeometry(), []);
  const mats = useMemo(
    () => ({
      led: new THREE.MeshBasicMaterial({ color: new THREE.Color("#ffb055"), toneMapped: false }),
      sign: new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false, toneMapped: false }),
      crest: new THREE.MeshBasicMaterial({ map: crest, transparent: true, depthWrite: false, toneMapped: false }),
      // the green glass the crest is mounted on, as on the real facade
      backing: new THREE.MeshStandardMaterial({ color: "#1d3a39", roughness: 0.06, metalness: 0.85, envMapIntensity: 1.5, transparent: true }),
    }),
    [tex, crest],
  );
  useEffect(
    () => () => {
      tex.dispose();
      crest.dispose();
      shieldGeo.dispose();
      mats.led.dispose();
      mats.sign.dispose();
      mats.crest.dispose();
      mats.backing.dispose();
    },
    [tex, crest, shieldGeo, mats],
  );
  useFrame((_, dt) => {
    const d = Math.min(dt, 0.05);
    lit.current = THREE.MathUtils.damp(lit.current, glow, 2.4, d);
    k.current = THREE.MathUtils.damp(k.current, xray ? 1 : 0, 3.2, d);
    const on = lit.current * (1 - k.current);
    // a faint warm line by day, a glowing one at dusk
    mats.led.color.setRGB(1, 0.69, 0.33).multiplyScalar(0.55 + 4.5 * on);
    mats.led.opacity = 1 - k.current;
    mats.led.transparent = k.current > 0.01;
    mats.sign.color.setScalar(0.92 + 1.6 * on);
    mats.sign.opacity = 1 - k.current;
    // the crest is lit like the real one at night: softly by day, glowing at dusk
    mats.crest.color.setScalar(0.9 + 1.25 * on);
    mats.crest.opacity = 1 - k.current;
    mats.backing.opacity = 1 - k.current;
    mats.backing.depthWrite = k.current < 0.01;
  });
  return (
    <group>
      {CORE_LIGHTS.map((p, i) => (
        <mesh key={i} position={p} material={mats.led} raycast={() => {}}>
          <boxGeometry args={[0.09, 50, 0.09]} />
        </mesh>
      ))}
      {/* the university's crest at the top of the blade, facing the street front of Tower B: shield and name */}
      <group position={[BLADE.x0, CREST_Y, BLADE.zMid]} rotation={[0, -Math.PI / 2, 0]}>
        <mesh position={[0, 0, 0.02]} material={mats.backing} raycast={() => {}}>
          <planeGeometry args={[CREST_W + 0.2, CREST_H + 0.3]} />
        </mesh>
        <mesh position={[0, 0, 0.04]} material={mats.crest} raycast={() => {}}>
          <planeGeometry args={[CREST_W, CREST_H]} />
        </mesh>
      </group>
      {/* towards Tower A only the part above its roof is open, so the shield alone */}
      <group position={[BLADE.x1, SHIELD_Y, BLADE.zMid]} rotation={[0, Math.PI / 2, 0]}>
        <mesh position={[0, 0, 0.02]} material={mats.backing} raycast={() => {}}>
          <planeGeometry args={[SHIELD_W + 0.2, SHIELD_H + 0.2]} />
        </mesh>
        <mesh position={[0, 0, 0.04]} geometry={shieldGeo} material={mats.crest} raycast={() => {}} />
      </group>
      <mesh position={[17.9, 5.05, 15.06]} material={mats.sign} raycast={() => {}}>
        <planeGeometry args={[11.5, 1.8]} />
      </mesh>
      {/* over the side entrance on Tower B's free end */}
      <mesh position={[-21.31, 4.8, 0]} rotation={[0, -Math.PI / 2, 0]} material={mats.sign} raycast={() => {}}>
        <planeGeometry args={[7.0, 1.1]} />
      </mesh>
    </group>
  );
}

interface Entry {
  mesh: THREE.Mesh;
  mat: THREE.MeshStandardMaterial | THREE.MeshBasicMaterial;
  role: Role;
  level: string | null;
  edges?: THREE.LineSegments;
}

export function Tower({ xray, level = null, shadows = true, glow = 0, heal }: TowerProps) {
  const gltf = useGLTF(TOWER_URL);
  const k = useRef(xray ? 1 : 0);
  const [glowU] = useState(() => ({ value: glow }));
  const [healU] = useState<Heal>(() => ({ p: { value: -1 }, y: { value: 10 } }));
  const healRun = useRef<{ n: number; t0: number | null }>({ n: heal?.n ?? 0, t0: null });

  const { root, entries } = useMemo(() => {
    const root = gltf.scene.clone(true);
    const entries: Entry[] = [];
    // floor levels, read from the tops of Tower B's floor plates
    const levels: number[] = [];
    root.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh || !mesh.name.startsWith("TowerB_Slab_")) return;
      mesh.geometry.computeBoundingBox();
      levels.push(mesh.geometry.boundingBox!.max.y);
    });
    levels.sort((a, b) => a - b);
    root.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh) return;
      const role = roleOf(mesh.name);
      const structural = role === "slab" || role === "columns";
      const spec = SOLID[role];
      const mat = structural
        ? new THREE.MeshBasicMaterial({ color: spec.color, transparent: true, opacity: 0, depthWrite: false })
        : spec.coat
          ? new THREE.MeshPhysicalMaterial({
              color: spec.color,
              roughness: spec.roughness,
              metalness: spec.metalness,
              envMapIntensity: spec.env,
              clearcoat: spec.coat,
              clearcoatRoughness: 0.12,
            })
          : new THREE.MeshStandardMaterial({ color: spec.color, roughness: spec.roughness, metalness: spec.metalness, envMapIntensity: spec.env });
      if (role === "stone") cladding(mat as THREE.MeshStandardMaterial, healU);
      if (role === "glass" && levels.length) glazing(mat as THREE.MeshStandardMaterial, levels, glowU, healU);
      // Transparent from the start, at full opacity and writing depth, so it draws exactly like a solid
      // surface. Switching to X-ray then only changes opacity and depth writes, never the shader, so
      // the first X-ray does not stop the scene to compile a second set of shaders.
      if (!structural) mat.transparent = true;
      mesh.material = mat;
      mesh.castShadow = shadows && !structural && role !== "hedge";
      mesh.receiveShadow = shadows && !structural;
      const entry: Entry = {
        mesh,
        mat,
        role,
        level: role === "slab" ? mesh.name.slice(-3) : null,
      };
      // Floor plates and the roofs carry the line drawing that reads as "structure" in X-ray, in both
      // towers, since the network runs through both.
      if (role === "slab" || role === "columns" || mesh.name === "TowerB_Roof" || mesh.name === "TowerA_Roof") {
        const lines = new THREE.LineSegments(
          new THREE.EdgesGeometry(mesh.geometry, 35),
          new THREE.LineBasicMaterial({ color: LINE, transparent: true, opacity: 0, depthWrite: false }),
        );
        lines.name = `${mesh.name}_edges`;
        lines.raycast = () => {};
        mesh.add(lines);
        entry.edges = lines;
      }
      mesh.raycast = () => {};
      entries.push(entry);
    });
    return { root, entries };
  }, [gltf, shadows, glowU, healU]);

  useEffect(
    () => () => {
      for (const e of entries) {
        e.mat.dispose();
        if (e.edges) {
          e.edges.geometry.dispose();
          (e.edges.material as THREE.Material).dispose();
        }
      }
    },
    [entries],
  );

  useFrame(({ clock }, dt) => {
    // the healing sweep: about four seconds, once per request
    const run = healRun.current;
    if (heal && heal.n !== run.n) {
      run.n = heal.n;
      run.t0 = clock.elapsedTime;
      healU.y.value = heal.y;
    }
    if (run.t0 !== null) {
      const p = (clock.elapsedTime - run.t0) / 4.2;
      healU.p.value = p >= 1 ? -1 : p;
      if (p >= 1) run.t0 = null;
    }
    glowU.value = THREE.MathUtils.damp(glowU.value, glow, 2.4, Math.min(dt, 0.05));
    const target = xray ? 1 : 0;
    const prev = k.current;
    k.current = THREE.MathUtils.damp(prev, target, 3.2, Math.min(dt, 0.05));
    if (Math.abs(k.current - target) < 0.0005) k.current = target;
    const kk = k.current;
    const ghosted = kk > 0.002;

    for (const e of entries) {
      const structural = e.role === "slab" || e.role === "columns";
      if (structural) {
        const focus = level && e.level ? (e.level === level ? 2.4 : 0.35) : 1;
        e.mat.opacity = GHOST[e.role] * kk * focus;
        e.mesh.visible = kk > 0.004;
        if (e.edges) {
          const lm = e.edges.material as THREE.LineBasicMaterial;
          lm.opacity = (e.role === "columns" ? 0.07 : 0.22) * kk * Math.min(focus, 2.2);
        }
        continue;
      }
      const m = e.mat as THREE.MeshStandardMaterial;
      // the glazed core is see-through, so the lit lift cars show through it at dusk
      m.opacity = THREE.MathUtils.lerp(e.role === "core" ? 0.7 : 1, GHOST[e.role], kk);
      m.depthWrite = !ghosted;
      if (e.edges) (e.edges.material as THREE.LineBasicMaterial).opacity = 0.22 * kk;
      e.mesh.castShadow = shadows && !ghosted && e.role !== "hedge";
    }
  });

  return (
    <>
      <primitive object={root} />
      <Decorations glow={glow} xray={xray} />
    </>
  );
}

useGLTF.preload(TOWER_URL);
