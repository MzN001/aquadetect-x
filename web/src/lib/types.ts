/**
 * AquaDetect X — shared API contract.
 *
 * This file is the single source of truth for every payload exchanged between
 * the FastAPI backend and the web client. The backend mirrors these shapes as
 * Pydantic models (backend/app/schemas.py) and a contract test keeps the two
 * in step. Units: metres of head for pressure, L/s for flow, kW / kWh.
 */

// ───────────────────────────────────────────────────────────── network ──

export type Vec3 = [number, number, number];

export interface Level {
  id: string; // "L00" … "L11"
  name: string;
  elevation: number;
  height: number;
  use: string;
  /** true only where the floor use is published by the university */
  documented: boolean;
  pipe_y: number;
}

export interface NetNode {
  id: string;
  kind: "reservoir" | "junction" | "demand";
  pos: Vec3;
  elevation: number;
  level: string | null;
  zone: string | null;
  label: string;
  head?: number;
  demand?: { base_lps: number; category: string; protected: boolean };
}

export type PipeKind = "suction" | "header" | "riser" | "feed" | "branch" | "cross" | "roof";

export interface Pipe {
  id: string;
  from: string;
  to: string;
  kind: PipeKind;
  path: Vec3[];
  mid: Vec3;
  length: number;
  diameter_mm: number;
  roughness_mm: number;
  minor_k: number;
  level: string | null;
  zone: string;
  riser: "A" | "B" | "C" | "D" | null;
  leak_candidate: boolean;
  label: string;
}

export interface Pump {
  id: string;
  from: string;
  to: string;
  pos: Vec3;
  zone: string;
  label: string;
  curve: [number, number][];
  speed: { default: number; min: number; max: number };
  efficiency: { bep_flow_lps: number; bep_efficiency: number; min_efficiency: number; model: string };
  motor_drive_efficiency: number;
}

export interface Valve {
  id: string;
  type: "isolation" | "prv";
  pipe: string;
  at: "start" | "end";
  normal: "open" | "closed" | "active";
  pos: Vec3;
  level: string | null;
  zone: string;
  label: string;
  setting_m?: number;
}

export interface Sensor {
  id: string;
  kind: "flow" | "pressure" | "consumption";
  class: string;
  mode: "telemetry" | "on_demand";
  target: { type: "pipe" | "node"; id: string };
  at: "start" | "end" | null;
  pos: Vec3;
  level: string | null;
  zone: string;
  label: string;
  unit: string;
  noise: { abs: number; rel: number };
  cost_min: number;
}

export interface Network {
  schema: string;
  meta: {
    name: string;
    disclaimer: string;
    units: Record<string, string>;
    counts: Record<string, number>;
    mean_demand_lps: number;
    total_pipe_length_m: number;
  };
  levels: Level[];
  hydraulics: {
    solver: string;
    headloss: string;
    demand_model: string;
    pda: { minimum_pressure_m: number; required_pressure_m: number; exponent: number };
    reservoir_head_m: number;
    leak_model: { type: string; equation: string; exponent: number; location: string };
    constraints: {
      min_service_pressure_m: number;
      max_pressure_m: number;
      max_velocity_mps: number;
      pump_speed_min: number;
      pump_speed_max: number;
    };
    tick_minutes: number;
  };
  demand_patterns: Record<string, number[]>;
  nodes: NetNode[];
  pipes: Pipe[];
  pumps: Pump[];
  valves: Valve[];
  sensors: Sensor[];
}

// ───────────────────────────────────────────────────────── simulation ──

export type ScenarioId =
  | "hidden_leak"
  | "false_alarm"
  | "unsafe_isolation"
  | "energy_tradeoff";

export interface Scenario {
  id: ScenarioId;
  title: string;
  summary: string;
  /** What the judge should watch for. Never reveals the fault location. */
  watch_for: string;
}

export type Phase =
  | "idle"
  | "monitoring"
  | "anomaly"
  | "investigating"
  | "planning"
  | "awaiting_approval"
  | "executing"
  | "verifying"
  | "resolved"
  | "not_resolved"
  | "closed_no_action";

export interface EngineInfo {
  /** "llm": a language model chooses the tool calls. "policy": the built-in decision policy does. */
  mode: "llm" | "policy";
  provider: string | null;
  model: string | null;
  note: string;
}

