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

/** Dusk, as in the university's own photograph: deep blue overhead, the last warm light low in the west. */
export const DUSK = {
  zenith: new THREE.Color("#143566"),
  horizon: new THREE.Color("#7f9bc6"),
  below: new THREE.Color("#3a3f4c"),
  sun: new THREE.Color("#ffa863"),
  ground: new THREE.Color("#4a4a52"),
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
/** The setting sun: due west (bearing 270), a few degrees above the horizon, in front of the street facade. */
export const SUN_DUSK: [number, number, number] = [-124, 21, 158];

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

export type Palette = typeof DAY;

export type SkyMaterial = THREE.ShaderMaterial & {
  uniforms: Record<"uZenith" | "uHorizon" | "uBelow" | "uSun" | "uCloud", { value: THREE.Color }> & {
    uSunDir: { value: THREE.Vector3 };
    uSunK: { value: number };
    uClouds: { value: number };
  };
};

/** A gradient sky with a sun. Drawn on the inside of a sphere centred on whoever looks at it. */
export function createSkyMaterial(palette: Palette = DAY, sunPosition = SUN_POSITION): SkyMaterial {
  const sunDir = new THREE.Vector3(...sunPosition).normalize();
  return new THREE.ShaderMaterial({
    vertexShader: SKY_VERT,
    fragmentShader: SKY_FRAG,
    uniforms: {
      uZenith: { value: palette.zenith.clone() },
      uHorizon: { value: palette.horizon.clone() },
      uBelow: { value: palette.below.clone() },
      uSun: { value: palette.sun.clone() },
      uSunDir: { value: sunDir },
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
 * The same rule for instanced things (street trees, parked cars, lamps, rooftop plant), decided once per
 * instance: one standing in the way disappears whole instead of dissolving into a dither pattern.
 * `near` clears the space in front of the camera; the cone widens from `coneNear` to `coneFar` metres
 * between the camera and the tower.
 */
export function cutawayPerInstance({ near = 55, coneNear = 8, coneFar = 16, lift = 2.5 } = {}) {
  return (shader: THREE.WebGLProgramParametersWithUniforms) => {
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
vec3 aqxO = (modelMatrix * aqxOrigin).xyz + vec3(0.0, ${lift.toFixed(1)}, 0.0);
vec3 aqxTo = uAqxTarget - cameraPosition;
float aqxLen = length(aqxTo);
vec3 aqxDir = aqxTo / aqxLen;
float aqxT = dot(aqxO - cameraPosition, aqxDir);
vAqxKeep = step(${near.toFixed(1)}, distance(aqxO, cameraPosition));
if (aqxT > 0.0 && aqxT < aqxLen - 12.0) {
  float aqxR = length(aqxO - (cameraPosition + aqxDir * aqxT));
  vAqxKeep = min(vAqxKeep, step(mix(${coneNear.toFixed(1)}, ${coneFar.toFixed(1)}, clamp(aqxT / aqxLen, 0.0, 1.0)), aqxR));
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
  };
}

export const patchCutawayPerInstance = cutawayPerInstance();

/**
 * Neighbouring buildings that stand in the line of sight to the tower are hidden whole, decided once per
 * building from its centre, radius and roof height, so nothing dissolves into a dither pattern.
 * Needs the attributes `aqxCenter` (x, z, radius) and `aqxTop` (roof height). Also provides `vAqxWorld`.
 */
export function patchBuildingCutaway(shader: THREE.WebGLProgramParametersWithUniforms) {
  shader.uniforms.uAqxTarget = { value: CUT_TARGET };
  shader.vertexShader = shader.vertexShader
    .replace(
      "#include <common>",
      `#include <common>
attribute vec3 aqxCenter;
uniform vec3 uAqxTarget;
varying vec3 vAqxWorld;
varying float vAqxKeep;`,
    )
    .replace(
      "#include <project_vertex>",
      `#include <project_vertex>
vAqxWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;
{
  // test against the sight line to the foot of the tower, the most demanding one; the corridor widens
  // towards the tower so both wings stay clear
  vec3 tgt = vec3(uAqxTarget.x, 3.0, uAqxTarget.z);
  vec3 to = tgt - cameraPosition;
  float len = length(to);
  vec3 dir = to / len;
  vec3 c = vec3(aqxCenter.x, 0.0, aqxCenter.y);
  // where the sight line passes closest to the building (in plan), and how high it is there
  float along = dot(c.xz - cameraPosition.xz, dir.xz) / max(1e-6, dot(dir.xz, dir.xz));
  vec3 p = cameraPosition + dir * along;
  float d = length(p.xz - c.xz);
  float reach = aqxCenter.z + 6.0 + 34.0 * clamp(along / len, 0.0, 1.0);
  float blocks = step(0.0, along) * step(along, len - 16.0) * step(d, reach) * step(p.y, aqxTop + 2.0);
  float close = 1.0 - step(48.0, length(vec2(c.x, c.z) - cameraPosition.xz));
  vAqxKeep = 1.0 - max(blocks, close);
}`,
    );
  shader.fragmentShader = shader.fragmentShader
    .replace(
      "#include <common>",
      `#include <common>
varying vec3 vAqxWorld;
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
