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
  constructor(
    message: string,
    public status: number,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(apiBase() + path, {
      ...init,
      headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) },
      cache: "no-store",
    });
  } catch {
    throw new ApiError("The simulation backend is not reachable.", 0);
  }
  if (!res.ok) {
    let detail = res.statusText;
    try {
      const body = await res.json();
      if (typeof body?.detail === "string") detail = body.detail;
    } catch {
      /* keep the status text */
    }
    throw new ApiError(detail, res.status);
  }
  return (await res.json()) as T;
}

const post = <T>(path: string, body?: unknown) =>
  request<T>(path, { method: "POST", body: body === undefined ? undefined : JSON.stringify(body) });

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
  reportUrl: (id: string) => `${apiBase()}/api/sessions/${id}/report.pdf`,

  evaluation: () => request<Evaluation>("/api/evaluation"),
  runEvaluation: (seed?: number) => post<{ started: boolean }>("/api/evaluation/run", { seed }),

  streamUrl: () => `${apiBase()}/api/stream`,
};
