"use client";

import { useFrame } from "@react-three/fiber";
import { useEffect, useLayoutEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { patchCutawayPerInstance, rng } from "./scenery";

/** One date palm: where it stands, how tall it is and how it leans. */
export interface PalmSpot {
  x: number;
  z: number;
  /** trunk height, metres */
  h: number;
  /** crown and trunk girth multiplier */
  s: number;
  /** crown turn, radians */
  rot: number;
  /** lean of the trunk about x and z, radians */
  lean: [number, number];
  /** 0..1 picks the shade of green */
  tone: number;
}

const FROND_GREENS = ["#4d7a2d", "#5a8934", "#45702a", "#66943d", "#527f30"].map((c) => new THREE.Color(c));
const TRUNK = new THREE.Color("#8a775e");

function trunkGeometry() {
  const g = new THREE.CylinderGeometry(0.17, 0.3, 1, 8, 4, false);
  g.translate(0, 0.5, 0);
  const pos = g.attributes.position;
  const col = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) {
    const v = 0.72 + 0.28 * pos.getY(i);
    col.set([v, v, v], i * 3);
  }
  g.setAttribute("color", new THREE.BufferAttribute(col, 3));
  g.deleteAttribute("uv");
  return g;
}

/** Fronds as folded, tapering strips that rise and then droop, darker at the heart of the crown. */
function crownGeometry() {
  const pos: number[] = [];
  const col: number[] = [];
  const idx: number[] = [];
  const N = 13;
  const SEG = 7;
  for (let f = 0; f < N; f++) {
    const a = (f / N) * Math.PI * 2 + (f % 2) * 0.21;
    // the upper fronds stand up, the older ones hang lower
    const tier = f % 3;
    const lift = tier === 0 ? 1.15 : tier === 1 ? 0.55 : 0.1;
    const len = 3.1 + ((f * 7) % 5) * 0.16;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    const base = pos.length / 3;
    for (let s = 0; s <= SEG; s++) {
      const t = s / SEG;
      const r = len * t;
      const y = lift * 1.5 * t - 1.75 * t * t;
      const w = 0.6 * Math.sin(Math.PI * Math.min(1, t * 1.08)) * (1 - 0.3 * t) + 0.015;
      const cx = ca * r;
      const cz = sa * r;
      const px = -sa * w;
      const pz = ca * w;
      pos.push(cx + px, y - 0.1 * w, cz + pz, cx, y + 0.07, cz, cx - px, y - 0.1 * w, cz - pz);
      const shade = 0.62 + 0.38 * t;
      for (let k = 0; k < 3; k++) col.push(shade, shade, shade);
    }
    for (let s = 0; s < SEG; s++) {
      const i0 = base + s * 3;
      const i1 = i0 + 3;
      idx.push(i0, i0 + 1, i1 + 1, i0, i1 + 1, i1, i0 + 1, i0 + 2, i1 + 2, i0 + 1, i1 + 2, i1 + 1);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("color", new THREE.Float32BufferAttribute(col, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

/** A round-crowned shade tree, the kind planted along the building's street front. */
function canopyGeometry() {
  const r = rng(11);
  const parts: THREE.BufferGeometry[] = [];
  const blobs: [number, number, number, number][] = [
    [0, 0.15, 0, 1.15],
    [0.75, -0.05, 0.2, 0.85],
    [-0.7, 0, -0.25, 0.9],
    [0.15, 0.05, 0.8, 0.8],
    [-0.2, -0.05, -0.8, 0.82],
    [0.1, 0.7, 0.05, 0.75],
  ];
  for (const [x, y, z, rad] of blobs) {
    const g = new THREE.IcosahedronGeometry(rad, 2);
    const pos = g.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      // a little noise so the crown reads as foliage rather than a ball
      const k = 1 + (r() - 0.5) * 0.16;
      pos.setXYZ(i, pos.getX(i) * k + x, pos.getY(i) * k * 0.82 + y, pos.getZ(i) * k + z);
    }
    g.deleteAttribute("uv");
    parts.push(g);
  }
  const g = mergeGeometries(parts, false)!;
  g.computeVertexNormals();
  const pos = g.attributes.position;
  const col = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) {
    // darker underneath and inside, where less light reaches
    const v = 0.55 + 0.45 * THREE.MathUtils.smoothstep(pos.getY(i), -0.9, 1.1);
    col.set([v, v, v], i * 3);
  }
  g.setAttribute("color", new THREE.BufferAttribute(col, 3));
  return g;
}

/** One shade tree: where it stands and how big it is. */
export interface TreeSpot {
  x: number;
  z: number;
  /** trunk height to the crown, metres */
  h: number;
  /** crown radius multiplier */
  s: number;
  rot: number;
  tone: number;
}

const LEAF_GREENS = ["#4a7432", "#56823a", "#3f682d", "#5e8a40", "#4d7a36"].map((c) => new THREE.Color(c));
const BARK = new THREE.Color("#6f5d4a");

export function ShadeTrees({ spots, groundY, cutaway = false, night = false, shadows = true }: { spots: TreeSpot[]; groundY: number; cutaway?: boolean; night?: boolean; shadows?: boolean }) {
  const trunks = useRef<THREE.InstancedMesh>(null);
  const crowns = useRef<THREE.InstancedMesh>(null);
  const group = useRef<THREE.Group>(null);
  const k = useRef(night ? 1 : 0);
  const geo = useMemo(() => ({ trunk: trunkGeometry(), crown: canopyGeometry() }), []);
  const mats = useMemo(() => {
    const trunk = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95 });
    const crown = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85 });
    if (cutaway) {
      for (const m of [trunk, crown]) {
        m.onBeforeCompile = patchCutawayPerInstance;
        m.customProgramCacheKey = () => "aqx-cutaway-per-instance";
      }
    }
    return { trunk, crown };
  }, [cutaway]);
  useEffect(
    () => () => {
      geo.trunk.dispose();
      geo.crown.dispose();
    },
    [geo],
  );
  useEffect(
    () => () => {
      mats.trunk.dispose();
      mats.crown.dispose();
    },
    [mats],
  );

  useLayoutEffect(() => {
    const t = trunks.current;
    const c = crowns.current;
    if (!t || !c) return;
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const e = new THREE.Euler();
    const p = new THREE.Vector3();
    const sc = new THREE.Vector3();
    const tint = new THREE.Color();
    spots.forEach((s, i) => {
      m.compose(p.set(s.x, groundY, s.z), q.identity(), sc.set(0.8 * s.s, s.h + 0.6 * s.s, 0.8 * s.s));
      t.setMatrixAt(i, m);
      t.setColorAt(i, tint.copy(BARK).multiplyScalar(0.9 + s.tone * 0.2));
      q.setFromEuler(e.set(0, s.rot, 0));
      m.compose(p.set(s.x, groundY + s.h + 1.05 * s.s, s.z), q, sc.setScalar(1.55 * s.s));
      c.setMatrixAt(i, m);
      c.setColorAt(i, LEAF_GREENS[Math.floor(s.tone * LEAF_GREENS.length) % LEAF_GREENS.length]);
    });
    for (const mesh of [t, c]) {
      mesh.count = spots.length;
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      mesh.computeBoundingSphere();
    }
  }, [spots, groundY]);

  useFrame((_, dt) => {
    k.current = THREE.MathUtils.damp(k.current, night ? 1 : 0, 3.2, Math.min(dt, 0.05));
    if (group.current) group.current.visible = k.current < 0.5;
  });

  const capacity = Math.max(1, spots.length);
  return (
    <group ref={group}>
      <instancedMesh key={`t${capacity}`} ref={trunks} args={[geo.trunk, mats.trunk, capacity]} castShadow={shadows} receiveShadow={shadows} raycast={() => {}} />
      <instancedMesh key={`c${capacity}`} ref={crowns} args={[geo.crown, mats.crown, capacity]} castShadow={shadows} receiveShadow={shadows} raycast={() => {}} />
    </group>
  );
}

