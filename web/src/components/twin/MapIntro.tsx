"use client";

import {
  Map as MapLibre,
  Marker,
  setWorkerUrl,
  type LayerSpecification,
  type StyleSpecification,
  type VectorTileSource,
} from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import { useEffect, useRef } from "react";
import { ARRIVAL_AZIMUTH_DEG, ARRIVAL_PITCH_DEG } from "@/components/three/TwinScene";
import type { Building } from "@/lib/store";

export type MapStage = "loading" | "uae" | "abudhabi" | "campus" | "arrived";
const ORDER: MapStage[] = ["loading", "uae", "abudhabi", "campus", "arrived"];

const STYLE_URL = "https://tiles.openfreemap.org/styles/positron";
/** Served from public/ (see scripts/sync-assets.mjs); bundlers do not always resolve the package's own worker URL. */
const WORKER_URL = "/vendor/maplibre-gl-worker.mjs";
const UAE_BOUNDS: [[number, number], [number, number]] = [
  [51.2, 22.3],
  [56.7, 26.4],
];
/** One continuous descent from the whole country to the campus. */
const FLIGHT_MS = 4200;
const ARRIVAL_ZOOM = 17.9;
/** The country view stays at least this long, and at most HOLD_MAX_MS while the flight's tiles and the twin get ready. */
const HOLD_MIN_MS = 800;
const HOLD_MAX_MS = 3000;

const P = {
  paper: "#f6f8fb",
  land: "#eef2f7",
  green: "#d6ead0",
  water: "#a9d1ec",
  waterLine: "#8cc0e3",
  road: "#ffffff",
  roadMinor: "#e6ecf3",
  casing: "#d2dbe7",
  rail: "#cdd5e0",
  building: "#e1e7ef",
  buildingEdge: "#cfd8e3",
  /** city blocks once they rise: a shade darker than the ground so they read in 3D */
  block: "#d9e1eb",
  ink: "#0f1b2d",
  ink2: "#56667c",
  /** the campus block, raised in brand blue so it reads at a glance */
  campus: "#2563eb",
  campusGlow: "#60a5fa",
};

/** Recolour the OpenFreeMap "positron" style: white land, blue sea, green parks. Geometry is untouched. */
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

/**
 * Fetch the vector tiles the descent will pass through (a 3 × 3 block around the campus at every
 * zoom level from 7 to 14) while the country view is on screen. The tile server allows caching for
 * years, so when the camera gets there the map draws them straight from the browser cache.
 */