export interface SimStatus {
  running: boolean;
  paused: boolean;
  /** ticks per real second */
  speed: number;
  tick: number;
  sim_time_min: number;
  /** e.g. "Mon 10:35" */
  clock: string;
  scenario: ScenarioId | null;
  seed: number;
  /** true once a hidden fault exists. Carries no location or size. */
  fault_injected: boolean;
  phase: Phase;
  engine: EngineInfo;
}

export type StateSource =
  | "model_estimate"
  | "best_fit_hypothesis"
  | "post_intervention_estimate"
  | "ground_truth";

export interface TelemetryReading {
  value: number;
  expected: number;
  sigma: number;
  /** (value - expected) / sigma */
  z: number;
}

/**
 * What the operator's twin shows. Before the reveal it is always a MODEL
 * ESTIMATE — never the hidden plant state. Arrays are aligned with the order
 * of `network.pipes` / `network.nodes`.
 */
export interface TwinState {
  tick: number;
  sim_time_min: number;
  clock: string;
  source: StateSource;
  source_note: string;
  /** signed flow along from→to, L/s */
  pipe_q: number[];
  /** velocity magnitude, m/s */
  pipe_v: number[];
  /** pressure at each node, m */
  node_p: number[];
  /** ids of pipes with no flow path because a valve on them is closed */
  closed_pipes: string[];
  valves: Record<string, "open" | "closed" | "active">;
  pump: { speed: number; flow_lps: number; head_m: number; power_kw: number; efficiency: number };
  telemetry: Record<string, TelemetryReading>;
  totals: {
    inflow_lps: number;
    expected_inflow_lps: number;
    demand_lps: number;
    pump_power_kw: number;
    energy_kwh_today: number;
    /** measured inflow minus expected inflow, integrated since the anomaly began */
    unaccounted_m3: number;
  };
  detector: { score: number; threshold: number; alarm: boolean };
  /** suspect pipes/nodes highlighted during an investigation: id → probability */
  suspects: Record<string, number>;
  /** on-demand points the investigation has read so far */
  measured_points: string[];
}

export interface History {
  sim_time_min: number[];
  inflow_lps: number[];
  expected_inflow_lps: number[];
  detector_score: number[];
  pump_power_kw: number[];
  /** riser meter id (FT-RA…) -> metered L/s, one value per tick */
  risers?: Record<string, number[]>;
  /** riser meter id -> what the model expected, L/s */
  risers_expected?: Record<string, number[]>;
}

// ─────────────────────────────────────────────────────────── incident ──

export interface AffectedSensor {
  sensor_id: string;
  label: string;
  unit: string;
  observed: number;
  expected: number;
  residual: number;
  z: number;
}

export interface AnomalyEvent {
  event_id: string;
  detected_at: string;
  sim_time_min: number;
  clock: string;
  method: string;
  score: number;
  threshold: number;
  /** empirical percentile of the score against normal-operation history, 0–1 */
  confidence: number;
  affected_sensors: AffectedSensor[];
  evidence: string[];
  window: { start_min: number; end_min: number; ticks: number };
}

export interface Hypothesis {
  id: string;
  kind: "leak" | "demand_surge";
  /** pipe id for a leak, demand node id for a surge */
  element_id: string;
  label: string;
  zone: string;
  level: string | null;
  probability: number;
  best_magnitude_lps: number;
  fit: { chi2: number; dof: number; rms_z: number };
}

export interface MeasurementRecord {
  sensor_id: string;
  label: string;
  kind: string;
  unit: string;
  value: number;
  expected_no_fault: number;
  eig_bits: number;
  cost_min: number;
  entropy_before_bits: number;
  entropy_after_bits: number;
  reason: string;
  requested_at: string;
}

export interface PosteriorStep {
  step: number;
  after: string;
  entropy_bits: number;
  top: { id: string; label: string; probability: number }[];
}

export type StopReason =
  | "confident"
  | "budget"
  | "no_informative_measurement"
  | "irreducible"
  | "step_limit"
  | "error";

