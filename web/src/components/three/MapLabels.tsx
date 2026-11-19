"use client";

import { Html } from "@react-three/drei";

export interface MapLabel {
  name: string;
  ar: string | null;
  x: number;
  z: number;
  y?: number;
}

/**
 * Street and landmark names from OpenStreetMap, in English and Arabic, standing on the map like signs.
 * Purely informative: they never take the pointer, so the twin underneath stays fully interactive.
 */
export function MapLabels({ streets, places, groundY }: { streets: MapLabel[]; places: MapLabel[]; groundY: number }) {
  return (
    <group>
      {streets.map((s) => (
        <Html key={`s-${s.name}`} position={[s.x, groundY + 2.2, s.z]} zIndexRange={[8, 0]} style={{ pointerEvents: "none" }}>
          <div className="-translate-x-1/2 -translate-y-1/2 whitespace-nowrap rounded-md border border-white/70 bg-white/85 px-2 py-1 text-center shadow-[0_6px_16px_-8px_rgb(15_27_45/0.45)] backdrop-blur-sm">
            <p className="text-[11px] font-semibold leading-tight text-[#0f1b2d]">{s.name}</p>
            {s.ar && (
              <p dir="rtl" lang="ar" className="text-[10.5px] leading-tight text-[#53647b]">
                {s.ar}
              </p>
            )}
          </div>
        </Html>
      ))}
      {places.map((p) => (
        <Html key={`p-${p.name}`} position={[p.x, groundY + (p.y ?? 20) + 3, p.z]} zIndexRange={[8, 0]} style={{ pointerEvents: "none" }}>
          <div className="flex -translate-x-1/2 -translate-y-full items-center gap-1.5 whitespace-nowrap rounded-full border border-white/70 bg-white/85 py-1 pl-1.5 pr-2.5 shadow-[0_6px_16px_-8px_rgb(15_27_45/0.45)] backdrop-blur-sm">
            <span aria-hidden className="size-2 rounded-full bg-[#2563eb] ring-2 ring-[#2563eb]/25" />
            <span className="text-[11px] font-medium leading-none text-[#0f1b2d]">{p.name}</span>
          </div>
        </Html>
      ))}
    </group>
  );
}
