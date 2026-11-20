import type { Incident, SimStatus, TwinState, WorkflowEvent } from "./types";

/**
 * Keeping the page in step with the one backend copy that holds its simulation.
 *
 * The live stream is the truth: it says what is happening now, in order. A snapshot fetched over
 * REST is older than anything the stream has said since it connected, and on a serverless host it
 * may even come from another copy of the backend that knows nothing of the run. These helpers
 * decide what a snapshot may fill in. They are pure, so the rules can be tested without a browser.
 */

/** What the stream has delivered since it last (re)connected. */
export interface StreamSeen {
  sim: boolean;
  twin: boolean;
  incident: boolean;
}
export const nothingSeen = (): StreamSeen => ({ sim: false, twin: false, incident: false });

interface Live {
  sim: SimStatus | null;
  twin: TwinState | null;
  incident: Incident | null;
}

/** A snapshot only fills what the stream has not delivered yet. It never replaces the stream's word. */
export function fillFromSnapshot(current: Live, snapshot: Live, seen: StreamSeen): Live {
  return {
    sim: seen.sim ? current.sim : snapshot.sim,
    twin: seen.twin ? current.twin : snapshot.twin,
    incident: seen.incident ? current.incident : snapshot.incident,
  };
}

/** One run's events: the fetched record merged with what the stream delivered meanwhile, in order, none twice. */
export function mergeEvents(fetched: WorkflowEvent[], live: WorkflowEvent[], sessionId: string): WorkflowEvent[] {
  const byId = new Map<string, WorkflowEvent>();
  for (const e of fetched) if (e.session_id === sessionId) byId.set(e.id, e);
  for (const e of live) if (e.session_id === sessionId) byId.set(e.id, e);
  return [...byId.values()].sort((a, b) => a.seq - b.seq);
}

/** The backend says an incident is open or finished, yet the page holds none: it has fallen out of step. */
export function outOfStep(sim: Pick<SimStatus, "phase"> | null, incident: Incident | null): boolean {
  return !!sim && sim.phase !== "idle" && sim.phase !== "monitoring" && incident === null;
}

/** True when the page holds a run's incident but not that run's recorded events (after a reload, say). */
export function missingEvents(incident: Pick<Incident, "session_id"> | null, events: WorkflowEvent[]): boolean {
  return !!incident && (events.length === 0 || events[0].session_id !== incident.session_id);
}
