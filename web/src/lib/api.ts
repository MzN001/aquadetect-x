import type {
  AgentDescriptor,
  Evaluation,
  Health,
  Incident,
  Scenario,
  ScenarioId,
  SessionRecord,
  SessionSummary,
  SimStatus,
  StateSnapshot,
  WorkflowEvent,
} from "./types";

/**
 * The backend's base URL. NEXT_PUBLIC_API_URL wins when set. Otherwise a page opened on this
 * machine talks to the local backend on :8000, and a deployed page uses its own origin, where
 * the host routes /api/* to the backend.
 */
export function apiBase(): string {
  const configured = process.env.NEXT_PUBLIC_API_URL;
  if (configured !== undefined) return configured.replace(/\/$/, "");
  const host = typeof window === "undefined" ? "localhost" : window.location.hostname;
  return /^(localhost|127\.0\.0\.1|\[::1\])$/.test(host) ? "http://127.0.0.1:8000" : "";
}

export class ApiError extends Error {
  status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

// ──────────────────────────────────────────────── one backend copy ──
//
// The simulation lives in the memory of one backend process. A serverless host starts a second
// copy when requests arrive together, and that copy knows nothing of a run in progress. So the
// page remembers which copy its live stream is on (the stream says so in its `hello` event) and
// names it on every request; any other copy refuses with 412 and the request is sent again.

const COPY_KEY = "aqx-backend-copy";
/** A remembered copy older than this has almost certainly been recycled by the host. */
const COPY_TTL_MS = 10 * 60 * 1000;
/** The status another copy answers with, having touched nothing (backend: InstanceGuard). */
const WRONG_COPY = 412;
/** Asked again up to this many times, a little later each time: about five seconds in all. */
const RETRIES = 9;
/** Requests go one at a time, so one that never answers must not hold the rest back for ever. */
const TIMEOUT_MS = 30_000;

/** The copy this page's stream has said it is on. */
let confirmed: string | null = null;
/** The copy an earlier page in this browser was on; undefined until storage has been read. */
let remembered: string | null | undefined;

export const backendCopy = {
  /** The copy this page's stream is on. Requests name it only once the stream has said so. */
  get: (): string | null => confirmed,
  /**
   * The copy to ask the stream for: this page's, or the one this browser was on before a reload
   * or in another tab, so a run in progress is found again. It may be gone; the stream finds out.
   */
  wanted(): string | null {
    if (confirmed) return confirmed;
    if (remembered === undefined) {
      remembered = null;
      try {
        const saved = JSON.parse(window.localStorage.getItem(COPY_KEY) ?? "null") as { id?: unknown; at?: unknown } | null;
        if (saved && typeof saved.id === "string" && typeof saved.at === "number" && Date.now() - saved.at < COPY_TTL_MS) remembered = saved.id;
      } catch {
        /* storage blocked or cleared, or no window yet: the page starts without a remembered copy */
      }
    }
    return remembered;
  },
  set(id: string | null) {
    confirmed = id;
    remembered = id;
    try {
      if (id) window.localStorage.setItem(COPY_KEY, JSON.stringify({ id, at: Date.now() }));
      else window.localStorage.removeItem(COPY_KEY);
    } catch {
      /* the page still works for this visit; it only forgets the copy on reload */
    }
  },
};

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

const asJson = <T>(res: Response) => res.json() as Promise<T>;

async function send<T>(path: string, init?: RequestInit, read: (res: Response) => Promise<T> = asJson): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    const want = backendCopy.get();
    let res: Response;
    try {
      res = await fetch(apiBase() + path, {
        ...init,
        headers: { "Content-Type": "application/json", ...(want ? { "X-AQX-Want": want } : {}), ...(init?.headers ?? {}) },
        cache: "no-store",
        signal: init?.signal ?? AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (err) {
      const slow = err instanceof DOMException && err.name === "TimeoutError";
      throw new ApiError(slow ? "The simulation backend took too long to answer. Try again." : "The simulation backend is not reachable.", 0);
    }
    if (res.status === WRONG_COPY && attempt < RETRIES) {
      // another copy answered and touched nothing: ask again, a little later each time
      await pause(120 * (attempt + 1));
      continue;
    }
    if (!res.ok) {
      let detail = res.statusText;
      try {
        const body = await res.json();
        if (typeof body?.detail === "string") detail = body.detail;
      } catch {
        /* keep the status text */
      }
      throw new ApiError(res.status === WRONG_COPY ? "The simulation did not answer in time. Try again." : detail, res.status);
    }
    return read(res);
  }
}

// One request at a time. Several at once is what makes the host start another copy.
let queue: Promise<unknown> = Promise.resolve();

function request<T>(path: string, init?: RequestInit, read?: (res: Response) => Promise<T>): Promise<T> {
  const run = queue.then(() => send<T>(path, init, read));
  queue = run.catch(() => undefined);
  return run;
}

const post = <T>(path: string, body?: unknown) =>
  request<T>(path, { method: "POST", body: body === undefined ? undefined : JSON.stringify(body) });

/** `?want=` for the one request that cannot carry a header: the event stream. */
const wanted = () => {
  const want = backendCopy.wanted();
  return want ? `?want=${encodeURIComponent(want)}` : "";
};

const reportPath = (id: string) => `/api/sessions/${encodeURIComponent(id)}/report.pdf`;
/** A copy that does not hold the run says it has no such session. Asked again this many times. */
const REPORT_TRIES = 4;

/**
 * The incident report, as a PDF file in memory.
 *
 * A plain download link cannot name a backend copy or ask again, so a copy without the run answers
 * it with an error and the browser saves that error as the "file". Fetched here, the report comes
 * from the copy that holds the run, and nothing is handed to the browser unless it is a PDF.
 */
async function report(id: string): Promise<Blob> {
  for (let attempt = 1; ; attempt++) {
    try {
      const file = await request<Blob>(reportPath(id), undefined, (res) => res.blob());
      if ((await file.slice(0, 5).text()) !== "%PDF-") throw new ApiError("The report did not arrive as a PDF.", 0);
      return file.type === "application/pdf" ? file : new Blob([file], { type: "application/pdf" });
    } catch (err) {
      const elsewhere = err instanceof ApiError && err.status === 404;
      if (!elsewhere || attempt >= REPORT_TRIES) throw err;
      await pause(250 * attempt);
    }
  }
}

export const api = {
  health: () => request<Health>("/api/health"),
  state: () => request<StateSnapshot>("/api/state"),
  scenarios: () => request<Scenario[]>("/api/scenarios"),
  agents: () => request<AgentDescriptor[]>("/api/agents"),

  start: (scenario: ScenarioId, seed?: number) => post<SimStatus>("/api/sim/start", { scenario, seed }),
  pause: () => post<SimStatus>("/api/sim/pause"),
  resume: () => post<SimStatus>("/api/sim/resume"),
  reset: () => post<SimStatus>("/api/sim/reset"),
  speed: (speed: number) => post<SimStatus>("/api/sim/speed", { speed }),
  inject: () => post<{ ok: boolean }>("/api/sim/inject"),

  approve: (intervention_id: string) => post<Incident>("/api/incident/approve", { intervention_id }),
  reject: () => post<Incident>("/api/incident/reject"),
  reveal: () => post<Incident>("/api/incident/reveal"),

  sessions: () => request<SessionSummary[]>("/api/sessions"),
  session: (id: string) => request<SessionRecord>(`/api/sessions/${id}`),
  events: (id: string) => request<WorkflowEvent[]>(`/api/sessions/${id}/events`),
  /** Where the report lives: what a new tab or "save link as" opens. A click uses `report`. */
  reportUrl: (id: string) => apiBase() + reportPath(id),
  report,
  reportName: (id: string) => `aquadetect-${id}.pdf`,

  evaluation: () => request<Evaluation>("/api/evaluation"),
  runEvaluation: (seed?: number) => post<{ started: boolean }>("/api/evaluation/run", { seed }),

  streamUrl: () => `${apiBase()}/api/stream${wanted()}`,
};
