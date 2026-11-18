"use client";

import { CameraControls, Environment, Html, Lightformer } from "@react-three/drei";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { Suspense, useEffect, useMemo, useRef, type ComponentRef, type ReactNode } from "react";
import * as THREE from "three";
import { num, pct } from "@/lib/format";
import { anchorNode, elementLabel, elementPos, indexNetwork, kindOf, pipeFlow, traceSupply, type NetIndex } from "@/lib/network";
import { useAqx, useTwinUi } from "@/lib/store";
import type { Pipe, Vec3 } from "@/lib/types";
import { CityContext, NIGHT, PAPER } from "./CityContext";
import { Elements, Plant } from "./Elements";
import { Pipes, type PipeVisual } from "./Pipes";
import { Tower } from "./Tower";

type Controls = ComponentRef<typeof CameraControls>;

/**
 * Default view. The direction is chosen from the OSM massing: taller towers across the street hide the
 * building from straight ahead, while this bearing from the Al Ritaj Street corner has a clear line of sight.
 */
export const HOME = { pos: [-77, 41, 82] as Vec3, target: [5, 20, 0] as Vec3 };
/** Where the camera stands when the map hands over: same bearing and tilt as the map's last frame. */
export const ARRIVAL = { pos: [-206, 232, 206] as Vec3, target: [0, 4, 0] as Vec3 };
export const ARRIVAL_AZIMUTH_DEG = 45;
export const ARRIVAL_PITCH_DEG = 52;

const GLOW = {
  suspect: new THREE.Color("#f2a04a"),
  truth: new THREE.Color("#f26257"),
  white: new THREE.Color("#ffffff"),
  trace: new THREE.Color("#8fdcf2"),
};

function pointOnPipe(pipe: Pipe, fraction: number): Vec3 {
  let d = Math.min(1, Math.max(0, fraction)) * pipe.length;
  for (let i = 0; i < pipe.path.length - 1; i++) {
    const a = pipe.path[i];
    const b = pipe.path[i + 1];
    const seg = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
    if (d <= seg || i === pipe.path.length - 2) {
      const t = seg === 0 ? 0 : Math.min(1, d / seg);
      return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
    }
    d -= seg;
  }
  return pipe.mid;
}