export interface InvestigationResult {
  status: "localized" | "ambiguous" | "no_leak" | "inconclusive";
  classification: "leak" | "demand_surge" | "undetermined";
  classification_probability: number;
  conclusion: string;
  ranking: Hypothesis[];
  zone_ranking: { zone: string; probability: number }[];
  entropy_bits: { initial: number; final: number };
  hypotheses_tested: number;
  simulations_run: number;
  measurements: MeasurementRecord[];
  cost_min: number;
  budget_min: number;
  stop_reason: StopReason;
  recommendation: "plan_response" | "no_action" | "gather_more";
  posterior_history: PosteriorStep[];
  steps: number;
}

export interface InterventionAction {
  type: "close_valve" | "open_valve" | "set_pump_speed" | "dispatch" | "schedule";
  target?: string;
  value?: number;
  note?: string;
}

export interface Range3 {
  expected: number;
  low: number;
  high: number;
}

export interface InterventionOutcome {
  horizon_h: number;
  water_loss_m3: Range3;
  pump_energy_kwh: Range3;
  unserved_demand_m3: number;
  affected_nodes: string[];
  affected_levels: string[];
  min_pressure_m: number;
  min_pressure_node: string;
  max_pressure_m: number;
  max_velocity_mps: number;
  /** posterior mass of leak hypotheses whose outflow is cut to ~zero */
  leak_isolated_probability: number;
  /** versus doing nothing over the same horizon (negative = saving) */
  delta_water_m3: number;
  delta_energy_kwh: number;
}

export interface SafetyCheck {
  id: string;
  label: string;
  passed: boolean;
  value: number | null;
  limit: number | null;
  unit: string;
  detail: string;
}

export interface SafetyResult {
  passed: boolean;
  checks: SafetyCheck[];
  violations: string[];
}

export interface Intervention {
  id: string;
  kind: "isolate" | "isolate_backfeed" | "pump_trim" | "combined" | "inspect" | "defer" | "monitor";
  title: string;
  description: string;
  actions: InterventionAction[];
  outcome: InterventionOutcome | null;
  safety: SafetyResult | null;
  pareto: boolean;
  /** weighted normalised score, lower is better; null if infeasible or not simulated */
  score: number | null;
  rank: number | null;
}

export interface ResponsePlan {
  status: "recommended" | "no_action" | "needs_investigation";
  recommended_id: string | null;
  rationale: string;
  tradeoffs: string[];
  interventions: Intervention[];
  baseline: InterventionOutcome;
  objective: { weights: { water: number; energy: number; disruption: number }; normalisation: string };
  rejected: { id: string; title: string; reason: string }[];
  steps: number;
}

export interface VerificationMetric {
  name: string;
  unit: string;
  before: number;
  predicted_after: number;
  observed_after: number;
}

export interface Verification {
  status: "verified" | "partial" | "not_resolved";
  summary: string;
  detector_cleared: boolean;
  metrics: VerificationMetric[];
  window_ticks: number;
}

export interface GroundTruth {
  kind: "leak" | "demand_surge" | "none";
  element_id: string | null;
  label: string | null;
  zone: string | null;
  level: string | null;
  magnitude_lps: number | null;
  position_fraction: number | null;
  injected_at_min: number | null;
}

export interface TruthComparison {
  classification_correct: boolean;
  pipe_match: boolean;
  zone_match: boolean;
  /** 1-based rank of the true element in the final ranking, null if absent */
  rank_of_truth: number | null;
  predicted_id: string | null;
  predicted_label: string | null;
  magnitude_error_lps: number | null;
  detection_delay_min: number | null;
  verdict: string;
}

export interface Incident {
  id: string;
  session_id: string;
  scenario: ScenarioId;
  phase: Phase;
  opened_at: string;
  anomaly: AnomalyEvent | null;
  investigation: InvestigationResult | null;
  plan: ResponsePlan | null;
  approval: { status: "pending" | "approved" | "rejected"; intervention_id: string | null; at: string | null } | null;
  executed: {
    intervention_id: string;
    title: string;
    actions: InterventionAction[];
    applied_at: string;
    /** simulated minutes and clock when the approved action was applied */
    applied_sim_min?: number;
    applied_clock?: string;
  } | null;
  verification: Verification | null;
  /** null until the operator reveals it */
  truth: GroundTruth | null;
  comparison: TruthComparison | null;
}

// ──────────────────────────────────────────────────────────── workflow ──

