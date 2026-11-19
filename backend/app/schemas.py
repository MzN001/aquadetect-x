"""Pydantic mirror of web/src/lib/types.ts — the API contract.

Field names and nesting match the TypeScript interfaces one for one. The
contract test (tests/test_contract.py) parses types.ts and fails if an
interface gains a field this file does not have, or the other way round.
"""
from __future__ import annotations

from typing import Any, Literal, Optional

from pydantic import BaseModel, ConfigDict, Field

Vec3 = tuple[float, float, float]


class Model(BaseModel):
    model_config = ConfigDict(extra="forbid", populate_by_name=True)


# ───────────────────────────────────────────────────────────── network ──

class Level(Model):
    id: str
    name: str
    elevation: float
    height: float
    use: str
    documented: bool
    pipe_y: float


class NodeDemand(Model):
    base_lps: float
    category: str
    protected: bool


class NetNode(Model):
    id: str
    kind: Literal["reservoir", "junction", "demand"]
    pos: Vec3
    elevation: float
    level: Optional[str]
    zone: Optional[str]
    label: str
    head: Optional[float] = None
    demand: Optional[NodeDemand] = None


PipeKind = Literal["suction", "header", "riser", "feed", "branch", "cross", "roof"]


class Pipe(Model):
    id: str
    from_: str = Field(alias="from")
    to: str
    kind: PipeKind
    path: list[Vec3]
    mid: Vec3
    length: float
    diameter_mm: float
    roughness_mm: float
    minor_k: float
    level: Optional[str]
    zone: str
    riser: Optional[Literal["A", "B", "C", "D"]]
    leak_candidate: bool
    label: str


class PumpSpeed(Model):
    default: float
    min: float
    max: float


class PumpEfficiency(Model):
    bep_flow_lps: float
    bep_efficiency: float
    min_efficiency: float
    model: str


class Pump(Model):
    id: str
    from_: str = Field(alias="from")
    to: str
    pos: Vec3
    zone: str
    label: str
    curve: list[tuple[float, float]]
    speed: PumpSpeed
    efficiency: PumpEfficiency
    motor_drive_efficiency: float


class Valve(Model):
    id: str
    type: Literal["isolation", "prv"]
    pipe: str
    at: Literal["start", "end"]
    normal: Literal["open", "closed", "active"]
    pos: Vec3
    level: Optional[str]
    zone: str
    label: str
    setting_m: Optional[float] = None


class SensorTarget(Model):
    type: Literal["pipe", "node"]
    id: str


class SensorNoise(Model):
    abs: float
    rel: float


class Sensor(Model):
    id: str
    kind: Literal["flow", "pressure", "consumption"]
    class_: str = Field(alias="class")
    mode: Literal["telemetry", "on_demand"]
    target: SensorTarget
    at: Optional[Literal["start", "end"]]
    pos: Vec3
    level: Optional[str]
    zone: str
    label: str
    unit: str
    noise: SensorNoise
    cost_min: float


class NetworkMeta(Model):
    name: str
    disclaimer: str
    units: dict[str, str]
    counts: dict[str, int]
    mean_demand_lps: float
    total_pipe_length_m: float


class Pda(Model):
    minimum_pressure_m: float
    required_pressure_m: float
    exponent: float


class LeakModel(Model):
    type: str
    equation: str
    exponent: float
    location: str


class Constraints(Model):
    min_service_pressure_m: float
    max_pressure_m: float
    max_velocity_mps: float
    pump_speed_min: float
    pump_speed_max: float


class Hydraulics(Model):
    model_config = ConfigDict(extra="allow", populate_by_name=True)
    solver: str
    headloss: str
    demand_model: str
    pda: Pda
    reservoir_head_m: float
    leak_model: LeakModel
    constraints: Constraints
    tick_minutes: int


class Network(Model):
    schema_: str = Field(alias="schema")
    meta: NetworkMeta
    levels: list[Level]
    hydraulics: Hydraulics
    demand_patterns: dict[str, list[float]]
    nodes: list[NetNode]
    pipes: list[Pipe]
    pumps: list[Pump]
    valves: list[Valve]
    sensors: list[Sensor]


# ───────────────────────────────────────────────────────── simulation ──