function prefetchTiles(template: string, lon: number, lat: number, signal: AbortSignal): Promise<unknown> {
  const jobs: Promise<unknown>[] = [];
  const rad = (lat * Math.PI) / 180;
  for (let z = 7; z <= 14; z++) {
    const n = 2 ** z;
    const x = Math.floor(((lon + 180) / 360) * n);
    const y = Math.floor(((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) * n);
    for (let dx = -1; dx <= 1; dx++)
      for (let dy = -1; dy <= 1; dy++) {
        const url = template.replace("{z}", String(z)).replace("{x}", String(x + dx)).replace("{y}", String(y + dy));
        jobs.push(
          fetch(url, { signal })
            .then((r) => r.arrayBuffer())
            .catch(() => null),
        );
      }
  }
  return Promise.allSettled(jobs);
}

interface Props {
  building: Building;
  /** resolves once the 3D twin behind the map has compiled, so the flight never competes with it */
  sceneReady?: Promise<void>;
  onStage: (stage: MapStage) => void;
  onDone: () => void;
  onFail: () => void;
}

export default function MapIntro({ building, sceneReady, onStage, onDone, onFail }: Props) {
  const el = useRef<HTMLDivElement>(null);
  const readout = useRef<HTMLParagraphElement>(null);
  const cb = useRef({ onStage, onDone, onFail, sceneReady });
  useEffect(() => {
    cb.current = { onStage, onDone, onFail, sceneReady };
  });

  useEffect(() => {
    const container = el.current;
    if (!container) return;
    let cancelled = false;
    let map: MapLibre | null = null;
    const abort = new AbortController();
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
        style = toPaper(await (await fetch(STYLE_URL, { signal: abort.signal })).json());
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
        // Keep loading the tiles of the zoom levels the camera passes through, so the city fills in
        // during the descent instead of all at once at the end.
        cancelPendingTileRequestsWhileZooming: false,
        maxTileCacheSize: 600,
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

      // Soft, high light so the blocks stay pale grey and white rather than dark-walled.
      m.setLight({ anchor: "viewport", color: "#ffffff", intensity: 0.28, position: [1.5, 210, 35] });
      // City blocks rise as the camera comes down; the campus is the one blue block among them.
      m.addLayer({
        id: "aqx-buildings-3d",
        type: "fill-extrusion",
        source: "openmaptiles",
        "source-layer": "building",
        minzoom: 13.2,
        paint: {
          "fill-extrusion-color": P.block,
          "fill-extrusion-height": ["interpolate", ["linear"], ["zoom"], 13.2, 0, 15.4, ["coalesce", ["get", "render_height"], 10]],
          "fill-extrusion-base": ["coalesce", ["get", "render_min_height"], 0],
          "fill-extrusion-opacity": 0.95,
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
      // a soft blue halo on the ground, then the block itself
      m.addLayer({
        id: "aqx-campus-glow",
        type: "line",
        source: "aqx-campus",
        minzoom: 12.5,
        paint: {
          "line-color": P.campusGlow,
          "line-width": ["interpolate", ["linear"], ["zoom"], 12.5, 2, 15, 8, 18, 22],
          "line-blur": ["interpolate", ["linear"], ["zoom"], 12.5, 2, 15, 6, 18, 18],
          "line-opacity": 0.7,
        },
      });
      m.addLayer({
        id: "aqx-campus-3d",
        type: "fill-extrusion",
        source: "aqx-campus",
        minzoom: 12.5,
        paint: {
          "fill-extrusion-color": P.campus,
          "fill-extrusion-height": ["interpolate", ["cubic-bezier", 0.25, 0, 0.2, 1], ["zoom"], 13, 0, 15.6, building.roof_elevation + 2],
          "fill-extrusion-opacity": 0.97,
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

      // The country view holds while the descent's tiles download and the twin compiles behind the map.
      let stage: MapStage = "uae";
      cb.current.onStage("uae");
      const source = m.getSource("openmaptiles") as VectorTileSource | undefined;
      const template = source?.tiles?.[0];
      const tiles = template ? prefetchTiles(template, geo.wing_center.lon, geo.wing_center.lat, abort.signal) : Promise.resolve();
      await Promise.race([Promise.all([tiles, cb.current.sceneReady ?? Promise.resolve(), wait(HOLD_MIN_MS)]), wait(HOLD_MAX_MS)]);
      if (cancelled) return;

      const advance = (next: MapStage) => {
        if (ORDER.indexOf(next) <= ORDER.indexOf(stage)) return;
        stage = next;
        if (next === "campus") {
          city.remove();
          campus.addTo(m);
        }
        cb.current.onStage(next);
      };
      const onMove = () => {
        const z = m.getZoom();
        if (z >= 14) advance("campus");
        else if (z >= 8.2) advance("abudhabi");
      };
      m.on("move", onMove);
      const arrived = new Promise<void>((r) => m.once("moveend", () => r()));
      m.flyTo({
        center: [geo.wing_center.lon, geo.wing_center.lat],
        zoom: ARRIVAL_ZOOM,
        pitch: ARRIVAL_PITCH_DEG,
        bearing,
        duration: FLIGHT_MS,
        curve: 1.42,
      });
      await arrived;
      m.off("move", onMove);
      advance("abudhabi");
      advance("campus");
      if (!m.areTilesLoaded()) await Promise.race([new Promise<void>((r) => m.once("idle", () => r())), wait(900)]);
      await wait(250);
      if (cancelled) return;
      advance("arrived");
      cb.current.onDone();
    })();

    return () => {
      cancelled = true;
      abort.abort();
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
