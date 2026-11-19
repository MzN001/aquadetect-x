"""Live simulation loop and incident lifecycle.

One Orchestrator owns one running building: the plant (hidden), the gateway,
the detector, the operator's model estimate and, when an anomaly fires, one
incident that walks through

    anomaly -> investigating -> planning -> awaiting_approval
            -> executing -> verifying -> resolved | not_resolved
    (or closed_no_action when no intervention is warranted or the operator declines)

The twin state published to the UI is always a model estimate until the
operator reveals the ground truth. Every workflow step is recorded as a
WorkflowEvent, stored in SQLite and streamed to subscribers.

Simulated time in a live run: the clock is held from the moment the agents
start until the operator has decided (phases investigating, planning and
awaiting_approval). Agent compute time, a language model's latency, the
presentation pacing and the operator's reading time are wall-clock time, not
simulated time, and the speed setting does not apply. The only simulated time
an investigation costs is the technician time of the readings it asked for,
charged in whole ticks when it closes.
"""
from __future__ import annotations

import asyncio
import datetime as dt
import math
import random
import threading
import time
import uuid
from collections import deque

import numpy as np

from .. import config
from ..agents.context import ToolContext
from ..agents.investigation import run_investigation
from ..agents.llm import default_pacing_ms, engine_info, take_llm_run, want_llm
from ..agents.response import run_response
from ..detect.anomaly import build_anomaly_event
from ..detect.mewma import CONFIRM_TICKS, MewmaDetector, StateModel, load_baseline
from ..network.model import leak_node, load_network
from ..sim.epanet import HydraulicModel
from ..sim.gateway import ObservationGateway
from ..sim.nominal import NominalModel
from ..sim.plant import Plant
from ..store.db import Store
from .scenarios import SCENARIO_BY_ID, sample_fault

WARMUP_TICKS = 12
HISTORY_TICKS = 288
ACTIVE_PHASES = ("anomaly", "investigating", "planning", "awaiting_approval", "executing", "verifying")
HELD_PHASES = ("investigating", "planning", "awaiting_approval")     # live clock does not run in these
FAST_FORWARD_TICKS = 72     # at most six simulated hours run at once after Inject to reach the alarm


class _Aborted(Exception):
    """Raised inside the pipeline thread when the run it belongs to has been reset."""


class StateError(Exception):
    def __init__(self, status: int, message: str):
        super().__init__(message)
        self.status = status
        self.message = message


def _now_iso() -> str:
    return dt.datetime.now(dt.timezone.utc).isoformat(timespec="milliseconds")


class EventBus:
    """Fan-out of live updates to SSE subscribers on the asyncio loop."""

    def __init__(self):
        self._subs: list = []
        self._lock = threading.Lock()

    def subscribe(self, loop: asyncio.AbstractEventLoop) -> asyncio.Queue:
        q: asyncio.Queue = asyncio.Queue(maxsize=4000)
        with self._lock:
            self._subs.append((loop, q))
        return q

    def unsubscribe(self, q: asyncio.Queue) -> None:
        with self._lock:
            self._subs = [(lp, x) for lp, x in self._subs if x is not q]

    @staticmethod
    def _put(q: asyncio.Queue, item) -> None:
        try:
            q.put_nowait(item)
        except asyncio.QueueFull:
            pass

    def publish(self, kind: str, payload) -> None:
        with self._lock:
            subs = list(self._subs)
        for loop, q in subs:
            try:
                loop.call_soon_threadsafe(self._put, q, (kind, payload))
            except RuntimeError:
                pass


