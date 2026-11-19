"use client";

// A hologram of whatever is selected in the twin, as a small 3D model turning on a projector: the
// pipe as a real tube with its bends and flanges, water moving inside it in the simulated direction
// and at a speed that follows the simulated velocity, valve bodies with their handwheels, sensors,
// and the pipes it connects to, fainter. Its own small WebGL view, with two short shaders.
//
// It can be turned and zoomed by hand, labels what is on the pipe, and draws damage where there is
// some: cracks in the wall, water escaping and a pulsing ring, amber while the leak is only suspected
// and red once it is located. Before the reveal the damage sits where the agents put it (the model's
// leaks sit at mid-pipe); only the revealed ground truth places it at the actual point.
//
// Two looks: "real" (copper, brass and steel under studio light, a corroded split, droplets and a
// puddle on the floor) and "holo" (the projected wireframe), or both side by side in the larger view.
// When there is damage the camera flies in to it and turns around it.
import { ContactShadows, Environment, Lightformer, OrbitControls } from "@react-three/drei";
import { Canvas, useFrame } from "@react-three/fiber";
import { Crosshair, Expand, Pause, Play, RotateCcw, TriangleAlert, ZoomOut } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ComponentRef, type ReactNode, type RefObject } from "react";
import * as THREE from "three";
import { cn } from "@/lib/format";
import type { NetIndex } from "@/lib/network";
import type { TwinState, Vec3 } from "@/lib/types";

export type MarkKind = "valve" | "prv" | "sensor";

export interface HoloScene {
  /** bright tubes: the selected pipe, or the pipes at the selected point */
  main: Vec3[][];
  /** drawn tube radius for the main pipe(s), metres (bores are exaggerated so they read at this scale) */
  radius: number;
  /** fainter tubes for context */
  context: Vec3[][];
  marks: { pos: Vec3; kind: MarkKind; dir: Vec3; id: string }[];
  /** the node ids at the two ends of the first main tube, for the end callouts */
  ends: [string, string] | null;
  /** the selected point (valve, sensor, fixture, pump), if any */
  focus: Vec3 | null;
  /** the pipe whose simulated flow moves the water in the first main tube */
  flowPipe: string | null;
}

const exaggerate = (mm: number) => Math.max(0.07, (mm / 1000) * 2.6);

/** Direction of the path segment nearest to a point. */
function dirAt(path: Vec3[], p: Vec3): Vec3 {
  let best = 0;
  let bestD = Infinity;
  for (let i = 0; i < path.length - 1; i++) {
    const a = new THREE.Vector3(...path[i]);
    const b = new THREE.Vector3(...path[i + 1]);
    const d = new THREE.Line3(a, b).closestPointToPoint(new THREE.Vector3(...p), true, new THREE.Vector3()).distanceTo(new THREE.Vector3(...p));
    if (d < bestD) {
      bestD = d;
      best = i;
    }
  }
  const v = new THREE.Vector3(...path[best + 1]).sub(new THREE.Vector3(...path[best])).normalize();
  return [v.x, v.y, v.z];
}

const pathsOf = (idx: NetIndex, ids: string[], skip?: string) =>
  ids.flatMap((n) => (idx.adj.get(n) ?? []).filter((p) => p.id !== skip).map((p) => p.path));

/** Flow along a pipe's drawing direction, m/s: positive from its first point to its last. */
export function holoVelocity(idx: NetIndex, twin: TwinState | null, pipeId: string | null): number {
  const i = pipeId ? idx.pipeIdx.get(pipeId) : undefined;
  if (!twin || i === undefined) return 0;
  return Math.sign(twin.pipe_q[i] ?? 0) * (twin.pipe_v[i] ?? 0);
}

/** What to draw for a selection. It depends only on the network, so it is built once per selection. */
export function holoScene(idx: NetIndex, type: string, id: string): HoloScene | null {
  const marksOn = (pipeId: string, path: Vec3[]) => [
    ...(idx.valvesOnPipe.get(pipeId) ?? []).map((v) => ({ pos: v.pos, kind: (v.type === "prv" ? "prv" : "valve") as MarkKind, dir: dirAt(path, v.pos), id: v.id })),
    ...(idx.sensorsOn.get(pipeId) ?? []).map((s) => ({ pos: s.pos, kind: "sensor" as MarkKind, dir: dirAt(path, s.pos), id: s.id })),
  ];
  if (type === "pipe") {
    const p = idx.pipe.get(id);
    if (!p) return null;
    return { main: [p.path], radius: exaggerate(p.diameter_mm), context: pathsOf(idx, [p.from, p.to], p.id), marks: marksOn(p.id, p.path), ends: [p.from, p.to], focus: null, flowPipe: id };
  }
  if (type === "valve" || type === "sensor") {
    const el = type === "valve" ? idx.valve.get(id) : idx.sensor.get(id);
    if (!el) return null;
    const hostId = "pipe" in el ? el.pipe : el.target.type === "pipe" ? el.target.id : null;
    const host = hostId ? idx.pipe.get(hostId) : null;
    if (host)
      return {
        main: [host.path],
        radius: exaggerate(host.diameter_mm),
        context: pathsOf(idx, [host.from, host.to], host.id),
        marks: marksOn(host.id, host.path),
        ends: [host.from, host.to],
        focus: el.pos,
        flowPipe: host.id,
      };
    const nodeId = "target" in el ? el.target.id : null;
    const own = nodeId ? idx.adj.get(nodeId) ?? [] : [];
    return { main: own.map((p) => p.path), radius: exaggerate(own[0]?.diameter_mm ?? 32), context: [], marks: [], ends: null, focus: el.pos, flowPipe: own[0]?.id ?? null };
  }
  if (type === "node") {
    const n = idx.node.get(id);
    if (!n) return null;
    const own = idx.adj.get(id) ?? [];
    const far = own.flatMap((p) => [p.from, p.to]).filter((x) => x !== id);
    return {
      main: own.map((p) => p.path),
      radius: exaggerate(own[0]?.diameter_mm ?? 32),
      context: pathsOf(idx, far).filter((pp) => !own.some((p) => p.path === pp)),
      marks: own.flatMap((p) => marksOn(p.id, p.path)),
      ends: null,
      focus: n.pos,
      flowPipe: own[0]?.id ?? null,
    };
  }
  const pump = idx.net.pumps[0];
  const own = [pump.from, pump.to].flatMap((n) => idx.adj.get(n) ?? []);
  return { main: own.map((p) => p.path), radius: exaggerate(80), context: [], marks: [], ends: null, focus: pump.pos, flowPipe: own[0]?.id ?? null };
}

// ───────────────────────────────────────────────────────────── shaders ──

const HOLO_VERT = /* glsl */ `
varying vec3 vN;
varying vec3 vV;
varying float vY;
void main() {
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vY = wp.y;
  vec4 mv = viewMatrix * wp;
  vV = -mv.xyz;
  vN = normalize(normalMatrix * normal);
  gl_Position = projectionMatrix * mv;
}`;

