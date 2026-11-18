// Saves one nominal hydraulic snapshot from the running backend so the landing page can
// show real modelled flow without needing the API:  node scripts/bake-nominal.mjs
import { writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const api = (process.env.NEXT_PUBLIC_API_URL ?? "http://127.0.0.1:8000").replace(/\/$/, "");
const out = resolve(dirname(fileURLToPath(import.meta.url)), "../public/data/nominal-state.json");

const res = await fetch(`${api}/api/state`);
if (!res.ok) throw new Error(`backend answered ${res.status}`);
const { twin } = await res.json();
if (!twin?.pipe_q?.length) throw new Error("the backend returned no twin state");

const round = (a, d) => a.map((v) => Number(v.toFixed(d)));
writeFileSync(
  out,
  JSON.stringify({
    note: "Nominal EPANET solution (no fault) exported from the AquaDetect X backend. Simulated.",
    clock: twin.clock,
    source: twin.source,
    pipe_q: round(twin.pipe_q, 5),
    pipe_v: round(twin.pipe_v, 4),
    node_p: round(twin.node_p, 3),
  }),
);
console.log(`wrote ${out} (${twin.pipe_q.length} pipes, ${twin.node_p.length} nodes, ${twin.clock})`);
