"use client";

import { Edges } from "@react-three/drei";
import { ThreeEvent } from "@react-three/fiber";
import { useLayoutEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import type { Selection } from "@/lib/store";
import type { Network, TwinState, Vec3 } from "@/lib/types";

const hex = (c: string) => new THREE.Color(c);
const COL = {
  valveOpen: hex("#a9a293"),
  valveNormallyClosed: hex("#57534a"),
  valveClosed: hex("#f2a04a"),
  valveOpened: hex("#7cc492"),
  sensor: hex("#f5f1e9"),
  sensorAlert: hex("#f2a04a"),
  point: hex("#6a665d"),
  pointRead: hex("#62c6e6"),
  demand: hex("#9d9788"),
  demandProtected: hex("#f5f1e9"),
  demandOut: hex("#f26257"),
  suspect: hex("#f2a04a"),
  truth: hex("#f26257"),
  white: hex("#ffffff"),
};

interface Marker {
  id: string;
  pos: Vec3;
  scale: number;
  color: THREE.Color;
}

interface MarkersProps {
  type: NonNullable<Selection>["type"];
  geometry: THREE.BufferGeometry;
  items: Marker[];
  rotation?: [number, number, number];
  onSelect: (s: Selection) => void;
  onHover: (s: Selection) => void;
}

/** One draw call per element family; each instance stays individually pickable. */
function Markers({ type, geometry, items, rotation, onSelect, onHover }: MarkersProps) {
  const ref = useRef<THREE.InstancedMesh>(null);
  const material = useMemo(() => new THREE.MeshBasicMaterial({ toneMapped: false }), []);
  const capacity = useMemo(() => Math.max(items.length, 1), [items.length]);

  useLayoutEffect(() => {
    const mesh = ref.current;
    if (!mesh) return;
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(...(rotation ?? [0, 0, 0])));
    const p = new THREE.Vector3();
    const s = new THREE.Vector3();
    items.forEach((it, i) => {
      m.compose(p.fromArray(it.pos), q, s.setScalar(it.scale));
      mesh.setMatrixAt(i, m);
      mesh.setColorAt(i, it.color);
    });
    mesh.count = items.length;
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    mesh.computeBoundingSphere();
  }, [items, rotation]);

  const at = (e: ThreeEvent<PointerEvent | MouseEvent>): Selection =>
    e.instanceId !== undefined && items[e.instanceId] ? { type, id: items[e.instanceId].id } : null;

  return (
    <instancedMesh
      ref={ref}
      key={capacity}
      args={[geometry, material, capacity]}
      frustumCulled={false}
      onPointerMove={(e) => {
        e.stopPropagation();
        onHover(at(e));
      }}
      onPointerOut={() => onHover(null)}
      onClick={(e) => {
        e.stopPropagation();
        onSelect(at(e));
      }}
    />
  );
}

interface ElementsProps {
  network: Network;
  twin: TwinState | null;
  layers: { valves: boolean; sensors: boolean; points: boolean };
  level: string | null;
  selection: Selection;
  hover: Selection;
  /** valves named by the intervention under review */
  planTargets: Set<string>;
  truthId: string | null;
  onSelect: (s: Selection) => void;
  onHover: (s: Selection) => void;
}

export function Elements({ network, twin, layers, level, selection, hover, planTargets, truthId, onSelect, onHover }: ElementsProps) {
  const geo = useMemo(
    () => ({
      valve: new THREE.OctahedronGeometry(0.21, 0),
      prv: new THREE.ConeGeometry(0.2, 0.42, 6),
      sensor: new THREE.SphereGeometry(0.26, 14, 10),
      point: new THREE.SphereGeometry(0.11, 8, 6),
      demand: new THREE.BoxGeometry(0.34, 0.34, 0.34),
    }),
    [],
  );

  const showPoints = layers.points;
  const markers = useMemo(() => {
    const is = (type: string, id: string) => selection?.type === type && selection.id === id;
    const hov = (type: string, id: string) => hover?.type === type && hover.id === id;
    const off = (lv: string | null) => !!level && lv !== level;
    const emphasise = (type: string, id: string, base: THREE.Color, scale: number): [THREE.Color, number] =>
      is(type, id) ? [COL.white, scale * 1.7] : hov(type, id) ? [COL.white, scale * 1.35] : [base, scale];

    const valves: Marker[] = [];
    const prvs: Marker[] = [];
    for (const v of network.valves) {
      if (off(v.level)) continue;
      const state = twin?.valves[v.id] ?? v.normal;
      let base = COL.valveOpen;
      let scale = 1;
      if (v.type === "prv") base = COL.valveOpen;
      else if (state === "closed" && v.normal === "closed") base = COL.valveNormallyClosed;
      else if (state === "closed") [base, scale] = [COL.valveClosed, 1.5];
      else if (state === "open" && v.normal === "closed") [base, scale] = [COL.valveOpened, 1.5];
      if (planTargets.has(v.id)) [base, scale] = [COL.white, 1.75];
      const [color, s] = emphasise("valve", v.id, base, scale);
      (v.type === "prv" ? prvs : valves).push({ id: v.id, pos: v.pos, scale: s, color });
    }

    const sensors: Marker[] = [];
    const points: Marker[] = [];
    const measured = new Set(twin?.measured_points ?? []);
    for (const sn of network.sensors) {
      if (off(sn.level) && sn.mode === "on_demand") continue;
      if (sn.mode === "telemetry") {
        const z = twin?.telemetry[sn.id]?.z ?? 0;
        const alert = Math.abs(z) >= 3;
        const [color, s] = emphasise("sensor", sn.id, alert ? COL.sensorAlert : COL.sensor, alert ? 1.35 : 1);
        sensors.push({ id: sn.id, pos: sn.pos, scale: s, color });
      } else {
        const read = measured.has(sn.id);
        if (!read && !showPoints && !is("sensor", sn.id)) continue;
        const [color, s] = emphasise("sensor", sn.id, read ? COL.pointRead : COL.point, read ? 2.1 : 1);
        points.push({ id: sn.id, pos: sn.pos, scale: s, color });
      }
    }

    const nodeIndex = new Map(network.nodes.map((n, i) => [n.id, i]));
    const pMin = network.hydraulics.constraints.min_service_pressure_m;
    const demands: Marker[] = [];
    for (const n of network.nodes) {
      if (n.kind !== "demand" || off(n.level)) continue;
      const p = twin ? twin.node_p[nodeIndex.get(n.id)!] : null;
      let base = n.demand?.protected ? COL.demandProtected : COL.demand;
      let scale = n.demand?.protected ? 1.25 : 1;
      if (p !== null && p < pMin) [base, scale] = [COL.demandOut, 1.4];
      const prob = twin?.suspects[n.id];
      if (prob && prob > 0.02) [base, scale] = [COL.suspect, 1.3 + prob];
      if (truthId === n.id) [base, scale] = [COL.truth, 2];
      const [color, s] = emphasise("node", n.id, base, scale);
      demands.push({ id: n.id, pos: n.pos, scale: s, color });
    }
    return { valves, prvs, sensors, points, demands };
  }, [network, twin, showPoints, level, selection, hover, planTargets, truthId]);

  return (
    <group>
      {layers.valves && (
        <>
          <Markers type="valve" geometry={geo.valve} items={markers.valves} onSelect={onSelect} onHover={onHover} />
          <Markers type="valve" geometry={geo.prv} items={markers.prvs} rotation={[0, 0, -Math.PI / 2]} onSelect={onSelect} onHover={onHover} />
        </>
      )}
      {layers.sensors && (
        <Markers type="sensor" geometry={geo.sensor} items={markers.sensors} onSelect={onSelect} onHover={onHover} />
      )}
      <Markers type="sensor" geometry={geo.point} items={markers.points} onSelect={onSelect} onHover={onHover} />
      <Markers type="node" geometry={geo.demand} items={markers.demands} onSelect={onSelect} onHover={onHover} />
    </group>
  );
}

