"use client";

import { useFrame } from "@react-three/fiber";
import { useEffect, useLayoutEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { patchCutawayPerInstance } from "./scenery";

/** A parked car: position on the street, heading, paint. */
export interface CarSpot {
  x: number;
  z: number;
  heading: number;
  paint: number;
}

/** Gulf car parks run white and silver, with a few darker and coloured cars between. */
const PAINTS = ["#f4f4f2", "#f4f4f2", "#eceeef", "#c4c8cc", "#a9afb5", "#2b2f33", "#6b7178", "#8a1f22", "#24426b", "#e9e4d8"].map(
  (c) => new THREE.Color(c),
);

function shade(g: THREE.BufferGeometry, v: number) {
  const n = g.attributes.position.count;
  g.setAttribute("color", new THREE.BufferAttribute(new Float32Array(n * 3).fill(v), 3));
  return g;
}

/** A low-detail saloon: painted body, dark glasshouse with a raked windscreen, four wheels. */
function carGeometry() {
  const body = new THREE.BoxGeometry(4.6, 0.72, 1.84);
  body.translate(0, 0.62, 0);
  const cabin = new THREE.BoxGeometry(2.5, 0.62, 1.66);
  const p = cabin.attributes.position;
  for (let i = 0; i < p.count; i++) {
    // pull the roof in at front and back so the windows rake like a real glasshouse
    if (p.getY(i) > 0) p.setX(i, p.getX(i) * 0.74 - 0.1);
  }
  cabin.translate(-0.15, 1.29, 0);
  const parts = [shade(body, 1), shade(cabin, 0.13)];
  for (const [x, z] of [
    [1.45, 0.82],
    [1.45, -0.82],
    [-1.45, 0.82],
    [-1.45, -0.82],
  ]) {
    const w = new THREE.CylinderGeometry(0.34, 0.34, 0.26, 12);
    w.rotateX(Math.PI / 2);
    w.translate(x, 0.34, z);
    parts.push(shade(w, 0.06));
  }
  const g = mergeGeometries(parts, false)!;
  g.deleteAttribute("uv");
  return g;
}

export function Cars({ spots, groundY, night = false }: { spots: CarSpot[]; groundY: number; night?: boolean }) {
  const mesh = useRef<THREE.InstancedMesh>(null);
  const k = useRef(night ? 1 : 0);
  const geo = useMemo(() => carGeometry(), []);
  const mat = useMemo(() => {
    const m = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.32, metalness: 0.45, envMapIntensity: 1.1 });
    m.onBeforeCompile = patchCutawayPerInstance;
    m.customProgramCacheKey = () => "aqx-cutaway-per-instance";
    return m;
  }, []);
  useEffect(() => () => geo.dispose(), [geo]);
  useEffect(() => () => mat.dispose(), [mat]);

  useLayoutEffect(() => {
    const c = mesh.current;
    if (!c) return;
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const up = new THREE.Vector3(0, 1, 0);
    const p = new THREE.Vector3();
    const one = new THREE.Vector3(1, 1, 1);
    spots.forEach((s, i) => {
      m.compose(p.set(s.x, groundY, s.z), q.setFromAxisAngle(up, s.heading), one);
      c.setMatrixAt(i, m);
      c.setColorAt(i, PAINTS[s.paint % PAINTS.length]);
    });
    c.count = spots.length;
    c.instanceMatrix.needsUpdate = true;
    if (c.instanceColor) c.instanceColor.needsUpdate = true;
    c.computeBoundingSphere();
  }, [spots, groundY]);

  useFrame((_, dt) => {
    k.current = THREE.MathUtils.damp(k.current, night ? 1 : 0, 3.2, Math.min(dt, 0.05));
    if (mesh.current) mesh.current.visible = k.current < 0.5;
  });

  const capacity = Math.max(1, spots.length);
  return <instancedMesh key={capacity} ref={mesh} args={[geo, mat, capacity]} castShadow receiveShadow raycast={() => {}} />;
}
