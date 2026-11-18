"use client";

import { useGLTF } from "@react-three/drei";
import { useFrame } from "@react-three/fiber";
import { useEffect, useMemo, useRef } from "react";
import * as THREE from "three";

export const TOWER_URL = "/models/baniyas-tower.glb";

type Role = "stone" | "glass" | "metal" | "core" | "paving" | "hedge" | "slab" | "columns";

function roleOf(name: string): Role {
  if (name.includes("_Slab_")) return "slab";
  if (name.endsWith("_Columns")) return "columns";
  if (name.endsWith("_Glass")) return name.startsWith("Core") ? "core" : "glass";
  if (name.endsWith("_Mullions") || name.endsWith("_RoofPlant") || name === "Core_Bands" || name === "Canopy")
    return "metal";
  if (name === "Podium") return "paving";
  if (name === "Planters_Hedge") return "hedge";
  return "stone";
}

const SOLID: Record<Role, { color: string; roughness: number; metalness: number }> = {
  stone: { color: "#e6decd", roughness: 0.94, metalness: 0 },
  glass: { color: "#2b3338", roughness: 0.2, metalness: 0.88 },
  metal: { color: "#2a2926", roughness: 0.55, metalness: 0.45 },
  core: { color: "#131414", roughness: 0.14, metalness: 0.75 },
  paving: { color: "#ded7c9", roughness: 1, metalness: 0 },
  hedge: { color: "#908e7a", roughness: 1, metalness: 0 },
  slab: { color: "#e9e2d2", roughness: 1, metalness: 0 },
  columns: { color: "#e9e2d2", roughness: 1, metalness: 0 },
};

/** How much of each surface remains once the facade is switched to X-ray. */
const GHOST: Record<Role, number> = {
  stone: 0.034,
  glass: 0.012,
  metal: 0.04,
  core: 0.07,
  paving: 0.08,
  hedge: 0.03,
  slab: 0.05,
  columns: 0.045,
};

export interface LensUniforms {
  uLens: { value: THREE.Vector2 };
  uLensR: { value: number };
}

export function createLens(): LensUniforms {
  return { uLens: { value: new THREE.Vector2(-9999, -9999) }, uLensR: { value: 0 } };
}

/** Cuts a circular window through a material in screen space (the landing-page lens). */
export function applyLens(mat: THREE.Material, lens: LensUniforms) {
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uLens = lens.uLens;
    shader.uniforms.uLensR = lens.uLensR;
    shader.fragmentShader = shader.fragmentShader
      .replace("void main() {", "uniform vec2 uLens;\nuniform float uLensR;\nvoid main() {\n  if (uLensR > 0.0 && distance(gl_FragCoord.xy, uLens) < uLensR) discard;")
  };
  mat.customProgramCacheKey = () => "aqx-lens";
}

interface TowerProps {
  /** 0 = solid building, 1 = X-ray. Animated internally. */
  xray: boolean;
  /** Night palette for the ghosted structure. */
  night?: boolean;
  /** Level id to emphasise, or null. */
  level?: string | null;
  lens?: LensUniforms;
  /** Show the internal structure permanently (it is only ever seen through the lens). */
  structureAlways?: boolean;
  shadows?: boolean;
}

interface Entry {
  mesh: THREE.Mesh;
  mat: THREE.MeshStandardMaterial | THREE.MeshBasicMaterial;
  role: Role;
  wingA: boolean;
  level: string | null;
  edges?: THREE.LineSegments;
}

export function Tower({ xray, night = true, level = null, lens, structureAlways = false, shadows = true }: TowerProps) {
  const gltf = useGLTF(TOWER_URL);
  const k = useRef(xray ? 1 : 0);

  const { root, entries } = useMemo(() => {
    const root = gltf.scene.clone(true);
    const entries: Entry[] = [];
    root.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh) return;
      const role = roleOf(mesh.name);
      const structural = role === "slab" || role === "columns";
      const spec = SOLID[role];
      const mat = structural
        ? new THREE.MeshBasicMaterial({ color: spec.color, transparent: true, opacity: 0, depthWrite: false })
        : new THREE.MeshStandardMaterial({ ...spec, envMapIntensity: role === "glass" || role === "core" ? 1.35 : 0.3 });
      if (lens && !structural) applyLens(mat, lens);
      mesh.material = mat;
      mesh.castShadow = shadows && !structural && role !== "hedge";
      mesh.receiveShadow = shadows && !structural;
      const entry: Entry = {
        mesh,
        mat,
        role,
        wingA: mesh.name.startsWith("TowerA"),
        level: role === "slab" ? mesh.name.slice(-3) : null,
      };
      // Floor plates and the roof carry the line drawing that reads as "structure" in X-ray.
      if ((role === "slab" && !entry.wingA) || mesh.name === "TowerB_Roof" || (role === "columns" && !entry.wingA)) {
        const lines = new THREE.LineSegments(
          new THREE.EdgesGeometry(mesh.geometry, 35),
          new THREE.LineBasicMaterial({ color: "#f5f1e9", transparent: true, opacity: 0, depthWrite: false }),
        );
        lines.name = `${mesh.name}_edges`;
        lines.raycast = () => {};
        mesh.add(lines);
        entry.edges = lines;
      }
      mesh.raycast = () => {};
      entries.push(entry);
    });
    return { root, entries };
  }, [gltf, lens, shadows]);

  useEffect(
    () => () => {
      for (const e of entries) {
        e.mat.dispose();
        if (e.edges) {
          e.edges.geometry.dispose();
          (e.edges.material as THREE.Material).dispose();
        }
      }
    },
    [entries],
  );

  useFrame((_, dt) => {
    const target = xray ? 1 : 0;
    const prev = k.current;
    k.current = THREE.MathUtils.damp(prev, target, 3.2, Math.min(dt, 0.05));
    if (Math.abs(k.current - target) < 0.0005) k.current = target;
    const kk = k.current;
    const ghosted = kk > 0.002;
    const lineColor = night ? 0.96 : 0.09;

    for (const e of entries) {
      const structural = e.role === "slab" || e.role === "columns";
      if (structural) {
        const show = structureAlways ? 1 : kk;
        const focus = level && e.level ? (e.level === level ? 2.4 : 0.35) : 1;
        const wing = e.wingA ? 0.4 : 1;
        e.mat.opacity = GHOST[e.role] * show * focus * wing;
        e.mesh.visible = show > 0.004;
        (e.mat as THREE.MeshBasicMaterial).color.setScalar(night ? 0.91 : 0.3);
        if (e.edges) {
          const lm = e.edges.material as THREE.LineBasicMaterial;
          lm.opacity = (e.role === "columns" ? 0.07 : 0.22) * show * Math.min(focus, 2.2);
          lm.color.setScalar(lineColor);
        }
        continue;
      }
      const m = e.mat as THREE.MeshStandardMaterial;
      const ghost = GHOST[e.role] * (e.wingA ? 0.32 : 1);
      m.opacity = THREE.MathUtils.lerp(1, ghost, kk);
      if (m.transparent !== ghosted) {
        m.transparent = ghosted;
        m.depthWrite = !ghosted;
        m.needsUpdate = true;
      }
      if (e.edges) {
        const lm = e.edges.material as THREE.LineBasicMaterial;
        lm.opacity = 0.22 * kk;
        lm.color.setScalar(lineColor);
      }
      e.mesh.castShadow = shadows && !ghosted && e.role !== "hedge";
    }
  });

  return <primitive object={root} />;
}

useGLTF.preload(TOWER_URL);
