"use client";

import { Map as MapLibre, Marker, setWorkerUrl, type LayerSpecification, type StyleSpecification } from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import { useEffect, useRef } from "react";
import { ARRIVAL_AZIMUTH_DEG, ARRIVAL_PITCH_DEG } from "@/components/three/TwinScene";
import type { Building } from "@/lib/store";

export type MapStage = "loading" | "uae" | "abudhabi" | "campus" | "arrived";

const STYLE_URL = "https://tiles.openfreemap.org/styles/positron";
/** Served from public/ (see scripts/sync-assets.mjs); bundlers do not always resolve the package's own worker URL. */
const WORKER_URL = "/vendor/maplibre-gl-worker.mjs";
const UAE_BOUNDS: [[number, number], [number, number]] = [
  [51.2, 22.3],
  [56.7, 26.4],
];

const P = {
  paper: "#f4f0e8",
  land: "#f1ede4",
  green: "#ebe8da",
  water: "#d6dfe1",
  waterLine: "#c9d4d7",
  road: "#fbf9f5",
  roadMinor: "#ebe5da",
  casing: "#d6cfc1",
  rail: "#cfc8ba",
  building: "#e6dfd2",
  buildingEdge: "#d6cfc1",
  ink: "#171717",
  ink2: "#6c685f",
};

/** Recolour the OpenFreeMap "positron" style into the product palette. Geometry is untouched. */
function toPaper(style: StyleSpecification): StyleSpecification {
  const layers = style.layers.map((layer): LayerSpecification => {
    const l = structuredClone(layer) as LayerSpecification & { paint?: Record<string, unknown>; layout?: Record<string, unknown> };
    const id = l.id;
    const paint = (l.paint ??= {});
    if (l.type === "background") paint["background-color"] = P.paper;
    else if (l.type === "fill") {
      if (id.startsWith("water")) paint["fill-color"] = P.water;
      else if (id.startsWith("park") || id.includes("wood")) paint["fill-color"] = P.green;
      else if (id.startsWith("building")) {
        paint["fill-color"] = P.building;
        paint["fill-outline-color"] = P.buildingEdge;
        l.maxzoom = 14.6;
      } else paint["fill-color"] = P.land;
      delete paint["fill-pattern"];
    } else if (l.type === "line") {
      if (id.startsWith("waterway")) paint["line-color"] = P.waterLine;
      else if (id.startsWith("boundary")) {
        paint["line-color"] = P.ink;
        paint["line-opacity"] = id.includes("disputed") ? 0.2 : 0.42;
      } else if (id.startsWith("railway")) paint["line-color"] = P.rail;
      else if (id.includes("casing")) paint["line-color"] = P.casing;
      else if (id.includes("minor") || id.includes("path") || id.includes("subtle")) paint["line-color"] = P.roadMinor;
      else paint["line-color"] = P.road;
    } else if (l.type === "symbol") {
      const capital = id.includes("capital") || id.includes("country");
      paint["text-color"] = capital ? P.ink : P.ink2;
      paint["text-halo-color"] = P.paper;
      paint["text-halo-width"] = 1.4;
      if (id.includes("shield")) (l.layout ??= {}).visibility = "none";
      if (id === "label_city_capital" && l.filter)
        l.filter = ["all", l.filter, ["!=", ["coalesce", ["get", "name:en"], ["get", "name:latin"], ["get", "name"]], "Abu Dhabi"]] as typeof l.filter;
    }
    return l;
  });
  return { ...style, layers };
}

interface Props {
  building: Building;
  onStage: (stage: MapStage) => void;
  onDone: () => void;
  onFail: () => void;
}

