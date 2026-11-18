// Copies files the browser needs into public/ before dev and build:
//  - the shared network and building definitions (single source: ../shared)
//  - MapLibre's worker, which must be served from our own origin
import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const web = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const jobs = [
  ["../shared/network.json", "public/data/network.json"],
  ["../shared/building.json", "public/data/building.json"],
  ["node_modules/maplibre-gl/dist/maplibre-gl-worker.mjs", "public/vendor/maplibre-gl-worker.mjs"],
];

for (const [from, to] of jobs) {
  const src = resolve(web, from);
  const dst = resolve(web, to);
  if (!existsSync(src)) {
    console.warn(`sync-assets: missing ${from}`);
    continue;
  }
  mkdirSync(dirname(dst), { recursive: true });
  copyFileSync(src, dst);
}
console.log("sync-assets: public/ is up to date");