/** Basement plant room: break tank, booster pump and the room outline. */
export function Plant({
  network,
  twin,
  selection,
  onSelect,
  onHover,
}: {
  network: Network;
  twin: TwinState | null;
  selection: Selection;
  onSelect: (s: Selection) => void;
  onHover: (s: Selection) => void;
}) {
  const pump = network.pumps[0];
  const tank = network.nodes.find((n) => n.kind === "reservoir");
  if (!pump || !tank) return null;
  const pumpSel = selection?.type === "pump";
  const tankSel = selection?.type === "node" && selection.id === tank.id;
  const running = (twin?.pump.flow_lps ?? 0) > 0.001;
  const floor = -4.0;
  const level = tank.head ?? -1.8;
  const pick = (s: Selection) => ({
    onClick: (e: ThreeEvent<MouseEvent>) => {
      e.stopPropagation();
      onSelect(s);
    },
    onPointerOver: (e: ThreeEvent<PointerEvent>) => {
      e.stopPropagation();
      onHover(s);
    },
    onPointerOut: () => onHover(null),
  });

  return (
    <group>
      {/* plant room outline */}
      <mesh position={[9, -2.1, -4.2]} raycast={() => {}}>
        <boxGeometry args={[17.4, 3.8, 11.5]} />
        <meshBasicMaterial transparent opacity={0} depthWrite={false} />
        <Edges color="#f5f1e9" transparent opacity={0.22} />
      </mesh>

      {/* break tank */}
      <group position={[tank.pos[0] - 0.4, 0, tank.pos[2]]} {...pick({ type: "node", id: tank.id })}>
        <mesh position={[0, (floor + level) / 2, 0]}>
          <boxGeometry args={[3.2, level - floor, 4.2]} />
          <meshBasicMaterial color="#62c6e6" transparent opacity={0.16} depthWrite={false} toneMapped={false} />
        </mesh>
        <mesh position={[0, floor + 1.35, 0]}>
          <boxGeometry args={[3.3, 2.7, 4.3]} />
          <meshBasicMaterial transparent opacity={tankSel ? 0.12 : 0.03} color="#f5f1e9" depthWrite={false} toneMapped={false} />
          <Edges color={tankSel ? "#ffffff" : "#d9d2c2"} transparent opacity={tankSel ? 0.95 : 0.5} />
        </mesh>
      </group>

      {/* booster pump: motor, casing, base */}
      <group position={pump.pos} {...pick({ type: "pump", id: pump.id })}>
        <mesh rotation-z={Math.PI / 2} position={[0.35, 0, 0]}>
          <cylinderGeometry args={[0.36, 0.36, 1.1, 16]} />
          <meshBasicMaterial color={pumpSel ? "#ffffff" : running ? "#d9d2c2" : "#7a756a"} toneMapped={false} />
        </mesh>
        <mesh rotation-z={Math.PI / 2} position={[-0.45, 0, 0]}>
          <cylinderGeometry args={[0.52, 0.52, 0.42, 20]} />
          <meshBasicMaterial color={pumpSel ? "#ffffff" : running ? "#62c6e6" : "#57534a"} toneMapped={false} />
        </mesh>
        <mesh position={[0, -0.62, 0]}>
          <boxGeometry args={[1.9, 0.18, 0.9]} />
          <meshBasicMaterial color="#57534a" toneMapped={false} />
        </mesh>
      </group>
    </group>
  );
}