export default function MapIntro({ building, onStage, onDone, onFail }: Props) {
  const el = useRef<HTMLDivElement>(null);
  const readout = useRef<HTMLParagraphElement>(null);
  const cb = useRef({ onStage, onDone, onFail });
  useEffect(() => {
    cb.current = { onStage, onDone, onFail };
  });

  useEffect(() => {
    const container = el.current;
    if (!container) return;
    let cancelled = false;
    let map: MapLibre | null = null;
    const timers: ReturnType<typeof setTimeout>[] = [];
    const wait = (ms: number) => new Promise<void>((r) => timers.push(setTimeout(r, ms)));
    const fail = () => {
      if (!cancelled) cb.current.onFail();
    };
    const guard = setTimeout(fail, 12000);
    const geo = building.geo;
    const bearing = geo.x_axis_bearing_deg - 90 + ARRIVAL_AZIMUTH_DEG;

    (async () => {
      let style: StyleSpecification;
      try {
        style = toPaper(await (await fetch(STYLE_URL)).json());
      } catch {
        return fail();
      }
      if (cancelled) return;

      setWorkerUrl(WORKER_URL);
      map = new MapLibre({
        container,
        style,
        bounds: UAE_BOUNDS,
        fitBoundsOptions: { padding: { top: 120, bottom: 150, left: 60, right: 60 } },
        interactive: false,
        attributionControl: { compact: false },
        maxPitch: 75,
        fadeDuration: 150,
      });
      const m = map;
      m.on("move", () => {
        const c = m.getCenter();
        if (readout.current)
          readout.current.textContent = `${c.lat.toFixed(4)}° N   ${c.lng.toFixed(4)}° E   ·   zoom ${m.getZoom().toFixed(1)}`;
      });
      m.on("error", () => {
        if (!m.isStyleLoaded()) fail();
      });

      await new Promise<void>((r) => m.once("load", () => r()));
      clearTimeout(guard);
      if (cancelled) return;

      // City blocks rise as the camera tilts; the campus block is the only black one.
      m.addLayer({
        id: "aqx-buildings-3d",
        type: "fill-extrusion",
        source: "openmaptiles",
        "source-layer": "building",
        minzoom: 14,
        paint: {
          "fill-extrusion-color": P.building,
          "fill-extrusion-height": ["interpolate", ["linear"], ["zoom"], 14, 0, 15.2, ["coalesce", ["get", "render_height"], 12]],
          "fill-extrusion-base": ["coalesce", ["get", "render_min_height"], 0],
          "fill-extrusion-opacity": 0.92,
        },
      });
      const ring = geo.footprint_lonlat;
      const cx = ring.reduce((a, p) => a + p[0], 0) / ring.length;
      const cy = ring.reduce((a, p) => a + p[1], 0) / ring.length;
      const proud = ring.map(([lon, lat]) => [cx + (lon - cx) * 1.035, cy + (lat - cy) * 1.035]);
      m.addSource("aqx-campus", {
        type: "geojson",
        data: { type: "Feature", properties: {}, geometry: { type: "Polygon", coordinates: [proud] } },
      });
      m.addLayer({
        id: "aqx-campus-3d",
        type: "fill-extrusion",
        source: "aqx-campus",
        minzoom: 12,
        paint: {
          "fill-extrusion-color": P.ink,
          "fill-extrusion-height": ["interpolate", ["linear"], ["zoom"], 13.5, 0, 15.2, building.roof_elevation + 2],
          "fill-extrusion-opacity": 1,
          "fill-extrusion-vertical-gradient": false,
        },
      });

      const pin = (label: string, sub: string) => {
        const node = document.createElement("div");
        node.className = "aqx-pin";
        node.innerHTML = `<span class="aqx-pin-dot"></span><span class="aqx-pin-label"><b>${label}</b><i>${sub}</i></span>`;
        return node;
      };
      const city = new Marker({ element: pin("Abu Dhabi", "Capital of the UAE"), anchor: "left", offset: [-7, 0] })
        .setLngLat([geo.abu_dhabi.lon, geo.abu_dhabi.lat])
        .addTo(m);
      const campus = new Marker({ element: pin("Liwa University", building.building), anchor: "left", offset: [-7, 0] }).setLngLat([
        geo.wing_center.lon,
        geo.wing_center.lat,
      ]);

      const arrive = () => new Promise<void>((r) => m.once("moveend", () => r()));
      cb.current.onStage("uae");
      await wait(2300);
      if (cancelled) return;

      cb.current.onStage("abudhabi");
      m.flyTo({ center: [geo.abu_dhabi.lon, geo.abu_dhabi.lat], zoom: 11.3, duration: 4300, curve: 1.35 });
      await arrive();
      await wait(900);
      if (cancelled) return;

      cb.current.onStage("campus");
      city.remove();
      campus.addTo(m);
      m.flyTo({
        center: [geo.wing_center.lon, geo.wing_center.lat],
        zoom: 17.9,
        pitch: ARRIVAL_PITCH_DEG,
        bearing,
        duration: 5600,
        curve: 1.5,
      });
      await arrive();
      if (!m.areTilesLoaded()) await Promise.race([new Promise<void>((r) => m.once("idle", () => r())), wait(1800)]);
      await wait(650);
      if (cancelled) return;
      cb.current.onStage("arrived");
      cb.current.onDone();
    })();

    return () => {
      cancelled = true;
      clearTimeout(guard);
      timers.forEach(clearTimeout);
      map?.remove();
    };
  }, [building]);

  return (
    <div className="absolute inset-0">
      <div ref={el} className="!absolute inset-0 h-full w-full" role="img" aria-label="Map flying from the United Arab Emirates to the Liwa University campus in Abu Dhabi" />
      <p ref={readout} className="num pointer-events-none absolute bottom-5 left-5 whitespace-pre text-[11px] text-ink-2 md:left-8" />
    </div>
  );
}
