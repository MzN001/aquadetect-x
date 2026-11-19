"use client";

// A hologram of whatever is selected in the twin, as a small 3D model turning on a projector: the
// pipe as a real tube with its bends and flanges, water moving inside it in the simulated direction
// and at a speed that follows the simulated velocity, valve bodies with their handwheels, sensors,
// and the pipes it connects to, fainter. Its own small WebGL view, with two short shaders.
import { Canvas, useFrame } from "@react-three/fiber";
import { useEffect, useMemo, useRef } from "react";
import * as THREE from "three";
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
  marks: { pos: Vec3; kind: MarkKind; dir: Vec3 }[];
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
    ...(idx.valvesOnPipe.get(pipeId) ?? []).map((v) => ({ pos: v.pos, kind: (v.type === "prv" ? "prv" : "valve") as MarkKind, dir: dirAt(path, v.pos) })),
    ...(idx.sensorsOn.get(pipeId) ?? []).map((s) => ({ pos: s.pos, kind: "sensor" as MarkKind, dir: dirAt(path, s.pos) })),
  ];
  if (type === "pipe") {
    const p = idx.pipe.get(id);
    if (!p) return null;
    return { main: [p.path], radius: exaggerate(p.diameter_mm), context: pathsOf(idx, [p.from, p.to], p.id), marks: marksOn(p.id, p.path), focus: null, flowPipe: id };
  }
  if (type === "valve" || type === "sensor") {
    const el = type === "valve" ? idx.valve.get(id) : idx.sensor.get(id);
    if (!el) return null;
    const hostId = "pipe" in el ? el.pipe : el.target.type === "pipe" ? el.target.id : null;
    const host = hostId ? idx.pipe.get(hostId) : null;
    if (host)
      return { main: [host.path], radius: exaggerate(host.diameter_mm), context: pathsOf(idx, [host.from, host.to], host.id), marks: marksOn(host.id, host.path), focus: el.pos, flowPipe: host.id };
    const nodeId = "target" in el ? el.target.id : null;
    const own = nodeId ? idx.adj.get(nodeId) ?? [] : [];
    return { main: own.map((p) => p.path), radius: exaggerate(own[0]?.diameter_mm ?? 32), context: [], marks: [], focus: el.pos, flowPipe: own[0]?.id ?? null };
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
      focus: n.pos,
      flowPipe: own[0]?.id ?? null,
    };
  }
  const pump = idx.net.pumps[0];
  const own = [pump.from, pump.to].flatMap((n) => idx.adj.get(n) ?? []);
  return { main: own.map((p) => p.path), radius: exaggerate(80), context: [], marks: [], focus: pump.pos, flowPipe: own[0]?.id ?? null };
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
const Z = new THREE.Vector3(0, 0, 1);
const along = (axis: THREE.Vector3, dir: Vec3) => new THREE.Quaternion().setFromUnitVectors(axis, new THREE.Vector3(...dir).normalize());