/** fresnel rim, fine scan lines drifting up, a faint flicker */
const HOLO_FRAG = /* glsl */ `
uniform vec3 uColor;
uniform float uOpacity;
uniform float uTime;
varying vec3 vN;
varying vec3 vV;
varying float vY;
void main() {
  float f = pow(1.0 - abs(dot(normalize(vN), normalize(vV))), 2.2);
  float scan = 0.82 + 0.18 * sin(vY * 70.0 - uTime * 5.0);
  float flick = 0.94 + 0.06 * sin(uTime * 23.0);
  vec3 col = uColor * (0.32 + 1.35 * f) * scan * flick;
  gl_FragColor = vec4(col, (0.22 + 0.78 * f) * uOpacity);
}`;

const FLOW_VERT = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;

/** water inside the pipe: bright slugs travelling along the tube */
const FLOW_FRAG = /* glsl */ `
uniform float uTime;
uniform float uSpeed;
uniform float uRepeat;
varying vec2 vUv;
void main() {
  float d = fract(vUv.x * uRepeat - uTime * uSpeed);
  float slug = smoothstep(0.0, 0.08, d) * (1.0 - smoothstep(0.32, 0.55, d));
  float on = step(0.001, abs(uSpeed));
  vec3 col = mix(vec3(0.05, 0.45, 0.75), vec3(0.85, 1.0, 1.0), slug * on);
  gl_FragColor = vec4(col, 0.55 + 0.45 * slug * on);
}`;

function holoMaterial(color: string, opacity: number) {
  return new THREE.ShaderMaterial({
    vertexShader: HOLO_VERT,
    fragmentShader: HOLO_FRAG,
    uniforms: { uColor: { value: new THREE.Color(color) }, uOpacity: { value: opacity }, uTime: { value: 0 } },
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
  });
}

/** A polyline with its right-angle turns rounded into bends, as pipe runs are. */
function bentCurve(path: Vec3[], bend: number) {
  const pts = path.map((p) => new THREE.Vector3(...p));
  const curve = new THREE.CurvePath<THREE.Vector3>();
  let prev = pts[0];
  for (let i = 1; i < pts.length - 1; i++) {
    const a = pts[i].clone().sub(pts[i - 1]);
    const b = pts[i + 1].clone().sub(pts[i]);
    const f = Math.min(bend, a.length() / 2, b.length() / 2);
    const A = pts[i].clone().sub(a.normalize().multiplyScalar(f));
    const B = pts[i].clone().add(b.normalize().multiplyScalar(f));
    if (A.distanceTo(prev) > 1e-4) curve.add(new THREE.LineCurve3(prev, A));
    curve.add(new THREE.QuadraticBezierCurve3(A, pts[i].clone(), B));
    prev = B;
  }
  curve.add(new THREE.LineCurve3(prev, pts[pts.length - 1]));
  return curve;
}

const Y = new THREE.Vector3(0, 1, 0);
const X = new THREE.Vector3(1, 0, 0);
const Z = new THREE.Vector3(0, 0, 1);
const along = (axis: THREE.Vector3, dir: Vec3) => new THREE.Quaternion().setFromUnitVectors(axis, new THREE.Vector3(...dir).normalize());

export type HoloLook = "real" | "holo";

/** Height of the floor / projector disc in the view, below the model's centre. */
const FLOOR = -1.25;

// ───────────────────────────────────────────────────────────── layout ──

interface Layout {
  centre: THREE.Vector3;
  /** view units per metre */
  k: number;
  curves: THREE.CurvePath<THREE.Vector3>[];
}

/** Where the model sits in the view: centred, scaled to fit. Shared by the model and the camera. */
function layoutOf(scene: HoloScene): Layout {
  const own = [...scene.main.flat(), ...scene.marks.map((m) => m.pos), ...(scene.focus ? [scene.focus] : [])];
  const pts = own.length ? own : scene.context.flat();
  const box = new THREE.Box3().setFromPoints(pts.map((p) => new THREE.Vector3(...p)));
  const centre = box.getCenter(new THREE.Vector3());
  const r = Math.max(1.6, box.getSize(new THREE.Vector3()).length() / 2);
  return { centre, k: 1.85 / r, curves: scene.main.map((p) => bentCurve(p, Math.max(0.3, scene.radius * 3.2))) };
}

const toView = (l: Layout, p: THREE.Vector3) => p.clone().sub(l.centre).multiplyScalar(l.k);

// ───────────────────────────────────────────────────────────── damage ──

export type DamageLevel = "suspect" | "located" | "confirmed";

export interface HoloDamage {
  level: DamageLevel;
  /** where along the first main tube, 0 at its first point and 1 at its last */
  fraction: number;
  /** headline of the alert box, e.g. "Leak located" */
  title: string;
  /** key and value lines of the alert box */
  lines: [string, string][];
  /** the leak has been cut off from the supply */
  isolated: boolean;
}

const DAMAGE_COLOR: Record<DamageLevel, string> = { suspect: "#fbbf24", located: "#fb7185", confirmed: "#f43f5e" };
const clampU = (f: number) => Math.min(0.97, Math.max(0.03, f));

