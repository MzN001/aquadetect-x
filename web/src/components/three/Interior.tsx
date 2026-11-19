"use client";

// What the building has besides its pipes:
//  - in X-ray, only water: the outlets each fixture group feeds (basins and taps, the ablution taps,
//    the safety shower), where the network's water is drawn off;
//  - in the normal view, two lift cars travelling floor to floor in the glazed core between the
//    towers, and solar panels on both roofs.
// All of it is a few instanced meshes, mounted from the start so the scene's warm-up compiles their
// shaders, and only shown or hidden afterwards.
import { useFrame } from "@react-three/fiber";
import { useLayoutEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import type { Network, Vec3 } from "@/lib/types";

const CORE_X = 17.875;
const CORE_HALF = 1.6;
/** the two wings' plates, from building.json (Tower B, then Tower A beyond the core) */
const WINGS: [number, number][] = [
  [-17.875, CORE_X - CORE_HALF],
  [CORE_X + CORE_HALF, 53.625],
];

type Part = "basin" | "tap";
/** water outlets by use: part, offset (x along the wall, y above the floor, z out from the wall), size */
const OUTLETS: Record<string, [Part, Vec3, Vec3][]> = {
  washroom: [-0.9, 0, 0.9].flatMap((x) => [
    ["basin", [x, 0.82, 0.3], [0.5, 0.14, 0.4]],
    ["tap", [x, 0.98, 0.08], [0.05, 0.2, 0.05]],
  ] as [Part, Vec3, Vec3][]),
  pantry: [
    ["basin", [0, 0.9, 0.3], [0.55, 0.14, 0.42]],
    ["tap", [0, 1.06, 0.08], [0.05, 0.22, 0.05]],
  ],
  lab: [-0.7, 0.7].flatMap((x) => [
    ["basin", [x, 0.9, 0.32], [0.45, 0.16, 0.4]],
    ["tap", [x, 1.1, 0.1], [0.05, 0.3, 0.05]],
  ] as [Part, Vec3, Vec3][]),
  kitchen: [-0.6, 0.6].flatMap((x) => [
    ["basin", [x, 0.9, 0.35], [0.7, 0.2, 0.5]],
    ["tap", [x, 1.1, 0.1], [0.06, 0.32, 0.06]],
  ] as [Part, Vec3, Vec3][]),
  ablution: [
    ["basin", [0, 0.45, 0.28], [2.6, 0.1, 0.34]],
    ...[-1.05, -0.35, 0.35, 1.05].map((x) => ["tap", [x, 0.62, 0.08], [0.05, 0.18, 0.05]] as [Part, Vec3, Vec3]),
  ],
  safety: [
    ["tap", [0, 1.15, 0], [0.07, 2.3, 0.07]],
    ["basin", [0, 2.3, 0], [0.55, 0.06, 0.55]],
    ["basin", [0.55, 1.0, 0.25], [0.32, 0.12, 0.28]],
  ],
  roof: [["tap", [0, 0.5, 0], [0.12, 1.0, 0.12]]],
};

interface Outlet {
  part: Part;
  pos: Vec3;
  size: Vec3;
}

function outletsOf(network: Network): Outlet[] {
  const levels = new Map(network.levels.map((l) => [l.id, l]));
  const out: Outlet[] = [];
  for (const n of network.nodes) {
    if (n.kind !== "demand" || !n.demand) continue;
    const lv = n.level ? levels.get(n.level) : undefined;
    const floor = lv ? lv.elevation : n.pos[1] - 0.7;
    // outlets stand against the wall towards the nearer facade, a metre out from the feed point
    const back = n.pos[2] >= 0 ? 1 : -1;
    for (const [part, [ox, oy, oz], size] of OUTLETS[n.demand.category] ?? []) {
      out.push({ part, pos: [n.pos[0] + ox, floor + oy, n.pos[2] + back * (1.0 - oz)], size });
    }
  }
  return out;
}

const unitBox = new THREE.BoxGeometry(1, 1, 1);
const m4 = new THREE.Matrix4();
const q0 = new THREE.Quaternion();
const v3 = new THREE.Vector3();
const s3 = new THREE.Vector3();

/** Basins and taps at every fixture group, shown in X-ray. */
function Outlets({ network, visible }: { network: Network; visible: boolean }) {
  const all = useMemo(() => outletsOf(network), [network]);
  const basins = useMemo(() => all.filter((o) => o.part === "basin"), [all]);
  const taps = useMemo(() => all.filter((o) => o.part === "tap"), [all]);
  const basinRef = useRef<THREE.InstancedMesh>(null);
  const tapRef = useRef<THREE.InstancedMesh>(null);
  useLayoutEffect(() => {
    for (const [ref, list] of [
      [basinRef, basins],
      [tapRef, taps],
    ] as const) {
      const m = ref.current;
      if (!m) continue;
      list.forEach((o, i) => {
        m4.compose(v3.set(...o.pos), q0, s3.set(...o.size));
        m.setMatrixAt(i, m4);
      });
      m.instanceMatrix.needsUpdate = true;
    }
  }, [basins, taps]);
  return (
    <group visible={visible}>
      <instancedMesh ref={basinRef} args={[unitBox, undefined, basins.length]} raycast={() => null} frustumCulled={false}>
        <meshBasicMaterial color="#dff6ff" transparent opacity={0.92} toneMapped={false} />
      </instancedMesh>
      <instancedMesh ref={tapRef} args={[unitBox, undefined, taps.length]} raycast={() => null} frustumCulled={false}>
        <meshBasicMaterial color="#7dd3fc" toneMapped={false} />
      </instancedMesh>
    </group>
  );
}

/** Two lift cars in the glazed core, travelling floor to floor and waiting at each stop. */
function Lifts({ network, visible }: { network: Network; visible: boolean }) {
  const floors = useMemo(() => network.levels.map((l) => l.elevation), [network]);
  const cars = useRef<THREE.Group[]>([]);
  // each car follows its own fixed tour of stops; position comes from the clock, so no state is kept
  const tours = useMemo(() => [[0, 6, 2, 11, 4, 9, 0, 7], [11, 3, 8, 0, 5, 10, 1, 6]], []);
  useFrame(({ clock }) => {
    if (!visible) return;
    const t = clock.elapsedTime;
    tours.forEach((tour, c) => {
      const car = cars.current[c];
      if (!car) return;
      // a leg: wait 2.6 s at a stop, then travel to the next at 2.4 m/s
      let time = (t + c * 7.3) % tourDuration(tour, floors);
      for (let i = 0; i < tour.length; i++) {
        const a = floors[tour[i]];
        const b = floors[tour[(i + 1) % tour.length]];
        const travel = Math.abs(b - a) / 2.4;
        if (time < 2.6) {
          car.position.y = a;
          return;
        }
        time -= 2.6;
        if (time < travel) {
          const k = time / travel;
          car.position.y = a + (b - a) * (k * k * (3 - 2 * k));
          return;
        }
        time -= travel;
      }
    });
  });
  return (
    <group visible={visible}>
      {[CORE_X - 0.7, CORE_X + 0.7].map((x, i) => (
        <group key={x} ref={(g) => void (g && (cars.current[i] = g))} position={[x, 0, 0]}>
          <mesh position={[0, 1.2, 0]} raycast={() => null}>
            <boxGeometry args={[1.15, 2.3, 1.5]} />
            <meshStandardMaterial color="#2a2118" emissive="#ffcf8a" emissiveIntensity={1.1} toneMapped={false} />
          </mesh>
        </group>
      ))}
    </group>
  );
}

function tourDuration(tour: number[], floors: number[]) {
  let d = 0;
  for (let i = 0; i < tour.length; i++) d += 2.6 + Math.abs(floors[tour[(i + 1) % tour.length]] - floors[tour[i]]) / 2.4;
  return d;
}

/** Solar panels on both roofs, around each roof's plant enclosure, tilted towards the street. */
function RoofSolar({ roofY, visible }: { roofY: number; visible: boolean }) {
  const ref = useRef<THREE.InstancedMesh>(null);
  const spots = useMemo(() => {
    const out: Vec3[] = [];
    for (const [x0, x1] of WINGS) {
      const cx = (x0 + x1) / 2;
      const rows = (xa: number, xb: number, za: number, zb: number) => {
        for (let z = za; z <= zb; z += 2.1) for (let x = xa; x <= xb; x += 1.08) out.push([x, roofY + 0.55, z]);
      };
      rows(x0 + 1.4, cx - 9.0, -9.4, 7.6);
      rows(cx + 9.0, x1 - 1.4, -9.4, 7.6);
      rows(cx - 7.6, cx + 7.6, 4.1, 7.6);
    }
    return out;
  }, [roofY]);
  useLayoutEffect(() => {
    const m = ref.current;
    if (!m) return;
    const tilt = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -0.22);
    spots.forEach((p, i) => {
      m4.compose(v3.set(...p), tilt, s3.set(1.0, 0.05, 1.7));
      m.setMatrixAt(i, m4);
    });
    m.instanceMatrix.needsUpdate = true;
  }, [spots]);
  return (
    <instancedMesh ref={ref} args={[unitBox, undefined, spots.length]} visible={visible} castShadow raycast={() => null}>
      <meshStandardMaterial color="#17284a" metalness={0.55} roughness={0.2} envMapIntensity={1.5} />
    </instancedMesh>
  );
}

/** ?interior=0 leaves all of this out, ?interior=outlets,lifts keeps only those parts (for profiling) */
const PARTS = (() => {
  const v = typeof window !== "undefined" ? new URLSearchParams(window.location.search).get("interior") : null;
  if (v === null) return null;
  return new Set(v.split(","));
})();
const on = (part: string) => !PARTS || PARTS.has(part);

export function Interior({ network, xray }: { network: Network; xray: boolean }) {
  const roofY = useMemo(() => {
    const top = network.levels[network.levels.length - 1];
    return top.elevation + top.height;
  }, [network]);
  return (
    <>
      {on("outlets") && <Outlets network={network} visible={xray} />}
      {on("lifts") && <Lifts network={network} visible={!xray} />}
      {on("solar") && <RoofSolar roofY={roofY} visible={!xray} />}
    </>
  );
}
