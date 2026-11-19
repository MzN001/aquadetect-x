import * as THREE from "three";

/**
 * The look of the 3D scenes in one place: an Abu Dhabi daylight sky for the building as it stands,
 * and a deep blue the whole scene sinks into when the facade opens in X-ray.
 */
export const DAY = {
  zenith: new THREE.Color("#3a7fd0"),
  horizon: new THREE.Color("#d2e1ee"),
  below: new THREE.Color("#ddd1b8"),
  sun: new THREE.Color("#fff4e3"),
  ground: new THREE.Color("#ddd2ba"),
};

export const XRAY = {
  zenith: new THREE.Color("#050d19"),
  horizon: new THREE.Color("#0c1a2d"),
  below: new THREE.Color("#0a1525"),
  ground: new THREE.Color("#0a1525"),
};

/** Where the sun stands: high over the street front, so the front is lit and the side falls into shade. */
export const SUN_POSITION: [number, number, number] = [120, 165, 115];
export const SUN_DIR = new THREE.Vector3(...SUN_POSITION).normalize();

/** Physically based materials are tone mapped so the sunlit facade keeps its colour instead of clipping. */
export const TONE_MAPPING = THREE.NeutralToneMapping;

const SKY_VERT = /* glsl */ `
varying vec3 vDir;
void main() {
  vDir = position;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;

const SKY_FRAG = /* glsl */ `
uniform vec3 uZenith;
uniform vec3 uHorizon;
uniform vec3 uBelow;
uniform vec3 uSun;
uniform vec3 uSunDir;
uniform float uSunK;
uniform vec3 uCloud;
uniform float uClouds;
varying vec3 vDir;
float aqxHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float aqxNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(aqxHash(i), aqxHash(i + vec2(1.0, 0.0)), u.x), mix(aqxHash(i + vec2(0.0, 1.0)), aqxHash(i + vec2(1.0, 1.0)), u.x), u.y);
}
float aqxFbm(vec2 p) {
  float v = 0.0;
  float a = 0.5;
  for (int i = 0; i < 5; i++) {
    v += a * aqxNoise(p);
    p = p * 2.03 + vec2(17.0, 9.0);
    a *= 0.5;
  }
  return v;
}
void main() {
  vec3 d = normalize(vDir);
  float h = d.y;
  vec3 col = h >= 0.0
    ? mix(uHorizon, uZenith, pow(clamp(h, 0.0, 1.0), 0.35))
    : mix(uHorizon, uBelow, smoothstep(0.0, 0.08, -h));
  // thin fair-weather cloud, projected onto a plane overhead and faded out towards the horizon
  if (h > 0.0 && uClouds > 0.0) {
    float c = smoothstep(0.5, 0.8, aqxFbm(d.xz / (h + 0.12) * 1.3 + vec2(3.0, 1.0)));
    col = mix(col, uCloud, c * smoothstep(0.02, 0.24, h) * 0.85 * uClouds);
  }
  float s = max(dot(d, uSunDir), 0.0);
  col += uSun * uSunK * (pow(s, 1200.0) * 4.0 + pow(s, 32.0) * 0.16 + pow(s, 4.0) * 0.05);
  gl_FragColor = vec4(col, 1.0);
  #include <colorspace_fragment>
}`;

export type SkyMaterial = THREE.ShaderMaterial & {
  uniforms: Record<"uZenith" | "uHorizon" | "uBelow" | "uSun" | "uCloud", { value: THREE.Color }> & {
    uSunDir: { value: THREE.Vector3 };
    uSunK: { value: number };
    uClouds: { value: number };
  };
};

/** A gradient sky with a sun. Drawn on the inside of a sphere centred on whoever looks at it. */
export function createSkyMaterial(): SkyMaterial {
  return new THREE.ShaderMaterial({
    vertexShader: SKY_VERT,
    fragmentShader: SKY_FRAG,
    uniforms: {
      uZenith: { value: DAY.zenith.clone() },
      uHorizon: { value: DAY.horizon.clone() },
      uBelow: { value: DAY.below.clone() },
      uSun: { value: DAY.sun.clone() },
      uSunDir: { value: SUN_DIR.clone() },
      uSunK: { value: 1 },
      uCloud: { value: new THREE.Color("#f5f8fc") },
      uClouds: { value: 1 },
    },
    side: THREE.BackSide,
    depthWrite: false,
    depthTest: false,
    fog: false,
  }) as SkyMaterial;
}

/** The tower's centre: whatever stands between the camera and this point dissolves. */
const CUT_TARGET = new THREE.Vector3(6, 22, 0);

/**
 * Dissolves whatever stands between the camera and the tower, with an ordered dither so no blending
 * or sorting is needed. Neighbours and street trees stay where they really are; they just never hide
 * the subject. Works for plain and instanced meshes.
 */
export function patchCutaway(shader: THREE.WebGLProgramParametersWithUniforms) {
  shader.uniforms.uAqxTarget = { value: CUT_TARGET };
  shader.vertexShader = shader.vertexShader
    .replace(
      "#include <common>",
      `#include <common>