/** A small seeded generator, so the same pipe always cracks the same way. */
function seeded(seed: number) {
  let s = seed >>> 0 || 1;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A frame at a point on the pipe: the axis and two directions across it. */
function frameAt(curve: THREE.Curve<THREE.Vector3>, u: number) {
  const c = curve.getPointAt(u);
  const t = curve.getTangentAt(u).normalize();
  const n = new THREE.Vector3().crossVectors(t, Math.abs(t.y) < 0.9 ? Y : X).normalize();
  const b = new THREE.Vector3().crossVectors(t, n).normalize();
  return { c, t, n, b };
}

const SPRAY = 90;

function Damage({
  curve,
  damage,
  r,
  look,
  floorY,
  holo,
}: {
  curve: THREE.Curve<THREE.Vector3>;
  damage: HoloDamage;
  r: number;
  look: HoloLook;
  /** the floor's height in the model's own units, for the puddle */
  floorY: number;
  holo: { zone: THREE.ShaderMaterial; ring: THREE.ShaderMaterial };
}) {
  const ring = useRef<THREE.Mesh>(null);
  const drops = useRef<THREE.InstancedMesh>(null);
  const crack = useRef<THREE.LineSegments>(null);
  const ripple = useRef<THREE.Mesh>(null);
  const colour = DAMAGE_COLOR[damage.level];
  const located = damage.level !== "suspect";
  const leaking = located && !damage.isolated;
  const real = look === "real";

  const built = useMemo(() => {
    const u = clampU(damage.fraction);
    const { c, t, n, b } = frameAt(curve, u);
    const len = curve.getLength();
    // the damaged stretch of wall: a sleeve over the pipe (a glow in the hologram, corrosion in the real look)
    const half = Math.min(0.16, (r * 7) / Math.max(len, 0.01));
    const pts = Array.from({ length: 9 }, (_, i) => curve.getPointAt(Math.min(1, Math.max(0, u - half + (2 * half * i) / 8))));
    const sleeve = new THREE.CatmullRomCurve3(pts);
    const zone = new THREE.TubeGeometry(sleeve, 24, r * 1.35, 18, false);
    const rust = new THREE.TubeGeometry(sleeve, 24, r * 1.03, 24, false);
    // cracks: short jagged runs across the wall, starting near the damage point
    const rnd = seeded(Math.round(u * 1e4) + Math.round(len * 100));
    const surface = (ang: number, ax: number, rad: number) =>
      c.clone().add(t.clone().multiplyScalar(ax)).add(n.clone().multiplyScalar(Math.cos(ang) * rad)).add(b.clone().multiplyScalar(Math.sin(ang) * rad));
    const seg: number[] = [];
    for (let k = 0; k < 7; k++) {
      let ang = rnd() * Math.PI * 2;
      let ax = (rnd() - 0.5) * r * 1.5;
      let prev = surface(ang, ax, r * 1.06);
      for (let s = 0; s < 6; s++) {
        ang += (rnd() - 0.5) * 0.7;
        ax += (rnd() - 0.5) * r * 1.4;
        const next = surface(ang, ax, r * 1.06);
        seg.push(prev.x, prev.y, prev.z, next.x, next.y, next.z);
        prev = next;
      }
    }
    const cracks = new THREE.BufferGeometry();
    cracks.setAttribute("position", new THREE.Float32BufferAttribute(seg, 3));
    // the split itself: a thin dark slot along the pipe, on its upper side
    const split = { pos: surface(Math.PI / 2, 0, r * 1.0), q: new THREE.Quaternion().setFromUnitVectors(X, t) };
    // water escaping: each droplet leaves the split on its own heading and falls back
    const heading = Array.from({ length: SPRAY }, () => {
      const a = Math.PI / 2 + (rnd() - 0.5) * 1.6;
      const out = n.clone().multiplyScalar(Math.cos(a)).add(b.clone().multiplyScalar(Math.sin(a)));
      out.add(t.clone().multiplyScalar((rnd() - 0.5) * 0.5));
      out.y = Math.abs(out.y) * 0.7 + 0.3; // mostly up and out, the way a pressurised pipe sprays
      return { dir: out.normalize(), speed: 0.55 + rnd() * 0.9, phase: rnd(), size: 0.6 + rnd() * 0.8 };
    });
    const q = new THREE.Quaternion().setFromUnitVectors(Z, t);
    return { c, zone, rust, cracks, split, heading, q, reach: Math.max(r * 9, len * 0.12) };
  }, [curve, damage.fraction, r]);

  const crackMat = useMemo(
    () =>
      real
        ? new THREE.LineBasicMaterial({ color: "#1c0f08" })
        : new THREE.LineBasicMaterial({ color: colour, transparent: true, opacity: 0.95, blending: THREE.AdditiveBlending, depthWrite: false }),
    [real, colour],
  );
  const dropMat = useMemo(
    () =>
      real
        ? new THREE.MeshStandardMaterial({ color: "#e0f2fe", emissive: "#0c4a6e", roughness: 0.05, metalness: 0.1, transparent: true, opacity: 0.85 })
        : new THREE.MeshBasicMaterial({ color: "#bae6fd", transparent: true, opacity: 0.9, blending: THREE.AdditiveBlending, depthWrite: false }),
    [real],
  );
  const realMats = useMemo(
    () => ({
      rust: new THREE.MeshStandardMaterial({ color: "#4a3324", roughness: 0.92, metalness: 0.15 }),
      slot: new THREE.MeshStandardMaterial({ color: "#0a0705", roughness: 1 }),
      puddle: new THREE.MeshStandardMaterial({ color: "#0c2f4a", roughness: 0.04, metalness: 0.3, transparent: true, opacity: 0.8 }),
      ripple: new THREE.MeshBasicMaterial({ color: "#7dd3fc", transparent: true, opacity: 0.5 }),
    }),
    [],
  );
  useEffect(() => () => [built.zone, built.rust, built.cracks].forEach((g) => g.dispose()), [built]);
  useEffect(() => () => crackMat.dispose(), [crackMat]);
  useEffect(() => () => dropMat.dispose(), [dropMat]);
  useEffect(() => () => Object.values(realMats).forEach((m) => m.dispose()), [realMats]);

  const dummy = useMemo(() => new THREE.Object3D(), []);
  useFrame(({ clock }) => {
    const time = clock.elapsedTime;
    if (ring.current) {
      const p = (time % 1.4) / 1.4;
      ring.current.scale.setScalar(1 + p * 1.8);
      (ring.current.material as THREE.ShaderMaterial).uniforms.uOpacity.value = 1 - p;
    }
    if (ripple.current) {
      const p = (time % 1.8) / 1.8;
      ripple.current.scale.setScalar(0.3 + p);
      (ripple.current.material as THREE.MeshBasicMaterial).opacity = 0.5 * (1 - p);
    }
    if (crack.current && !real) (crack.current.material as THREE.LineBasicMaterial).opacity = 0.65 + 0.35 * Math.sin(time * 6);
    const inst = drops.current;
    if (!inst || !leaking) return;
    const { c, heading, reach } = built;
    heading.forEach((h, i) => {
      const s = (time * 0.9 + h.phase) % 1;
      const d = h.speed * s * reach;
      const y = c.y + h.dir.y * d - 1.6 * reach * s * s;
      dummy.position.set(c.x + h.dir.x * d, Math.max(y, floorY + r * 0.2), c.z + h.dir.z * d);
      dummy.scale.setScalar(r * 0.16 * h.size * (y < floorY ? 0.3 : 1));
      dummy.updateMatrix();
      inst.setMatrixAt(i, dummy.matrix);
    });
    inst.instanceMatrix.needsUpdate = true;
  });

  return (
    <group>
      {/* a suspicion is only a glow on the stretch in question; a crack is drawn once the leak is located */}
      {real && located ? (
        <>
          <mesh geometry={built.rust} material={realMats.rust} />
          <mesh position={built.split.pos} quaternion={built.split.q} material={realMats.slot}>
            <boxGeometry args={[r * 2.2, r * 0.14, r * 0.5]} />
          </mesh>
        </>
      ) : (
        <mesh geometry={built.zone} material={holo.zone} />
      )}
      {located && <lineSegments ref={crack} geometry={built.cracks} material={crackMat} />}
      {/* the locator ring stays in both looks, so the damage can be found at a glance */}
      <mesh ref={ring} position={built.c} quaternion={built.q} material={holo.ring}>
        <torusGeometry args={[r * 1.7, r * 0.12, 8, 40]} />
      </mesh>
      {leaking && (
        <instancedMesh ref={drops} args={[undefined, undefined, SPRAY]} material={dropMat} frustumCulled={false}>
          <sphereGeometry args={[1, 8, 6]} />
        </instancedMesh>
      )}
      {leaking && real && (
        <group position={[built.c.x, floorY + r * 0.05, built.c.z]} rotation={[-Math.PI / 2, 0, 0]}>
          <mesh material={realMats.puddle}>
            <circleGeometry args={[built.reach * 0.9, 40]} />
          </mesh>
          <mesh ref={ripple} position={[0, 0, 0.002]} material={realMats.ripple}>
            <ringGeometry args={[built.reach * 0.75, built.reach * 0.8, 48]} />
          </mesh>
        </group>
      )}
      {/* a tag above the damage, on a thin stalk */}
      <mesh position={[built.c.x, built.c.y + r * 4, built.c.z]} material={holo.zone}>
        <cylinderGeometry args={[r * 0.06, r * 0.06, r * 8, 6]} />
      </mesh>
    </group>
  );
}

// ───────────────────────────────────────────────────────────── labels ──

/** A label pinned to a point of the view; drawn as plain page text over the canvas. */
interface ScreenLabel {
  key: string;
  text: string;
  tone: string;
  /** in view coordinates */
  pos: THREE.Vector3;
  /** the damage tag, drawn larger and boxed */
  tag?: boolean;
}

/**
 * Moves each label to where its point lands on screen, every frame. Plain elements in the page's own
 * tree rather than one React root per label, so a view can be closed at any moment cleanly.
 */
function ScreenLabels({ labels, nodesRef }: { labels: ScreenLabel[]; nodesRef: RefObject<Map<string, HTMLElement>> }) {
  useFrame(({ camera, size }) => {
    for (const l of labels) {
      const el = nodesRef.current.get(l.key);
      if (!el) continue;
      const v = l.pos.clone().project(camera);
      el.style.transform =
        v.z > 1 ? "translate(-9999px, 0)" : `translate(-50%, -50%) translate(${((v.x + 1) / 2) * size.width}px, ${((1 - v.y) / 2) * size.height}px)`;
    }
  });
  return null;
}

// ───────────────────────────────────────────────────────────── model ──

/** Studio light for the real look: a key, a fill and soft panels for the metal to reflect. Rendered locally, no files. */
function Studio() {
  return (
    <>
      <ambientLight intensity={0.35} />
      <directionalLight position={[3, 5, 4]} intensity={2.4} castShadow={false} />
      <directionalLight position={[-4, 2, -3]} intensity={0.6} color="#93c5fd" />
      <Environment resolution={64} frames={1}>
        <Lightformer form="rect" intensity={2.2} position={[0, 4, -5]} scale={[10, 3, 1]} />
        <Lightformer form="rect" intensity={1.2} position={[-5, 1, 2]} rotation-y={Math.PI / 2} scale={[6, 2, 1]} />
        <Lightformer form="rect" intensity={0.8} color="#7dd3fc" position={[5, 1, 0]} rotation-y={-Math.PI / 2} scale={[6, 2, 1]} />
        <Lightformer form="circle" intensity={1.5} position={[0, 6, 0]} rotation-x={Math.PI / 2} scale={3} />
      </Environment>
    </>
  );
}

function Model({
  scene,
  layout,
  velocity,
  damage,
  look,
}: {
  scene: HoloScene;
  layout: Layout;
  velocity: number;
  damage: HoloDamage | null;
  look: HoloLook;
}) {
  const real = look === "real";
  const mats = useMemo(
    () => ({
      pipe: holoMaterial("#22d3ee", 1),
      ctx: holoMaterial("#38bdf8", 0.32),
      valve: holoMaterial("#a5f3fc", 1),
      prv: holoMaterial("#c4b5fd", 1),
      sensor: holoMaterial("#5eead4", 1),
      focus: holoMaterial("#ecfeff", 1),
      beam: holoMaterial("#38bdf8", 0.12),
      flow: new THREE.ShaderMaterial({
        vertexShader: FLOW_VERT,
        fragmentShader: FLOW_FRAG,
        uniforms: { uTime: { value: 0 }, uSpeed: { value: 0 }, uRepeat: { value: 8 } },
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      }),
    }),
    [],
  );
  // the real look: a copper cold-water line, steel neighbours, a brass valve with a red handwheel
  const metal = useMemo(
    () => ({
      pipe: new THREE.MeshStandardMaterial({ color: "#c27a4e", metalness: 0.9, roughness: 0.3 }),
      ctx: new THREE.MeshStandardMaterial({ color: "#8b97a5", metalness: 0.75, roughness: 0.42 }),
      flange: new THREE.MeshStandardMaterial({ color: "#59636e", metalness: 0.85, roughness: 0.35 }),
      valve: new THREE.MeshStandardMaterial({ color: "#b8913f", metalness: 0.9, roughness: 0.28 }),
      wheel: new THREE.MeshStandardMaterial({ color: "#c0262d", metalness: 0.2, roughness: 0.45 }),
      prv: new THREE.MeshStandardMaterial({ color: "#8a6a43", metalness: 0.85, roughness: 0.35 }),
      sensor: new THREE.MeshStandardMaterial({ color: "#e5e7eb", metalness: 0.1, roughness: 0.4 }),
      led: new THREE.MeshStandardMaterial({ color: "#0e7490", emissive: "#22d3ee", emissiveIntensity: 2 }),
      focus: new THREE.MeshStandardMaterial({ color: "#ffffff", emissive: "#bae6fd", emissiveIntensity: 1.2 }),
      floor: new THREE.MeshStandardMaterial({ color: "#1b2a3d", metalness: 0.1, roughness: 0.85 }),
    }),
    [],
  );
  const dmgColour = damage ? DAMAGE_COLOR[damage.level] : "#f43f5e";
  const dmgMats = useMemo(() => ({ zone: holoMaterial(dmgColour, 1), ring: holoMaterial(dmgColour, 1) }), [dmgColour]);
  const geo = useMemo(() => {
    const curves = layout.curves;
    return {
      main: curves.map((c) => new THREE.TubeGeometry(c, Math.max(48, Math.round(c.getLength() * 14)), scene.radius, 24, false)),
      water: curves.map((c) => new THREE.TubeGeometry(c, Math.max(48, Math.round(c.getLength() * 14)), scene.radius * 0.55, 10, false)),
      lengths: curves.map((c) => c.getLength()),
      ctx: scene.context.map((p) => new THREE.TubeGeometry(bentCurve(p, 0.3), 32, Math.max(0.035, scene.radius * 0.45), 12, false)),
      flanges: curves.flatMap((c) => [
        { pos: c.getPoint(0), dir: c.getTangent(0) },
        { pos: c.getPoint(1), dir: c.getTangent(1) },
      ]),
    };
  }, [scene, layout]);

  useEffect(() => () => Object.values(mats).forEach((m) => m.dispose()), [mats]);
  useEffect(() => () => Object.values(metal).forEach((m) => m.dispose()), [metal]);
  useEffect(() => () => Object.values(dmgMats).forEach((m) => m.dispose()), [dmgMats]);
  useEffect(() => () => [...geo.main, ...geo.water, ...geo.ctx].forEach((g) => g.dispose()), [geo]);

  useFrame(({ clock }) => {
    const t = clock.elapsedTime;
    const speed = Math.abs(velocity) > 0.004 ? Math.sign(velocity) * Math.min(2.6, 0.35 + Math.abs(velocity) * 6) : 0;
    for (const m of [...Object.values(mats), dmgMats.zone]) {
      m.uniforms.uTime.value = t;
      // the water inside the tube moves with the simulated velocity
      if (m.uniforms.uSpeed) {
        m.uniforms.uSpeed.value = speed;
        m.uniforms.uRepeat.value = Math.max(2, (geo.lengths[0] ?? 4) / 0.7);
      }
    }
  });

  const r = scene.radius;
  const { centre, k } = layout;
  const m = real
    ? { pipe: metal.pipe, ctx: metal.ctx, flange: metal.flange, valve: metal.valve, wheel: metal.wheel, prv: metal.prv, sensor: metal.sensor, tip: metal.led, focus: metal.focus }
    : { pipe: mats.pipe, ctx: mats.ctx, flange: mats.valve, valve: mats.valve, wheel: mats.valve, prv: mats.prv, sensor: mats.sensor, tip: mats.focus, focus: mats.focus };
  return (
    <>
      {real ? (
        <>
          <Studio />
          {/* a plant-room floor with a soft contact shadow under the pipe */}
          <mesh position={[0, FLOOR - 0.002, 0]} rotation={[-Math.PI / 2, 0, 0]} material={metal.floor}>
            <circleGeometry args={[6, 64]} />
          </mesh>
          <gridHelper args={[12, 24, "#2b3f57", "#22334a"]} position={[0, FLOOR, 0]} />
          <ContactShadows position={[0, FLOOR + 0.001, 0]} scale={7} blur={2.4} far={3} opacity={0.55} resolution={256} frames={1} />
        </>
      ) : (
        // the projector: a ring and polar grid on the floor, a faint beam rising to the model
        <group position={[0, FLOOR, 0]}>
          <mesh rotation={[-Math.PI / 2, 0, 0]} material={mats.ctx}>
            <ringGeometry args={[1.55, 1.68, 64]} />
          </mesh>
          <mesh rotation={[-Math.PI / 2, 0, 0]} material={mats.beam}>
            <circleGeometry args={[1.55, 64]} />
          </mesh>
          <polarGridHelper args={[1.5, 12, 4, 64, "#1d6f99", "#123f63"]} />
          <mesh position={[0, 1.05, 0]} rotation={[Math.PI, 0, 0]} material={mats.beam}>
            <coneGeometry args={[1.45, 2.1, 48, 1, true]} />
          </mesh>
        </group>
      )}
      <group scale={k} position={[-centre.x * k, -centre.y * k, -centre.z * k]}>
        {geo.ctx.map((g, i) => (
          <mesh key={`c${i}`} geometry={g} material={m.ctx} />
        ))}
        {geo.main.map((g, i) => (
          <mesh key={`m${i}`} geometry={g} material={m.pipe} />
        ))}
        {/* the water inside is only visible through the hologram's walls */}
        {!real &&
          geo.water.map((g, i) => (
            <mesh key={`w${i}`} geometry={g} material={i === 0 ? mats.flow : mats.ctx} />
          ))}
        {/* flanges where the pipe meets its neighbours */}
        {geo.flanges.map((e, i) => (
          <mesh key={`e${i}`} position={e.pos} quaternion={along(Z, [e.dir.x, e.dir.y, e.dir.z])} material={m.flange}>
            <torusGeometry args={[r * 1.45, r * 0.28, 12, 32]} />
          </mesh>
        ))}
        {scene.marks.map((mk, i) =>
          mk.kind === "sensor" ? (
            <group key={`s${i}`} position={mk.pos}>
              <mesh position={[0, r * 1.9, 0]} material={m.sensor}>
                <boxGeometry args={[r * 2.4, r * 1.6, r * 2.4]} />
              </mesh>
              <mesh position={[0, r * 4.2, 0]} material={m.sensor}>
                <cylinderGeometry args={[r * 0.22, r * 0.22, r * 3, 8]} />
              </mesh>
              <mesh position={[0, r * 5.9, 0]} material={m.tip}>
                <sphereGeometry args={[r * 0.55, 12, 8]} />
              </mesh>
            </group>
          ) : (
            <group key={`v${i}`} position={mk.pos}>
              {/* the valve body along the pipe, its stem and handwheel (a bell for a PRV) */}
              <mesh quaternion={along(Y, mk.dir)} material={mk.kind === "prv" ? m.prv : m.valve}>
                <cylinderGeometry args={[r * 1.9, r * 1.9, r * 4.2, 24]} />
              </mesh>
              <mesh position={[0, r * 3.2, 0]} material={mk.kind === "prv" ? m.prv : m.valve}>
                {mk.kind === "prv" ? <coneGeometry args={[r * 2.2, r * 3.4, 24]} /> : <cylinderGeometry args={[r * 0.3, r * 0.3, r * 3.4, 10]} />}
              </mesh>
              {mk.kind !== "prv" && (
                <mesh position={[0, r * 5, 0]} rotation={[Math.PI / 2, 0, 0]} material={m.wheel}>
                  <torusGeometry args={[r * 2.3, r * 0.32, 12, 32]} />
                </mesh>
              )}
            </group>
          ),
        )}
        {scene.focus && <Focus pos={scene.focus} r={r} mat={m.focus} beam={mats.beam} />}
        {damage && layout.curves[0] && (
          <Damage curve={layout.curves[0]} damage={damage} r={r} look={look} floorY={centre.y + FLOOR / k} holo={dmgMats} />
        )}
      </group>
    </>
  );
}

/** The selected point: a bright core and a ring that keeps expanding from it. */
function Focus({ pos, r, mat, beam }: { pos: Vec3; r: number; mat: THREE.Material; beam: THREE.ShaderMaterial }) {
  const ring = useRef<THREE.Mesh>(null);
  useFrame(({ clock }) => {
    const p = (clock.elapsedTime % 1.6) / 1.6;
    if (ring.current) ring.current.scale.setScalar(1 + p * 2.2);
  });
  return (
    <group position={pos}>
      <mesh material={mat}>
        <sphereGeometry args={[r * 1.5, 18, 12]} />
      </mesh>
      <mesh ref={ring} rotation={[Math.PI / 2, 0, 0]} material={beam}>
        <torusGeometry args={[r * 2.4, r * 0.25, 8, 32]} />
      </mesh>
    </group>
  );
}

// ───────────────────────────────────────────────────────────── camera ──

type Controls = ComponentRef<typeof OrbitControls>;

const HOME = { target: new THREE.Vector3(0, -0.1, 0), position: new THREE.Vector3(0, 1.1, 4.4) };

/**
 * Flies the camera to a goal and then lets go: to the damage, close in, or back to the whole pipe.
 * A drag by the viewer cancels the flight.
 */
function CameraRig({ controlsRef, goalRef }: { controlsRef: RefObject<Controls | null>; goalRef: RefObject<{ target: THREE.Vector3; position: THREE.Vector3 } | null> }) {
  useFrame((state, dt) => {
    const g = goalRef.current;
    const c = controlsRef.current;
    if (!g || !c) return;
    const a = 1 - Math.exp(-Math.min(dt, 0.05) * 3.5);
    c.target.lerp(g.target, a);
    state.camera.position.lerp(g.position, a);
    c.update();
    if (c.target.distanceTo(g.target) < 0.004 && state.camera.position.distanceTo(g.position) < 0.008) goalRef.current = null;
  });
  return null;
}

// ───────────────────────────────────────────────────────────── frame ──

/** The four corner brackets of the projection frame. */
function Brackets({ tone }: { tone: string }) {
  const base = "pointer-events-none absolute size-3.5 border-current";
  return (
    <span aria-hidden className="pointer-events-none absolute inset-2" style={{ color: tone }}>
      <span className={cn(base, "left-0 top-0 rounded-tl-[3px] border-l-2 border-t-2")} />
      <span className={cn(base, "right-0 top-0 rounded-tr-[3px] border-r-2 border-t-2")} />
      <span className={cn(base, "bottom-0 left-0 rounded-bl-[3px] border-b-2 border-l-2")} />
      <span className={cn(base, "bottom-0 right-0 rounded-br-[3px] border-b-2 border-r-2")} />
    </span>
  );
}

function HudButton({ label, onClick, pressed, children, text }: { label: string; onClick: () => void; pressed?: boolean; children: ReactNode; text?: string }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      aria-pressed={pressed}
      onClick={onClick}
      className={cn(
        "flex h-7 items-center justify-center gap-1.5 rounded-md border bg-[#081226]/70 text-[#bae6fd] backdrop-blur-sm transition-colors hover:border-[#38bdf8]/70 hover:text-white focus-visible:outline-2 focus-visible:outline-[#38bdf8]",
        // the words show where there is room for them; the icon and its name are always there
        text ? "w-7 text-[11px] font-medium xl:w-auto xl:px-2" : "w-7",
        pressed ? "border-[#38bdf8]/70" : "border-[#38bdf8]/30",
      )}
    >
      {children}
      {text && <span className="hidden whitespace-nowrap xl:inline">{text}</span>}
    </button>
  );
}

