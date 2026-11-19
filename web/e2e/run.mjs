/**
 * End-to-end check of the running product, driven through a real browser.
 *
 *   npm run e2e                  both servers must be up (web :3000, API :8000)
 *   npm run e2e -- --shots       also writes the README screenshots to docs/screenshots
 *   npm run e2e -- --random      let the backend pick the hidden leak instead of pinning seed 7
 *
 * It clicks through the same path a visitor takes: landing, map approach, digital twin, X-ray,
 * a hidden leak, the investigation, the plan, approval, verification, the reveal, the workflow
 * replay and the report. Then it checks the things that must never regress: IDs line up between
 * the twin and the solver, the ground truth stays hidden until it is revealed, an option the
 * safety validator rejected cannot be approved, no visible control is dead, and the pages pass
 * the automated accessibility rules.
 *
 * Uses the Edge or Chrome already installed (AQX_BROWSER=msedge|chrome); nothing is downloaded.
 */
import { mkdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const WEB = process.env.AQX_WEB ?? "http://localhost:3000";
const API = process.env.AQX_API ?? "http://127.0.0.1:8000";
const SHOTS = process.argv.includes("--shots")
  ? resolve(dirname(fileURLToPath(import.meta.url)), "../../docs/screenshots")
  : null;
const HEADED = process.argv.includes("--headed");
/** The interface run is pinned through the same ?seed= a presenter would use, so the check is repeatable. */
const SEED = process.argv.includes("--random") ? null : 7;
const AXE = readFileSync(createRequire(import.meta.url).resolve("axe-core/axe.min.js"), "utf8");

const results = [];
const consoleErrors = [];
let step = "";

function log(msg) {
  console.log(`  ${msg}`);
}

/** Record one named check. A failure is reported and the run carries on, so one break does not hide the next. */
async function check(name, fn) {
  const t0 = Date.now();
  try {
    const detail = await fn();
    results.push({ name, ok: true, detail: detail ?? "" });
    console.log(`PASS  ${name}${detail ? `  (${detail})` : ""}  ${Date.now() - t0} ms`);
    return true;
  } catch (err) {
    const detail = String(err?.message ?? err).split("\n")[0];
    results.push({ name, ok: false, detail });
    console.log(`FAIL  ${name}\n      ${detail}`);
    return false;
  }
}

function expect(cond, message) {
  if (!cond) throw new Error(message);
}

async function api(path, body) {
  const res = await fetch(API + path, body === undefined ? {} : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const buf = Buffer.from(await res.arrayBuffer());
  let json = null;
  try {
    json = JSON.parse(buf.toString("utf8"));
  } catch {
    /* not JSON */
  }
  return { status: res.status, json, buf, type: res.headers.get("content-type") ?? "" };
}

async function untilPhase(targets, ms, label) {
  const t0 = Date.now();
  let last = null;
  while (Date.now() - t0 < ms) {
    const { json } = await api("/api/state");
    const phase = json?.sim?.phase;
    if (phase !== last) {
      log(`${label ?? "phase"}: ${phase} at ${json?.sim?.clock ?? "?"}`);
      last = phase;
    }
    if (targets.includes(phase)) return json;
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`timed out after ${ms / 1000} s waiting for ${targets.join(" / ")}; last phase was ${last}`);
}

/** Visible, enabled controls that have nothing wired to them. */
function deadControls() {
  const props = (el) => {
    const key = Object.keys(el).find((k) => k.startsWith("__reactProps$"));
    return key ? el[key] : null;
  };
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    const s = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && s.visibility !== "hidden" && s.display !== "none" && !el.closest("[inert]");
  };
  const name = (el) => (el.getAttribute("aria-label") || el.textContent || el.getAttribute("title") || el.tagName).trim().replace(/\s+/g, " ").slice(0, 48);
  const dead = [];
  let scanned = 0;
  for (const el of document.querySelectorAll("button, [role=button], [role=tab], [role=switch], [role=radio], [role=checkbox], input, select")) {
    if (!visible(el) || el.disabled || el.getAttribute("aria-disabled") === "true") continue;
    if (el.closest(".maplibregl-ctrl")) continue; // third-party map chrome, wired outside React
    scanned++;
    const p = props(el) ?? {};
    const wired = ["onClick", "onPointerDown", "onMouseDown", "onChange", "onInput"].some((k) => typeof p[k] === "function") || el.type === "submit";
    if (!wired) dead.push(`${el.tagName.toLowerCase()}: ${name(el)}`);
  }
  for (const a of document.querySelectorAll("a")) {
    if (!visible(a)) continue;
    scanned++;
    const href = a.getAttribute("href");
    if (!href || href === "#" || href.startsWith("javascript:")) dead.push(`a: ${name(a)}`);
  }
  const links = [...document.querySelectorAll("a[href^='/']")].map((a) => a.getAttribute("href"));
  return { dead, scanned, links };
}

const internalLinks = new Set();
async function scanControls(page, where) {
  await check(`${where}: no dead controls`, async () => {
    const { dead, scanned, links } = await page.evaluate(deadControls);
    links.forEach((l) => internalLinks.add(l));
    expect(dead.length === 0, `unwired controls: ${dead.join(" | ")}`);
    expect(scanned > 0, "found no controls to scan");
    return `${scanned} controls`;
  });
}

/**
 * Measure what is actually on screen in a region. A WebGL canvas cannot be read back once it has
 * been presented, so this takes a screenshot and analyses it inside the page.
 * Returns the number of distinct tones, the count of pipe-coloured pixels (the saturated cyan of the
 * pressure ramp, which neither the daylight sky nor the tinted glazing reaches) and the dark share.
 */
async function look(page, clip) {
  const png = (await page.screenshot({ type: "png", clip })).toString("base64");
  return page.evaluate(async (b64) => {
    const img = new Image();
    img.src = `data:image/png;base64,${b64}`;
    await img.decode();
    const w = 320;
    const h = Math.max(1, Math.round((img.height / img.width) * w));
    const probe = document.createElement("canvas");
    probe.width = w;
    probe.height = h;
    const g = probe.getContext("2d");
    g.drawImage(img, 0, 0, w, h);
    const d = g.getImageData(0, 0, w, h).data;
    const tones = new Set();
    let water = 0;
    let dark = 0;
    for (let i = 0; i < d.length; i += 4) {
      const [r, gr, b] = [d[i], d[i + 1], d[i + 2]];
      tones.add(`${r >> 4},${gr >> 4},${b >> 4}`);
      // pipe cyan sits at hue 190-202; daylight sky (about 212) and the green-teal glazing (about 180) do not
      const max = Math.max(r, gr, b);
      const span = max - Math.min(r, gr, b);
      if (max === b && span > 0 && b > 120 && span / max > 0.6) {
        const hue = 60 * (4 + (r - gr) / span);
        if (hue >= 190 && hue <= 202) water++;
      }
      if (r + gr + b < 120) dark++;
    }
    return { tones: tones.size, water, dark: dark / (w * h), pixels: w * h };
  }, png);
}

/** Automated accessibility rules (axe-core) against WCAG 2.2 A and AA plus its best-practice set. */
async function a11y(page, where) {
  await check(`${where}: no accessibility violations (axe, WCAG 2.2 AA)`, async () => {
    await page.evaluate(AXE);
    const res = await page.evaluate(() => window.axe.run(document, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"] } }));
    const found = res.violations.map((v) => `${v.id} x${v.nodes.length} at ${v.nodes[0].target.join(" ")}`);
    expect(found.length === 0, found.join(" | "));
    return `${res.passes.length} rules passed`;
  });
}

async function shot(page, name) {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: resolve(SHOTS, `${name}.jpg`), type: "jpeg", quality: 88 });
  log(`screenshot ${name}.jpg`);
}

// ─────────────────────────────────────────────────────────────────────────────

console.log(`AquaDetect X end-to-end check\n  web ${WEB}\n  api ${API}\n`);

const up = await check("servers are reachable", async () => {
  const health = await api("/api/health");
  expect(health.status === 200, `API health returned ${health.status}`);
  const home = await fetch(WEB);
  expect(home.status === 200, `web returned ${home.status}`);
  return `engine ${health.json.engine?.mode}, ${health.json.solver ?? health.json.hydraulics ?? "solver ok"}`;
});
if (!up) {
  console.log("\nStart both servers first:  npm run dev   and   uvicorn app.main:app --port 8000");
  process.exit(1);
}

// reset to a known state before anything is clicked
await api("/api/sim/reset", {});

let network = null;
await check("twin and solver share one set of IDs", async () => {
  const fromApi = (await api("/api/network")).json;
  const fromWeb = await (await fetch(`${WEB}/data/network.json`)).json();
  network = fromApi;
  const ids = (n) => [n.pipes.map((p) => p.id), n.nodes.map((p) => p.id), n.valves.map((p) => p.id), n.sensors.map((p) => p.id)].map((a) => a.join(",")).join("|");
  expect(ids(fromApi) === ids(fromWeb), "the network the web app draws differs from the one the solver uses");
  const state = (await api("/api/state")).json;
  expect(state.twin.pipe_q.length === fromApi.pipes.length, `state carries ${state.twin.pipe_q.length} pipe flows for ${fromApi.pipes.length} pipes`);
  expect(state.twin.pipe_v.length === fromApi.pipes.length, "pipe velocity array is misaligned");
  expect(state.twin.node_p.length === fromApi.nodes.length, `state carries ${state.twin.node_p.length} node pressures for ${fromApi.nodes.length} nodes`);
  expect(state.twin.pipe_q.some((q) => Math.abs(q) > 1e-6), "the hydraulic solution has no flow anywhere");
  expect(state.twin.node_p.every((p) => Number.isFinite(p)), "the hydraulic solution has a non-finite pressure");
  return `${fromApi.pipes.length} pipes, ${fromApi.nodes.length} nodes, ${fromApi.valves.length} valves, ${fromApi.sensors.length} sensors`;
});

const browser = await chromium.launch({
  channel: process.env.AQX_BROWSER ?? "msedge",
  headless: !HEADED,
  args: ["--use-angle=d3d11", "--enable-gpu", "--ignore-gpu-blocklist"],
});
const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1.5, reducedMotion: "no-preference" });
const page = await context.newPage();
page.on("console", (m) => {
  if (m.type() === "error") consoleErrors.push(`[${step}] ${m.text().slice(0, 300)}`);
});
page.on("pageerror", (e) => consoleErrors.push(`[${step}] uncaught: ${e.message.slice(0, 300)}`));