class Orchestrator:
    def __init__(self, live: bool = True, store: Store | None = None, pacing_ms: int | None = None,
                 engine_mode: str | None = None):
        self.live = live
        self.net = load_network()
        self.nominal = NominalModel(self.net)
        self.baseline = load_baseline(self.net, self.nominal)
        self.sim = HydraulicModel(self.net, label="agent-simulation")
        self.store = store or Store()
        self.bus = EventBus()
        self.lock = threading.RLock()
        self.engine_mode = engine_mode
        self.engine = engine_info(engine_mode)
        self.pacing_ms = (default_pacing_ms() if pacing_ms is None else pacing_ms) if live else 0
        self._tel = np.array(self.net.telemetry_idx)
        self._tel_ids = [s["id"] for s in self.net.telemetry]
        self._main = self._tel_ids.index("FT-MAIN")
        self._ppump = self._tel_ids.index("PT-PUMP")
        self._riser_p = [i for i, s in enumerate(self.net.telemetry) if s["id"].startswith("PT-R")]
        pump = self.net.pump
        self._head_offset = self.net.node_by_id[pump["to"]]["elevation"] - self.net.hyd["reservoir_head_m"]
        self.plant: Plant | None = None
        self.gateway: ObservationGateway | None = None
        self.detector = MewmaDetector(self.baseline)
        self._pipeline_thread: threading.Thread | None = None
        self._abort = False
        self._shutdown = False
        self._ffwd = False          # true while Inject runs the ticks up to the alarm
        self._reset_run()
        self.twin = self._idle_twin()
        self._runner = None
        if live:
            self._runner = threading.Thread(target=self._run, name="aqx-ticker", daemon=True)
            self._runner.start()

    # ------------------------------------------------------------- run state
    def _reset_run(self):
        self.scenario: str | None = None
        self.seed = 0
        self.running = False
        self.paused = False
        self.speed = 1.0
        self.tick_no = 0
        self.t_min = float(config.START_MINUTE)
        self.last_t = float(config.START_MINUTE)
        self.phase = "idle"
        self.fault_injected = False
        self.valve_state = dict(self.net.normal_valve_state)
        self.pump_speed = float(self.net.pump["speed"]["default"])
        self.belief: dict = {"suspects": {}, "measured_points": [], "best_fit": None}
        self.twin_source = "model_estimate"
        self.incident: dict | None = None
        self.incident_done = False
        self.session_id: str | None = None
        self.session_started_at: str | None = None
        self.session_ended_at: str | None = None
        self._session_t0 = 0.0
        self._seq = 0
        self._inv_session = None
        self._resp_session = None
        self._expected_log: deque = deque(maxlen=600)
        self._hist = {k: deque(maxlen=HISTORY_TICKS) for k in
                      ("sim_time_min", "inflow_lps", "expected_inflow_lps", "detector_score", "pump_power_kw")}
        # the riser meters, metered and expected, for the consumption page: which riser, so which
        # tower and which side of it, the water goes up
        self._riser_ids = [sid for sid in self._tel_ids if sid.startswith("FT-R")]
        self._riser_hist = {sid: deque(maxlen=HISTORY_TICKS) for sid in self._riser_ids}
        self._riser_exp = {sid: deque(maxlen=HISTORY_TICKS) for sid in self._riser_ids}
        self.energy_kwh = 0.0
        self.unaccounted_m3 = 0.0
        self._verify_left: int | None = None
        self._verify_ctx: dict | None = None
        self._verify_scores: list = []
        self._investigate_in: int | None = None
        self._leak_at_detection: float | None = None
        self._executed_hydraulic = False

    def _teardown(self):
        if self.plant is not None:
            try:
                self.plant.close()
            except Exception:
                pass
        self.plant = None
        self.gateway = None

    # --------------------------------------------------------------- control
    def start(self, scenario: str = "hidden_leak", seed: int | None = None,
              start_minute: float | None = None) -> dict:
        if scenario not in SCENARIO_BY_ID:
            raise StateError(404, f"unknown scenario {scenario!r}")
        self._wait_pipeline()
        with self.lock:
            self._teardown()
            self._reset_run()
            self.engine = engine_info(self.engine_mode)
            self.scenario = scenario
            self.seed = int(seed) if seed is not None else random.randint(1, 99999)
            self.plant = Plant(self.net, demand_seed=self.seed)
            self.gateway = ObservationGateway(self.plant, noise_seed=self.seed + 1)
            self.detector = MewmaDetector(self.baseline)
            t0 = float(config.START_MINUTE if start_minute is None else start_minute)
            self.t_min = self.last_t = t0
            # warm-up: prime the MEWMA and the evidence window before the visible clock starts
            for k in range(WARMUP_TICKS, 0, -1):
                t = t0 - k * config.TICK_MINUTES
                self.plant.step(t)
                obs = self.gateway.observe_tick()
                exp = self.nominal.expected_channels(t)[self._tel]
                self._expected_log.append(exp)
                self.detector.update(t, obs, exp)
            self.phase = "monitoring"
            self.running = True
            self.bus.publish("incident", None)      # a new run: any other open client drops the old incident
            self._tick_once()
            self._publish_state()
            return self.status()

    def pause(self) -> dict:
        with self.lock:
            if not self.running:
                raise StateError(409, "the simulation is not running")
            self.paused = True
            self.bus.publish("sim", self.status())
            return self.status()

    def resume(self) -> dict:
        with self.lock:
            if not self.running:
                raise StateError(409, "the simulation is not running")
            self.paused = False
            self.bus.publish("sim", self.status())
            return self.status()

    def set_speed(self, speed: float) -> dict:
        with self.lock:
            self.speed = float(min(8.0, max(0.25, speed)))
            self.bus.publish("sim", self.status())
            return self.status()

    def reset(self) -> dict:
        self._wait_pipeline()
        with self.lock:
            self._teardown()
            self._reset_run()
            self.detector = MewmaDetector(self.baseline)
            self.twin = self._idle_twin()
            self._publish_state()
            self.bus.publish("incident", None)
            return self.status()

    def inject(self, fault=None) -> dict:
        """Create the hidden fault. `fault` is only passed by the evaluation harness; the API
        always lets the scenario sampler choose."""
        with self.lock:
            if not self.running or self.plant is None:
                raise StateError(409, "start the simulation before injecting a fault")
            if self.fault_injected:
                raise StateError(409, "a hidden fault is already active in this run")
            fault = fault or sample_fault(self.net, self.scenario, self.seed)
            self.plant.inject(fault, self.t_min)
            self.fault_injected = True
            self.bus.publish("sim", self.status())
            # Deliberately nothing about what or where: only that a fault now exists.
            reply = {"ok": True, "injected": True, "sim_time_min": self.t_min,
                     "clock": config.clock_label(self.t_min)}
        if self.live:
            self._fast_forward_to_alarm()
        return reply

    def _fast_forward_to_alarm(self):
        """Run the ticks between the fault and the alarm at once. The detector needs a few ticks of
        evidence before it can confirm an anomaly; waited for in real time, the demo just stalls after
        Inject. Simulated time still passes by those ticks (the evidence is the same), only without
        the wait, so the alarm and the investigation are up when the inject call returns. A fault too
        small to be confirmed within FAST_FORWARD_TICKS is left to the normal clock.

        The skipped ticks are not streamed one by one: clients get the result as a single update
        (and read the full history from /api/state), so the twin moves once instead of stuttering."""
        self._ffwd = True
        try:
            for _ in range(FAST_FORWARD_TICKS):
                with self.lock:
                    if not self.running or self.paused or self.phase not in ("monitoring", "anomaly") or self._agents_working():
                        break
                self.tick()
        finally:
            self._ffwd = False
            with self.lock:
                if self.running:
                    self._publish_state()

    def shutdown(self):
        self._shutdown = True
        self._wait_pipeline(2.0)
        with self.lock:
            self.running = False
            self._teardown()

    def _wait_pipeline(self, timeout: float = 60.0):
        """Stop a running agent pipeline (it aborts at its next event) and wait for it."""
        th = self._pipeline_thread
        if th is not None and th.is_alive() and th is not threading.current_thread():
            self._abort = True
            th.join(timeout)
        self._abort = False

    # ------------------------------------------------------------------ loop
    def _agents_working(self) -> bool:
        th = self._pipeline_thread
        return th is not None and th.is_alive()

    def _clock_held(self) -> bool:
        """True while the agents work or a plan waits for the operator (see the module docstring)."""
        return self.phase in HELD_PHASES or self._agents_working()

    def _run(self):
        beat = time.perf_counter()
        while not self._shutdown:
            if self._ffwd:
                time.sleep(0.02)     # Inject is running the ticks itself
            elif self.running and not self.paused and not self._clock_held():
                t0 = time.perf_counter()
                try:
                    self.tick()
                except Exception as exc:  # noqa: BLE001 - keep the clock alive
                    print(f"[aqx] tick failed: {type(exc).__name__}: {exc}")
                wait = config.TICK_SECONDS / max(self.speed, 0.1) - (time.perf_counter() - t0)
                time.sleep(max(wait, 0.01))
                beat = time.perf_counter()
            else:
                # held or paused: nothing advances, but subscribers keep hearing the (unchanged) clock
                if self.running and time.perf_counter() - beat >= 1.0:
                    beat = time.perf_counter()
                    with self.lock:
                        self.bus.publish("sim", self.status())
                time.sleep(0.05)

    def tick(self) -> dict:
        """Advance one tick (5 simulated minutes)."""
        with self.lock:
            if not self.running or self.plant is None:
                raise StateError(409, "the simulation is not running")
            start_pipeline = self._tick_once()
            self._publish_state()
            if start_pipeline and self.live:
                self._pipeline_thread = threading.Thread(target=self._pipeline, name="aqx-pipeline", daemon=True)
                self._pipeline_thread.start()
        if start_pipeline and not self.live:
            self._pipeline()
        return self.twin

    def advance(self, ticks: int) -> None:
        for _ in range(ticks):
            self.tick()

    def _expected_telemetry(self, t: float) -> np.ndarray:
        if self.nominal.is_default(self.valve_state, self.pump_speed):
            return self.nominal.expected_channels(t)[self._tel]
        return self.nominal.solve(t, self.valve_state, self.pump_speed).channels[self._tel]

    def _tick_once(self) -> bool:
        t = self.t_min
        rec = self.plant.step(t)
        obs = self.gateway.observe_tick()
        exp = self._expected_telemetry(t)
        self._expected_log.append(exp)
        st = self.detector.update(t, obs, exp)
        if self._verify_left is not None:
            self._verify_scores.append(float(st.score))
        bias, _std = self.baseline.at(t)
        power = self.gateway.pump_power_kw()
        self.energy_kwh += power * config.TICK_MINUTES / 60.0
        exp_main = float(exp[self._main] + bias[self._main])
        if self.incident is not None and self.phase in ACTIVE_PHASES:
            self.unaccounted_m3 += (float(obs[self._main]) - exp_main) * config.TICK_MINUTES * 60.0 / 1000.0
        h = self._hist
        h["sim_time_min"].append(t)
        h["inflow_lps"].append(round(float(obs[self._main]), 4))
        h["expected_inflow_lps"].append(round(exp_main, 4))
        h["detector_score"].append(round(float(st.score), 3))
        h["pump_power_kw"].append(round(power, 4))
        for sid in self._riser_ids:
            j = self._tel_ids.index(sid)
            self._riser_hist[sid].append(round(float(obs[j]), 4))
            self._riser_exp[sid].append(round(float(exp[j] + bias[j]), 4))
        start_pipeline = False
        # events emitted during this tick (the alarm, the evidence window) carry this tick's time
        self.last_t = t
        if self.phase == "monitoring" and st.alarm and not self.incident_done:
            self._leak_at_detection = float(rec.leak_lps)
            self._open_incident(st, t)
        elif self._investigate_in is not None:
            self._investigate_in -= 1
            if self._investigate_in <= 0:
                self._investigate_in = None
                self._freeze_evidence()
                start_pipeline = True
        self.twin = self._build_twin(t, obs, exp, st)
        self.tick_no += 1
        self.t_min = t + config.TICK_MINUTES
        if self._verify_left is not None:
            self._verify_left -= 1
            if self._verify_left <= 0:
                self._verify_left = None
                self._verify()
        return start_pipeline

    # ------------------------------------------------------------------ twin
    def _idle_twin(self) -> dict:
        t = float(config.START_MINUTE)
        exp = self.nominal.expected_channels(t)[self._tel]
        bias, _ = self.baseline.at(t)
        tb = self.nominal.table
        k = self.nominal.tick_of_day(t)

        class _St:
            score, threshold, alarm = 0.0, self.baseline.threshold, False
            z = np.zeros(len(exp))
        return self._build_twin(t, exp + bias, exp, _St, power=float(tb.pump_power[k]), idle=True)

    def _build_twin(self, t, obs, exp, st, power: float | None = None, idle: bool = False) -> dict:
        net, nominal = self.net, self.nominal
        bias, std = self.baseline.at(t)
        fault = self.belief.get("best_fit")
        default = nominal.is_default(self.valve_state, self.pump_speed)
        k = nominal.tick_of_day(t)
        if self.twin_source == "ground_truth" and self.plant is not None and self.plant.last is not None:
            sol = self.plant.last.solution
            pipe_q, node_p = sol.pipe_qa, sol.node_p
            pipe_v = self.plant.model.velocities(sol)
            source, note = "ground_truth", "Simulator ground truth, shown because the operator revealed it."
        elif fault is None and default:
            tb = nominal.table
            pipe_q, pipe_v, node_p = tb.pipe_q[k], tb.pipe_v[k], tb.node_p[k]
            source, note = "model_estimate", "No-fault model at expected demand. Not a measurement of the building."
        else:
            emitters = {fault["element_id"]: fault["emitter"]} if fault and fault["kind"] == "leak" else None
            extra = {fault["element_id"]: fault["magnitude_lps"]} if fault and fault["kind"] == "demand_surge" else None
            with nominal.model.lock:
                sol = nominal.solve(t, self.valve_state, self.pump_speed, emitters=emitters, extra_demand=extra)
                pipe_v = nominal.model.velocities(sol)
            pipe_q, node_p = sol.pipe_qa, sol.node_p
            if self._executed_hydraulic:
                source = "post_intervention_estimate"
                note = "Model estimate with the approved actions applied. Not a measurement of the building."
            elif fault is not None:
                source = "best_fit_hypothesis"
                what = "leak on" if fault["kind"] == "leak" else "demand surge at"
                note = f"Model with the agent's best-fit hypothesis ({what} {fault['element_id']}). An estimate."
            else:
                source, note = "model_estimate", "No-fault model at expected demand. Not a measurement of the building."
        closed = sorted(v["pipe"] for v in net.isolation_valves if self.valve_state.get(v["id"]) == "closed")
        valves = {v["id"]: ("active" if v["type"] == "prv" else self.valve_state.get(v["id"], "open"))
                  for v in net.valves}
        if power is None:
            power = self.gateway.pump_power_kw() if self.gateway is not None else 0.0
        flow = float(obs[self._main])
        head = float(obs[self._ppump] + self._head_offset)
        w = net.hyd["water"]
        hyd_kw = w["density_kg_m3"] * w["g_m_s2"] * (flow / 1000.0) * max(head, 0.0) / 1000.0
        eff = hyd_kw / (power * net.pump["motor_drive_efficiency"]) if power > 1e-6 else 0.0
        st_std = getattr(st, "std", None)
        if st_std is not None:
            std = st_std                       # after an intervention: the statistics of the new state
        in_service = getattr(st, "in_service", None)
        telemetry = {}
        for j, sid in enumerate(self._tel_ids):
            e = float(exp[j] + bias[j])
            live = in_service is None or bool(in_service[j])
            telemetry[sid] = {"value": round(float(obs[j]), 4), "expected": round(e, 4),
                              "sigma": round(float(std[j]), 4),
                              "z": round(float((obs[j] - e) / std[j]), 2) if live else 0.0}
        served = net.served_vertices(self.valve_state)
        d_exp = nominal.dm.expected(t)
        demand = float(sum(d for d, nid in zip(d_exp, net.demand_nodes) if nid in served))
        return {
            "tick": self.tick_no, "sim_time_min": float(t), "clock": config.clock_label(t),
            "source": source, "source_note": note,
            "pipe_q": [round(float(x), 4) for x in pipe_q],
            "pipe_v": [round(float(x), 4) for x in pipe_v],
            "node_p": [round(float(x), 3) for x in node_p],
            "closed_pipes": closed, "valves": valves,
            "pump": {"speed": round(self.pump_speed, 4), "flow_lps": round(flow, 4), "head_m": round(head, 2),
                     "power_kw": round(float(power), 4), "efficiency": round(float(min(max(eff, 0.0), 1.0)), 4)},
            "telemetry": telemetry,
            "totals": {"inflow_lps": round(flow, 4),
                       "expected_inflow_lps": round(float(exp[self._main] + bias[self._main]), 4),
                       "demand_lps": round(demand, 4), "pump_power_kw": round(float(power), 4),
                       "energy_kwh_today": round(0.0 if idle else self.energy_kwh, 4),
                       "unaccounted_m3": round(max(self.unaccounted_m3, 0.0), 4)},
            "detector": {"score": round(float(st.score), 3), "threshold": round(float(st.threshold), 3),
                         "alarm": bool(st.alarm)},
            "suspects": dict(self.belief.get("suspects") or {}),
            "measured_points": list(self.belief.get("measured_points") or []),
        }

    def _refresh_twin(self):
        """Rebuild the twin from the latest tick's readings (used when the agent's belief, the
        applied commands or the reveal state change between ticks)."""
        if self.gateway is None or not self._expected_log:
            return
        hist = self.gateway.telemetry_history(1)
        if not hist:
            return
        st = self.detector.last
        if st is None:
            class st:  # noqa: N801 - detector was just reset by an intervention
                score, threshold, alarm = 0.0, self.baseline.threshold, False
        self.twin = self._build_twin(self.last_t, hist[-1][2], self._expected_log[-1], st)
        self.twin["tick"] = max(self.tick_no - 1, 0)
        self.bus.publish("tick", self.twin)

    # ---------------------------------------------------------------- status
    def status(self) -> dict:
        return {"running": self.running, "paused": self.paused, "speed": self.speed, "tick": self.tick_no,
                "sim_time_min": float(self.last_t), "clock": config.clock_label(self.last_t),
                "scenario": self.scenario, "seed": self.seed, "fault_injected": self.fault_injected,
                "phase": self.phase, "engine": self.engine}

    def history(self) -> dict:
        out = {k: list(v) for k, v in self._hist.items()}
        out["risers"] = {sid: list(v) for sid, v in self._riser_hist.items()}
        out["risers_expected"] = {sid: list(v) for sid, v in self._riser_exp.items()}
        return out

    def snapshot(self) -> dict:
        with self.lock:
            return {"sim": self.status(), "twin": self.twin, "history": self.history(), "incident": self.incident}

    def _publish_state(self):
        if self._ffwd:          # a fast-forward publishes once, when it ends
            return
        self.bus.publish("tick", self.twin)
        self.bus.publish("sim", self.status())

    def _set_phase(self, phase: str):
        with self.lock:
            self.phase = phase
            if self.incident is not None:
                self.incident["phase"] = phase
                if phase in ("resolved", "not_resolved", "closed_no_action"):
                    self.session_ended_at = _now_iso()
                    self.incident_done = True
                self._save_session()
                self.bus.publish("incident", self.incident)
            self.bus.publish("sim", self.status())

    # ---------------------------------------------------------------- events
    def emit(self, *, node: str, title: str, actor: str = "system", type: str = "status", status: str = "ok",
             tool: str | None = None, detail: str | None = None, data: dict | None = None,
             duration_ms: float | None = None, edge: list | None = None) -> dict:
        if self._abort and threading.current_thread() is self._pipeline_thread:
            raise _Aborted()
        with self.lock:
            if self.session_id is None:
                return {}
            self._seq += 1
            ev = {"id": f"{self.session_id}-{self._seq:04d}", "session_id": self.session_id, "seq": self._seq,
                  "ts": _now_iso(), "t_ms": int((time.perf_counter() - self._session_t0) * 1000),
                  "sim_time_min": float(self.last_t), "node": node, "actor": actor, "type": type, "tool": tool,
                  "title": title, "detail": detail, "data": data, "duration_ms": duration_ms, "status": status,
                  "edge": list(edge) if edge else None}
            self.store.append_event(ev)
            self.bus.publish("workflow", ev)
        if self.pacing_ms > 0 and threading.current_thread() is self._pipeline_thread:
            time.sleep(self.pacing_ms * (0.45 if type == "tool_call" else 1.0) / 1000.0)
        return ev

    # -------------------------------------------------------------- incident
    def _open_incident(self, st, t: float):
        """The alarm has fired. Open the incident now; the investigation starts once the
        evidence window holds only ticks that follow the alarm."""
        hist = self.gateway.telemetry_history(CONFIRM_TICKS)
        expected = list(self._expected_log)[-len(hist):]
        anomaly = build_anomaly_event(self.net, self.baseline, st, hist, expected, t)
        self.session_id = "S-" + dt.datetime.now().strftime("%Y%m%d-%H%M%S") + "-" + uuid.uuid4().hex[:4]
        self.session_started_at = _now_iso()
        self._session_t0 = time.perf_counter()
        self._seq = 0
        self.incident = {"id": "INC-" + uuid.uuid4().hex[:6].upper(), "session_id": self.session_id,
                         "scenario": self.scenario, "phase": "anomaly", "opened_at": self.session_started_at,
                         "anomaly": anomaly, "investigation": None, "plan": None, "approval": None,
                         "executed": None, "verification": None, "truth": None, "comparison": None}
        self.phase = "anomaly"
        # unaccounted volume starts with the ticks that raised the alarm
        self.unaccounted_m3 = 0.0
        for (_, tm, obs), exp in zip(hist, expected):
            b, _ = self.baseline.at(tm)
            self.unaccounted_m3 += ((float(obs[self._main]) - float(exp[self._main] + b[self._main]))
                                    * config.TICK_MINUTES * 60.0 / 1000.0)
        self._save_session()
        top = anomaly["affected_sensors"][0]
        self.emit(node="sensor_monitoring", actor="system", type="observation",
                  title=f"Telemetry deviates from the model on {len(anomaly['affected_sensors'])} sensors",
                  detail=f"Largest: {top['label']} {top['residual']:+.3f} {top['unit']} (z {top['z']:+.1f})",
                  data={"affected": [s["sensor_id"] for s in anomaly["affected_sensors"]]})
        self.emit(node="anomaly_detection", actor="detector", type="observation",
                  title=f"Anomaly detected: score {anomaly['score']:.1f} above threshold {anomaly['threshold']:.1f}",
                  detail=anomaly["evidence"][-1], edge=["sensor_monitoring", "anomaly_detection"],
                  data={"event_id": anomaly["event_id"], "confidence": anomaly["confidence"],
                        "score": anomaly["score"], "threshold": anomaly["threshold"]})
        self._investigate_in = max(config.EVIDENCE_WINDOW_TICKS - CONFIRM_TICKS, 1)
        self.bus.publish("incident", self.incident)

    def _freeze_evidence(self):
        w = self.gateway.freeze_window(config.EVIDENCE_WINDOW_TICKS)
        self.emit(node="sensor_monitoring", actor="system", type="observation",
                  title=f"Evidence window frozen: {len(self._tel_ids)} sensors over the last "
                        f"{w.ticks * config.TICK_MINUTES} minutes",
                  detail="Every tick in the window follows the alarm, so the readings are not diluted by "
                         "normal operation.",
                  data={"window": {"start_min": w.start_min, "end_min": w.end_min, "ticks": w.ticks}})

    def _context(self) -> ToolContext:
        def known_state():
            with self.lock:
                return dict(self.valve_state), self.pump_speed

        def on_belief(b: dict):
            with self.lock:
                self.belief = b
                self._refresh_twin()

        return ToolContext(net=self.net, nominal=self.nominal, sim=self.sim, gateway=self.gateway,
                           baseline=self.baseline, emit=self.emit, now_min=lambda: self.t_min,
                           known_state=known_state, on_belief=on_belief)

    def _pipeline(self):
        """Investigation, then response planning, then hand over to the operator."""
        try:
            ctx = self._context()
            inc = self.incident
            mode = self.engine_mode
            if mode is None and want_llm() and not take_llm_run():
                mode = "policy"
                self.engine = engine_info("policy", note="This server's hourly allowance of language-model runs is "
                                                         "used up, so the built-in policy handles this incident.")
            self._set_phase("investigating")
            self.emit(node="investigation_agent", actor="investigation_agent", type="status", status="running",
                      title="Leak Investigation Agent started on " + inc["anomaly"]["event_id"],
                      detail=f"Decision engine: {self.engine['mode']}", edge=["anomaly_detection", "investigation_agent"])
            finding, inv, used = run_investigation(ctx, inc["anomaly"], mode)
            self._note_engine(used)
            with self.lock:
                self._inv_session = inv
                inc["investigation"] = finding
            self.emit(node="investigation_agent", actor="investigation_agent", type="decision",
                      title=f"Investigation closed: {finding['status'].replace('_', ' ')} "
                            f"({finding['stop_reason'].replace('_', ' ')})",
                      detail=finding["conclusion"],
                      data={"status": finding["status"], "recommendation": finding["recommendation"],
                            "measurements": len(finding["measurements"]), "cost_min": finding["cost_min"],
                            "top": finding["ranking"][0]["id"] if finding["ranking"] else None})
            self._charge_technician_time(float(finding["cost_min"]))
            self._set_phase("planning")
            self.emit(node="response_agent", actor="response_agent", type="status", status="running",
                      title="Response Planning Agent received the findings",
                      detail=f"Recommendation from the investigation: {finding['recommendation'].replace('_', ' ')}",
                      edge=["investigation_agent", "response_agent"])
            plan, resp, used2 = run_response(ctx, finding, emitter_for=inv.engine.emitter_for,
                                             engine_mode=mode)
            self._note_engine(used2)
            with self.lock:
                self._resp_session = resp
                inc["plan"] = plan
            chosen = next((o for o in plan["interventions"] if o["id"] == plan["recommended_id"]), None)
            if plan["status"] == "no_action":
                self.emit(node="safety_validation", actor="system", type="status",
                          title="No hydraulic action proposed, so nothing to execute",
                          detail=plan["rationale"], edge=["response_agent", "safety_validation"])
                self.emit(node="verification", actor="system", type="decision",
                          title="Incident closed without intervention",
                          detail="The anomaly is attributed to metered consumption.",
                          edge=["safety_validation", "verification"])
                self._set_phase("closed_no_action")
                return
            self.emit(node="safety_validation", actor="system", type="status",
                      title=f"Recommended plan passed deterministic validation: {chosen['title']}",
                      detail=f"{len(plan['rejected'])} option(s) were rejected by the validator." if plan["rejected"]
                      else "No option was rejected by the validator.",
                      edge=["response_agent", "safety_validation"],
                      data={"recommended_id": plan["recommended_id"], "rejected": [r["id"] for r in plan["rejected"]]})
            with self.lock:
                inc["approval"] = {"status": "pending", "intervention_id": plan["recommended_id"], "at": None}
            self.emit(node="human_approval", actor="system", type="status", status="running",
                      title="Waiting for operator approval",
                      detail="Nothing is applied to the twin until the operator approves.",
                      edge=["safety_validation", "human_approval"])
            self._set_phase("awaiting_approval")
        except _Aborted:
            return
        except Exception as exc:  # noqa: BLE001
            self.emit(node="investigation_agent" if self.phase == "investigating" else "response_agent",
                      actor="system", type="error", status="failed",
                      title="The workflow stopped on an internal error", detail=f"{type(exc).__name__}: {exc}"[:300])
            self._set_phase("not_resolved")

    def _charge_technician_time(self, cost_min: float) -> None:
        """Advance a live run by the technician time the investigation spent on readings.

        The ticker is held while the agents work, so this is the only simulated time an
        investigation costs. (Runs driven tick by tick - tests, the smoke script and the
        benchmark - advance the clock themselves; the benchmark charges the same delay
        before it applies a response.)"""
        if not self.live or cost_min <= 0:
            return
        ticks = int(math.ceil(cost_min / config.TICK_MINUTES - 1e-9))
        t_from = float(self.last_t)
        for _ in range(ticks):
            while self.paused and not self._abort and not self._shutdown:
                time.sleep(0.05)
            if self._abort or self._shutdown:
                raise _Aborted()
            try:
                self.tick()
            except StateError:
                raise _Aborted() from None
            time.sleep(min(0.15, config.TICK_SECONDS / max(self.speed, 0.1)))
        self.emit(node="evidence_selection", actor="system", type="status",
                  title=f"Readings took {cost_min:.0f} technician-minutes; clock advanced to "
                        f"{config.clock_label(self.last_t)}",
                  detail="Simulated time is held while the agents compute. An investigation costs only the "
                         "technician time of the readings it asked for, charged in whole "
                         f"{config.TICK_MINUTES}-minute ticks.",
                  data={"cost_min": round(cost_min, 2), "ticks": ticks, "from_min": t_from,
                        "to_min": float(self.last_t)})

    def _note_engine(self, used: dict):
        if used.get("fallback"):
            with self.lock:
                self.engine = engine_info("policy", note="The language model failed, so the built-in policy "
                                                         "took over: " + used["fallback"])

    # -------------------------------------------------------------- operator
    def approve(self, intervention_id: str | None = None) -> dict:
        with self.lock:
            inc = self.incident
            if inc is None or self.phase != "awaiting_approval":
                raise StateError(409, "there is no plan awaiting approval")
            plan = inc["plan"]
            oid = intervention_id or plan["recommended_id"]
            opt = next((o for o in plan["interventions"] if o["id"] == oid), None)
            if opt is None:
                raise StateError(404, f"unknown intervention {oid!r}")
            if not opt.get("safety") or not opt["safety"]["passed"]:
                raise StateError(422, f"{oid} has not passed safety validation and cannot be executed")
            now = _now_iso()
            inc["approval"] = {"status": "approved", "intervention_id": oid, "at": now}
            self._set_phase("executing")
            self.emit(node="human_approval", actor="operator", type="decision",
                      title=f"Operator approved: {opt['title']}", edge=["safety_validation", "human_approval"],
                      data={"intervention_id": oid})
            before = self._window_metrics(config.EVIDENCE_WINDOW_TICKS)
            hydraulic = False
            for a in opt["actions"]:
                if a["type"] in ("close_valve", "open_valve"):
                    state = "closed" if a["type"] == "close_valve" else "open"
                    self.valve_state[a["target"]] = state
                    self.plant.apply_valves({a["target"]: state})
                    hydraulic = True
                    self.emit(node="twin_execution", actor="system", type="status",
                              title=f"{'Closed' if state == 'closed' else 'Opened'} {a['target']} "
                                    f"({self.net.valve_by_id[a['target']]['label']}) in the digital twin",
                              edge=["human_approval", "twin_execution"], data={"action": a})
                elif a["type"] == "set_pump_speed":
                    self.pump_speed = float(a["value"])
                    self.plant.apply_pump_speed(self.pump_speed)
                    hydraulic = True
                    self.emit(node="twin_execution", actor="system", type="status",
                              title=f"Pump speed set to {self.pump_speed:.2f} in the digital twin",
                              edge=["human_approval", "twin_execution"], data={"action": a})
                else:
                    what = "Maintenance crew dispatched" if a["type"] == "dispatch" else "Work scheduled"
                    self.emit(node="twin_execution", actor="system", type="status",
                              title=f"{what}: {a.get('target') or ''} {a.get('note') or ''}".strip(),
                              detail="Recorded only. No hydraulic state changes.",
                              edge=["human_approval", "twin_execution"], data={"action": a})
            if not opt["actions"]:
                self.emit(node="twin_execution", actor="system", type="status",
                          title="No action to apply; monitoring continues", edge=["human_approval", "twin_execution"])
            self._executed_hydraulic = hydraulic
            restart = self._restart_detector() if hydraulic else None
            inc["executed"] = {"intervention_id": oid, "title": opt["title"], "actions": opt["actions"],
                               "applied_at": now, "applied_sim_min": round(self.t_min, 1),
                               "applied_clock": config.clock_label(self.t_min)}
            self._verify_ctx = {"before": before, "option": opt, "t_applied": self.t_min, "hydraulic": hydraulic}
            self._verify_left = config.VERIFY_TICKS
            self._verify_scores = []
            self.emit(node="verification", actor="system", type="status", status="running",
                      title=f"Verification started: watching the next {config.VERIFY_TICKS} ticks",
                      detail=restart, edge=["twin_execution", "verification"],
                      data={"window_ticks": config.VERIFY_TICKS,
                            "out_of_service": self.detector.state.out_of_service if self.detector.state else []})
            self._refresh_twin()
            self._set_phase("verifying")
            return inc

    def _restart_detector(self) -> str:
        """The approved actions changed the process, so the chart starts again and compares the
        readings with the model of the new valve and pump state, using that state's statistics."""
        if self.nominal.is_default(self.valve_state, self.pump_speed):
            self.detector.set_state(None)
            return "The detection chart was restarted at the intervention."
        state = StateModel(self.net, self.nominal, self.valve_state, self.pump_speed)
        self.detector.set_state(state)
        out = state.out_of_service
        text = ("The detection chart was restarted at the intervention and now compares the readings with the "
                "model of the new valve and pump state.")
        if out:
            text += (f" {', '.join(out)} {'is' if len(out) == 1 else 'are'} inside the isolated section and "
                     f"left out of the chart.")
        return text

    def reject(self) -> dict:
        with self.lock:
            inc = self.incident
            if inc is None or self.phase != "awaiting_approval":
                raise StateError(409, "there is no plan awaiting approval")
            inc["approval"] = {"status": "rejected", "intervention_id": inc["plan"]["recommended_id"], "at": _now_iso()}
            self.emit(node="human_approval", actor="operator", type="decision", status="rejected",
                      title="Operator rejected the proposed intervention",
                      detail="Nothing was applied to the twin.", edge=["safety_validation", "human_approval"])
            self._set_phase("closed_no_action")
            return inc

    def _window_metrics(self, ticks: int) -> dict:
        """Observed means over the last `ticks` ticks, with the no-fault expectation alongside."""
        hist = self.gateway.telemetry_history(ticks)
        exps = list(self._expected_log)[-len(hist):]
        obs = np.mean([h[2] for h in hist], axis=0)
        exp_main = float(np.mean([e[self._main] + self.baseline.at(h[1])[0][self._main] for h, e in zip(hist, exps)]))
        sd = float(np.mean([self.detector.std_at(h[1])[self._main] for h in hist]) / np.sqrt(len(hist)))
        live = self._live_riser_sensors()
        return {"inflow": float(obs[self._main]), "expected_inflow": exp_main,
                "unaccounted": float(obs[self._main]) - exp_main,
                "power": self.gateway.pump_power_mean(len(hist)),
                "min_riser_p": float(min(obs[i] for i in live)) if live else 0.0, "sd_inflow": sd,
                "times": [h[1] for h in hist]}

    def _live_riser_sensors(self) -> list:
        """Riser pressure sensors still connected to the supply under the current valve commands."""
        served = self.net.served_vertices(self.valve_state)
        return [i for i in self._riser_p if self.net.telemetry[i]["target"]["id"] in served]

    def _verify(self):
        ctx = self._verify_ctx
        if ctx is None or self.incident is None:
            return
        inc = self.incident
        n = config.VERIFY_TICKS
        after = self._window_metrics(n)
        before = ctx["before"]
        fault = self.belief.get("best_fit")
        emitters = {fault["element_id"]: fault["emitter"]} if fault and fault["kind"] == "leak" else None
        extra = {fault["element_id"]: fault["magnitude_lps"]} if fault and fault["kind"] == "demand_surge" else None
        live = self._live_riser_sensors()
        pm, pp, pr = [], [], []
        for t in after["times"]:
            with self.nominal.model.lock:
                s = self.nominal.solve(t, self.valve_state, self.pump_speed, emitters=emitters, extra_demand=extra)
                pwr = self.nominal.power_kw(s)
            b, _ = self.baseline.at(t)
            pm.append(float(s.channels[self._tel][self._main] + b[self._main]))
            pp.append(pwr)
            pr.append(float(min(s.channels[self._tel][i] + b[i] for i in live)) if live else 0.0)
        pred_inflow, pred_power, pred_riser = float(np.mean(pm)), float(np.mean(pp)), float(np.mean(pr))
        pred_unacc = pred_inflow - after["expected_inflow"]
        # Verdict on physics: the mass balance has to agree with the prediction for the new state, and
        # the chart restarted at the intervention has to stay in control against that state's model.
        tol = max(3.0 * after["sd_inflow"], 0.25 * abs(before["unaccounted"]))
        limit = float(self.detector.base.threshold)
        scores = list(self._verify_scores)
        peak = max(scores) if scores else float("nan")
        cleared = bool(ctx["hydraulic"] and scores and peak < limit)
        expects_clear = abs(pred_unacc) <= max(2.0 * after["sd_inflow"], 0.25 * abs(before["unaccounted"]))
        matches = abs(after["unaccounted"] - pred_unacc) <= tol
        change = (f"Unaccounted flow went from {before['unaccounted']:+.3f} to {after['unaccounted']:+.3f} L/s "
                  f"(predicted {pred_unacc:+.3f}, tolerance {tol:.3f}). ")
        chart = f"chart peak {peak:.1f} against a limit of {limit:.1f}"
        if not ctx["hydraulic"]:
            status = "partial" if matches else "not_resolved"
            summary = ("No hydraulic action was taken, so the anomaly continues as expected: unaccounted flow "
                       f"{after['unaccounted']:+.3f} L/s. Repair is still pending.")
        elif expects_clear:
            status = "verified" if matches and cleared else "not_resolved"
            if status == "verified":
                summary = change + (f"The restarted chart stayed in control ({chart}); the intervention is "
                                    "verified.")
            elif not matches and after["unaccounted"] > pred_unacc:
                summary = change + "The anomaly persists, so the isolated section did not contain the fault."
            elif not matches:
                summary = change + ("The inflow fell further than the model of the new state predicts, so the "
                                    "outcome is not confirmed.")
            else:
                summary = change + (f"The mass balance matches, but the other sensors do not agree with the model "
                                    f"of the new state ({chart}).")
        else:
            status = "partial" if matches else "not_resolved"
            summary = change + ("The outcome matches the prediction; the leak keeps running at a reduced rate "
                                "until repair." if matches else "The outcome does not match the prediction.")
        metrics = [
            {"name": "Main inflow", "unit": "L/s", "before": round(before["inflow"], 4),
             "predicted_after": round(pred_inflow, 4), "observed_after": round(after["inflow"], 4)},
            {"name": "Unaccounted flow", "unit": "L/s", "before": round(before["unaccounted"], 4),
             "predicted_after": round(pred_unacc, 4), "observed_after": round(after["unaccounted"], 4)},
            {"name": "Pump power", "unit": "kW", "before": round(before["power"], 4),
             "predicted_after": round(pred_power, 4), "observed_after": round(after["power"], 4)},
            {"name": "Lowest riser pressure in service", "unit": "m", "before": round(before["min_riser_p"], 3),
             "predicted_after": round(pred_riser, 3), "observed_after": round(after["min_riser_p"], 3)},
        ]
        inc["verification"] = {"status": status, "summary": summary, "detector_cleared": cleared,
                               "metrics": metrics, "window_ticks": n}
        self._verify_ctx = None
        self.emit(node="verification", actor="system", type="observation",
                  status="ok" if status in ("verified", "partial") else "failed",
                  title={"verified": "Intervention verified against observed readings",
                         "partial": "Outcome matches the prediction; anomaly not eliminated",
                         "not_resolved": "Verification failed: the anomaly persists"}[status],
                  detail=summary, edge=["twin_execution", "verification"],
                  data={"status": status, "detector_cleared": cleared, "metrics": metrics,
                        "tolerance_lps": round(tol, 4), "chart_scores": [round(s, 2) for s in scores],
                        "chart_limit": round(limit, 2)})
        self._set_phase("resolved" if status == "verified" else "not_resolved")

    # ---------------------------------------------------------------- reveal
    def reveal(self) -> dict:
        with self.lock:
            inc = self.incident
            if inc is None or inc.get("investigation") is None:
                raise StateError(409, "the ground truth can be revealed once an investigation has finished")
            if inc.get("truth") is not None:
                return inc
            net = self.net
            fault = self.plant.fault if self.plant is not None else None
            if fault is None:
                truth = {"kind": "none", "element_id": None, "label": None, "zone": None, "level": None,
                         "magnitude_lps": None, "position_fraction": None, "injected_at_min": None}
            else:
                el = net.pipe_by_id[fault.element_id] if fault.kind == "leak" else net.node_by_id[fault.element_id]
                mag = self._leak_at_detection if fault.kind == "leak" and self._leak_at_detection else fault.magnitude_lps
                truth = {"kind": fault.kind, "element_id": fault.element_id, "label": el["label"],
                         "zone": el["zone"], "level": el["level"], "magnitude_lps": round(float(mag), 4),
                         "position_fraction": None if fault.fraction is None else round(float(fault.fraction), 3),
                         "injected_at_min": fault.injected_at_min}
            inc["truth"] = truth
            inc["comparison"] = self._compare_truth(inc, truth)
            self.twin_source = "ground_truth"
            self.emit(node="verification", actor="operator", type="observation",
                      status="ok" if inc["comparison"]["pipe_match"] or
                      (truth["kind"] != "leak" and inc["comparison"]["classification_correct"]) else "failed",
                      title="Ground truth revealed: " + (
                          "no fault was injected" if truth["kind"] == "none" else
                          f"{'leak on' if truth['kind'] == 'leak' else 'demand surge at'} {truth['label']} "
                          f"({truth['element_id']})"),
                      detail=inc["comparison"]["verdict"], data={"truth": truth, "comparison": inc["comparison"]})
            self._save_session()
            self.bus.publish("incident", inc)
            self._refresh_twin()
            return inc

    def _compare_truth(self, inc: dict, truth: dict) -> dict:
        finding = inc["investigation"]
        ranking = finding.get("ranking") or []
        top = ranking[0] if ranking else None
        cls = finding.get("classification")
        if truth["kind"] == "none":
            return {"classification_correct": False, "pipe_match": False, "zone_match": False,
                    "rank_of_truth": None, "predicted_id": top["element_id"] if top else None,
                    "predicted_label": top["label"] if top else None, "magnitude_error_lps": None,
                    "detection_delay_min": None,
                    "verdict": "No fault was injected in this run, so this alarm was a false detection."}
        cls_ok = cls == truth["kind"]
        match = bool(top and top["kind"] == truth["kind"] and top["element_id"] == truth["element_id"])
        zone = bool(top and top["zone"] == truth["zone"])
        rank = None
        want = ("leak:" if truth["kind"] == "leak" else "surge:") + truth["element_id"]
        full = self._inv_session.engine.ranking(10_000) if self._inv_session is not None else ranking
        for i, r in enumerate(full, start=1):
            if r["id"] == want:
                rank = i
                break
        delay = None
        if truth["injected_at_min"] is not None:
            delay = float(inc["anomaly"]["sim_time_min"] - truth["injected_at_min"])
        err = round(float(top["best_magnitude_lps"] - truth["magnitude_lps"]), 4) if (top and cls_ok) else None
        what = "leak" if truth["kind"] == "leak" else "demand surge"
        if match:
            verdict = f"Correct: the top candidate is the true {what} location ({truth['element_id']})."
        elif cls_ok and zone:
            verdict = (f"Right zone, different element: the investigation pointed at {top['element_id']}; "
                       f"the true {what} is at {truth['element_id']} in the same zone ({truth['zone']}).")
        elif cls_ok:
            verdict = (f"Missed: the investigation pointed at {top['element_id'] if top else 'nothing'}; "
                       f"the true {what} is at {truth['element_id']} ({truth['zone']}).")
        else:
            verdict = (f"Misclassified: the investigation concluded {str(cls).replace('_', ' ')}, "
                       f"but the fault was a {what} at {truth['element_id']}.")
        return {"classification_correct": cls_ok, "pipe_match": match, "zone_match": zone, "rank_of_truth": rank,
                "predicted_id": top["element_id"] if top else None, "predicted_label": top["label"] if top else None,
                "magnitude_error_lps": err, "detection_delay_min": delay, "verdict": verdict}

    # -------------------------------------------------------------- sessions
    def _headline(self) -> str:
        inc = self.incident
        if inc is None:
            return ""
        f = inc.get("investigation")
        if f is None:
            return f"Investigating anomaly {inc['anomaly']['event_id']}"
        top = f["ranking"][0] if f.get("ranking") else None
        head = {"localized": f"Leak localised to {top['element_id']}" if top else "Leak localised",
                "ambiguous": f"Leak narrowed to zone {f['zone_ranking'][0]['zone']}" if f.get("zone_ranking") else "Leak narrowed to a zone",
                "no_leak": "Metered demand surge, not a leak",
                "inconclusive": "Inconclusive investigation"}[f["status"]]
        if inc.get("executed"):
            head += " · " + inc["executed"]["title"]
        if inc.get("verification"):
            head += " · " + inc["verification"]["status"].replace("_", " ")
        elif inc.get("approval") and inc["approval"]["status"] == "rejected":
            head += " · plan rejected by operator"
        return head

    def session_summary(self) -> dict | None:
        if self.incident is None or self.session_id is None:
            return None
        return {"id": self.session_id, "scenario": self.scenario,
                "scenario_title": SCENARIO_BY_ID[self.scenario]["title"], "started_at": self.session_started_at,
                "ended_at": self.session_ended_at, "phase": self.phase, "engine": self.engine, "seed": self.seed,
                "headline": self._headline(), "event_count": self._seq,
                "revealed": self.incident.get("truth") is not None}

    def _save_session(self):
        s = self.session_summary()
        if s is not None:
            self.store.save_session(s, self.incident)