/** Which look the view shows. "both" puts the two side by side, in the larger view. */
export type HoloView = HoloLook | "both";

const VIEW_LABEL: Record<HoloView, string> = { real: "Realistic", holo: "Hologram", both: "Both" };

type Goal = { target: THREE.Vector3; position: THREE.Vector3 };

/** A line from a callout box to the point of the model it describes. */
interface Leader {
  key: string;
  /** the point, in view coordinates */
  pos: THREE.Vector3;
  /** the name of the callout box it starts from */
  anchor: string;
  /** which side of the view the box sits on; the line runs along its bottom edge, then to the point */
  side: "left" | "right";
  color: string;
}

/** Redraws the leader lines every frame, as the camera moves. */
function Leaders({
  leaders,
  stageRef,
  linesRef,
  anchorsRef,
}: {
  leaders: Leader[];
  stageRef: RefObject<HTMLElement | null>;
  linesRef: RefObject<Map<string, SVGElement>>;
  anchorsRef: RefObject<Map<string, HTMLElement>>;
}) {
  useFrame(({ camera, size }) => {
    const stage = stageRef.current;
    if (!stage) return;
    const sr = stage.getBoundingClientRect();
    for (const l of leaders) {
      const line = linesRef.current.get(l.key);
      const dot = linesRef.current.get(`${l.key}:dot`);
      const box = anchorsRef.current.get(l.anchor);
      if (!line || !dot || !box) continue;
      const v = l.pos.clone().project(camera);
      const tx = ((v.x + 1) / 2) * size.width;
      const ty = ((1 - v.y) / 2) * size.height;
      const br = box.getBoundingClientRect();
      const x0 = br.left - sr.left;
      const x1 = br.right - sr.left;
      const y = br.bottom - sr.top;
      line.setAttribute("points", l.side === "left" ? `${x0},${y} ${x1},${y} ${tx},${ty}` : `${x1},${y} ${x0},${y} ${tx},${ty}`);
      const show = v.z <= 1 ? "visible" : "hidden";
      line.setAttribute("visibility", show);
      dot.setAttribute("visibility", show);
      dot.setAttribute("cx", String(tx));
      dot.setAttribute("cy", String(ty));
    }
  });
  return null;
}