try {
  // ── 1. landing ────────────────────────────────────────────────────────────
  step = "landing";
  await page.goto(WEB, { waitUntil: "networkidle" });

  await check("landing: heading, identifier and calls to action", async () => {
    const h1 = (await page.locator("h1").first().innerText()).replace(/\s+/g, " ").trim();
    expect(h1 === "The Invisible, Made Visible.", `heading reads "${h1}"`);
    await page.getByText("AQUADETECT X / TEAM MAZE", { exact: false }).first().waitFor({ timeout: 5000 });
    const enter = page.getByRole("link", { name: /Enter Digital Twin/ }).first();
    const explore = page.getByRole("link", { name: /Explore the AI System/ }).first();
    const launch = page.getByRole("link", { name: /Launch Simulation/ }).first();
    expect((await enter.getAttribute("href"))?.startsWith("/twin"), "Enter Digital Twin does not lead to the twin");
    expect((await explore.getAttribute("href")) === "/workflow", "Explore the AI System does not lead to the workflow");
    expect((await launch.getAttribute("href"))?.startsWith("/twin"), "Launch Simulation does not lead to the twin");
    return "three calls to action wired";
  });

  await check("landing: navigation has exactly the four experiences", async () => {
    const labels = (await page.locator("header nav a").allInnerTexts()).map((t) => t.trim()).filter(Boolean);
    const want = ["Overview", "Digital Twin", "Agent Workflow", "Consumption"];
    expect(JSON.stringify(labels) === JSON.stringify(want), `navigation reads ${labels.join(" | ")}`);
    return labels.join(" | ");
  });

  await check("landing: team and members in the footer", async () => {
    const footer = (await page.locator("footer").last().innerText()).replace(/\s+/g, " ");
    for (const who of ["Team MAZE", "Fuad", "Zubair", "Abdul Ahad", "Sadiq", "Farooq"]) expect(footer.toLowerCase().includes(who.toLowerCase()), `footer does not name ${who}`);
    return "Team MAZE and five members";
  });

  await check("landing: the 3D hero draws the building, with nothing chasing the pointer", async () => {
    const canvas = page.locator("canvas").first();
    await canvas.waitFor({ timeout: 20000 });
    await page.waitForTimeout(2500);
    const box = await canvas.boundingBox();
    const clip = { x: Math.max(0, box.x), y: Math.max(0, box.y), width: Math.min(box.width, 1440 - Math.max(0, box.x)), height: Math.min(box.height, 900 - Math.max(0, box.y)) };
    await page.mouse.move(clip.x + clip.width * 0.62, clip.y + clip.height * 0.45);
    await page.waitForTimeout(600);
    const seen = await look(page, clip);
    expect(seen.tones > 40, `the hero shows only ${seen.tones} distinct tones`);
    // the old X-ray lens was a black disc that followed the mouse; the hero must not darken under it
    expect(seen.dark < 0.04, `${(seen.dark * 100).toFixed(1)}% of the hero is near-black under the pointer`);
    return `${seen.tones} tones, ${(seen.dark * 100).toFixed(1)}% near-black under the pointer`;
  });
  await shot(page, "landing");
  await scanControls(page, "landing");
  await a11y(page, "landing");

  // ── 2. geographic approach ────────────────────────────────────────────────
  step = "approach";
  const seenStages = new Set();
  await check("approach: real map loads and flies UAE to Abu Dhabi to the campus", async () => {
    await page.getByRole("link", { name: /Enter Digital Twin/ }).first().click();
    await page.waitForURL(/\/twin/);
    const root = page.locator("[data-stage]");
    await root.waitFor({ timeout: 20000 });
    await page.locator(".maplibregl-canvas").waitFor({ timeout: 20000 });
    const t0 = Date.now();
    let grabbed = false;
    while (Date.now() - t0 < 60000) {
      const stage = await root.getAttribute("data-stage");
      const map = await root.getAttribute("data-map-stage");
      if (stage === "map" && map) seenStages.add(map);
      if (!grabbed && map === "abudhabi") {
        await page.waitForTimeout(1500);
        await shot(page, "approach");
        grabbed = true;
      }
      if (stage === "twin") break;
      await page.waitForTimeout(200);
    }
    for (const s of ["uae", "abudhabi", "campus"]) expect(seenStages.has(s), `the approach never reached the "${s}" stage (saw ${[...seenStages].join(", ")})`);
    expect(!(await page.getByText("Map tiles could not be loaded").count()), "the map failed to load its tiles and the approach was skipped");
    return [...seenStages].join(" → ");
  });

  await check("approach: hands over to the 3D twin", async () => {
    const root = page.locator("[data-stage]");
    await page.waitForFunction(() => document.querySelector("[data-stage]")?.getAttribute("data-stage") === "twin", null, { timeout: 30000 });
    expect((await page.locator(".maplibregl-canvas").count()) === 0, "the map is still mounted after the handover");
    await page.getByRole("toolbar", { name: "Simulation controls" }).waitFor({ timeout: 10000 });
    expect(!new URL(page.url()).searchParams.has("intro"), "the intro flag is still in the address bar");
    return `stage ${await root.getAttribute("data-stage")}`;
  });
  await page.waitForTimeout(2500); // camera settles on the home view
  await shot(page, "twin");

  // ── 3. X-ray ──────────────────────────────────────────────────────────────
  step = "twin";
  await check("twin: X-ray opens the facade onto the pipe network", async () => {
    const root = page.locator("[data-stage]");
    const stage = { x: 300, y: 80, width: 740, height: 720 }; // the scene between the two side panels
    const before = await look(page, stage);
    await page.getByRole("switch", { name: /X-ray/ }).click();
    await page.waitForFunction(() => document.querySelector("[data-stage]")?.getAttribute("data-xray") === "on", null, { timeout: 5000 });
    await page.getByText("not actual campus engineering drawings", { exact: false }).first().waitFor({ timeout: 5000 });
    await page.waitForTimeout(2200);
    const after = await look(page, stage);
    expect(before.water < 60, `pipes were already visible through the closed facade (${before.water} pipe pixels)`);
    expect(after.water > 400 && after.water > before.water * 8, `only ${after.water} pipe-coloured pixels are visible in X-ray (${before.water} before)`);
    // X-ray is deep navy with glowing pipes: more of the frame should turn dark than in the lit dusk
    // facade (itself about a sixth dark). Both towers' floor plates and networks are drawn, so a good
    // part of the frame stays light.
    expect(after.dark > 0.25 && after.dark > before.dark + 0.1, `the scene did not go dark in X-ray (${(before.dark * 100).toFixed(0)}% → ${(after.dark * 100).toFixed(0)}% dark)`);
    return `pipe pixels ${before.water} → ${after.water} of ${after.pixels}, x-ray ${await root.getAttribute("data-xray")}`;
  });

  await check("twin: floor focus responds", async () => {
    // floors are focused from their labels in the 3D view; a second click clears the focus
    const level = page.getByRole("button", { name: /^L07, focus/ });
    await level.click();
    expect((await level.getAttribute("aria-pressed")) === "true", "level focus did not switch on");
    await level.click();
    expect((await level.getAttribute("aria-pressed")) === "false", "level focus did not clear");
    return "L07 focus";
  });

  // ── 4. a hidden leak, end to end, through the interface ───────────────────
  let sessionId = null;
  let truth = null;
  await check("scenario: start, speed up and inject a hidden leak from the interface", async () => {
    if (SEED !== null) await page.evaluate((seed) => window.history.replaceState(null, "", `/twin?seed=${seed}`), SEED);
    await page.getByLabel("Scenario").selectOption("hidden_leak");
    await page.getByRole("button", { name: "Start simulation" }).click();
    if (SEED !== null) await page.getByText(`seed ${SEED}`, { exact: true }).waitFor({ timeout: 10000 });
    await page.getByRole("radiogroup", { name: "Simulation speed" }).getByRole("radio", { name: "4×" }).click();
    const inject = page.getByRole("button", { name: /Inject hidden/ });
    await page.waitForFunction(() => [...document.querySelectorAll("button")].some((b) => /Inject hidden/.test(b.textContent ?? "") && !b.disabled), null, { timeout: 30000 });
    const reply = page.waitForResponse((r) => r.url().endsWith("/api/sim/inject"));
    await inject.click();
    const body = await (await reply).json();
    const leaked = Object.keys(body).filter((k) => !["ok", "injected", "sim_time_min", "clock"].includes(k));
    expect(leaked.length === 0, `the inject reply carries extra fields: ${leaked.join(", ")}`);
    return `${SEED === null ? "random seed" : `seed ${SEED}`}, injected at ${body.clock}; reply has no location`;
  });

  await check("scenario: detector raises the alarm and the investigation concludes", async () => {
    // the caption over the twin narrates the incident from the moment the detector fires
    await page.getByRole("status").filter({ hasText: /Anomaly detected|Finding the exact spot/ }).first().waitFor({ timeout: 180000 });
    const state = await untilPhase(["awaiting_approval", "closed_no_action", "resolved", "not_resolved"], 300000, "hidden leak");
    const inc = state.incident;
    sessionId = inc.session_id;
    expect(inc.anomaly.score > inc.anomaly.threshold, "the alarm fired below its own limit");
    expect(inc.investigation.simulations_run > 0, "the investigation ran no hydraulic simulations");
    expect(inc.investigation.measurements.length > 0, "the investigation requested no evidence");
    expect(inc.investigation.measurements.every((m) => m.eig_bits >= 0), "an evidence request carries a negative information gain");
    expect(state.sim.phase === "awaiting_approval", `the run ended in ${state.sim.phase} before any plan was offered`);
    return `${inc.investigation.status}: ${inc.investigation.simulations_run} simulations, ${inc.investigation.measurements.length} readings, ${inc.investigation.cost_min} technician-minutes`;
  });

  await check("scenario: ground truth is hidden before the reveal", async () => {
    const state = (await api("/api/state")).json;
    expect(state.incident.truth === null && state.incident.comparison === null, "the live incident already exposes the ground truth");
    expect(state.twin.source !== "ground_truth", "the twin is drawing ground truth before the reveal");
    const record = (await api(`/api/sessions/${sessionId}`)).json;
    expect(record.incident.truth === null, "the stored session exposes the ground truth");
    const events = (await api(`/api/sessions/${sessionId}/events`)).json;
    const peeking = events.filter((e) => /ground.?truth|\btruth\b|\bactual\b/i.test(JSON.stringify([e.title, e.detail, e.data])));
    expect(peeking.length === 0, `${peeking.length} events before the reveal mention the ground truth, first: ${peeking[0]?.title}`);
    return `twin shows ${state.twin.source}; ${events.length} events carry no truth`;
  });

  await check("scenario: the plan is shown with its safety checks and waits for approval", async () => {
    // suspects are highlighted in X-ray, and following the incident has already framed the leading one
    await page.getByRole("tab", { name: /Incident/ }).click();
    await page.getByRole("status").filter({ hasText: "Waiting for your approval" }).waitFor({ timeout: 20000 });
    const approve = page.getByRole("button", { name: "Approve simulated action" });
    await approve.waitFor({ timeout: 20000 });
    await page.getByRole("list", { name: "Safety validation" }).waitFor({ timeout: 5000 });
    const checks = await page.getByRole("list", { name: "Safety validation" }).getByRole("listitem").count();
    expect(checks >= 4, `only ${checks} safety checks are listed`);
    await page.waitForTimeout(1800);
    await shot(page, "twin-xray");
    return `${checks} safety checks listed`;
  });

  await check("scenario: approving applies the action and the outcome is verified", async () => {
    const before = (await api("/api/state")).json;
    const rec = before.incident.plan.interventions.find((i) => i.id === before.incident.plan.recommended_id);
    await page.getByRole("button", { name: "Approve simulated action" }).scrollIntoViewIfNeeded();
    await page.getByRole("button", { name: "Approve simulated action" }).click();
    const state = await untilPhase(["resolved", "not_resolved"], 180000, "after approval");
    const v = state.incident.verification;
    expect(state.incident.executed?.intervention_id === rec.id, "the executed action is not the one that was approved");
    expect(v && v.metrics.length >= 3, "verification reported no metrics");
    // The leak is wherever the backend put it. An isolation must clear it ("verified"); where only a pump
    // trim is safe, the honest result is "partial": the prediction held and the leak runs on until repair.
    const isolates = rec.actions.some((a) => a.type === "close_valve");
    const fine = isolates ? v.status === "verified" : ["verified", "partial"].includes(v.status);
    expect(fine, `verification ended as ${v.status}: ${v.summary}`);
    expect((v.status === "verified") === (state.sim.phase === "resolved"), `phase ${state.sim.phase} does not match a ${v.status} verification`);
    return `${rec.title} → ${v.status}`;
  });

  await check("scenario: after the fix the walls close, the building heals and the savings are shown", async () => {
    // the camera holds on the fix for a few seconds, then the walls close and the healing sweep runs
    await page.waitForFunction(
      () => [...document.querySelectorAll('[role="switch"]')].find((b) => /X-ray/.test(b.textContent ?? ""))?.getAttribute("aria-checked") === "false",
      null,
      { timeout: 20000 },
    );
    const card = page.getByRole("region", { name: "Impact of the fix" });
    await card.waitFor({ timeout: 10000 });
    const text = (await card.innerText()).replace(/\s+/g, " ");
    for (const unit of ["m³", "kWh", "CO₂", "AED"]) expect(text.includes(unit), `the impact card shows no ${unit}`);
    await page.getByRole("tab", { name: /Incident/ }).click();
    const block = (await page.getByRole("region", { name: "Impact in Abu Dhabi" }).innerText()).replace(/\s+/g, " ");
    expect(/Without · 1 month/.test(block) && /With AquaDetect X/.test(block), "the panel does not compare with and without the system");
    const saved = text.match(/water saved\s*([\d,.]+)\s*m³/i);
    expect(saved && Number(saved[1].replace(/,/g, "")) > 1, `the card claims no water saved (${saved?.[1]})`);
    await page.waitForTimeout(1200);
    await shot(page, "twin-healed");
    return `walls closed, ${saved[1]} m³ a month saved`;
  });

  await check("scenario: revealing the leak compares it with the diagnosis", async () => {
    const reveal = page.getByRole("button", { name: /Reveal actual/ });
    await reveal.scrollIntoViewIfNeeded();
    await reveal.click();
    await page.getByText(/Exact pipe|Pipe missed/).first().waitFor({ timeout: 15000 });
    const state = (await api("/api/state")).json;
    truth = state.incident.truth;
    expect(truth && state.incident.comparison, "the reveal returned no ground truth");
    expect(state.twin.source === "ground_truth", `after the reveal the twin still shows ${state.twin.source}`);
    const known = new Set([...network.pipes.map((p) => p.id), ...network.nodes.map((n) => n.id), ...network.sensors.map((s) => s.id), ...network.valves.map((v) => v.id)]);
    expect(truth.element_id === null || known.has(truth.element_id), `the revealed element ${truth.element_id} is not in the network`);
    const c = state.incident.comparison;
    return `${truth.kind} on ${truth.element_id}; pipe ${c.pipe_match ? "matched" : "missed"}, zone ${c.zone_match ? "matched" : "missed"}`;
  });
  await page.waitForTimeout(1500);
  await shot(page, "twin-revealed");

  await check("twin: the incident report downloads as a PDF", async () => {
    const link = page.getByRole("link", { name: /Download incident report/ });
    await link.scrollIntoViewIfNeeded();
    const href = await link.getAttribute("href");
    expect(href && href.endsWith(`/api/sessions/${sessionId}/report.pdf`), `the report link points at ${href}`);
    const pdf = await api(`/api/sessions/${sessionId}/report.pdf`);
    expect(pdf.status === 200, `the report returned ${pdf.status}`);
    expect(pdf.type.includes("application/pdf"), `the report is served as ${pdf.type}`);
    expect(pdf.buf.subarray(0, 5).toString("latin1") === "%PDF-", "the report is not a PDF file");
    expect(pdf.buf.length > 8000, `the report is only ${pdf.buf.length} bytes`);
    const text = pdf.buf.toString("latin1");
    expect(/Baseline/.test(text) || pdf.buf.length > 12000, "the report carries no benchmark");
    return `${(pdf.buf.length / 1024).toFixed(0)} kB`;
  });
  await scanControls(page, "twin");
  await a11y(page, "twin");

  // ── 5. workflow ───────────────────────────────────────────────────────────
  step = "workflow";
  await page.goto(`${WEB}/workflow`, { waitUntil: "networkidle" });
  const stat = async (label) => (await page.locator("dl dt", { hasText: label }).locator("xpath=following-sibling::dd[1]").innerText()).trim();

  let full = null;
  await check("workflow: the diagram and the feed show the recorded execution", async () => {
    await page.locator(".react-flow__node").first().waitFor({ timeout: 20000 });
    const nodes = await page.locator(".react-flow__node").count();
    expect(nodes === 12, `the diagram has ${nodes} nodes, not 12`);
    const agents = await page.locator(".react-flow__node", { hasText: /Agent 0[12]/i }).count();
    expect(agents === 2, `the diagram shows ${agents} agents, not exactly two`);
    const stored = (await api(`/api/sessions/${sessionId}/events`)).json;
    await page.waitForFunction((n) => [...document.querySelectorAll("dl dt")].some((dt) => dt.textContent === "Events" && Number(dt.nextElementSibling?.textContent) === n), stored.length, { timeout: 15000 });
    full = { events: await stat("Events"), calls: await stat("Tool calls"), reads: await stat("Evidence requested"), rejected: await stat("Safety rejections") };
    expect(Number(full.calls) === stored.filter((e) => e.type === "tool_call").length, "the tool-call count differs from the stored log");
    expect(Number(full.calls) > 0, "no tool calls were recorded");
    return `${full.events} events, ${full.calls} tool calls, ${full.reads} readings requested`;
  });
  await shot(page, "workflow");

  await check("workflow: selecting a node opens its details", async () => {
    await page.locator(".react-flow__node", { hasText: "Leak Investigation Agent" }).click();
    await page.getByRole("tab", { name: "Leak Investigation Agent" }).waitFor({ timeout: 5000 });
    const text = await page.getByRole("complementary", { name: "Execution activity" }).innerText();
    expect(/tools?/i.test(text), "the agent details do not list its tools");
    await page.getByRole("tab", { name: "Live activity" }).click();
    return "agent details open";
  });

  await check("workflow: replay reproduces the stored events", async () => {
    await page.getByRole("radiogroup", { name: "Replay speed" }).getByRole("radio", { name: "4×" }).click();
    await page.getByRole("button", { name: "Replay from start" }).click();
    await page.waitForFunction(() => /Replay · event \d+ of \d+/i.test(document.body.innerText), null, { timeout: 5000 });
    const early = Number(await stat("Events"));
    expect(early < Number(full.events), "the replay did not start from the beginning");
    await page.waitForFunction((n) => [...document.querySelectorAll("dl dt")].some((dt) => dt.textContent === "Events" && dt.nextElementSibling?.textContent === n), full.events, { timeout: 120000 });
    const again = { events: await stat("Events"), calls: await stat("Tool calls"), reads: await stat("Evidence requested"), rejected: await stat("Safety rejections") };
    expect(JSON.stringify(again) === JSON.stringify(full), `replay ended with ${JSON.stringify(again)}, the live run had ${JSON.stringify(full)}`);
    const a = (await api(`/api/sessions/${sessionId}/events`)).json;
    const b = (await api(`/api/sessions/${sessionId}/events`)).json;
    expect(JSON.stringify(a) === JSON.stringify(b), "the stored event log is not stable between reads");
    expect(a.every((e, i) => i === 0 || e.t_ms >= a[i - 1].t_ms), "stored events are not in time order");
    return `replayed ${again.events} events to the same totals`;
  });
  await page.getByRole("button", { name: "Show the full session" }).click();
  await scanControls(page, "workflow");
  await a11y(page, "workflow");

  // ── 5b. consumption ───────────────────────────────────────────────────────
  step = "consumption";
  await page.goto(`${WEB}/consumption`, { waitUntil: "networkidle" });
  await check("consumption: today's metered use, the riser meters and the model's split", async () => {
    await page.getByRole("heading", { level: 1, name: /Where the water goes/ }).waitFor({ timeout: 15000 });
    await page.getByText("Water today", { exact: true }).waitFor({ timeout: 15000 });
    const tiles = (await page.locator("main").innerText()).replace(/\s+/g, " ");
    const water = Number((tiles.match(/Water today\s*([\d,.]+)\s*m³/i)?.[1] ?? "").replace(/,/g, ""));
    expect(water > 0, `no metered water today (${water})`);
    const chart = await page.getByRole("img", { name: /Water use by hour of the day/ }).getAttribute("aria-label");
    expect(/metered so far today/.test(chart ?? ""), `the hourly chart has no metered hours: ${chart}`);
    const risers = await page.locator("section", { hasText: "Riser meters" }).locator("li").count();
    expect(risers === 4, `${risers} riser meters listed, not 4`);
    for (const t of ["By floor", "By use", "Largest users"]) expect(tiles.includes(t), `the ${t} panel is missing`);
    return `${water} m³ metered today, 4 riser meters`;
  });
  await shot(page, "consumption");
  await scanControls(page, "consumption");
  await a11y(page, "consumption");

  // ── 6. three pages only ───────────────────────────────────────────────────
  await check("the app has four pages and no results page", async () => {
    const gone = await fetch(`${WEB}/results`);
    expect(gone.status === 404, `/results answered ${gone.status}`);
    return "/results is gone; the report is a PDF";
  });

  // ── 7. safety and evaluation, at the API ──────────────────────────────────
  step = "safety";
  await check("safety: an option the validator rejected cannot be approved", async () => {
    await api("/api/sim/reset", {});
    await api("/api/sim/start", { scenario: "unsafe_isolation", seed: 7 });
    await api("/api/sim/speed", { speed: 4 });
    await new Promise((r) => setTimeout(r, 2500));
    await api("/api/sim/inject", {});
    const state = await untilPhase(["awaiting_approval", "closed_no_action", "resolved", "not_resolved"], 300000, "unsafe isolation");
    expect(state.sim.phase === "awaiting_approval", `the run ended in ${state.sim.phase}`);
    const plan = state.incident.plan;
    const rejected = plan.interventions.filter((i) => i.safety && !i.safety.passed);
    expect(rejected.length > 0, "the planner proposed nothing the validator had to reject");
    expect(!rejected.some((i) => i.id === plan.recommended_id), "a rejected option is the recommendation");
    const attempt = await api("/api/incident/approve", { intervention_id: rejected[0].id });
    expect(attempt.status === 422, `approving a rejected option returned ${attempt.status}`);
    const still = (await api("/api/state")).json;
    expect(still.sim.phase === "awaiting_approval" && !still.incident.executed, "the rejected option changed the simulation");
    const ok = await api("/api/incident/approve", { intervention_id: plan.recommended_id });
    expect(ok.status === 200, `approving the recommendation returned ${ok.status}`);
    const done = await untilPhase(["resolved", "not_resolved"], 180000, "after approval");
    expect(done.sim.phase === "resolved", `the recommended action ended as ${done.incident.verification?.status}: ${done.incident.verification?.summary}`);
    return `"${rejected[0].title}" refused (422): ${rejected[0].safety.violations[0] ?? "failed validation"}`;
  });

  await check("evaluation: three methods on the same seeded cases", async () => {
    const ev = await api("/api/evaluation");
    expect(ev.status === 200, `no benchmark is stored (${ev.status})`);
    const methods = ev.json.methods.map((m) => m.id ?? m.method ?? m.name);
    expect(ev.json.methods.length === 3, `the benchmark has ${ev.json.methods.length} methods`);
    expect(Number.isInteger(ev.json.seed), "the benchmark does not record its seed");
    return `${ev.json.n_cases ?? ev.json.cases?.length ?? "?"} cases, seed ${ev.json.seed}, methods ${methods.join(", ")}`;
  });

  await check("every internal link resolves", async () => {
    const broken = [];
    for (const href of internalLinks) {
      const res = await fetch(WEB + href, { redirect: "manual" });
      if (res.status >= 400) broken.push(`${href} → ${res.status}`);
    }
    expect(broken.length === 0, broken.join(", "));
    return `${internalLinks.size} links`;
  });

  await check("no errors in the browser console", async () => {
    expect(consoleErrors.length === 0, `${consoleErrors.length} errors, first: ${consoleErrors[0]}`);
    return "clean";
  });
} finally {
  await api("/api/sim/reset", {}).catch(() => {});
  await browser.close();
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length} of ${results.length} checks passed.`);
if (failed.length) {
  console.log(failed.map((f) => `  - ${f.name}: ${f.detail}`).join("\n"));
  process.exit(1);
}
