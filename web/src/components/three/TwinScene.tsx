"use client";

import { CameraControls, Environment, Html, PerformanceMonitor } from "@react-three/drei";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { Suspense, useEffect, useMemo, useRef, useState, type ComponentRef, type ReactNode } from "react";
import * as THREE from "three";
import { num, pct } from "@/lib/format";
import { anchorNode, elementLabel, elementPos, indexNetwork, kindOf, pipeFlow, supplyPath, traceSupply, type NetIndex } from "@/lib/network";
import { useAqx, useTwinUi } from "@/lib/store";
import type { Pipe, Vec3 } from "@/lib/types";
import { CityContext } from "./CityContext";
import { Elements, Plant } from "./Elements";
import { Interior } from "./Interior";
import { Pipes, type PipeVisual } from "./Pipes";
import { Effects } from "./Effects";
import { LeakBurst, SearchRings, SensorCallouts, type Callout, type Suspect } from "./IncidentFx";
import { createSkyMaterial, DAY, DUSK, SUN_DUSK, SUN_POSITION, XRAY } from "./scenery";
import { Tower } from "./Tower";

type Controls = ComponentRef<typeof CameraControls>;

/**
 * Default view. The direction is chosen from the OSM massing: taller towers across the street hide the
 * building from straight ahead, while this bearing from the Al Ritaj Street corner has a clear line of sight.
 * It aims a little past the core and stands a little back, so both towers and their networks sit
 * in the frame to the left of the side panel.
 */
export const HOME = { pos: [-74, 43, 90] as Vec3, target: [16, 20, 0] as Vec3 };
/** Where the camera stands when the map hands over: same bearing and tilt as the map's last frame. */
export const ARRIVAL = { pos: [-206, 232, 206] as Vec3, target: [0, 4, 0] as Vec3 };
export const ARRIVAL_AZIMUTH_DEG = 45;
export const ARRIVAL_PITCH_DEG = 52;

const NOOP = () => {};

/** Solid pipe colours for the leak story: the line feeding a located leak, and the same line once fixed. */
const PAINT = {
  leak: new THREE.Color("#ff2b2b"),
  fixed: new THREE.Color("#2ee87f"),
  partial: new THREE.Color("#f2a04a"),
};

