"use client";

import { Billboard, Html } from "@react-three/drei";
import { useFrame } from "@react-three/fiber";
import { useMemo, useRef } from "react";
import * as THREE from "three";
import { pct, signed } from "@/lib/format";
import type { Vec3 } from "@/lib/types";

const WARN = new THREE.Color("#f2a04a");
const FAULT = new THREE.Color("#ff5a4f");

/** One sonar ring: a disc edge that grows and fades, over and over, offset in time by `phase`. */
function Ping({ radius, color, phase, speed = 0.7 }: { radius: number; color: THREE.Color; phase: number; speed?: number }) {
  const ref = useRef<THREE.Mesh>(null);
  const mat = useMemo(
    () => new THREE.MeshBasicMaterial({ color: color.clone().multiplyScalar(2.2), transparent: true, depthWrite: false, toneMapped: false, side: THREE.DoubleSide }),
    [color],
  );
  useFrame((s) => {
    const u = (s.clock.elapsedTime * speed + phase) % 1;
    if (ref.current) ref.current.scale.setScalar(radius * (0.35 + u * 1.15));
    mat.opacity = 0.9 * (1 - u) * (1 - u);
  });
  return (
    <mesh ref={ref} material={mat} raycast={() => {}}>
      <ringGeometry args={[0.86, 1, 48]} />
    </mesh>
  );
}

export interface Suspect {
  id: string;
  p: number;
  pos: Vec3;
  label: string;
}

/**
 * Where the agents are looking: a pulsing ring on each candidate they still believe in, sized by its
 * probability. Only the agents' belief is drawn; the hidden truth never is.
 */
export function SearchRings({ suspects }: { suspects: Suspect[] }) {
  const top = suspects[0]?.p ?? 1;
  return (
    <group>
      {suspects.map((s, i) => {
        const r = 0.7 + 1.1 * Math.sqrt(s.p / top);
        return (
          <Billboard key={s.id} position={s.pos}>
            <Ping radius={r} color={WARN} phase={0} speed={i === 0 ? 0.9 : 0.6} />
            <Ping radius={r} color={WARN} phase={0.5} speed={i === 0 ? 0.9 : 0.6} />
            {i > 0 && (
              <Html center zIndexRange={[20, 0]} style={{ pointerEvents: "none" }}>
                <span className="num whitespace-nowrap rounded-full bg-[#0f1c30]/85 px-1.5 py-0.5 text-[10px] text-[#f2a04a] ring-1 ring-[#f2a04a]/50">
                  {pct(s.p)}
                </span>
              </Html>
            )}
          </Billboard>
        );
      })}
    </group>
  );
}

export interface Callout {
  id: string;
  label: string;
  z: number;
  pos: Vec3;
}

/** The sensors that raised the alarm, each with how far it read from what the model expected. */
export function SensorCallouts({ items }: { items: Callout[] }) {
  return (
    <group>
      {items.map((c) => (
        <group key={c.id} position={c.pos}>
          <Billboard>
            <Ping radius={0.9} color={WARN} phase={0.2} speed={1.1} />
          </Billboard>
          <Html position={[0, 0.9, 0]} zIndexRange={[25, 0]} style={{ pointerEvents: "none" }}>
            <div className="-translate-x-1/2 -translate-y-full whitespace-nowrap rounded-md border border-[#f2a04a]/70 bg-[#0f1c30]/90 px-2 py-1 shadow-[0_8px_18px_-10px_rgb(0_0_0/0.6)]">
              <p className="text-[10.5px] leading-tight text-[#eef4fb]">{c.label}</p>
              <p className="num text-[11px] font-medium leading-tight text-[#f2a04a]">{signed(c.z, 1)}σ from expected</p>
            </div>
          </Html>
        </group>
      ))}
    </group>
  );
}

/** The revealed leak: a bright core inside a translucent bubble, a spray of droplets and a widening ring. */
export function LeakBurst({ pos }: { pos: Vec3 }) {
  const drops = useRef<THREE.InstancedMesh>(null);
  const core = useRef<THREE.Mesh>(null);
  const bubble = useRef<THREE.Mesh>(null);
  const m = useMemo(() => new THREE.Matrix4(), []);
  const seeds = useMemo(
    () => Array.from({ length: 42 }, (_, i) => ({ a: (i / 42) * Math.PI * 2 + (i % 3) * 0.4, o: (i * 0.137) % 1, up: 0.6 + ((i * 7) % 5) * 0.18, r: 0.6 + ((i * 3) % 4) * 0.25 })),
    [],
  );
  const mats = useMemo(
    () => ({
      core: new THREE.MeshBasicMaterial({ color: FAULT.clone().multiplyScalar(3), toneMapped: false }),
      bubble: new THREE.MeshBasicMaterial({ color: FAULT.clone().multiplyScalar(1.3), transparent: true, opacity: 0.16, depthWrite: false, toneMapped: false }),
      drop: new THREE.MeshBasicMaterial({ color: new THREE.Color("#9fe3ff").multiplyScalar(2.2), toneMapped: false }),
    }),
    [],
  );

  useFrame((s) => {
    const t = s.clock.elapsedTime;
    if (core.current) core.current.scale.setScalar(0.32 + 0.08 * Math.sin(t * 6));
    if (bubble.current) bubble.current.scale.setScalar(1.25 + 0.12 * Math.sin(t * 2.2));
    const mesh = drops.current;
    if (!mesh) return;
    seeds.forEach((d, i) => {
      // each droplet leaves the pipe on a short arc and falls away
      const u = (t * 0.85 + d.o) % 1;
      const r = 0.2 + u * d.r * 1.6;
      const y = d.up * u * 2.2 - 3.6 * u * u;
      const sc = 0.9 - u * 0.6;
      m.makeScale(sc, sc, sc);
      m.setPosition(pos[0] + Math.cos(d.a) * r, pos[1] + y, pos[2] + Math.sin(d.a) * r);
      mesh.setMatrixAt(i, m);
    });
    mesh.instanceMatrix.needsUpdate = true;
  });

  return (
    <group>
      <mesh ref={core} position={pos} material={mats.core} raycast={() => {}}>
        <sphereGeometry args={[1, 18, 14]} />
      </mesh>
      <mesh ref={bubble} position={pos} material={mats.bubble} raycast={() => {}}>
        <sphereGeometry args={[1, 24, 18]} />
      </mesh>
      <Billboard position={pos}>
        <Ping radius={2.2} color={FAULT} phase={0} speed={0.55} />
        <Ping radius={2.2} color={FAULT} phase={0.5} speed={0.55} />
      </Billboard>
      <instancedMesh ref={drops} args={[undefined, mats.drop, seeds.length]} frustumCulled={false} raycast={() => {}}>
        <sphereGeometry args={[0.07, 6, 5]} />
      </instancedMesh>
    </group>
  );
}
