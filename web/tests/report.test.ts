// The report button once handed the browser whatever the backend answered. When a copy that did
// not hold the run answered, the "download" was a small JSON error saved as report.json.
// These tests pin what the page asks for and what it is willing to save.
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { api, backendCopy } from "../src/lib/api.ts";

const PDF = "%PDF-1.4\n% a report\n";
const pdf = () => new Response(PDF, { status: 200, headers: { "content-type": "application/pdf" } });
const json = (status: number, detail: string) =>
  new Response(JSON.stringify({ detail }), { status, headers: { "content-type": "application/json" } });

const realFetch = globalThis.fetch;
/** Answers each request with the next reply in turn and records what was asked. */
function backend(...replies: (() => Response)[]) {
  const asked: { url: string; want: string | null }[] = [];
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    asked.push({ url: String(url), want: new Headers(init?.headers).get("X-AQX-Want") });
    return replies[Math.min(asked.length, replies.length) - 1]();
  }) as typeof fetch;
  return asked;
}

afterEach(() => {
  globalThis.fetch = realFetch;
  backendCopy.set(null);
});

test("the report is asked of the copy the stream is on, again and again until that copy answers", async () => {
  backendCopy.set("aaaa1111");
  const refused = () => json(412, "Another copy of the simulation answered. Ask again.");
  const asked = backend(refused, refused, pdf);
  const file = await api.report("S-1");
  assert.equal(await file.text(), PDF);
  assert.equal(file.type, "application/pdf");
  assert.equal(asked.length, 3);
  for (const a of asked) {
    assert.equal(a.want, "aaaa1111");
    assert.ok(a.url.endsWith("/api/sessions/S-1/report.pdf"), a.url);
  }
});

test("a copy that says it has no such session is asked again", async () => {
  const asked = backend(() => json(404, "Session not found"), pdf);
  const file = await api.report("S-1");
  assert.equal(await file.text(), PDF);
  assert.equal(asked.length, 2);
});

test("an answer that is not a PDF is never handed to the browser as one", async () => {
  backend(() => new Response(JSON.stringify({ detail: "odd" }), { status: 200, headers: { "content-type": "application/json" } }));
  await assert.rejects(api.report("S-1"), /did not arrive as a PDF/);
});

test("a session that is really gone ends in an error, not in a saved file", async () => {
  const asked = backend(() => json(404, "Session not found"));
  await assert.rejects(api.report("S-1"), /Session not found/);
  assert.equal(asked.length, 4);
});

test("a file sent without a type is still saved as a PDF", async () => {
  backend(() => new Response(PDF, { status: 200, headers: { "content-type": "application/octet-stream" } }));
  assert.equal((await api.report("S-1")).type, "application/pdf");
});

test("the link's own address names no backend copy, so it cannot go stale", () => {
  backendCopy.set("aaaa1111");
  assert.ok(api.reportUrl("S-1").endsWith("/api/sessions/S-1/report.pdf"));
  assert.equal(api.reportName("S-1"), "aquadetect-S-1.pdf");
});
