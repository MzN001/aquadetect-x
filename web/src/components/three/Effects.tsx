"use client";

import { Bloom, EffectComposer, N8AO, SMAA, ToneMapping, Vignette } from "@react-three/postprocessing";
import { ToneMappingMode } from "postprocessing";

/**
 * The finishing pass for the twin. Bloom lets the network, the leak and the lit windows glow; tone
 * mapping keeps bright cladding from clipping; SMAA smooths the edges. Ambient occlusion is available
 * with ?ao=1 but off by default, for the frame rate. In X-ray the bloom opens up, so the pipes carry
 * the picture.
 */
/** Profiling switches: ?fx=0 turns the chain off, ?bloom=0 drops the bloom, ?ao=1 adds ambient occlusion. */
const param = (k: string) => (typeof window !== "undefined" ? new URLSearchParams(window.location.search).get(k) : null);

export function Effects({ xray, lite = false }: { xray: boolean; lite?: boolean }) {
  if (param("fx") === "0") return null;
  // Ambient occlusion halves the frame rate on a laptop GPU (24 fps with it, 54 without, at
  // 1440 x 900), so it is off unless asked for with ?ao=1.
  const ao = param("ao") === "1" && !lite;
  const bloom = param("bloom") !== "0";
  return (
    <EffectComposer multisampling={0} enableNormalPass={false}>
      {ao ? <N8AO
        halfRes
        quality="performance"
        aoRadius={4.5}
        distanceFalloff={1.4}
        intensity={xray ? 1.2 : 2.8}
        color={xray ? "#020814" : "#14202f"}
      /> : <></>}
      {bloom ? <Bloom mipmapBlur levels={5} luminanceThreshold={xray ? 0.42 : 0.95} luminanceSmoothing={0.25} intensity={xray ? 1.25 : 0.4} radius={0.72} /> : <></>}
      <ToneMapping mode={ToneMappingMode.NEUTRAL} />
      <SMAA />
      <Vignette offset={0.3} darkness={xray ? 0.5 : 0.28} />
    </EffectComposer>
  );
}
