"use client";

import { ThreeEvent, useFrame } from "@react-three/fiber";
import { useEffect, useLayoutEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import type { Network, PipeKind } from "@/lib/types";

/** Drawn radii, metres. Real bores are 25–80 mm and would vanish at building scale. */
const RADIUS: Record<PipeKind, number> = {
  suction: 0.2,
  header: 0.2,
  riser: 0.175,
  roof: 0.125,
  feed: 0.12,
  cross: 0.092,
  branch: 0.078,
};

/** Animation speed per m/s of simulated velocity. */
export const FLOW_SCALE = 9;
const PERIOD = 2.6;

const VERT = /* glsl */ `
attribute vec3 aColor;
attribute vec3 aGlow;
attribute float aSpeed;
attribute float aOffset;
attribute float aLen;
attribute float aDim;
varying vec3 vColor;
varying vec3 vGlow;
varying float vSpeed;
varying float vS;
varying float vDim;
varying vec3 vNormalW;
varying vec3 vPosW;
void main() {
  vColor = aColor;
  vGlow = aGlow;
  vSpeed = aSpeed;
  vDim = aDim;
  vS = aOffset + (position.y + 0.5) * aLen;
  mat4 m = modelMatrix * instanceMatrix;
  vec4 wp = m * vec4(position, 1.0);
  vPosW = wp.xyz;
  vNormalW = normalize(mat3(m) * normal);
  gl_Position = projectionMatrix * viewMatrix * wp;
}`;

const FRAG = /* glsl */ `
uniform float uTime;
uniform float uFlowScale;
uniform float uPeriod;
varying vec3 vColor;
varying vec3 vGlow;
varying float vSpeed;
varying float vS;
varying float vDim;
varying vec3 vNormalW;
varying vec3 vPosW;
void main() {
  vec3 n = normalize(vNormalW);
  vec3 v = normalize(cameraPosition - vPosW);
  float facing = clamp(dot(n, v), 0.0, 1.0);
  float shade = 0.42 + 0.58 * facing;
  // travelling pulses: spacing fixed, speed proportional to simulated velocity
  float moving = smoothstep(0.003, 0.03, abs(vSpeed));
  float phase = fract((vS - uTime * vSpeed * uFlowScale) / uPeriod);
  float pulse = smoothstep(0.0, 0.07, phase) * (1.0 - smoothstep(0.07, 0.45, phase));
  vec3 col = vColor * shade * (0.5 + 1.05 * pulse * moving);
  // a glossy pipe: a highlight from a light above and in front, a bright rim, and a coupling every 2.4 m
  vec3 l = normalize(vec3(-0.35, 0.9, 0.3));
  float spec = pow(clamp(dot(n, normalize(l + v)), 0.0, 1.0), 42.0);
  float rim = pow(1.0 - facing, 3.0);
  float wc = fwidth(vS / 2.4) + 1e-4;
  float coupling = smoothstep(0.9 - wc, 0.92, fract(vS / 2.4)) * (1.0 - smoothstep(0.98, 0.98 + wc, fract(vS / 2.4)));
  col = col * (1.0 - 0.28 * coupling) + vec3(0.85, 0.95, 1.0) * spec * 0.55 * vDim + vColor * rim * 0.75;
  float beat = 0.62 + 0.38 * sin(uTime * 3.6);
  col += vGlow * (0.55 + 0.45 * facing) * beat;
  gl_FragColor = vec4(col * vDim, 1.0);
  #include <colorspace_fragment>
}`;

// low → high, in the water accent family
const RAMP = ["#1d4c66", "#1f84ad", "#4cc0e6", "#c4f0fc"].map((c) => new THREE.Color(c));
const NEUTRAL = new THREE.Color("#8e9bb0");
const CLOSED = new THREE.Color("#45546b");
const tmp = new THREE.Color();

export function ramp(t: number, out = new THREE.Color()) {
  const x = Math.min(1, Math.max(0, t)) * (RAMP.length - 1);
  const i = Math.min(RAMP.length - 2, Math.floor(x));
  return out.copy(RAMP[i]).lerp(RAMP[i + 1], x - i);
}

export interface PipeVisual {
  /** per network.pipes index */
  q: ArrayLike<number> | null;
  v: ArrayLike<number> | null;
  /** per network.nodes index */
  nodeP: ArrayLike<number> | null;
  closed: Set<string>;
}

interface PipesProps {
  network: Network;
  state: PipeVisual;
  colorMode: "pressure" | "flow";
  level?: string | null;
  /** element id → glow colour (linear RGB, premultiplied by intensity) */
  glow?: Map<string, THREE.Color>;
  /** pipe id → a solid colour that replaces the pressure or flow colour (the leak line, then the fixed line) */
  paint?: Map<string, THREE.Color>;
  /** multiplies the drawn radii (the landing page views the tower from further away) */
  radiusScale?: number;
  interactive?: boolean;
  onHover?: (pipeId: string | null) => void;
  onSelect?: (pipeId: string) => void;
}

interface Seg {
  pipe: number;
  len: number;
  offset: number;
}

export function Pipes({
  network,
  state,
  colorMode,
  level = null,
  glow,
  paint,
  radiusScale = 1,
  interactive = false,
  onHover,
  onSelect,
}: PipesProps) {
  const tubes = useRef<THREE.InstancedMesh>(null);
  const joints = useRef<THREE.InstancedMesh>(null);
  const proxies = useRef<THREE.InstancedMesh>(null);

  const geo = useMemo(() => {
    const segs: Seg[] = [];
    const mats: THREE.Matrix4[] = [];
    const proxyMats: THREE.Matrix4[] = [];
    const jointMats: THREE.Matrix4[] = [];
    const jointPipe: number[] = [];
    const seenJoint = new Map<string, number>();
    const up = new THREE.Vector3(0, 1, 0);
    const a = new THREE.Vector3();
    const b = new THREE.Vector3();
    const dir = new THREE.Vector3();
    const quat = new THREE.Quaternion();
    const pos = new THREE.Vector3();

    network.pipes.forEach((p, pi) => {
      const r = RADIUS[p.kind] * radiusScale;
      let offset = 0;
      for (let i = 0; i < p.path.length - 1; i++) {
        a.fromArray(p.path[i]);
        b.fromArray(p.path[i + 1]);
        const len = a.distanceTo(b);
        if (len < 1e-4) continue;
        dir.subVectors(b, a).normalize();
        quat.setFromUnitVectors(up, dir);
        pos.addVectors(a, b).multiplyScalar(0.5);
        mats.push(new THREE.Matrix4().compose(pos, quat, new THREE.Vector3(r, len, r)));
        const pr = Math.max(r * 2.6, 0.34);
        proxyMats.push(new THREE.Matrix4().compose(pos, quat, new THREE.Vector3(pr, len, pr)));
        segs.push({ pipe: pi, len, offset });
        offset += len;
      }
      for (const pt of p.path) {
        const key = pt.map((n) => n.toFixed(2)).join(",");
        const have = seenJoint.get(key);
        // keep the largest radius where pipes of different sizes meet
        if (have !== undefined) {
          if (RADIUS[network.pipes[jointPipe[have]].kind] >= r) continue;
          jointMats[have] = new THREE.Matrix4().compose(pos.fromArray(pt), quat.identity(), new THREE.Vector3(r, r, r));
          jointPipe[have] = pi;
          continue;
        }
        seenJoint.set(key, jointMats.length);
        jointMats.push(new THREE.Matrix4().compose(pos.fromArray(pt), quat.identity(), new THREE.Vector3(r, r, r)));
        jointPipe.push(pi);
      }
    });

    const tube = new THREE.CylinderGeometry(1, 1, 1, 10, 1, true);
    const sphere = new THREE.IcosahedronGeometry(1.04, 1);
    const attr = (n: number, size: number) => new THREE.InstancedBufferAttribute(new Float32Array(n * size), size);
    const tubeAttrs = {
      aColor: attr(segs.length, 3),
      aGlow: attr(segs.length, 3),
      aSpeed: attr(segs.length, 1),
      aOffset: attr(segs.length, 1),
      aLen: attr(segs.length, 1),
      aDim: attr(segs.length, 1),
    };
    segs.forEach((s, i) => {
      tubeAttrs.aOffset.setX(i, s.offset);
      tubeAttrs.aLen.setX(i, s.len);
    });
    const jointAttrs = {
      aColor: attr(jointMats.length, 3),
      aGlow: attr(jointMats.length, 3),
      aSpeed: attr(jointMats.length, 1),
      aOffset: attr(jointMats.length, 1),
      aLen: attr(jointMats.length, 1),
      aDim: attr(jointMats.length, 1),
    };
    for (const [k, v] of Object.entries(tubeAttrs)) tube.setAttribute(k, v);
    for (const [k, v] of Object.entries(jointAttrs)) sphere.setAttribute(k, v);
    return { segs, mats, proxyMats, jointMats, jointPipe, tube, sphere, tubeAttrs, jointAttrs };
  }, [network, radiusScale]);

  const material = useMemo(
    () =>
      new THREE.ShaderMaterial({
        vertexShader: VERT,
        fragmentShader: FRAG,
        uniforms: { uTime: { value: 0 }, uFlowScale: { value: FLOW_SCALE }, uPeriod: { value: PERIOD } },
        toneMapped: false,
      }),
    [],
  );
  const proxyMaterial = useMemo(
    () => new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false }),
    [],
  );

  useEffect(
    () => () => {
      geo.tube.dispose();
      geo.sphere.dispose();
    },
    [geo],
  );
  useEffect(
    () => () => {
      material.dispose();
      proxyMaterial.dispose();
    },
    [material, proxyMaterial],
  );

  useLayoutEffect(() => {
    const put = (mesh: THREE.InstancedMesh | null, list: THREE.Matrix4[]) => {
      if (!mesh) return;
      list.forEach((m, i) => mesh.setMatrixAt(i, m));
      mesh.instanceMatrix.needsUpdate = true;
      mesh.computeBoundingSphere();
    };
    put(tubes.current, geo.mats);
    put(joints.current, geo.jointMats);
    put(proxies.current, geo.proxyMats);
  }, [geo, interactive]);

  // Push simulation state into the per-instance attributes. Runs on each tick, not each frame.
  useEffect(() => {
    const nodeIndex = new Map(network.nodes.map((n, i) => [n.id, i]));
    const n = network.pipes.length;
    const color = new Float32Array(n * 3);
    const glowArr = new Float32Array(n * 3);
    const speed = new Float32Array(n);
    const dim = new Float32Array(n);
    const pMax = network.hydraulics.constraints.max_pressure_m;

    network.pipes.forEach((p, i) => {
      const closed = state.closed.has(p.id);
      const q = state.q ? state.q[i] : 0;
      const v = state.v ? state.v[i] : 0;
      if (closed) tmp.copy(CLOSED);
      else if (!state.v || !state.nodeP) tmp.copy(NEUTRAL);
      else if (colorMode === "flow") ramp(Math.sqrt(Math.min(1, Math.abs(v) / 0.6)), tmp);
      else {
        const pa = state.nodeP[nodeIndex.get(p.from) ?? 0] ?? 0;
        const pb = state.nodeP[nodeIndex.get(p.to) ?? 0] ?? 0;
        ramp(Math.max(0, (pa + pb) / 2) / pMax, tmp);
      }
      const painted = paint?.get(p.id);
      if (painted) tmp.copy(painted);
      color.set([tmp.r, tmp.g, tmp.b], i * 3);
      speed[i] = closed ? 0 : Math.sign(q) * Math.abs(v);
      const off = level && p.level !== level;
      dim[i] = off ? (p.kind === "riser" ? 0.42 : 0.16) : 1;
      const g = glow?.get(p.id);
      if (g) glowArr.set([g.r, g.g, g.b], i * 3);
    });

    const write = (attrs: typeof geo.tubeAttrs, owner: (i: number) => number, count: number, flowing: boolean) => {
      for (let i = 0; i < count; i++) {
        const pi = owner(i);
        attrs.aColor.setXYZ(i, color[pi * 3], color[pi * 3 + 1], color[pi * 3 + 2]);
        attrs.aGlow.setXYZ(i, glowArr[pi * 3], glowArr[pi * 3 + 1], glowArr[pi * 3 + 2]);
        attrs.aSpeed.setX(i, flowing ? speed[pi] : 0);
        attrs.aDim.setX(i, dim[pi]);
      }
      attrs.aColor.needsUpdate = attrs.aGlow.needsUpdate = attrs.aSpeed.needsUpdate = attrs.aDim.needsUpdate = true;
    };
    write(geo.tubeAttrs, (i) => geo.segs[i].pipe, geo.segs.length, true);
    write(geo.jointAttrs, (i) => geo.jointPipe[i], geo.jointMats.length, false);
  }, [network, geo, state, colorMode, level, glow, paint]);

  // People who ask for reduced motion get the same colours and directions, with the pulses held still.
  const still = useMemo(() => typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches, []);
  useFrame((s) => {
    if (!still) material.uniforms.uTime.value = s.clock.elapsedTime;
  });

  const pipeAt = (e: ThreeEvent<PointerEvent | MouseEvent>) =>
    e.instanceId !== undefined ? network.pipes[geo.segs[e.instanceId].pipe].id : null;

  return (
    <group>
      <instancedMesh ref={tubes} args={[geo.tube, material, geo.segs.length]} frustumCulled={false} raycast={() => {}} />
      <instancedMesh ref={joints} args={[geo.sphere, material, geo.jointMats.length]} frustumCulled={false} raycast={() => {}} />
      {interactive && (
        <instancedMesh
          ref={proxies}
          args={[geo.tube, proxyMaterial, geo.segs.length]}
          frustumCulled={false}
          onPointerMove={(e) => {
            e.stopPropagation();
            onHover?.(pipeAt(e));
          }}
          onPointerOut={() => onHover?.(null)}
          onClick={(e) => {
            e.stopPropagation();
            const id = pipeAt(e);
            if (id) onSelect?.(id);
          }}
        />
      )}
    </group>
  );
}
