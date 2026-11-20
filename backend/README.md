# AquaDetect X — backend

FastAPI service: EPANET hydraulics, statistical detection, two LangGraph agents, a deterministic
safety validator, a water-energy optimiser, a benchmark and PDF reports. Everything it reports is
simulated; see [../docs/ARCHITECTURE.md](../docs/ARCHITECTURE.md) for the design.

## Run

```bash
cd backend
python -m venv .venv
.venv\Scripts\activate            # Windows   (source .venv/bin/activate elsewhere)
pip install -r requirements.txt
uvicorn app.main:app --port 8000 --timeout-graceful-shutdown 2
```

Python 3.11 or newer. The first start simulates 21 days of normal operation to train the detector
(about 8 s) and caches the result in `data/cache/`. Importing the hydraulics and agent libraries takes
several more seconds, longer on a cold disk, so wait for `GET /api/health` before opening the UI.
The shutdown timeout lets Ctrl+C stop the server while a browser tab still holds the event stream open.

Interactive API docs: http://127.0.0.1:8000/docs

## Simulated time

One tick is five simulated minutes; a live run plays one tick per second at speed 1
(`AQX_TICK_SECONDS`). The clock is held from the moment the agents start until the operator has
decided (phases `investigating`, `planning`, `awaiting_approval`): agent compute time, a language
model's latency, the display pacing (`AQX_PACING_MS`) and the operator's reading time are wall-clock
time, not simulated time, and the speed setting does not apply to them. An investigation costs exactly
the technician time of the readings it asked for, charged in whole ticks when it closes and recorded
as an event. The benchmark charges the same technician time before it applies a response.

## Detection and verification after an intervention

