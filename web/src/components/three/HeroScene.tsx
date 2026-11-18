"use client";

import { ContactShadows, Environment, Lightformer } from "@react-three/drei";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { Suspense, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import * as THREE from "three";
import { useAqx } from "@/lib/store";
import type { Network } from "@/lib/types";
import { Pipes, type PipeVisual } from "./Pipes";
import { applyLens, createLens, Tower, type LensUniforms } from "./Tower";

const TARGET = new THREE.Vector3(-8, 24.5, 6);
const CAMERA = new THREE.Vector3(-93, 15, 124);
/** Illustrative only: the pipe that carries the hero's leak marker. Nothing here is a live reading. */
const HERO_LEAK_PIPE = "P-07-D3";
const HERO_LEAK_GLOW = new THREE.Color("#f26257").multiplyScalar(0.9);

function LeakHint({ network }: { network: Network }) {
  const ring = useRef<THREE.Mesh>(null);
  const pos = network.pipes.find((p) => p.id === HERO_LEAK_PIPE)?.mid;
  useFrame((s) => {
    if (!ring.current) return;
    const u = (s.clock.elapsedTime * 0.55) % 1;
    ring.current.scale.setScalar(0.6 + u * 2.6);
    (ring.current.material as THREE.MeshBasicMaterial).opacity = 0.7 * (1 - u);
  });
  if (!pos) return null;
  return (
    <group position={pos}>
      <mesh>
        <sphereGeometry args={[0.42, 14, 10]} />
        <meshBasicMaterial color="#f26257" toneMapped={false} />
      </mesh>
      <mesh ref={ring} rotation-x={Math.PI / 2}>
        <torusGeometry args={[0.7, 0.045, 6, 40]} />
        <meshBasicMaterial color="#f26257" transparent opacity={0.7} toneMapped={false} depthWrite={false} />
      </mesh>
    </group>
  );
}

/**
 * The basement plant sits below street level, where no facade hides it. This depth-only sheet
 * stands in for the ground: it draws nothing, hides what is under it, and opens inside the lens.
 */
function Ground({ lens }: { lens: LensUniforms }) {
  const material = useMemo(() => {
    const m = new THREE.MeshBasicMaterial({ colorWrite: false });
    applyLens(m, lens);
    return m;
  }, [lens]);
  useEffect(() => () => material.dispose(), [material]);
  return (
    <mesh rotation-x={-Math.PI / 2} position={[18, -0.5, 4]} renderOrder={-1} material={material}>
      <planeGeometry args={[260, 200]} />
    </mesh>
  );
}

/** A point on Tower B's street front that the idle lens drifts around. */
const ANCHOR = new THREE.Vector3(-3, 23, 11.5);

interface Pointer {
  x: number;
  y: number;
  nx: number;
  ny: number;
  active: boolean;
}

/** A nominal hydraulic snapshot exported from the simulator, so the hero shows real modelled flow. */
function useNominalState(network: Network | null): PipeVisual {
  const [snap, setSnap] = useState<{ pipe_q: number[]; pipe_v: number[]; node_p: number[] } | null>(null);
  useEffect(() => {
    let alive = true;
    fetch("/data/nominal-state.json")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => alive && d?.pipe_q && setSnap(d))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);
  return useMemo(() => {
    const ok = snap && network && snap.pipe_q.length === network.pipes.length;
    return {
      q: ok ? snap.pipe_q : null,
      v: ok ? snap.pipe_v : null,
      nodeP: ok ? snap.node_p : null,
      closed: new Set(network?.valves.filter((v) => v.normal === "closed").map((v) => v.pipe) ?? []),
    };
  }, [snap, network]);
}

function Rig({
  lens,
  pointer,
  disc,
  ring,
  radius,
}: {
  lens: LensUniforms;
  pointer: RefObject<Pointer>;
  disc: RefObject<HTMLDivElement | null>;
  ring: RefObject<HTMLDivElement | null>;
  radius: number;
}) {
  const { camera, gl, size } = useThree();
  const cur = useRef(new THREE.Vector2(size.width * 0.52, size.height * 0.5));
  const yaw = useRef(0);
  const pitch = useRef(0);
  const v = useMemo(() => new THREE.Vector3(), []);
  const offset = useMemo(() => new THREE.Vector3().subVectors(CAMERA, TARGET), []);
  const sph = useMemo(() => new THREE.Spherical().setFromVector3(offset), [offset]);
  const still = useMemo(() => window.matchMedia("(prefers-reduced-motion: reduce)").matches, []);

  useFrame((state, delta) => {
    const dt = Math.min(delta, 0.05);
    const t = still ? 0 : state.clock.elapsedTime;
    const p = pointer.current;

    // gentle parallax, never an orbit: the page must stay scrollable
    yaw.current = THREE.MathUtils.damp(yaw.current, p.active ? p.nx * 0.05 : Math.sin(t * 0.13) * 0.025, 2.2, dt);
    pitch.current = THREE.MathUtils.damp(pitch.current, p.active ? p.ny * 0.018 : 0, 2.2, dt);
    v.setFromSphericalCoords(sph.radius, sph.phi + pitch.current, sph.theta + yaw.current).add(TARGET);
    camera.position.copy(v);
    camera.lookAt(TARGET);

    let tx: number;
    let ty: number;
    if (p.active) {
      tx = p.x;
      ty = p.y;
    } else {
      v.copy(ANCHOR);
      v.x += Math.sin(t * 0.27) * 9.5;
      v.y += Math.sin(t * 0.19 + 1.2) * 10.5;
      v.project(camera);
      tx = (v.x * 0.5 + 0.5) * size.width;
      ty = (-v.y * 0.5 + 0.5) * size.height;
    }
    cur.current.x = THREE.MathUtils.damp(cur.current.x, tx, p.active ? 9 : 2.4, dt);
    cur.current.y = THREE.MathUtils.damp(cur.current.y, ty, p.active ? 9 : 2.4, dt);

    const dpr = gl.getPixelRatio();
    lens.uLens.value.set(cur.current.x * dpr, (size.height - cur.current.y) * dpr);
    lens.uLensR.value = radius * dpr;
    const tf = `translate3d(${(cur.current.x - radius).toFixed(1)}px, ${(cur.current.y - radius).toFixed(1)}px, 0)`;
    if (disc.current) disc.current.style.transform = tf;
    if (ring.current) ring.current.style.transform = tf;
  });
  return null;
}

export default function HeroScene() {
  const network = useAqx((s) => s.network);
  const state = useNominalState(network);
  const lens = useMemo(() => createLens(), []);
  const glow = useMemo(() => new Map([[HERO_LEAK_PIPE, HERO_LEAK_GLOW]]), []);
  const wrap = useRef<HTMLDivElement>(null);
  const disc = useRef<HTMLDivElement>(null);
  const ring = useRef<HTMLDivElement>(null);
  const pointer = useRef<Pointer>({ x: 0, y: 0, nx: 0, ny: 0, active: false });
  const [radius, setRadius] = useState(150);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const fit = () => setRadius(Math.round(Math.min(178, Math.max(96, el.clientWidth * 0.15))));
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    const move = (e: PointerEvent) => {
      if (e.pointerType === "touch") return;
      const r = el.getBoundingClientRect();
      const x = e.clientX - r.left;
      const y = e.clientY - r.top;
      const inside = x >= 0 && y >= 0 && x <= r.width && y <= r.height;
      pointer.current = { x, y, nx: (x / r.width) * 2 - 1, ny: (y / r.height) * 2 - 1, active: inside };
    };
    const leave = () => (pointer.current.active = false);
    window.addEventListener("pointermove", move, { passive: true });
    document.addEventListener("pointerleave", leave);
    return () => {
      ro.disconnect();
      window.removeEventListener("pointermove", move);
      document.removeEventListener("pointerleave", leave);
    };
  }, []);

  const d = radius * 2;
  return (
    <div
      ref={wrap}
      className="absolute inset-0 overflow-hidden [mask-image:linear-gradient(to_right,transparent,black_9%)]"
      aria-hidden
    >
      {/* the lens interior: black, drawn beneath the canvas so the building only opens up inside it */}
      <div
        ref={disc}
        className="absolute left-0 top-0 rounded-full bg-night will-change-transform"
        style={{ width: d, height: d, opacity: ready ? 1 : 0, transition: "opacity 900ms ease-out" }}
      />
      <Canvas
        flat
        dpr={[1, 1.5]}
        gl={{ antialias: true, alpha: true, powerPreference: "high-performance" }}
        camera={{ fov: 30, near: 2, far: 900, position: CAMERA.toArray() }}
        onCreated={() => setReady(true)}
        className="!absolute inset-0"
        style={{ opacity: ready ? 1 : 0, transition: "opacity 1200ms ease-out" }}
      >
        <hemisphereLight args={["#ffffff", "#d6cfc0", 1.0]} />
        <directionalLight position={[-90, 110, 70]} intensity={1.7} color="#fffaf2" />
        <directionalLight position={[70, 40, -40]} intensity={0.35} color="#eef2f4" />
        <Suspense fallback={null}>
          <Environment resolution={64} frames={1}>
            <Lightformer form="rect" intensity={2.2} color="#fff6e8" position={[-40, 60, 80]} scale={[160, 90, 1]} />
            <Lightformer form="rect" intensity={0.8} color="#dfe8ee" position={[80, 30, 20]} scale={[90, 60, 1]} rotation-y={-Math.PI / 2} />
            <Lightformer form="rect" intensity={0.35} color="#c9c1b0" position={[0, -20, 0]} scale={[300, 300, 1]} rotation-x={Math.PI / 2} />
            {/* a pale horizon in front of the street facade, so the glazing carries a soft gradient */}
            <Lightformer form="rect" intensity={1.05} color="#d3dadd" position={[-40, 34, 240]} rotation-y={Math.PI} scale={[620, 150, 1]} />
          </Environment>
          <Ground lens={lens} />
          <Tower xray={false} lens={lens} structureAlways night shadows={false} />
          {network && <Pipes network={network} state={state} colorMode="pressure" radiusScale={1.75} glow={glow} />}
          {network && <LeakHint network={network} />}
          <ContactShadows position={[18, -0.44, 4]} scale={[104, 46]} far={12} blur={2.4} opacity={0.2} resolution={512} frames={1} color="#3a342a" />
        </Suspense>
        <Rig lens={lens} pointer={pointer} disc={disc} ring={ring} radius={radius} />
      </Canvas>
      {/* the lens rim and its caption ride above the canvas */}
      <div
        ref={ring}
        className="pointer-events-none absolute left-0 top-0 rounded-full border border-on-night/30 will-change-transform"
        style={{ width: d, height: d, opacity: ready ? 1 : 0, transition: "opacity 900ms ease-out" }}
      >
        <span className="absolute left-1/2 top-full mt-2.5 -translate-x-1/2 whitespace-nowrap border border-line bg-paper px-2 py-1 font-mono text-[10px] uppercase leading-none tracking-[0.12em] text-ink">
          X-ray · simulated network
        </span>
      </div>
    </div>
  );
}
