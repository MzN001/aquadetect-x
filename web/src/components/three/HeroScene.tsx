"use client";

import { ContactShadows, Environment } from "@react-three/drei";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { Suspense, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import * as THREE from "three";
import { createSkyMaterial, rng, SUN_POSITION, TONE_MAPPING } from "./scenery";
import { Tower } from "./Tower";
import { ShadeTrees, type TreeSpot } from "./Vegetation";

const TARGET = new THREE.Vector3(-8, 24.5, 6);
const CAMERA = new THREE.Vector3(-93, 15, 124);

/** Shade trees along the street front, as in the university's photograph; the entrance stays clear. */
const TREES: TreeSpot[] = (() => {
  const r = rng(5);
  return [-27, -18, -9, 0, 33, 42, 51, 60].map((x) => ({ x, z: 21.5, h: 2.6 + r() * 0.6, s: 1.05 + r() * 0.25, rot: r() * Math.PI * 2, tone: r() }));
})();

interface Pointer {
  nx: number;
  ny: number;
  active: boolean;
}

/** A slow drift, and a little parallax under the mouse. Never an orbit: the page must stay scrollable. */
function Rig({ pointer }: { pointer: RefObject<Pointer> }) {
  const { camera } = useThree();
  const yaw = useRef(0);
  const pitch = useRef(0);
  const v = useMemo(() => new THREE.Vector3(), []);
  const sph = useMemo(() => new THREE.Spherical().setFromVector3(new THREE.Vector3().subVectors(CAMERA, TARGET)), []);
  const still = useMemo(() => window.matchMedia("(prefers-reduced-motion: reduce)").matches, []);

  useFrame((state, delta) => {
    const dt = Math.min(delta, 0.05);
    const t = still ? 0 : state.clock.elapsedTime;
    const p = pointer.current;
    yaw.current = THREE.MathUtils.damp(yaw.current, p.active ? p.nx * 0.05 : Math.sin(t * 0.13) * 0.025, 2.2, dt);
    pitch.current = THREE.MathUtils.damp(pitch.current, p.active ? p.ny * 0.018 : 0, 2.2, dt);
    v.setFromSphericalCoords(sph.radius, sph.phi + pitch.current, sph.theta + yaw.current).add(TARGET);
    camera.position.copy(v);
    camera.lookAt(TARGET);
  });
  return null;
}

function SkyReflections() {
  const sky = useMemo(() => createSkyMaterial(), []);
  useEffect(() => () => sky.dispose(), [sky]);
  return (
    <Environment resolution={256} frames={1}>
      <mesh material={sky} scale={100}>
        <sphereGeometry args={[1, 48, 24]} />
      </mesh>
    </Environment>
  );
}

/** The landing page's building: Baniyas Tower B in daylight, standing on the page. */
export default function HeroScene() {
  const wrap = useRef<HTMLDivElement>(null);
  const pointer = useRef<Pointer>({ nx: 0, ny: 0, active: false });
  const [ready, setReady] = useState(false);

  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const move = (e: PointerEvent) => {
      if (e.pointerType === "touch") return;
      const r = el.getBoundingClientRect();
      const x = e.clientX - r.left;
      const y = e.clientY - r.top;
      const inside = x >= 0 && y >= 0 && x <= r.width && y <= r.height;
      pointer.current = { nx: (x / r.width) * 2 - 1, ny: (y / r.height) * 2 - 1, active: inside };
    };
    const leave = () => (pointer.current.active = false);
    window.addEventListener("pointermove", move, { passive: true });
    document.addEventListener("pointerleave", leave);
    return () => {
      window.removeEventListener("pointermove", move);
      document.removeEventListener("pointerleave", leave);
    };
  }, []);

  return (
    <div
      ref={wrap}
      className="absolute inset-0 overflow-hidden [mask-image:linear-gradient(to_right,transparent,black_9%)]"
      aria-hidden
    >
      <Canvas
        dpr={[1, 1.75]}
        gl={{ antialias: true, alpha: true, powerPreference: "high-performance", toneMapping: TONE_MAPPING, toneMappingExposure: 1 }}
        camera={{ fov: 30, near: 2, far: 900, position: CAMERA.toArray() }}
        onCreated={() => setReady(true)}
        className="!absolute inset-0"
        style={{ opacity: ready ? 1 : 0, transition: "opacity 1200ms ease-out" }}
      >
        <hemisphereLight args={["#cfe2f7", "#d6c49e", 0.62]} />
        <directionalLight position={SUN_POSITION} intensity={3.0} color="#fff4e3" />
        <directionalLight position={[70, 40, -40]} intensity={0.45} color="#d9e6f5" />
        <Suspense fallback={null}>
          <SkyReflections />
          <Tower xray={false} shadows={false} />
          <ShadeTrees spots={TREES} groundY={-0.45} shadows={false} />
          <ContactShadows position={[18, -0.44, 6]} scale={[150, 70]} far={14} blur={2.2} opacity={0.32} resolution={1024} frames={1} color="#1d2836" />
        </Suspense>
        <Rig pointer={pointer} />
      </Canvas>
    </div>
  );
}