function Atmosphere({ night }: { night: boolean }) {
  const { scene, gl } = useThree();
  const k = useRef(night ? 1 : 0);
  const sun = useRef<THREE.DirectionalLight>(null);
  const sky = useRef<THREE.HemisphereLight>(null);
  const frames = useRef(0);

  useEffect(() => {
    const bg = new THREE.Color().copy(night ? NIGHT : PAPER);
    scene.background = bg;
    scene.fog = new THREE.Fog(bg.getHex(), 320, 1250);
    gl.shadowMap.autoUpdate = false;
    return () => {
      scene.background = null;
      scene.fog = null;
      gl.shadowMap.autoUpdate = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scene, gl]);

  // The scene is static, so the shadow map is only redrawn while something is changing.
  useEffect(() => {
    frames.current = 0;
  }, [night]);

  useFrame((_, dt) => {
    k.current = THREE.MathUtils.damp(k.current, night ? 1 : 0, 3.2, Math.min(dt, 0.05));
    const bg = scene.background as THREE.Color;
    bg.copy(PAPER).lerp(NIGHT, k.current);
    scene.fog?.color.copy(bg);
    if (sun.current) sun.current.intensity = THREE.MathUtils.lerp(1.75, 0.5, k.current);
    if (sky.current) sky.current.intensity = THREE.MathUtils.lerp(1.0, 0.45, k.current);
    if (frames.current < 150) {
      frames.current++;
      gl.shadowMap.needsUpdate = true;
    }
  });

  return (
    <>
      <hemisphereLight ref={sky} args={["#ffffff", "#d6cfc0", 1.0]} />
      <directionalLight
        ref={sun}
        position={[-110, 150, 95]}
        intensity={1.75}
        color="#fffaf2"
        castShadow
        shadow-mapSize={[2048, 2048]}
        shadow-bias={-0.0006}
        shadow-normalBias={0.4}
        shadow-camera-left={-150}
        shadow-camera-right={170}
        shadow-camera-top={150}
        shadow-camera-bottom={-120}
        shadow-camera-near={10}
        shadow-camera-far={520}
      />
      <directionalLight position={[80, 40, -50]} intensity={0.3} color="#eef2f4" />
    </>
  );
}

function CameraRig({ pose }: { pose: "arrival" | "home" }) {
  const ref = useRef<Controls>(null);
  const first = useRef(true);
  const network = useAqx((s) => s.network);
  const focus = useTwinUi((s) => s.focus);
  const aspect = useThree((s) => s.size.width / Math.max(1, s.size.height));
  // On portrait screens the same framing would crop the tower, so the camera stands further back.
  const home = useMemo(() => {
    const k = aspect >= 1.15 ? 1 : Math.min(2.4, 1.15 / Math.max(aspect, 0.4));
    const pos = HOME.pos.map((v, i) => HOME.target[i] + (v - HOME.target[i]) * k) as Vec3;
    return { pos, target: HOME.target };
  }, [aspect]);

  useEffect(() => {
    const c = ref.current;
    if (!c) return;
    if (first.current) {
      first.current = false;
      const p = pose === "arrival" ? ARRIVAL : home;
      void c.setLookAt(...p.pos, ...p.target, false);
      return;
    }
    if (pose === "home") {
      c.smoothTime = 1.15;
      void c.setLookAt(...home.pos, ...home.target, true).then(() => {
        c.smoothTime = 0.32;
      });
    }
  }, [pose, home]);

  useEffect(() => {
    const c = ref.current;
    if (!c || focus.n === 0) return;
    const to = (t: Vec3, dist: number, lift = 0.36) => {
      const dir = new THREE.Vector3(-0.48, lift, 0.8).normalize().multiplyScalar(dist);
      void c.setLookAt(t[0] + dir.x, t[1] + dir.y, t[2] + dir.z, t[0], t[1], t[2], true);
    };
    if (focus.target === "home") return void c.setLookAt(...home.pos, ...home.target, true);
    if (!network) return;
    const lv = network.levels.find((l) => l.id === focus.target);
    if (lv) return to([0, lv.elevation + 1.6, 0], 62, 0.42);
    const idx = indexNetwork(network);
    const kind = kindOf(idx, focus.target);
    const pos = kind ? elementPos(idx, kind, focus.target) : null;
    if (pos) to(pos, 30);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- a focus request moves the camera once; resizing must not replay it
  }, [focus, network]);

  return (
    <CameraControls
      ref={ref}
      makeDefault
      minDistance={9}
      maxDistance={560}
      maxPolarAngle={Math.PI * 0.497}
      smoothTime={0.32}
      draggingSmoothTime={0.1}
      dollySpeed={0.65}
    />
  );
}

function LeakMarker({ pos }: { pos: Vec3 }) {
  const drops = useRef<THREE.InstancedMesh>(null);
  const core = useRef<THREE.Mesh>(null);
  const m = useMemo(() => new THREE.Matrix4(), []);
  const seeds = useMemo(() => Array.from({ length: 16 }, (_, i) => ({ a: (i / 16) * Math.PI * 2, o: (i * 0.137) % 1 })), []);

  useFrame((s) => {
    const t = s.clock.elapsedTime;
    if (core.current) core.current.scale.setScalar(0.42 + 0.12 * Math.sin(t * 5));
    const mesh = drops.current;
    if (!mesh) return;
    seeds.forEach((d, i) => {
      const u = (t * 0.9 + d.o) % 1;
      const r = 0.25 + u * 0.9;
      m.makeScale(1 - u * 0.7, 1 - u * 0.7, 1 - u * 0.7);
      m.setPosition(pos[0] + Math.cos(d.a) * r, pos[1] - 2.4 * u * u - 0.1, pos[2] + Math.sin(d.a) * r);
      mesh.setMatrixAt(i, m);
    });
    mesh.instanceMatrix.needsUpdate = true;
  });

  return (
    <group>
      <mesh ref={core} position={pos} raycast={() => {}}>
        <sphereGeometry args={[1, 16, 12]} />
        <meshBasicMaterial color="#f26257" toneMapped={false} />
      </mesh>
      <instancedMesh ref={drops} args={[undefined, undefined, 16]} frustumCulled={false} raycast={() => {}}>
        <sphereGeometry args={[0.09, 6, 5]} />
        <meshBasicMaterial color="#f26257" toneMapped={false} />
      </instancedMesh>
    </group>
  );
}

function Tag({ pos, children, tone = "plain" }: { pos: Vec3; children: ReactNode; tone?: "plain" | "warn" | "fault" }) {
  const edge = tone === "fault" ? "border-fault" : tone === "warn" ? "border-warn" : "border-line-strong";
  return (
    <Html position={[pos[0], pos[1] + 0.7, pos[2]]} zIndexRange={[30, 0]} style={{ pointerEvents: "none" }}>
      <div
        data-theme="night"
        className={`-translate-x-1/2 -translate-y-full whitespace-nowrap border ${edge} bg-panel/95 px-2.5 py-1.5 text-fg shadow-panel`}
      >
        {children}
      </div>
    </Html>
  );
}

function SceneContent({ pose }: { pose: "arrival" | "home" }) {
  const network = useAqx((s) => s.network);
  const twin = useAqx((s) => s.twin);
  const incident = useAqx((s) => s.incident);
  const { xray, colorMode, layers, level, selection, hover, trace, select, setHover, setLevel } = useTwinUi();

  const idx: NetIndex | null = useMemo(() => (network ? indexNetwork(network) : null), [network]);

  const state: PipeVisual = useMemo(
    () => ({
      q: twin?.pipe_q ?? null,
      v: twin?.pipe_v ?? null,
      nodeP: twin?.node_p ?? null,
      closed: new Set(twin?.closed_pipes ?? network?.valves.filter((v) => v.normal === "closed").map((v) => v.pipe) ?? []),
    }),
    [twin, network],
  );

  const truth = incident?.truth ?? null;
  const truthId = truth?.element_id ?? null;
  const suspects = twin?.suspects;

  const glow = useMemo(() => {
    const g = new Map<string, THREE.Color>();
    if (!idx) return g;
    if (trace && selection) {
      const anchor = anchorNode(idx, selection.type, selection.id);
      if (anchor) for (const id of traceSupply(idx, twin, anchor)) g.set(id, GLOW.trace.clone().multiplyScalar(0.5));
    }
    if (suspects) {
      const top = Math.max(0.0001, ...Object.values(suspects));
      for (const [id, p] of Object.entries(suspects)) {
        if (!idx.pipe.has(id) || p < 0.01) continue;
        g.set(id, GLOW.suspect.clone().multiplyScalar(0.18 + 0.9 * (p / top)));
      }
    }
    if (truthId && idx.pipe.has(truthId)) g.set(truthId, GLOW.truth.clone().multiplyScalar(1.15));
    if (hover?.type === "pipe") g.set(hover.id, GLOW.white.clone().multiplyScalar(0.3));
    if (selection?.type === "pipe") g.set(selection.id, GLOW.white.clone().multiplyScalar(0.65));
    return g;
  }, [idx, twin, suspects, truthId, hover, selection, trace]);

  const planTargets = useMemo(() => {
    const out = new Set<string>();
    const plan = incident?.plan;
    if (!plan || incident?.phase !== "awaiting_approval") return out;
    const rec = plan.interventions.find((i) => i.id === plan.recommended_id);
    for (const a of rec?.actions ?? []) if (a.target && (a.type === "close_valve" || a.type === "open_valve")) out.add(a.target);
    return out;
  }, [incident]);

  useEffect(() => {
    document.body.style.cursor = hover ? "pointer" : "";
    return () => {
      document.body.style.cursor = "";
    };
  }, [hover]);

  const topSuspect = useMemo(() => {
    if (!suspects || truthId) return null;
    const [id, p] = Object.entries(suspects).sort((a, b) => b[1] - a[1])[0] ?? [];
    return id && p >= 0.15 ? { id, p } : null;
  }, [suspects, truthId]);

  const selPos = idx && selection ? elementPos(idx, selection.type, selection.id) : null;
  const selFlow = idx && selection?.type === "pipe" ? pipeFlow(idx, twin, selection.id) : null;
  const truthPos =
    idx && truth?.element_id
      ? idx.pipe.has(truth.element_id)
        ? pointOnPipe(idx.pipe.get(truth.element_id)!, truth.position_fraction ?? 0.5)
        : (idx.node.get(truth.element_id)?.pos ?? null)
      : null;

  return (
    <>
      <Atmosphere night={xray} />
      <Environment resolution={64} frames={1}>
        <Lightformer form="rect" intensity={2.0} color="#fff6e8" position={[-40, 60, 80]} scale={[160, 90, 1]} />
        <Lightformer form="rect" intensity={0.8} color="#dfe8ee" position={[80, 30, 20]} scale={[90, 60, 1]} rotation-y={-Math.PI / 2} />
        <Lightformer form="rect" intensity={1.0} color="#d3dadd" position={[-40, 34, 240]} rotation-y={Math.PI} scale={[620, 150, 1]} />
      </Environment>

      <CityContext night={xray} visible={layers.context} />
      <Tower xray={xray} night level={level} />

      {network && (
        <>
          <Pipes
            network={network}
            state={state}
            colorMode={colorMode}
            level={level}
            glow={glow}
            radiusScale={1.2}
            interactive={xray}
            onHover={(id) => setHover(id ? { type: "pipe", id } : null)}
            onSelect={(id) => select({ type: "pipe", id })}
          />
          {xray && (
            <>
              <Elements
                network={network}
                twin={twin}
                layers={layers}
                level={level}
                selection={selection}
                hover={hover}
                planTargets={planTargets}
                truthId={truthId}
                onSelect={select}
                onHover={setHover}
              />
              <Plant network={network} twin={twin} selection={selection} onSelect={select} onHover={setHover} />
              {network.levels.map((lv) => (
                <Html key={lv.id} position={[-20.4, lv.elevation + 1.7, 12.6]} zIndexRange={[10, 0]}>
                  <button
                    data-theme="night"
                    onClick={() => setLevel(level === lv.id ? null : lv.id)}
                    aria-pressed={level === lv.id}
                    aria-label={`${lv.id}, focus ${lv.name}`}
                    className={`-translate-x-full -translate-y-1/2 px-1.5 py-0.5 font-mono text-[10px] leading-none tracking-[0.06em] transition-colors ${
                      level === lv.id ? "bg-invert text-on-invert" : "text-fg-2 hover:text-fg"
                    }`}
                  >
                    {lv.id}
                  </button>
                </Html>
              ))}
            </>
          )}
        </>
      )}

      {xray && idx && selection && selPos && (
        <Tag pos={selPos}>
          <p className="font-mono text-[10px] uppercase tracking-[0.08em] text-fg-2">{selection.id}</p>
          <p className="text-[12px] font-medium leading-tight">{elementLabel(idx, selection.type, selection.id)}</p>
          {selFlow && (
            <p className="num mt-0.5 text-[11px] text-water">
              {num(Math.abs(selFlow.q), 3)} L/s · {num(selFlow.p_mean, 1)} m
            </p>
          )}
        </Tag>
      )}

      {xray && idx && topSuspect && !selection && (
        <Tag pos={elementPos(idx, kindOf(idx, topSuspect.id) ?? "pipe", topSuspect.id) ?? [0, 0, 0]} tone="warn">
          <p className="font-mono text-[10px] uppercase tracking-[0.08em] text-warn">Leading suspect · {pct(topSuspect.p)}</p>
          <p className="text-[12px] font-medium leading-tight">{elementLabel(idx, kindOf(idx, topSuspect.id) ?? "pipe", topSuspect.id)}</p>
        </Tag>
      )}

      {truthPos && truth && (
        <>
          {truth.kind === "leak" && <LeakMarker pos={truthPos} />}
          {xray && (
            <Tag pos={truthPos} tone="fault">
              <p className="font-mono text-[10px] uppercase tracking-[0.08em] text-fault">
                {truth.kind === "leak" ? "Actual leak" : "Actual cause: demand"} · {num(truth.magnitude_lps, 2)} L/s
              </p>
              <p className="text-[12px] font-medium leading-tight">{truth.label ?? truth.element_id}</p>
            </Tag>
          )}
        </>
      )}

      <CameraRig pose={pose} />
    </>
  );
}

export default function TwinScene({ pose }: { pose: "arrival" | "home" }) {
  const select = useTwinUi((s) => s.select);
  return (
    <Canvas
      flat
      shadows
      dpr={[1, 1.5]}
      gl={{ antialias: true, powerPreference: "high-performance" }}
      camera={{ fov: 38, near: 1, far: 2400, position: pose === "arrival" ? ARRIVAL.pos : HOME.pos }}
      onPointerMissed={() => select(null)}
      aria-label="Interactive 3D digital twin of Baniyas Tower B. Use the panels beside it for the same information as text."
      role="group"
    >
      <Suspense fallback={null}>
        <SceneContent pose={pose} />
      </Suspense>
    </Canvas>
  );
}