const GLOW = {
  suspect: new THREE.Color("#f2a04a"),
  truth: new THREE.Color("#f26257"),
  white: new THREE.Color("#ffffff"),
  trace: new THREE.Color("#8fdcf2"),
  /** the supply line feeding a located leak */
  leak: new THREE.Color("#ff3b30"),
  /** the same line once the fix is verified */
  fixed: new THREE.Color("#22e07a"),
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

/**
 * Sky, sun and haze. By day: a clear Abu Dhabi sky. At dusk: deep blue overhead and the last warm light
 * low in the west, as in the university's photograph. In X-ray the whole scene sinks into deep blue so
 * the network inside the walls carries the picture.
 */
const SUN = {
  day: { pos: new THREE.Vector3(...SUN_POSITION), color: new THREE.Color("#fff4e3"), i: 3.0, sky: new THREE.Color("#cfe2f7"), ground: new THREE.Color("#d6c49e"), hemi: 0.62, fill: 0.45 },
  dusk: { pos: new THREE.Vector3(...SUN_DUSK), color: new THREE.Color("#ffab6a"), i: 1.7, sky: new THREE.Color("#5373ad"), ground: new THREE.Color("#3e3833"), hemi: 0.5, fill: 0.22 },
};

function Atmosphere({ xray, mood }: { xray: boolean; mood: "day" | "dusk" }) {
  const { scene, gl, camera } = useThree();
  const k = useRef(xray ? 1 : 0);
  const m = useRef(mood === "dusk" ? 1 : 0);
  const sun = useRef<THREE.DirectionalLight>(null);
  const hemi = useRef<THREE.HemisphereLight>(null);
  const fill = useRef<THREE.DirectionalLight>(null);
  const dome = useRef<THREE.Mesh>(null);
  const frames = useRef(0);
  const sky = useMemo(() => createSkyMaterial(), []);
  const tmp = useMemo(() => ({ c: new THREE.Color(), v: new THREE.Vector3() }), []);
  useEffect(() => () => sky.dispose(), [sky]);

  useEffect(() => {
    scene.background = null;
    scene.fog = new THREE.Fog(DAY.horizon.getHex(), 300, 1500);
    gl.shadowMap.autoUpdate = false;
    return () => {
      scene.fog = null;
      gl.shadowMap.autoUpdate = true;
    };
  }, [scene, gl]);

  // The scene is static, so the shadow map is only redrawn while something is changing.
  useEffect(() => {
    frames.current = 0;
  }, [xray, mood]);

  useFrame((_, dt) => {
    const d = Math.min(dt, 0.05);
    k.current = THREE.MathUtils.damp(k.current, xray ? 1 : 0, 3.2, d);
    m.current = THREE.MathUtils.damp(m.current, mood === "dusk" ? 1 : 0, 2.2, d);
    const kk = k.current;
    const mm = m.current;
    const u = sky.uniforms;
    u.uZenith.value.copy(DAY.zenith).lerp(DUSK.zenith, mm).lerp(XRAY.zenith, kk);
    u.uHorizon.value.copy(DAY.horizon).lerp(DUSK.horizon, mm).lerp(XRAY.horizon, kk);
    // below the horizon the visible sky continues the haze, so the far edge of the ground never shows
    u.uBelow.value.copy(u.uHorizon.value);
    u.uSun.value.copy(DAY.sun).lerp(DUSK.sun, mm);
    u.uSunDir.value.copy(SUN.day.pos).lerp(SUN.dusk.pos, mm).normalize();
    u.uSunK.value = 1 - kk;
    u.uClouds.value = (1 - kk) * (1 - 0.55 * mm);
    u.uCloud.value.set("#f5f8fc").lerp(tmp.c.set("#e9b9a4"), mm);
    scene.fog?.color.copy(u.uHorizon.value);
    dome.current?.position.copy(camera.position);
    if (sun.current) {
      sun.current.position.copy(tmp.v.copy(SUN.day.pos).lerp(SUN.dusk.pos, mm));
      sun.current.color.copy(SUN.day.color).lerp(SUN.dusk.color, mm);
      sun.current.intensity = THREE.MathUtils.lerp(THREE.MathUtils.lerp(SUN.day.i, SUN.dusk.i, mm), 0.45, kk);
    }
    if (hemi.current) {
      hemi.current.color.copy(SUN.day.sky).lerp(SUN.dusk.sky, mm);
      hemi.current.groundColor.copy(SUN.day.ground).lerp(SUN.dusk.ground, mm);
      hemi.current.intensity = THREE.MathUtils.lerp(THREE.MathUtils.lerp(SUN.day.hemi, SUN.dusk.hemi, mm), 0.4, kk);
    }
    if (fill.current) fill.current.intensity = THREE.MathUtils.lerp(THREE.MathUtils.lerp(SUN.day.fill, SUN.dusk.fill, mm), 0.2, kk);
    if (frames.current < 150) {
      frames.current++;
      gl.shadowMap.needsUpdate = true;
    }
  });

  return (
    <>
      <mesh ref={dome} material={sky} renderOrder={-10} frustumCulled={false} raycast={() => {}}>
        <sphereGeometry args={[900, 48, 24]} />
      </mesh>
      <hemisphereLight ref={hemi} args={["#cfe2f7", "#d6c49e", 0.62]} />
      <directionalLight
        ref={sun}
        position={SUN_POSITION}
        intensity={3.0}
        color="#fff4e3"
        castShadow
        shadow-mapSize={[2048, 2048]}
        shadow-bias={-0.0006}
        shadow-normalBias={0.4}
        shadow-camera-left={-190}
        shadow-camera-right={210}
        shadow-camera-top={190}
        shadow-camera-bottom={-160}
        shadow-camera-near={10}
        shadow-camera-far={620}
      />
      <directionalLight ref={fill} position={[80, 40, -50]} intensity={0.45} color="#d9e6f5" />
    </>
  );
}

/** What the glazing reflects: the same sky, rendered into an environment map whenever the light changes. */
function SkyReflections({ mood }: { mood: "day" | "dusk" }) {
  const sky = useMemo(() => (mood === "dusk" ? createSkyMaterial(DUSK, SUN_DUSK) : createSkyMaterial()), [mood]);
  useEffect(() => () => sky.dispose(), [sky]);
  return (
    <Environment key={mood} resolution={256} frames={1}>
      <mesh material={sky} scale={100}>
        <sphereGeometry args={[1, 48, 24]} />
      </mesh>
    </Environment>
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

function Tag({ pos, children, tone = "plain" }: { pos: Vec3; children: ReactNode; tone?: "plain" | "warn" | "fault" }) {
  const edge = tone === "fault" ? "border-l-[#e5484d]" : tone === "warn" ? "border-l-[#f2a04a]" : "border-l-brand-500";
  return (
    <Html position={[pos[0], pos[1] + 0.7, pos[2]]} zIndexRange={[30, 0]} style={{ pointerEvents: "none" }}>
      <div className={`glass -translate-x-1/2 -translate-y-full whitespace-nowrap border-l-[3px] ${edge} px-2.5 py-1.5`}>
        {children}
      </div>
    </Html>
  );
}

function SceneContent({ pose, lite }: { pose: "arrival" | "home"; lite: boolean }) {
  const network = useAqx((s) => s.network);
  const twin = useAqx((s) => s.twin);
  const incident = useAqx((s) => s.incident);
  const { xray, colorMode, layers, level, selection, hover, trace, select, setHover, setLevel, mood, heal } = useTwinUi();
  const dusk = mood === "dusk" ? 1 : 0;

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

  // Once the agents have located the leak, the line that feeds it is drawn in red; after an approved
  // fix is verified, the same line turns green. Built from what the agents concluded, never the truth.
  const located = useMemo(() => {
    const top = incident?.investigation?.ranking?.[0];
    return idx && top && top.probability >= 0.5 && idx.pipe.has(top.element_id) ? top.element_id : null;
  }, [idx, incident?.investigation]);
  const route = useMemo(() => (idx && located ? supplyPath(idx, located) : []), [idx, located]);
  const phase = incident?.phase;
  const story: "leak" | "fixing" | "fixed" | "partial" | null = !located
    ? null
    : phase === "planning" || phase === "awaiting_approval"
      ? "leak"
      : phase === "executing" || phase === "verifying"
        ? "fixing"
        : phase === "resolved"
          ? "fixed"
          : phase === "not_resolved"
            ? "partial"
            : null;
  const paint = useMemo(() => {
    const m = new Map<string, THREE.Color>();
    const c = story === "fixed" ? PAINT.fixed : story === "partial" ? PAINT.partial : story ? PAINT.leak : null;
    if (c) for (const id of route) m.set(id, c);
    return m;
  }, [story, route]);
  const fixValve = useMemo(
    () => incident?.executed?.actions.find((a) => a.type === "close_valve" && a.target)?.target ?? null,
    [incident?.executed],
  );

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
    if (story && route.length) {
      const c = story === "fixed" ? GLOW.fixed : story === "partial" ? GLOW.suspect : GLOW.leak;
      for (const id of route) g.set(id, c.clone().multiplyScalar(id === located ? (story === "fixed" ? 0.7 : 1.3) : 0.3));
    }
    if (truthId && idx.pipe.has(truthId)) g.set(truthId, GLOW.truth.clone().multiplyScalar(1.15));
    if (hover?.type === "pipe") g.set(hover.id, GLOW.white.clone().multiplyScalar(0.3));
    if (selection?.type === "pipe") g.set(selection.id, GLOW.white.clone().multiplyScalar(0.65));
    return g;
  }, [idx, twin, suspects, truthId, hover, selection, trace, story, route, located]);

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

  // once a fix is applied the search is over: the fix tag and the coloured line take over
  const searchOver = story === "fixing" || story === "fixed" || story === "partial";
  const topSuspect = useMemo(() => {
    if (!suspects || truthId || searchOver) return null;
    const [id, p] = Object.entries(suspects).sort((a, b) => b[1] - a[1])[0] ?? [];
    return id && p >= 0.15 ? { id, p } : null;
  }, [suspects, truthId, searchOver]);

  // where the agents are looking: their own candidates, never the hidden truth
  const searching: Suspect[] = useMemo(() => {
    if (!idx || !suspects || truthId || searchOver) return [];
    return Object.entries(suspects)
      .filter(([, p]) => p >= 0.05)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 4)
      .flatMap(([id, p]) => {
        const kind = kindOf(idx, id);
        const pos = kind ? elementPos(idx, kind, id) : null;
        return pos ? [{ id, p, pos, label: elementLabel(idx, kind!, id) }] : [];
      });
  }, [idx, suspects, truthId, searchOver]);

  // the sensors that raised the alarm, while the alarm is fresh
  const callouts: Callout[] = useMemo(() => {
    const an = incident?.anomaly;
    if (!idx || !an || truthId || !["anomaly", "investigating"].includes(incident.phase)) return [];
    return [...an.affected_sensors]
      .sort((a, b) => Math.abs(b.z) - Math.abs(a.z))
      .slice(0, 3)
      .flatMap((s) => {
        const pos = elementPos(idx, "sensor", s.sensor_id);
        return pos ? [{ id: s.sensor_id, label: s.label, z: s.z, pos }] : [];
      });
  }, [idx, incident, truthId]);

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
      <Atmosphere xray={xray} mood={mood} />
      <SkyReflections mood={mood} />

      <CityContext night={xray} visible={layers.context} glow={dusk} />
      <Tower xray={xray} level={level} glow={dusk} heal={heal} />

      {network && (
        <>
          <Pipes
            network={network}
            state={state}
            colorMode={colorMode}
            level={level}
            glow={glow}
            paint={paint}
            radiusScale={1.2}
            interactive={xray}
            onHover={(id) => setHover(id ? { type: "pipe", id } : null)}
            onSelect={(id) => select({ type: "pipe", id })}
          />
          {/* water outlets in X-ray; lifts in the core and solar panels on the roofs in the normal view */}
          <Interior network={network} xray={xray} />
          {/* The X-ray markers stay mounted and are only hidden outside X-ray, so their shaders are
              compiled with the rest of the scene and the first X-ray has nothing left to build. */}
          <group visible={xray}>
            <Elements
              network={network}
              twin={twin}
              layers={layers}
              level={level}
              selection={xray ? selection : null}
              hover={xray ? hover : null}
              planTargets={planTargets}
              truthId={truthId}
              onSelect={xray ? select : NOOP}
              onHover={xray ? setHover : NOOP}
            />
            <Plant network={network} twin={twin} selection={xray ? selection : null} onSelect={xray ? select : NOOP} onHover={xray ? setHover : NOOP} />
          </group>
          {xray && (
            <>
              {network.levels.map((lv) => (
                <Html key={lv.id} position={[-20.4, lv.elevation + 1.7, 12.6]} zIndexRange={[10, 0]}>
                  <button
                    onClick={() => setLevel(level === lv.id ? null : lv.id)}
                    aria-pressed={level === lv.id}
                    aria-label={`${lv.id}, focus ${lv.name}`}
                    className={`-translate-x-full -translate-y-1/2 rounded-full px-2 py-0.5 font-mono text-[10px] leading-none tracking-[0.06em] transition-colors ${
                      level === lv.id ? "bg-brand-600 text-white" : "text-[#a5b6cb] hover:bg-white/10 hover:text-white"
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

      {xray && idx && fixValve && (story === "fixing" || story === "fixed" || story === "partial") && (
        <Tag pos={elementPos(idx, "valve", fixValve) ?? [0, 0, 0]} tone={story === "fixing" ? "warn" : "plain"}>
          <p className={`font-mono text-[10px] uppercase tracking-[0.08em] ${story === "fixing" ? "text-warn" : "text-ok"}`}>
            {story === "fixing" ? "Applying the fix" : story === "fixed" ? "Fixed · verified" : "Contained · needs repair"}
          </p>
          <p className="text-[12px] font-medium leading-tight">Close {elementLabel(idx, "valve", fixValve)}</p>
        </Tag>
      )}

      {xray && searching.length > 0 && <SearchRings suspects={searching} />}
      {xray && callouts.length > 0 && <SensorCallouts items={callouts} />}

      {truthPos && truth && (
        <>
          {truth.kind === "leak" && <LeakBurst pos={truthPos} />}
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
      <Effects xray={xray} lite={lite} />
    </>
  );
}

/**
 * Compile every shader and draw one frame as soon as the scene exists, then report ready. While the
 * map approach plays, the scene is built and compiled behind it and then sits paused, so the flight
 * never stutters and the twin appears at once when the map fades.
 */
function Warmup({ onReady }: { onReady?: () => void }) {
  const get = useThree((s) => s.get);
  const ready = useRef(onReady);
  useEffect(() => {
    ready.current = onReady;
  });
  useEffect(() => {
    let raf = 0;
    let gone = false;
    let busy = false;
    let seen = -1;
    const { gl, scene } = get();
    // The scene is drawn into the effect chain's render target, in linear colour, and three.js keys
    // its shaders on that. Compile with a render target bound too, or every shader compiled here
    // would be compiled again on the first real frame.
    const linear = new THREE.WebGLRenderTarget(1, 1);
    const compile = (root: THREE.Object3D, target: THREE.Scene | null = null) => {
      const prev = gl.getRenderTarget();
      gl.setRenderTarget(linear);
      const done = gl.compileAsync(root, get().camera, target);
      gl.setRenderTarget(prev);
      return done;
    };
    // development only: lets the profiling scripts read draw calls and scene size, and aim the camera
    if (process.env.NODE_ENV !== "production") Object.assign(window, { __aqx: { gl, scene, ui: useTwinUi, three: get } });
    const size = () => {
      let n = 0;
      get().scene.traverse(() => n++);
      return n;
    };
    const warm = (first: boolean) => {
      const n = size();
      if (gone || busy || n === seen) return;
      seen = n;
      busy = true;
      const draw = () => {
        busy = false;
        if (gone) return;
        if (get().frameloop === "never") get().advance(performance.now());
        if (first) raf = requestAnimationFrame(() => ready.current?.());
      };
      compile(get().scene).then(draw, draw);
    };

    warm(true);
    // Content that arrives later (the city blocks load their own data) is compiled as well while the
    // scene waits behind the map, so nothing is left to compile when it appears.
    const timer = setInterval(() => get().frameloop === "never" && warm(false), 500);
    return () => {
      gone = true;
      cancelAnimationFrame(raf);
      clearInterval(timer);
      linear.dispose();
    };
  }, [get]);
  return null;
}

export default function TwinScene({ pose, paused = false, onReady }: { pose: "arrival" | "home"; paused?: boolean; onReady?: () => void }) {
  const select = useTwinUi((s) => s.select);
  // Start at full quality; if the machine cannot hold a smooth frame rate, drop the occlusion pass and
  // render at 1x for the rest of the visit (switching back and forth would recompile the effects).
  const [lite, setLite] = useState(false);
  const dpr: [number, number] = lite ? [1, 1] : [1, 1.25];
  return (
    <Canvas
      frameloop={paused ? "never" : "always"}
      shadows="percentage"
      dpr={dpr}
      // the effect chain renders in linear HDR and applies tone mapping itself
      gl={{ antialias: false, powerPreference: "high-performance", toneMapping: THREE.NoToneMapping, stencil: false }}
      camera={{ fov: 38, near: 1, far: 2400, position: pose === "arrival" ? ARRIVAL.pos : HOME.pos }}
      onPointerMissed={() => select(null)}
      aria-label="Interactive 3D digital twin of Baniyas Tower B. Use the panels beside it for the same information as text."
      role="group"
    >
      <PerformanceMonitor bounds={() => [24, 200]} onDecline={() => setLite(true)} />
      <Suspense fallback={null}>
        <SceneContent pose={pose} lite={lite} />
        <Warmup onReady={onReady} />
      </Suspense>
    </Canvas>
  );
}