/** One 3D view of the selection: its canvas, camera, labels, leader lines and, for the hologram, the scan lines. */
function Stage({
  scene,
  layout,
  velocity,
  damage,
  look,
  labels,
  leaders,
  anchorsRef,
  closeIn,
  leakAt,
  home,
  spin,
  onTouch,
  large,
  caption,
}: {
  scene: HoloScene;
  layout: Layout;
  velocity: number;
  damage: HoloDamage | null;
  look: HoloLook;
  labels: ScreenLabel[];
  leaders?: Leader[];
  /** the callout boxes the leader lines start from, by name */
  anchorsRef: RefObject<Map<string, HTMLElement>>;
  closeIn: boolean;
  leakAt: THREE.Vector3 | null;
  /** bumped to send the camera back to the whole pipe */
  home: number;
  spin: boolean;
  /** the viewer took hold of the camera */
  onTouch: () => void;
  large: boolean;
  /** a small name for this view, shown when two are side by side */
  caption?: string;
}) {
  const controls = useRef<Controls>(null);
  const goal = useRef<Goal | null>(null);
  const labelNodes = useRef(new Map<string, HTMLElement>());
  const lineNodes = useRef(new Map<string, SVGElement>());
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (closeIn && leakAt) {
      // keep the current viewing direction, just come in close and aim at the damage
      const cam = controls.current?.object.position ?? HOME.position;
      const from = controls.current?.target ?? HOME.target;
      const dir = cam.clone().sub(from).normalize();
      if (dir.y < 0.25) dir.setY(0.25).normalize();
      goal.current = { target: leakAt.clone(), position: leakAt.clone().add(dir.multiplyScalar(1.8)) };
    } else goal.current = { target: HOME.target.clone(), position: HOME.position.clone() };
  }, [closeIn, leakAt, home]);

  return (
    <div ref={box} aria-hidden className="relative h-full w-full cursor-grab overflow-hidden active:cursor-grabbing">
      <div className="pointer-events-none absolute inset-0 z-30 overflow-hidden">
        {labels.map((l) => (
          <span
            key={l.key}
            ref={(el) => {
              if (el) labelNodes.current.set(l.key, el);
              else labelNodes.current.delete(l.key);
            }}
            className={cn(
              "absolute left-0 top-0 whitespace-nowrap font-mono",
              l.tag
                ? "rounded-[4px] border px-1.5 py-0.5 text-[9.5px] font-semibold uppercase tracking-[0.1em] backdrop-blur-sm"
                : "rounded-[3px] bg-[#081226]/70 px-1 py-px text-[9px] tracking-[0.06em]",
              large && (l.tag ? "text-[12px]" : "text-[11px]"),
            )}
            style={{
              color: l.tone,
              transform: "translate(-9999px, 0)",
              ...(l.tag ? { borderColor: `${l.tone}99`, background: "rgb(8 18 38 / 0.75)" } : {}),
            }}
          >
            {l.text}
          </span>
        ))}
      </div>
      {leaders && (
        <svg className="pointer-events-none absolute inset-0 z-[35] h-full w-full overflow-visible">
          {leaders.map((l) => (
            <g key={l.key}>
              <polyline
                ref={(el) => {
                  if (el) lineNodes.current.set(l.key, el);
                  else lineNodes.current.delete(l.key);
                }}
                fill="none"
                stroke={l.color}
                strokeWidth={1.25}
                strokeOpacity={0.85}
                visibility="hidden"
              />
              <circle
                ref={(el) => {
                  if (el) lineNodes.current.set(`${l.key}:dot`, el);
                  else lineNodes.current.delete(`${l.key}:dot`);
                }}
                r={3.5}
                fill={l.color}
                stroke="#081226"
                strokeWidth={1}
                visibility="hidden"
              />
            </g>
          ))}
        </svg>
      )}
      <Canvas dpr={[1, large ? 2 : 1.5]} gl={{ antialias: true, alpha: true, powerPreference: large ? "high-performance" : "low-power" }} camera={{ position: [0, 1.1, 4.4], fov: 36 }}>
        <Model scene={scene} layout={layout} velocity={velocity} damage={damage} look={look} />
        <ScreenLabels labels={labels} nodesRef={labelNodes} />
        {leaders && <Leaders leaders={leaders} stageRef={box} linesRef={lineNodes} anchorsRef={anchorsRef} />}
        <OrbitControls
          ref={controls}
          // no `target` prop: it would snap the aim back on every re-render; the rig sets it
          enablePan={false}
          // in the panel the wheel keeps scrolling the panel; in the larger view it zooms
          enableZoom={large}
          minDistance={0.7}
          maxDistance={8}
          minPolarAngle={0.25}
          maxPolarAngle={Math.PI / 2 + 0.15}
          enableDamping
          dampingFactor={0.08}
          autoRotate={spin}
          autoRotateSpeed={closeIn ? 0.8 : 1.6}
          onStart={() => {
            goal.current = null;
            onTouch();
          }}
        />
        <CameraRig controlsRef={controls} goalRef={goal} />
      </Canvas>
      {look === "holo" && (
        <>
          <div className="pointer-events-none absolute inset-0 bg-[repeating-linear-gradient(0deg,rgb(255_255_255/0.03)_0px,rgb(255_255_255/0.03)_1px,transparent_1px,transparent_3px)]" />
          <div className="aqx-holo-sweep pointer-events-none absolute inset-x-0 top-0 h-10 bg-gradient-to-b from-transparent via-[#38bdf8]/10 to-transparent" />
        </>
      )}
      {caption && (
        <span className="pointer-events-none absolute bottom-14 left-1/2 z-40 -translate-x-1/2 rounded-full border border-[#38bdf8]/40 bg-[#081226]/75 px-2.5 py-0.5 font-mono text-[11px] uppercase tracking-[0.14em] text-[#bae6fd]">
          {caption}
        </span>
      )}
    </div>
  );
}

