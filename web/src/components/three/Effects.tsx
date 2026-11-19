"use client";

import { Bloom, EffectComposer, N8AO, SMAA, ToneMapping, Vignette } from "@react-three/postprocessing";
import { ToneMappingMode } from "postprocessing";

/**
 * The finishing pass for the twin. Ambient occlusion grounds the building, the trees and the cars and
 * darkens window reveals and corners; bloom lets the network, the leak and the warm core light glow;
 * tone mapping keeps sunlit stone from clipping; SMAA smooths the edges.
 * By day the occlusion is strong and the bloom only catches real highlights. In X-ray the occlusion
 * eases off and the bloom opens up, so the pipes carry the picture.
 */
export function Effects({ xray }: { xray: boolean }) {
  return (
    <EffectComposer multisampling={0} enableNormalPass={false}>
      <N8AO
        halfRes
        quality="medium"
        aoRadius={4.5}
        distanceFalloff={1.4}
        intensity={xray ? 1.2 : 2.8}
        color={xray ? "#020814" : "#14202f"}
      />
      <Bloom mipmapBlur luminanceThreshold={xray ? 0.42 : 0.95} luminanceSmoothing={0.25} intensity={xray ? 1.25 : 0.4} radius={0.72} />
      <ToneMapping mode={ToneMappingMode.NEUTRAL} />
      <SMAA />
      <Vignette offset={0.3} darkness={xray ? 0.5 : 0.28} />
    </EffectComposer>
  );
}
