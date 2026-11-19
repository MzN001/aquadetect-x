"use client";

import { useFrame } from "@react-three/fiber";
import { useEffect, useLayoutEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { patchCutawayPerInstance } from "./scenery";
import type { LampSpot } from "./streets";
import { glowTexture } from "./textures";

const POLE_H = 8.2;
const ARM = 1.9;

function lampGeometry() {
  const pole = new THREE.CylinderGeometry(0.075, 0.11, POLE_H, 8);
  pole.translate(0, POLE_H / 2, 0);
  const base = new THREE.CylinderGeometry(0.2, 0.24, 0.5, 8);
  base.translate(0, 0.25, 0);
  const arm = new THREE.BoxGeometry(ARM, 0.07, 0.07);
  arm.translate(ARM / 2, POLE_H - 0.1, 0);
  const g = mergeGeometries([pole, base, arm].map((p) => (p.deleteAttribute("uv"), p)), false)!;
  return g;
}

function headGeometry() {
  const g = new THREE.BoxGeometry(0.78, 0.14, 0.3);
  g.translate(ARM, POLE_H - 0.2, 0);
  g.deleteAttribute("uv");
  return g;
}

/**
 * Street lamps along the arterials. By day they are grey poles; at dusk the heads light up and each
 * throws a soft pool of light on the pavement below it.
 */
export function StreetLamps({ spots, groundY, glow, night }: { spots: LampSpot[]; groundY: number; glow: number; night: boolean }) {
  const poles = useRef<THREE.InstancedMesh>(null);
  const heads = useRef<THREE.InstancedMesh>(null);
  const pools = useRef<THREE.InstancedMesh>(null);
  const group = useRef<THREE.Group>(null);
  const k = useRef(night ? 1 : 0);
  const lit = useRef(glow);

  const geo = useMemo(() => ({ pole: lampGeometry(), head: headGeometry(), pool: new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2) }), []);
  const tex = useMemo(() => glowTexture(), []);
  const mats = useMemo(() => {
    const pole = new THREE.MeshStandardMaterial({ color: "#8e959e", roughness: 0.45, metalness: 0.6 });
    const head = new THREE.MeshStandardMaterial({ color: "#d7dbe0", roughness: 0.4, metalness: 0.3, emissive: new THREE.Color("#ffc983"), emissiveIntensity: 0 });
    for (const m of [pole, head]) {
      m.onBeforeCompile = patchCutawayPerInstance;
      m.customProgramCacheKey = () => "aqx-cutaway-per-instance";
    }
    const pool = new THREE.MeshBasicMaterial({ map: tex, color: "#ffb866", transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false });
    return { pole, head, pool };
  }, [tex]);
  useEffect(
    () => () => {
      Object.values(geo).forEach((g) => g.dispose());
      Object.values(mats).forEach((m) => m.dispose());
      tex.dispose();
    },
    [geo, mats, tex],
  );

  useLayoutEffect(() => {
    const [p, h, g] = [poles.current, heads.current, pools.current];
    if (!p || !h || !g) return;
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const up = new THREE.Vector3(0, 1, 0);
    const pos = new THREE.Vector3();
    const one = new THREE.Vector3(1, 1, 1);
    const pool = new THREE.Vector3(13, 1, 13);
    spots.forEach((s, i) => {
      q.setFromAxisAngle(up, s.heading);
      m.compose(pos.set(s.x, groundY, s.z), q, one);
      p.setMatrixAt(i, m);
      h.setMatrixAt(i, m);
      // the pool sits under the head, out over the carriageway
      const hx = s.x + Math.cos(s.heading) * ARM;
      const hz = s.z - Math.sin(s.heading) * ARM;
      m.compose(pos.set(hx, groundY + 0.06, hz), q.identity(), pool);
      g.setMatrixAt(i, m);
    });
    for (const mesh of [p, h, g]) {
      mesh.count = spots.length;
      mesh.instanceMatrix.needsUpdate = true;
      mesh.computeBoundingSphere();
    }
  }, [spots, groundY]);

  useFrame((_, dt) => {
    const d = Math.min(dt, 0.05);
    k.current = THREE.MathUtils.damp(k.current, night ? 1 : 0, 3.2, d);
    lit.current = THREE.MathUtils.damp(lit.current, glow, 2.4, d);
    if (group.current) group.current.visible = k.current < 0.5;
    mats.head.emissiveIntensity = 7 * lit.current;
    mats.pool.opacity = 0.38 * lit.current;
  });

  const n = Math.max(1, spots.length);
  return (
    <group ref={group}>
      <instancedMesh key={`p${n}`} ref={poles} args={[geo.pole, mats.pole, n]} castShadow raycast={() => {}} />
      <instancedMesh key={`h${n}`} ref={heads} args={[geo.head, mats.head, n]} raycast={() => {}} />
      <instancedMesh key={`g${n}`} ref={pools} args={[geo.pool, mats.pool, n]} renderOrder={2} raycast={() => {}} />
    </group>
  );
}