function Model({ scene, velocity }: { scene: HoloScene; velocity: number }) {
  const spin = useRef<THREE.Group>(null);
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
  const geo = useMemo(() => {
    const own = [...scene.main.flat(), ...scene.marks.map((m) => m.pos), ...(scene.focus ? [scene.focus] : [])];
    const pts = own.length ? own : scene.context.flat();
    const box = new THREE.Box3().setFromPoints(pts.map((p) => new THREE.Vector3(...p)));
    const centre = box.getCenter(new THREE.Vector3());
    const r = Math.max(1.6, box.getSize(new THREE.Vector3()).length() / 2);
    const curves = scene.main.map((p) => bentCurve(p, Math.max(0.3, scene.radius * 3.2)));
    return {
      centre,
      k: 1.55 / r,
      floor: box.min.y,
      main: curves.map((c) => new THREE.TubeGeometry(c, Math.max(48, Math.round(c.getLength() * 14)), scene.radius, 18, false)),
      water: curves.map((c) => new THREE.TubeGeometry(c, Math.max(48, Math.round(c.getLength() * 14)), scene.radius * 0.55, 10, false)),
      lengths: curves.map((c) => c.getLength()),
      ctx: scene.context.map((p) => new THREE.TubeGeometry(bentCurve(p, 0.3), 32, Math.max(0.035, scene.radius * 0.45), 8, false)),
      ends: curves.flatMap((c) => [
        { pos: c.getPoint(0), dir: c.getTangent(0) },
        { pos: c.getPoint(1), dir: c.getTangent(1) },
      ]),
    };
  }, [scene]);

  useEffect(() => () => Object.values(mats).forEach((m) => m.dispose()), [mats]);
  useEffect(() => () => [...geo.main, ...geo.water, ...geo.ctx].forEach((g) => g.dispose()), [geo]);

  useFrame(({ clock }, dt) => {
    const t = clock.elapsedTime;
    for (const m of Object.values(mats)) m.uniforms.uTime.value = t;
    const speed = Math.abs(velocity) > 0.004 ? Math.sign(velocity) * Math.min(2.6, 0.35 + Math.abs(velocity) * 6) : 0;
    mats.flow.uniforms.uSpeed.value = speed;
    mats.flow.uniforms.uRepeat.value = Math.max(2, (geo.lengths[0] ?? 4) / 0.7);
    if (spin.current) spin.current.rotation.y += Math.min(dt, 0.05) * 0.32;
  });

  const r = scene.radius;
  const { centre, k } = geo;
  return (
    <>
      {/* the projector: a ring and polar grid on the floor, a faint beam rising to the model */}
      <group position={[0, -1.25, 0]}>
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
      <group ref={spin}>
        <group scale={k} position={[-centre.x * k, -centre.y * k, -centre.z * k]}>
          {geo.ctx.map((g, i) => (
            <mesh key={`c${i}`} geometry={g} material={mats.ctx} />
          ))}
          {geo.main.map((g, i) => (
            <mesh key={`m${i}`} geometry={g} material={mats.pipe} />
          ))}
          {geo.water.map((g, i) => (
            <mesh key={`w${i}`} geometry={g} material={i === 0 ? mats.flow : mats.ctx} />
          ))}
          {/* flanges where the pipe meets its neighbours */}
          {geo.ends.map((e, i) => (
            <mesh key={`e${i}`} position={e.pos} quaternion={along(Z, [e.dir.x, e.dir.y, e.dir.z])} material={mats.valve}>
              <torusGeometry args={[r * 1.45, r * 0.28, 8, 24]} />
            </mesh>
          ))}
          {scene.marks.map((m, i) =>
            m.kind === "sensor" ? (
              <group key={`s${i}`} position={m.pos}>
                <mesh position={[0, r * 1.9, 0]} material={mats.sensor}>
                  <boxGeometry args={[r * 2.4, r * 1.6, r * 2.4]} />
                </mesh>
                <mesh position={[0, r * 4.2, 0]} material={mats.sensor}>
                  <cylinderGeometry args={[r * 0.22, r * 0.22, r * 3, 8]} />
                </mesh>
                <mesh position={[0, r * 5.9, 0]} material={mats.focus}>
                  <sphereGeometry args={[r * 0.55, 12, 8]} />
                </mesh>
              </group>
            ) : (
              <group key={`v${i}`} position={m.pos}>
                {/* the valve body along the pipe, its stem and handwheel (a bell for a PRV) */}
                <mesh quaternion={along(Y, m.dir)} material={m.kind === "prv" ? mats.prv : mats.valve}>
                  <cylinderGeometry args={[r * 1.9, r * 1.9, r * 4.2, 18]} />
                </mesh>
                <mesh position={[0, r * 3.2, 0]} material={m.kind === "prv" ? mats.prv : mats.valve}>
                  {m.kind === "prv" ? <coneGeometry args={[r * 2.2, r * 3.4, 18]} /> : <cylinderGeometry args={[r * 0.3, r * 0.3, r * 3.4, 8]} />}
                </mesh>
                {m.kind !== "prv" && (
                  <mesh position={[0, r * 5, 0]} rotation={[Math.PI / 2, 0, 0]} material={mats.valve}>
                    <torusGeometry args={[r * 2.3, r * 0.32, 8, 28]} />
                  </mesh>
                )}
              </group>
            ),
          )}
          {scene.focus && <Focus pos={scene.focus} r={r} mat={mats.focus} beam={mats.beam} />}
        </group>
      </group>
    </>
  );
}

/** The selected point: a bright core and a ring that keeps expanding from it. */
function Focus({ pos, r, mat, beam }: { pos: Vec3; r: number; mat: THREE.ShaderMaterial; beam: THREE.ShaderMaterial }) {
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

export function Hologram({ scene, label, velocity, stats }: { scene: HoloScene; label: string; velocity: number; stats?: string }) {
  return (
    <figure className="relative overflow-hidden rounded-2xl border border-[#1e3a5f] bg-[radial-gradient(120%_90%_at_50%_100%,#123663_0%,#0b1a33_55%,#081226_100%)] shadow-[inset_0_1px_0_rgb(255_255_255/0.08),0_18px_40px_-24px_rgb(8_18_38/0.9)]">
      <div aria-hidden className="h-[230px] w-full">
        <Canvas
          dpr={[1, 1.5]}
          gl={{ antialias: true, alpha: true, powerPreference: "low-power" }}
          camera={{ position: [0, 1.15, 4.6], fov: 34 }}
          onCreated={({ camera }) => camera.lookAt(0, -0.1, 0)}
          style={{ pointerEvents: "none" }}
        >
          <Model scene={scene} velocity={velocity} />
        </Canvas>
      </div>
      {/* scan lines and a slow sweep, for the projected look */}
      <div aria-hidden className="pointer-events-none absolute inset-0 bg-[repeating-linear-gradient(0deg,rgb(255_255_255/0.03)_0px,rgb(255_255_255/0.03)_1px,transparent_1px,transparent_3px)]" />
      <div aria-hidden className="aqx-holo-sweep pointer-events-none absolute inset-x-0 top-0 h-10 bg-gradient-to-b from-transparent via-[#38bdf8]/10 to-transparent" />
      <figcaption className="absolute left-3 top-2.5 flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-[0.12em] text-[#bae6fd]">
        <span aria-hidden className="size-1.5 animate-pulse-soft rounded-full bg-[#22d3ee]" />
        {label}
      </figcaption>
      {stats && <p className="absolute bottom-2.5 left-3 right-3 truncate font-mono text-[10.5px] text-[#e0f2fe]">{stats}</p>}
    </figure>
  );
}