ScenarioId = Literal["hidden_leak", "false_alarm", "unsafe_isolation", "energy_tradeoff"]


class Scenario(Model):
    id: ScenarioId
    title: str
    summary: str
    watch_for: str


Phase = Literal["idle", "monitoring", "anomaly", "investigating", "planning", "awaiting_approval", "executing",
                "verifying", "resolved", "not_resolved", "closed_no_action"]


class EngineInfo(Model):
    mode: Literal["llm", "policy"]
    provider: Optional[str]
    model: Optional[str]
    note: str


class SimStatus(Model):
    running: bool
    paused: bool
    speed: float
    tick: int
    sim_time_min: float
    clock: str
    scenario: Optional[ScenarioId]
    seed: int
    fault_injected: bool
    phase: Phase
    engine: EngineInfo


StateSource = Literal["model_estimate", "best_fit_hypothesis", "post_intervention_estimate", "ground_truth"]


class TelemetryReading(Model):
    value: float
    expected: float
    sigma: float
    z: float


class TwinPump(Model):
    speed: float
    flow_lps: float
    head_m: float
    power_kw: float
    efficiency: float


class TwinTotals(Model):
    inflow_lps: float
    expected_inflow_lps: float
    demand_lps: float
    pump_power_kw: float
    energy_kwh_today: float
    unaccounted_m3: float


class TwinDetector(Model):
    score: float
    threshold: float
    alarm: bool


class TwinState(Model):
    tick: int
    sim_time_min: float
    clock: str
    source: StateSource
    source_note: str
    pipe_q: list[float]
    pipe_v: list[float]
    node_p: list[float]
    closed_pipes: list[str]
    valves: dict[str, Literal["open", "closed", "active"]]
    pump: TwinPump
    telemetry: dict[str, TelemetryReading]
    totals: TwinTotals
    detector: TwinDetector
    suspects: dict[str, float]
    measured_points: list[str]


class History(Model):
    sim_time_min: list[float]
    inflow_lps: list[float]
    expected_inflow_lps: list[float]
    detector_score: list[float]
    pump_power_kw: list[float]
    risers: dict[str, list[float]] = Field(default_factory=dict)            # riser meter id -> metered L/s
    risers_expected: dict[str, list[float]] = Field(default_factory=dict)   # riser meter id -> expected L/s


# ─────────────────────────────────────────────────────────── incident ──

class AffectedSensor(Model):
    sensor_id: str
    label: str
    unit: str
    observed: float
    expected: float
    residual: float
    z: float


class AnomalyWindow(Model):
    start_min: float
    end_min: float
    ticks: int


class AnomalyEvent(Model):
    event_id: str
    detected_at: str
    sim_time_min: float
    clock: str
    method: str
    score: float
    threshold: float
    confidence: float
    affected_sensors: list[AffectedSensor]
    evidence: list[str]
    window: AnomalyWindow


class HypothesisFit(Model):
    chi2: float
    dof: int
    rms_z: float


class Hypothesis(Model):
    id: str
    kind: Literal["leak", "demand_surge"]
    element_id: str
    label: str
    zone: str
    level: Optional[str]
    probability: float
    best_magnitude_lps: float
    fit: HypothesisFit


class MeasurementRecord(Model):
    sensor_id: str
    label: str
    kind: str
    unit: str
    value: float
    expected_no_fault: float
    eig_bits: float
    cost_min: float
    entropy_before_bits: float
    entropy_after_bits: float
    reason: str
    requested_at: str


class PosteriorTop(Model):
    id: str
    label: str
    probability: float


class PosteriorStep(Model):
    step: int
    after: str
    entropy_bits: float
    top: list[PosteriorTop]


StopReason = Literal["confident", "budget", "no_informative_measurement", "irreducible", "step_limit", "error"]


class ZoneProbability(Model):
    zone: str
    probability: float


class EntropyBits(Model):
    initial: float
    final: float