interface PalmsProps {
  spots: PalmSpot[];
  groundY: number;
  /** dissolve palms standing between the camera and the tower (the twin) */
  cutaway?: boolean;
  /** 0 = daylight, 1 = X-ray; palms fade out with the daylight */
  night?: boolean;
  shadows?: boolean;
}

export function Palms({ spots, groundY, cutaway = false, night = false, shadows = true }: PalmsProps) {
  const trunks = useRef<THREE.InstancedMesh>(null);
  const crowns = useRef<THREE.InstancedMesh>(null);
  const group = useRef<THREE.Group>(null);
  const k = useRef(night ? 1 : 0);

  const geo = useMemo(() => ({ trunk: trunkGeometry(), crown: crownGeometry() }), []);
  const mats = useMemo(() => {
    const trunk = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95 });
    const crown = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.72, side: THREE.DoubleSide });
    if (cutaway) {
      for (const m of [trunk, crown]) {
        m.onBeforeCompile = patchCutawayPerInstance;
        m.customProgramCacheKey = () => "aqx-cutaway-per-instance";
      }
    }
    return { trunk, crown };
  }, [cutaway]);

  useEffect(
    () => () => {
      geo.trunk.dispose();
      geo.crown.dispose();
    },
    [geo],
  );
  useEffect(
    () => () => {
      mats.trunk.dispose();
      mats.crown.dispose();
    },
    [mats],
  );

  useLayoutEffect(() => {
    const t = trunks.current;
    const c = crowns.current;
    if (!t || !c) return;
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const e = new THREE.Euler();
    const p = new THREE.Vector3();
    const sc = new THREE.Vector3();
    const top = new THREE.Vector3();
    const tint = new THREE.Color();
    spots.forEach((s, i) => {
      q.setFromEuler(e.set(s.lean[0], 0, s.lean[1]));
      m.compose(p.set(s.x, groundY, s.z), q, sc.set(s.s, s.h, s.s));
      t.setMatrixAt(i, m);
      t.setColorAt(i, tint.copy(TRUNK).multiplyScalar(0.9 + s.tone * 0.2));
      top.set(0, s.h, 0).applyQuaternion(q).add(p);
      q.setFromEuler(e.set(s.lean[0] * 1.5, s.rot, s.lean[1] * 1.5));
      m.compose(top, q, sc.setScalar(s.s));
      c.setMatrixAt(i, m);
      c.setColorAt(i, FROND_GREENS[Math.floor(s.tone * FROND_GREENS.length) % FROND_GREENS.length]);
    });
    for (const mesh of [t, c]) {
      mesh.count = spots.length;
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      mesh.computeBoundingSphere();
    }
  }, [spots, groundY]);

  useFrame((_, dt) => {
    k.current = THREE.MathUtils.damp(k.current, night ? 1 : 0, 3.2, Math.min(dt, 0.05));
    if (group.current) group.current.visible = k.current < 0.5;
  });

  const capacity = Math.max(1, spots.length);
  return (
    <group ref={group}>
      <instancedMesh
        key={`t${capacity}`}
        ref={trunks}
        args={[geo.trunk, mats.trunk, capacity]}
        castShadow={shadows}
        receiveShadow={shadows}
        raycast={() => {}}
      />
      <instancedMesh
        key={`c${capacity}`}
        ref={crowns}
        args={[geo.crown, mats.crown, capacity]}
        castShadow={shadows}
        receiveShadow={shadows}
        raycast={() => {}}
      />
    </group>
  );
}