The learned chart statistics describe the building at normal settings. An approved valve or pump
action makes it a different process: a sensor inside an isolated section is out of service, and the
others respond to demand differently once flow is rerouted. So at the intervention the chart restarts
and switches to statistics derived from the hydraulic model of the new state (demand uncertainty
propagated through that state's sensitivities, plus instrument noise), with out-of-service sensors
left out. A response is `verified` when the mass balance agrees with the prediction for the new state
within a stated tolerance and that restarted chart stays in control over the verification window.
The verdict does not depend on how long the plan waited for approval.

## Layout

```
app/
  network/     generate.py (-> shared/network.json), model.py (network view, valve-segment graph)
  sim/         epanet.py (EPANET 2.2 via WNTR), plant.py (hidden ground truth), gateway.py (observations),
               nominal.py (no-fault model), demand.py, pump.py
  detect/      mewma.py (MEWMA chart, statistics for a post-intervention state, fixed-threshold baseline),
               anomaly.py (structured event)
  inference/   engine.py (hypothesis library, posterior, expected information gain)
  agents/      runtime.py (LangGraph loop), investigation.py, response.py, llm.py, descriptors.py
  optimize/    planner.py (candidate interventions, horizon simulation, Pareto and weighted rank)
  safety/      validator.py (hard constraints)
  core/        orchestrator.py (live loop, incident lifecycle, events), scenarios.py
  store/       db.py (SQLite: sessions and events)
  eval/        run.py (benchmark against two baselines)
  report/      pdf.py (incident report)
  main.py      API
  smoke.py     end-to-end run in one process
tests/         pytest suite
data/          evaluation.json (committed), aquadetect.db and cache/ (generated, ignored)
```

`AQX_DB_PATH` moves the session database. EPANET work files go to the system temp directory.

## Reasoning engine

The two agents run the same loop (`decide -> run tools -> guard`) with one of two deciders.

| `AQX_ENGINE` | Behaviour |
|---|---|
| `auto` (default) | language model if `ANTHROPIC_API_KEY` is set, otherwise the built-in policy |
| `llm` | language model; falls back to the policy if the model cannot be built or a call fails |
| `policy` | built-in deterministic decision policy, no network access |

With a key, the default model is `claude-sonnet-5-5` through `langchain-anthropic` (adaptive thinking,
`effort=low`, no sampling parameters, no forced tool choice, server-side refusal fallback enabled).
Copy `.env.example` to `.env` to configure it. `GET /api/health` and every `SimStatus` say which engine
is active, and a model failure during a run is recorded as an event before the policy takes over.

The language-model path is covered by tests with a scripted chat-model double. It has not been run
against a live model in this repository's test suite.

## Check it

```bash
python -m pytest tests -q                 # hydraulics, inference, agents, safety, API contract
python -m app.smoke all 7                 # five scenarios end to end, with a summary each
python -m app.smoke unsafe_isolation 7 --events    # full event trace of one run
python -m app.eval.run --seed 7           # benchmark -> data/evaluation.json (about 3 minutes)
python -m app.network.generate            # regenerate shared/network.json
```

## API

Shapes are defined once in `web/src/lib/types.ts` and mirrored in `app/schemas.py`; a test fails if
the two drift.

| Method | Path | Returns |
|---|---|---|
| GET | `/api/health` | `Health` |
| GET | `/api/network`, `/api/building` | shared JSON files |
| GET | `/api/scenarios` | `Scenario[]` |
| GET | `/api/agents` | `AgentDescriptor[]` |
| GET | `/api/state` | `StateSnapshot` (works before a run starts) |
| POST | `/api/sim/start` `{scenario, seed?}` | `SimStatus` |
| POST | `/api/sim/pause`, `/resume`, `/reset`, `/speed {speed}` | `SimStatus` |
| POST | `/api/sim/inject` | `{ok, injected, sim_time_min, clock}`, never a location |
| POST | `/api/incident/approve` `{intervention_id?}` | `Incident` (422 if the option failed safety) |
| POST | `/api/incident/reject`, `/api/incident/reveal` | `Incident` |
| GET | `/api/sessions`, `/api/sessions/{id}`, `/api/sessions/{id}/events` | `SessionSummary[]`, `SessionRecord`, `WorkflowEvent[]` |
| GET | `/api/sessions/{id}/report.pdf` | PDF |
| GET | `/api/evaluation` | `Evaluation` (404 until a benchmark exists) |
| POST | `/api/evaluation/run` `{seed?, n?}` | starts a benchmark; progress on the stream |
| GET | `/api/evaluation/status` | `{running, done, total, message}` |
| GET | `/api/stream` | Server-Sent Events: `sim`, `tick`, `incident`, `workflow`, `eval`, `hello` |

Every error body is `{"detail": "<one sentence>"}`: `409` for an action that does not fit the current
state, `404` for an unknown session or option, `422` for an invalid request or an option that failed
safety validation, `412` for a request meant for another copy of the backend.

## One copy per visitor

The simulation is in memory, and a serverless host may run more than one copy of this process. Every
response carries `X-AQX-Instance`, the copy that wrote it, and a stream ends its opening events with
`hello {instance}`. A request that names a copy (`X-AQX-Want: <id>`, or `?want=<id>` on the stream) is
answered only by that copy; any other returns `412` before reading or changing anything, and the page
sends it again. A request that names no copy is answered as before.

The report is fetched the same way: the page asks for the PDF with `X-AQX-Want`, asks again on `412`,
and only then hands the browser a file. A bare link to `report.pdf` cannot do that, and a copy without
the run answers it with a JSON error that the browser would save in place of the report.

## What is real and what is assumed

- Hydraulics are solved by EPANET 2.2 for every tick, hypothesis and intervention. Nothing is animated
  from random numbers.
- The plant differs from the model the agents use: seeded pipe-bore and roughness deviations,
  stochastic demand, sensor noise, and a leak at a random position along its pipe.
- Pump power is `rho g Q H / (eta_pump(Q, speed) * eta_drive)`; energy is that power integrated over
  simulated time.
- The embedded-energy figure (kWh per cubic metre of supplied water) is an assumption, shown as such
  and never part of the optimisation.
- The network is a representative design for a 12-level building, not the campus drawings.