class InvestigationResult(Model):
    status: Literal["localized", "ambiguous", "no_leak", "inconclusive"]
    classification: Literal["leak", "demand_surge", "undetermined"]
    classification_probability: float
    conclusion: str
    ranking: list[Hypothesis]
    zone_ranking: list[ZoneProbability]
    entropy_bits: EntropyBits
    hypotheses_tested: int
    simulations_run: int
    measurements: list[MeasurementRecord]
    cost_min: float
    budget_min: float
    stop_reason: StopReason
    recommendation: Literal["plan_response", "no_action", "gather_more"]
    posterior_history: list[PosteriorStep]
    steps: int


class InterventionAction(Model):
    type: Literal["close_valve", "open_valve", "set_pump_speed", "dispatch", "schedule"]
    target: Optional[str] = None
    value: Optional[float] = None
    note: Optional[str] = None


class Range3(Model):
    expected: float
    low: float
    high: float


class InterventionOutcome(Model):
    horizon_h: float
    water_loss_m3: Range3
    pump_energy_kwh: Range3
    unserved_demand_m3: float
    affected_nodes: list[str]
    affected_levels: list[str]
    min_pressure_m: float
    min_pressure_node: str
    max_pressure_m: float
    max_velocity_mps: float
    leak_isolated_probability: float
    delta_water_m3: float
    delta_energy_kwh: float


class SafetyCheck(Model):
    id: str
    label: str
    passed: bool
    value: Optional[float]
    limit: Optional[float]
    unit: str
    detail: str


class SafetyResult(Model):
    passed: bool
    checks: list[SafetyCheck]
    violations: list[str]


class Intervention(Model):
    id: str
    kind: Literal["isolate", "isolate_backfeed", "pump_trim", "combined", "inspect", "defer", "monitor"]
    title: str
    description: str
    actions: list[InterventionAction]
    outcome: Optional[InterventionOutcome]
    safety: Optional[SafetyResult]
    pareto: bool
    score: Optional[float]
    rank: Optional[int]


class ObjectiveWeights(Model):
    water: float
    energy: float
    disruption: float


class Objective(Model):
    weights: ObjectiveWeights
    normalisation: str


class RejectedOption(Model):
    id: str
    title: str
    reason: str


class ResponsePlan(Model):
    status: Literal["recommended", "no_action", "needs_investigation"]
    recommended_id: Optional[str]
    rationale: str
    tradeoffs: list[str]
    interventions: list[Intervention]
    baseline: InterventionOutcome
    objective: Objective
    rejected: list[RejectedOption]
    steps: int


class VerificationMetric(Model):
    name: str
    unit: str
    before: float
    predicted_after: float
    observed_after: float


class Verification(Model):
    status: Literal["verified", "partial", "not_resolved"]
    summary: str
    detector_cleared: bool
    metrics: list[VerificationMetric]
    window_ticks: int


class GroundTruth(Model):
    kind: Literal["leak", "demand_surge", "none"]
    element_id: Optional[str]
    label: Optional[str]
    zone: Optional[str]
    level: Optional[str]
    magnitude_lps: Optional[float]
    position_fraction: Optional[float]
    injected_at_min: Optional[float]


class TruthComparison(Model):
    classification_correct: bool
    pipe_match: bool
    zone_match: bool
    rank_of_truth: Optional[int]
    predicted_id: Optional[str]
    predicted_label: Optional[str]
    magnitude_error_lps: Optional[float]
    detection_delay_min: Optional[float]
    verdict: str


class Approval(Model):
    status: Literal["pending", "approved", "rejected"]
    intervention_id: Optional[str]
    at: Optional[str]


class Executed(Model):
    intervention_id: str
    title: str
    actions: list[InterventionAction]
    applied_at: str
    # simulated time of the action, so the response time can be read against the alarm
    applied_sim_min: float = 0.0
    applied_clock: str = ""


class Incident(Model):
    id: str
    session_id: str
    scenario: ScenarioId
    phase: Phase
    opened_at: str
    anomaly: Optional[AnomalyEvent]
    investigation: Optional[InvestigationResult]
    plan: Optional[ResponsePlan]
    approval: Optional[Approval]
    executed: Optional[Executed]
    verification: Optional[Verification]
    truth: Optional[GroundTruth]
    comparison: Optional[TruthComparison]


# ──────────────────────────────────────────────────────────── workflow ──