/** The look switch, as tabs: filled when chosen. */
function ViewTabs({ views, view, onChange, large }: { views: HoloView[]; view: HoloView; onChange: (v: HoloView) => void; large: boolean }) {
  return (
    <div role="radiogroup" aria-label="View" className="flex gap-1">
      {views.map((v) => (
        <button
          key={v}
          type="button"
          role="radio"
          aria-checked={view === v}
          onClick={() => onChange(v)}
          className={cn(
            "rounded-[3px] border font-mono font-semibold uppercase tracking-[0.08em] transition-colors",
            large ? "h-7 px-2.5 text-[11.5px]" : "h-6 px-2 text-[10px]",
            view === v ? "border-[#38bdf8] bg-[#38bdf8] text-[#06263d]" : "border-[#38bdf8]/45 bg-[#081226]/75 text-[#e0f2fe] hover:border-[#38bdf8]",
          )}
        >
          {VIEW_LABEL[v]}
        </button>
      ))}
    </div>
  );
}

export function Hologram({
  scene,
  label,
  title,
  name,
  readouts = [],
  velocity,
  stats,
  damage = null,
  variant = "panel",
  onOpen,
}: {
  scene: HoloScene;
  /** the small caption, e.g. "Pipe view" */
  label: string;
  /** the element's id, e.g. "P-05-CA" */
  title?: string;
  /** the element's name, e.g. "L05 feed A" */
  name?: string;
  /** live values beside the title */
  readouts?: [string, string][];
  velocity: number;
  stats?: string;
  damage?: HoloDamage | null;
  /** "panel": the compact view in the Inspect panel; "dialog": the larger view in its window over the page */
  variant?: "panel" | "dialog";
  /** in the panel: open the larger view */
  onOpen?: () => void;
}) {
  const large = variant === "dialog";
  const [spin, setSpin] = useState(true);
  const [chosen, setView] = useState<HoloView>("real");
  const view: HoloView = !large && chosen === "both" ? "real" : chosen;
  const [home, setHome] = useState(0);
  const tone = damage ? DAMAGE_COLOR[damage.level] : "#38bdf8";
  const alert = damage && !damage.isolated;

  const layout = useMemo(() => layoutOf(scene), [scene]);
  // where the damage is in the view, for the camera
  const frac = damage ? damage.fraction : null;
  const leakAt = useMemo(() => (frac !== null && layout.curves[0] ? toView(layout, layout.curves[0].getPointAt(clampU(frac))) : null), [frac, layout]);
  // the camera closes in on new damage by itself (a newly opened view included); once the viewer
  // pulls back, it stays back for that damage
  const leakKey = leakAt ? `${scene.flowPipe}:${damage?.level}:${leakAt.x.toFixed(3)},${leakAt.y.toFixed(3)},${leakAt.z.toFixed(3)}` : null;
  const [pulledBack, setPulledBack] = useState<string | null>(null);
  const closeIn = leakKey !== null && pulledBack !== leakKey;

  // what the labels say and where they are pinned: the valves and sensors, the two pipe ends, the damage
  const tagText = damage ? (damage.isolated ? "Isolated" : damage.level === "suspect" ? "Suspected leak" : "Leak") : null;
  const labels = useMemo<ScreenLabel[]>(() => {
    const r = scene.radius;
    const below = (p: Vec3 | THREE.Vector3) => toView(layout, (p instanceof THREE.Vector3 ? p.clone() : new THREE.Vector3(...p)).add(new THREE.Vector3(0, -r * 3.4, 0)));
    const out: ScreenLabel[] = scene.marks.map((mk) => ({
      key: `m-${mk.id}`,
      text: mk.id,
      tone: mk.kind === "sensor" ? "#99f6e4" : mk.kind === "prv" ? "#ddd6fe" : "#cffafe",
      pos: below(mk.pos),
    }));
    const c = layout.curves[0];
    if (scene.ends && c) {
      out.push({ key: "end-0", text: scene.ends[0], tone: "#7dd3fc", pos: below(c.getPoint(0)) });
      out.push({ key: "end-1", text: scene.ends[1], tone: "#7dd3fc", pos: below(c.getPoint(1)) });
    }
    // in the larger view the damage has its own callout box and line, so no floating tag
    if (!large && leakAt && tagText) out.push({ key: "damage", text: tagText, tone, pos: leakAt.clone().add(new THREE.Vector3(0, r * 8.4 * layout.k, 0)), tag: true });
    return out;
  }, [scene, layout, leakAt, tagText, tone, large]);

  // the larger view's callouts: what the element is (to the pipe's middle) and the damage (to the damage)
  const anchors = useRef(new Map<string, HTMLElement>());
  const pipeMid = useMemo(() => (layout.curves[0] ? toView(layout, layout.curves[0].getPointAt(0.5)) : null), [layout]);
  const leaders = useMemo<Leader[] | undefined>(() => {
    if (!large || view === "both") return undefined;
    const out: Leader[] = [];
    if (pipeMid && !(leakAt && closeIn)) out.push({ key: "info", pos: pipeMid, anchor: "info", side: "left", color: "#38bdf8" });
    if (leakAt && damage) out.push({ key: "damage", pos: leakAt, anchor: "damage", side: "right", color: tone });
    return out;
  }, [large, view, pipeMid, leakAt, closeIn, damage, tone]);

  const stage = { scene, layout, velocity, damage, labels, anchorsRef: anchors, closeIn, leakAt, home, spin, large, onTouch: () => setSpin(false) };
  const views: HoloView[] = large ? ["real", "holo", "both"] : ["real", "holo"];

  const controls = (
    <>
      {leakKey && (
        <HudButton
          label={closeIn ? "Show the whole pipe" : "Zoom to the leak"}
          text={large ? undefined : closeIn ? "Whole pipe" : "Zoom to leak"}
          pressed={closeIn}
          onClick={() => setPulledBack(closeIn ? leakKey : null)}
        >
          {closeIn ? <ZoomOut className="size-3.5" aria-hidden /> : <Crosshair className="size-3.5" aria-hidden />}
        </HudButton>
      )}
      <HudButton label={spin ? "Stop turning" : "Turn automatically"} pressed={spin} onClick={() => setSpin((s) => !s)}>
        {spin ? <Pause className="size-3.5" aria-hidden /> : <Play className="size-3.5" aria-hidden />}
      </HudButton>
      <HudButton
        label="Reset the view"
        onClick={() => {
          setPulledBack(leakKey);
          setHome((n) => n + 1);
          setSpin(true);
        }}
      >
        <RotateCcw className="size-3.5" aria-hidden />
      </HudButton>
    </>
  );

  const stages =
    view === "both" ? (
      <div className="grid h-full grid-cols-2 gap-px bg-[#1e3a5f]">
        <Stage {...stage} look="real" caption="Realistic" />
        <Stage {...stage} look="holo" caption="Hologram" />
      </div>
    ) : (
      <Stage {...stage} look={view} leaders={leaders} />
    );

  const frame = cn(
    "relative overflow-hidden rounded-2xl border bg-[radial-gradient(120%_90%_at_50%_100%,#123663_0%,#0b1a33_55%,#081226_100%)] shadow-[inset_0_1px_0_rgb(255_255_255/0.08),0_18px_40px_-24px_rgb(8_18_38/0.9)]",
    !alert ? "border-[#1e3a5f]" : damage?.level === "suspect" ? "border-[#78501a]" : "border-[#7f1d3a]",
  );

  // ── the larger view, laid out like an instrument: callouts with lines, tabs, a status line
  if (large) {
    const status = [title, name, damage ? damage.title : "no damage found"].filter(Boolean).join(" · ").toUpperCase();
    return (
      <figure className={cn(frame, "h-full")}>
        {stages}
        <Brackets tone="#cbd5e1" />

        <figcaption
          ref={(el) => {
            if (el) anchors.current.set("info", el);
            else anchors.current.delete("info");
          }}
          className="pointer-events-none absolute left-9 top-9 z-40 max-w-[46%] border-l-2 border-[#38bdf8] bg-[#081226]/80 px-4 py-3 font-mono backdrop-blur-sm"
        >
          <span className="block text-[14px] font-semibold uppercase tracking-[0.06em] text-[#7dd3fc]">
            {label} · {title}
          </span>
          <span className="mt-1.5 block text-[13.5px] font-semibold leading-snug text-[#e0f2fe]">
            {[name, stats].filter(Boolean).join(", ")}
          </span>
          {readouts.length > 0 && (
            <span className="mt-1 block text-[12.5px] text-[#7dd3fc]">
              {readouts.map(([k, v], i) => (
                <span key={k}>
                  {i > 0 && " · "}
                  {k.toLowerCase()} <span className="text-[#e0f2fe]">{v}</span>
                </span>
              ))}
            </span>
          )}
        </figcaption>

        {damage && view !== "both" && (
          <div
            ref={(el) => {
              if (el) anchors.current.set("damage", el);
              else anchors.current.delete("damage");
            }}
            role={alert ? "alert" : "status"}
            className="pointer-events-none absolute bottom-20 right-9 z-40 max-w-[40%] border-r-2 bg-[#081226]/80 px-4 py-3 font-mono backdrop-blur-sm"
            style={{ borderColor: tone }}
          >
            <p className="flex items-center gap-1.5 text-[14px] font-semibold uppercase tracking-[0.06em]" style={{ color: tone }}>
              <TriangleAlert aria-hidden className="size-4 shrink-0" strokeWidth={2.4} />
              {damage.title}
            </p>
            <dl className="mt-1.5 space-y-0.5 text-[12.5px] leading-snug">
              {damage.lines.map(([k, v]) => (
                <div key={k} className="flex gap-2">
                  <dt className="shrink-0 text-[#bae6fd]">{k.toLowerCase()}</dt>
                  <dd className="min-w-0 font-semibold text-[#f8fafc]">{v}</dd>
                </div>
              ))}
            </dl>
          </div>
        )}

        <div className="absolute right-9 top-9 z-40 flex gap-1">{controls}</div>

        <div className="absolute bottom-3.5 left-3.5 z-40">
          <ViewTabs views={views} view={view} onChange={setView} large />
        </div>
        <p className="pointer-events-none absolute bottom-4 right-5 z-40 max-w-[55%] truncate font-mono text-[12px] font-semibold tracking-[0.06em]" style={{ color: damage ? tone : "#7dd3fc" }}>
          {status}
        </p>
      </figure>
    );
  }

  // ── the compact view in the Inspect panel
  return (
    <figure className={frame}>
      <div className="h-[320px] w-full">{stages}</div>
      <Brackets tone={tone} />

      <figcaption className="pointer-events-none absolute left-4 top-3.5 z-40 max-w-[55%]">
        <span className="flex items-center gap-1.5 font-mono text-[9.5px] uppercase tracking-[0.14em] text-[#bae6fd]">
          <span aria-hidden className="size-1.5 animate-pulse-soft rounded-full" style={{ background: tone }} />
          {label}
        </span>
        {title && <span className="mt-1 block font-mono text-[19px] font-semibold leading-none tracking-[0.02em] text-[#e0f2fe]">{title}</span>}
        {readouts.length > 0 && (
          <span className="mt-1.5 block space-y-0.5 font-mono text-[10.5px] leading-tight text-[#7dd3fc]">
            {readouts.map(([k, v]) => (
              <span key={k} className="block">
                <span className="uppercase tracking-[0.08em] text-[#7dd3fc]">{k}</span> <span className="text-[#e0f2fe]">{v}</span>
              </span>
            ))}
          </span>
        )}
      </figcaption>

      {damage && (
        <div
          role={alert ? "alert" : "status"}
          className="pointer-events-none absolute right-3 top-3 z-40 max-w-[46%] rounded-md border px-2.5 py-2 font-mono backdrop-blur-sm"
          style={{ borderColor: `${tone}aa`, background: "rgb(8 18 38 / 0.78)", boxShadow: `0 0 24px -8px ${tone}` }}
        >
          <p className="flex items-center gap-1.5 text-[10.5px] font-semibold uppercase tracking-[0.1em]" style={{ color: tone }}>
            <TriangleAlert aria-hidden className="size-3.5 shrink-0" strokeWidth={2.4} />
            {damage.title}
          </p>
          <dl className="mt-1.5 space-y-0.5 text-[10px] leading-tight">
            {damage.lines.map(([k, v]) => (
              <div key={k} className="flex gap-1.5">
                <dt className="shrink-0 uppercase tracking-[0.06em] text-[#bae6fd]">{k}</dt>
                <dd className="min-w-0 text-[#f8fafc]">{v}</dd>
              </div>
            ))}
          </dl>
        </div>
      )}

      <div className="absolute bottom-3 left-3 z-40">
        <ViewTabs views={views} view={view} onChange={setView} large={false} />
      </div>

      <div className="absolute bottom-3 right-3 z-40 flex gap-1">
        {controls}
        {onOpen && (
          <HudButton label="Open the larger view" text="Expand" onClick={onOpen}>
            <Expand className="size-3.5" aria-hidden />
          </HudButton>
        )}
      </div>

      {stats && <p className="pointer-events-none absolute bottom-12 left-4 right-4 z-40 truncate font-mono text-[10.5px] text-[#e0f2fe]">{stats}</p>}
    </figure>
  );
}