varying vec3 vAqxWorld;`,
    )
    .replace(
      "#include <project_vertex>",
      `#include <project_vertex>
vec4 aqxWorld = vec4(transformed, 1.0);
#ifdef USE_INSTANCING
  aqxWorld = instanceMatrix * aqxWorld;
#endif
vAqxWorld = (modelMatrix * aqxWorld).xyz;`,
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
  // nothing right in front of the camera, and nothing in the corridor between the camera and the tower
  float aqxKeep = smoothstep(55.0, 120.0, distance(vAqxWorld, cameraPosition));
  if (aqxT > 0.0 && aqxT < aqxLen - 12.0) {
    float aqxR = length(vAqxWorld - (cameraPosition + aqxDir * aqxT));
    float aqxCone = mix(16.0, 60.0, clamp(aqxT / aqxLen, 0.0, 1.0));
    aqxKeep = min(aqxKeep, smoothstep(aqxCone * 0.5, aqxCone, aqxR));
  }
  ivec2 aqxP = ivec2(mod(gl_FragCoord.xy, 4.0));
  if (aqxKeep < (aqxBayer[aqxP.x + aqxP.y * 4] + 0.5) / 16.0) discard;`,
    );
}

/**
 * The same rule for small instanced things (street trees, parked cars), decided once per instance:
 * one standing in the way disappears whole instead of dissolving into a dither pattern.
 */
export function patchCutawayPerInstance(shader: THREE.WebGLProgramParametersWithUniforms) {
  shader.uniforms.uAqxTarget = { value: CUT_TARGET };
  shader.vertexShader = shader.vertexShader
    .replace(
      "#include <common>",
      `#include <common>
uniform vec3 uAqxTarget;
varying float vAqxKeep;`,
    )
    .replace(
      "#include <project_vertex>",
      `#include <project_vertex>
vec4 aqxOrigin = vec4(0.0, 0.0, 0.0, 1.0);
#ifdef USE_INSTANCING
  aqxOrigin = instanceMatrix * aqxOrigin;
#endif
vec3 aqxO = (modelMatrix * aqxOrigin).xyz + vec3(0.0, 2.5, 0.0);
vec3 aqxTo = uAqxTarget - cameraPosition;
float aqxLen = length(aqxTo);
vec3 aqxDir = aqxTo / aqxLen;
float aqxT = dot(aqxO - cameraPosition, aqxDir);
vAqxKeep = step(55.0, distance(aqxO, cameraPosition));
if (aqxT > 0.0 && aqxT < aqxLen - 12.0) {
  float aqxR = length(aqxO - (cameraPosition + aqxDir * aqxT));
  vAqxKeep = min(vAqxKeep, step(mix(8.0, 16.0, clamp(aqxT / aqxLen, 0.0, 1.0)), aqxR));
}`,
    );
  shader.fragmentShader = shader.fragmentShader
    .replace(
      "#include <common>",
      `#include <common>
varying float vAqxKeep;`,
    )
    .replace(
      "void main() {",
      `void main() {
  if (vAqxKeep < 0.5) discard;`,
    );
}

/** Small deterministic hash, so the same building always gets the same facade. */
export function hash(s: string) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** Deterministic pseudo-random numbers in [0, 1). */
export function rng(seed: number) {
  let a = seed >>> 0 || 1;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