WorkflowNodeId = Literal["sensor_monitoring", "anomaly_detection", "investigation_agent", "hypothesis_simulator",
                         "evidence_selection", "response_agent", "intervention_simulator", "optimizer",
                         "safety_validation", "human_approval", "twin_execution", "verification"]


class WorkflowEvent(Model):
    id: str
    session_id: str
    seq: int
    ts: str
    t_ms: int
    sim_time_min: float
    node: WorkflowNodeId
    actor: Literal["system", "detector", "investigation_agent", "response_agent", "operator"]
    type: Literal["status", "tool_call", "tool_result", "decision", "observation", "error"]
    tool: Optional[str]
    title: str
    detail: Optional[str]
    data: Optional[dict[str, Any]]
    duration_ms: Optional[float]
    status: Literal["running", "ok", "failed", "rejected"]
    edge: Optional[tuple[WorkflowNodeId, WorkflowNodeId]]


class AgentTool(Model):
    name: str
    description: str
    node: WorkflowNodeId


class AgentDescriptor(Model):
    id: Literal["investigation_agent", "response_agent"]
    name: str
    objective: str
    inputs: list[str]
    outputs: list[str]
    tools: list[AgentTool]
    decision_boundaries: list[str]
    stopping_conditions: list[str]
    limits: dict[str, float]


class SessionSummary(Model):
    id: str
    scenario: ScenarioId
    scenario_title: str
    started_at: str
    ended_at: Optional[str]
    phase: Phase
    engine: EngineInfo
    seed: int
    headline: str
    event_count: int
    revealed: bool


class SessionRecord(SessionSummary):
    incident: Incident


# ────────────────────────────────────────────────────────── evaluation ──

MethodId = Literal["baseline_a", "baseline_b", "aquadetect"]


class DetectionStats(Model):
    tp: int
    fp: int
    fn: int
    tn: int
    precision: Optional[float]
    recall: Optional[float]
    mean_delay_min: Optional[float]


class LocalizationStats(Model):
    n: int
    pipe_accuracy: Optional[float]
    zone_accuracy: Optional[float]


class MeasurementStats(Model):
    mean_count: float
    mean_cost_min: float


class ResponseStats(Model):
    n: int
    success_rate: Optional[float]
    mean_water_loss_m3: float
    mean_pump_energy_kwh: float
    mean_unserved_m3: float
    pressure_violations: int
    unnecessary_interventions: int


class MethodResult(Model):
    id: MethodId
    name: str
    description: str
    detection: DetectionStats
    localization: LocalizationStats
    measurements: MeasurementStats
    response: ResponseStats


class CaseOutcome(Model):
    detected: bool
    delay_min: Optional[float]
    predicted_id: Optional[str]
    pipe_match: Optional[bool]
    zone_match: Optional[bool]
    measurements: int
    cost_min: float
    action: str
    success: Optional[bool]
    water_loss_m3: float
    pump_energy_kwh: float
    unserved_m3: float
    violation: bool


class EvaluationCase(Model):
    id: str
    kind: Literal["leak", "demand_surge", "normal"]
    seed: int
    truth: GroundTruth
    outcomes: dict[MethodId, CaseOutcome]


class Composition(Model):
    leak: int
    demand_surge: int
    normal: int


class Evaluation(Model):
    generated_at: str
    seed: int
    n_cases: int
    composition: Composition
    horizon_h: float
    engine: EngineInfo
    duration_s: float
    methods: list[MethodResult]
    cases: list[EvaluationCase]
    notes: list[str]


# ───────────────────────────────────────────────────────────── API I/O ──

class StateSnapshot(Model):
    sim: SimStatus
    twin: Optional[TwinState]
    history: History
    incident: Optional[Incident]


class EvalProgress(Model):
    running: bool
    done: int
    total: int
    message: str


class Health(Model):
    status: Literal["ok"]
    version: str
    engine: EngineInfo
    solver: str


# request bodies (not part of types.ts)

class StartRequest(BaseModel):
    scenario: ScenarioId = "hidden_leak"
    seed: Optional[int] = None


class SpeedRequest(BaseModel):
    speed: float


class ApproveRequest(BaseModel):
    intervention_id: Optional[str] = None


class EvalRequest(BaseModel):
    seed: Optional[int] = None
    n: Optional[int] = None