export type WorkflowNodeId =
  | "sensor_monitoring"
  | "anomaly_detection"
  | "investigation_agent"
  | "hypothesis_simulator"
  | "evidence_selection"
  | "response_agent"
  | "intervention_simulator"
  | "optimizer"
  | "safety_validation"
  | "human_approval"
  | "twin_execution"
  | "verification";

export interface WorkflowEvent {
  id: string;
  session_id: string;
  seq: number;
  /** ISO wall-clock timestamp */
  ts: string;
  /** milliseconds since the session started (drives replay) */
  t_ms: number;
  sim_time_min: number;
  node: WorkflowNodeId;
  actor: "system" | "detector" | "investigation_agent" | "response_agent" | "operator";
  type: "status" | "tool_call" | "tool_result" | "decision" | "observation" | "error";
  tool: string | null;
  title: string;
  detail: string | null;
  data: Record<string, unknown> | null;
  /** measured compute time of the tool, present on tool_result */
  duration_ms: number | null;
  status: "running" | "ok" | "failed" | "rejected";
  /** edge to animate, [from, to] */
  edge: [WorkflowNodeId, WorkflowNodeId] | null;
}

export interface AgentTool {
  name: string;
  description: string;
  node: WorkflowNodeId;
}

export interface AgentDescriptor {
  id: "investigation_agent" | "response_agent";
  name: string;
  objective: string;
  inputs: string[];
  outputs: string[];
  tools: AgentTool[];
  decision_boundaries: string[];
  stopping_conditions: string[];
  limits: Record<string, number>;
}

export interface SessionSummary {
  id: string;
  scenario: ScenarioId;
  scenario_title: string;
  started_at: string;
  ended_at: string | null;
  phase: Phase;
  engine: EngineInfo;
  seed: number;
  headline: string;
  event_count: number;
  revealed: boolean;
}

export interface SessionRecord extends SessionSummary {
  incident: Incident;
}

// ────────────────────────────────────────────────────────── evaluation ──

export interface MethodResult {
  id: "baseline_a" | "baseline_b" | "aquadetect";
  name: string;
  description: string;
  detection: {
    tp: number;
    fp: number;
    fn: number;
    tn: number;
    precision: number | null;
    recall: number | null;
    mean_delay_min: number | null;
  };
  localization: { n: number; pipe_accuracy: number | null; zone_accuracy: number | null };
  measurements: { mean_count: number; mean_cost_min: number };
  response: {
    n: number;
    success_rate: number | null;
    mean_water_loss_m3: number;
    mean_pump_energy_kwh: number;
    mean_unserved_m3: number;
    pressure_violations: number;
    unnecessary_interventions: number;
  };
}

export interface EvaluationCase {
  id: string;
  kind: "leak" | "demand_surge" | "normal";
  seed: number;
  truth: GroundTruth;
  outcomes: Record<
    MethodResult["id"],
    {
      detected: boolean;
      delay_min: number | null;
      predicted_id: string | null;
      pipe_match: boolean | null;
      zone_match: boolean | null;
      measurements: number;
      cost_min: number;
      action: string;
      success: boolean | null;
      water_loss_m3: number;
      pump_energy_kwh: number;
      unserved_m3: number;
      violation: boolean;
    }
  >;
}

export interface Evaluation {
  generated_at: string;
  seed: number;
  n_cases: number;
  composition: { leak: number; demand_surge: number; normal: number };
  horizon_h: number;
  engine: EngineInfo;
  duration_s: number;
  methods: MethodResult[];
  cases: EvaluationCase[];
  notes: string[];
}

// ───────────────────────────────────────────────────────────── API I/O ──

export interface StateSnapshot {
  sim: SimStatus;
  twin: TwinState | null;
  history: History;
  incident: Incident | null;
}

/** Server-sent events on GET /api/stream. `event:` name → `data:` JSON. */
export interface StreamEvents {
  sim: SimStatus;
  tick: TwinState;
  /** null when no incident is open: sent on every connect, so a page drops one that was reset away */
  incident: Incident | null;
  workflow: WorkflowEvent;
  eval: { running: boolean; done: number; total: number; message: string };
  /** last of the opening events: the backend copy this stream is on (see api.ts, backendCopy) */
  hello: { instance: string };
}

export interface Health {
  status: "ok";
  version: string;
  engine: EngineInfo;
  solver: string;
}
