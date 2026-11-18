"use client";

import { useFrame } from "@react-three/fiber";
import { useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";

interface ContextData {
  buildings: { id: string; poly: [number, number][]; height: number }[];
  roads: { id: string; kind: string; width: number; path: [number, number][] }[];
}

const GROUND_Y = -0.45;
export const PAPER = new THREE.Color("#f4f0e8");
export const NIGHT = new THREE.Color("#111111");

const C = {
  roadDay: new THREE.Color("#e9e3d6"),
  roadNight: new THREE.Color("#1a1918"),
  blockDay: new THREE.Color("#ebe5d8"),
  blockNight: new THREE.Color("#0b0b0a"),
};

function buildBlocks(data: ContextData) {
  const parts: THREE.BufferGeometry[] = [];
  for (const b of data.buildings) {
    if (b.poly.length < 3) continue;
    const shape = new THREE.Shape(b.poly.map(([x, z]) => new THREE.Vector2(x, -z)));
    const g = new THREE.ExtrudeGeometry(shape, { depth: b.height, bevelEnabled: false });
    g.rotateX(-Math.PI / 2);
    g.translate(0, GROUND_Y, 0);
    parts.push(g);
  }
  return parts.length ? mergeGeometries(parts, false) : null;
}

const TOWER_CENTRE = new THREE.Vector3(6, 22, 0);

/**
 * Dissolves whatever stands between the camera and the tower, with an ordered dither so no blending
 * or sorting is needed. The neighbours stay where they really are; they just never hide the subject.
 */
function applyCutaway(mat: THREE.MeshLambertMaterial) {
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uAqxTarget = { value: TOWER_CENTRE };
    shader.vertexShader = shader.vertexShader
      .replace(
        "#include <common>",
        `#include <common>
varying vec3 vAqxWorld;`,
      )
      .replace(
        "#include <project_vertex>",
        `#include <project_vertex>
vAqxWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        "#include <common>",
        `#include <common>
varying vec3 vAqxWorld;
uniform vec3 uAqxTarget;
const float aqxBayer[16] = float[16](0.0, 8.0, 2.0, 10.0, 12.0, 4.0, 14.0, 6.0, 3.0, 11.0, 1.0, 9.0, 15.0, 7.0, 13.0, 5.0);`,
      )
      .replace(
        "void main() {",
        `void main() {
  vec3 aqxTo = uAqxTarget - cameraPosition;
  float aqxLen = length(aqxTo);
  vec3 aqxDir = aqxTo / aqxLen;
  float aqxT = dot(vAqxWorld - cameraPosition, aqxDir);
  // nothing right in front of the lens, and nothing in the corridor between the lens and the tower
  float aqxKeep = smoothstep(55.0, 120.0, distance(vAqxWorld, cameraPosition));
  if (aqxT > 0.0 && aqxT < aqxLen - 12.0) {
    float aqxR = length(vAqxWorld - (cameraPosition + aqxDir * aqxT));
    float aqxCone = mix(16.0, 60.0, clamp(aqxT / aqxLen, 0.0, 1.0));
    aqxKeep = min(aqxKeep, smoothstep(aqxCone * 0.5, aqxCone, aqxR));
  }
  ivec2 aqxP = ivec2(mod(gl_FragCoord.xy, 4.0));
  if (aqxKeep < (aqxBayer[aqxP.x + aqxP.y * 4] + 0.5) / 16.0) discard;`,
      );
  };
  mat.customProgramCacheKey = () => "aqx-cutaway";
}

function buildRoads(data: ContextData) {
  const pos: number[] = [];
  for (const r of data.roads) {
    const half = r.width / 2;
    for (let i = 0; i < r.path.length - 1; i++) {
      const [x0, z0] = r.path[i];
      const [x1, z1] = r.path[i + 1];
      const len = Math.hypot(x1 - x0, z1 - z0);
      if (len < 0.01) continue;
      const nx = (-(z1 - z0) / len) * half;
      const nz = ((x1 - x0) / len) * half;
      const y = GROUND_Y + 0.02;
      // extend each piece slightly so joints between segments do not gap
      const ex = ((x1 - x0) / len) * half * 0.5;
      const ez = ((z1 - z0) / len) * half * 0.5;
      const a = [x0 - ex + nx, y, z0 - ez + nz];
      const b = [x0 - ex - nx, y, z0 - ez - nz];
      const c = [x1 + ex - nx, y, z1 + ez - nz];
      const d = [x1 + ex + nx, y, z1 + ez + nz];
      pos.push(...a, ...b, ...c, ...a, ...c, ...d);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.computeVertexNormals();
  return g;
}

/**
 * Streets and neighbouring blocks from OpenStreetMap, in the twin's own frame.
 * Massing only: it keeps the tower where it really stands once the map fades out.
 */
export function CityContext({ night, visible = true }: { night: boolean; visible?: boolean }) {
  const [data, setData] = useState<ContextData | null>(null);
  const k = useRef(night ? 1 : 0);
  const ground = useRef<THREE.MeshBasicMaterial>(null);
  const roads = useRef<THREE.MeshBasicMaterial>(null);
  const shadow = useRef<THREE.ShadowMaterial>(null);
  // Built by hand so the cutaway is in place before the shader is first compiled.
  const blockMaterial = useMemo(() => {
    // Lambert on purpose: no specular or image-based term, so the massing can sink to near black in X-ray.
    const m = new THREE.MeshLambertMaterial({ color: C.blockDay });
    applyCutaway(m);
    return m;
  }, []);
  useEffect(() => () => blockMaterial.dispose(), [blockMaterial]);

  useEffect(() => {
    let alive = true;
    fetch("/data/context.json")
      .then((r) => r.json())
      .then((d) => alive && setData(d))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  const geo = useMemo(() => (data ? { blocks: buildBlocks(data), roads: buildRoads(data) } : null), [data]);
  useEffect(
    () => () => {
      geo?.blocks?.dispose();
      geo?.roads.dispose();
    },
    [geo],
  );

  useFrame((_, dt) => {
    k.current = THREE.MathUtils.damp(k.current, night ? 1 : 0, 3.2, Math.min(dt, 0.05));
    const kk = k.current;
    if (ground.current) {
      ground.current.color.copy(PAPER).lerp(NIGHT, kk);
      // In X-ray the ground stops hiding what is below it, so the basement plant room shows through.
      const solid = kk < 0.5;
      if (ground.current.depthWrite !== solid) {
        ground.current.depthWrite = solid;
        ground.current.needsUpdate = true;
      }
    }
    roads.current?.color.copy(C.roadDay).lerp(C.roadNight, kk);
    blockMaterial.color.copy(C.blockDay).lerp(C.blockNight, kk);
    if (shadow.current) shadow.current.opacity = 0.16 * (1 - kk);
  });

  return (
    <group>
      <mesh rotation-x={-Math.PI / 2} position-y={GROUND_Y - 0.01} renderOrder={-3} raycast={() => {}}>
        <circleGeometry args={[1400, 48]} />
        <meshBasicMaterial ref={ground} color={PAPER} toneMapped={false} />
      </mesh>
      <mesh rotation-x={-Math.PI / 2} position-y={GROUND_Y + 0.04} receiveShadow raycast={() => {}}>
        <planeGeometry args={[520, 520]} />
        <shadowMaterial ref={shadow} transparent opacity={0.16} color="#2e2a22" depthWrite={false} />
      </mesh>
      {geo && visible && (
        <>
          <mesh geometry={geo.roads} raycast={() => {}}>
            <meshBasicMaterial ref={roads} color={C.roadDay} toneMapped={false} />
          </mesh>
          {geo.blocks && (
            <mesh geometry={geo.blocks} material={blockMaterial} castShadow receiveShadow raycast={() => {}} />
          )}
        </>
      )}
    </group>
  );
}
