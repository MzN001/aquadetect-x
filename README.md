# AquaDetect X

**Autonomous water infrastructure intelligence.** A physics-driven digital twin of the Liwa
University Abu Dhabi campus that detects hidden leaks, investigates where they are, decides which
extra evidence is worth gathering, and recommends a safe, energy-aware response.

> The Invisible, Made Visible.

Team MAZE: Fuad, Zubair, Abdul Ahad, Sadiq, Farooq · Academic supervisor: Zaid Hadya  
Built for the Liwa University hackathon *AI Solutions for Energy Optimization Towards Smart Campuses*.

**Live:** https://aquadetect-x.vercel.app

![Landing page](docs/screenshots/landing.jpg)

| Digital twin | Digital twin, X-ray |
|---|---|
| ![Baniyas Tower B in daylight on its own street, materials matched to the university's photograph](docs/screenshots/twin.jpg) | ![The pipe network inside the tower, with the leading suspect marked](docs/screenshots/twin-xray.jpg) |
| **Agent workflow** | |
| ![The two agents and their tools, drawn from recorded events](docs/screenshots/workflow.jpg) | |
| **Map approach** | |
| ![The map flying from the UAE to the campus](docs/screenshots/approach.jpg) | |

Every reading in these pictures is simulated. The water network is a representative design, not
the campus drawings.

## What it does

```
UAE map → Abu Dhabi → Liwa University → 3D building → water network inside it
        → hidden leak → AI investigation → simulated intervention → verified result
```

1. **Monitor.** An EPANET model of the block's water network, both towers on one pump, runs
   continuously. Twenty live sensors report pressure and flow.
2. **Detect.** A multivariate EWMA control chart per tower compares readings with what the model
   expects for that hour. This is statistics, not an agent.
3. **Investigate.** The Leak Investigation Agent simulates candidate leaks, ranks them against
   the readings, and requests the measurement with the highest expected information gain for
   its cost.
4. **Plan.** The Response Planning Agent simulates valve isolations, back-feeds and pump
   adjustments and compares water lost, pump energy and service disruption. A deterministic
   safety validator can reject its plan, and then it must revise.
5. **Approve and verify.** Nothing changes until the operator approves. The twin applies the
   action and the observed outcome is checked against the prediction.
6. **Reveal.** The true fault stays hidden from the agents and the operator until the end.

There are four pages and nothing else: Overview, Digital Twin, Agent Workflow and Consumption. The
outcome of an incident is a PDF report, downloaded from the twin's Incident panel or from the
workflow page.

**Consumption** shows the day's water use hour by hour: the main meter and the four riser meters
against what the demand model expects, which tower and riser the water goes up, and what it costs in
desalination energy, AED and CO₂ in Abu Dhabi. The split by floor, by use and the largest users come
from the demand model and are labelled as estimates; the sub-meters are kept for investigations,
since reading one costs a technician's time.

The twin stands in its real street: 408 buildings, the streets with their English and Arabic
names, parks and car parks from OpenStreetMap within 600 m, with street trees, lamps and parked
cars along them. The building's materials follow the university's own photograph, and the twin
is shown at dusk, with the offices, the street lamps and the amber light on the core lit as in that
photograph. When an incident starts, **Follow the incident** opens the walls to X-ray and flies the
camera to where the agents are looking: pulsing rings on the suspects they still believe in and
callouts on the sensors that raised the alarm. Once the agents have located the leak, the line
that feeds it turns red and the camera pulls back to show the whole floor. After the operator
approves, the camera closes in on the valve that isolates the leak and the line turns green once
the fix is verified. Then the walls close again, the camera pulls back and a green healing sweep
runs over the building from the repaired floor. After the reveal it shows the actual leak. All the
controls sit in one slim bar along the top: scenario, start and pause, speed, the hidden event,
X-ray and the map approach.

### What a leak costs in Abu Dhabi

Every litre from an Abu Dhabi tap is desalinated seawater, so a leak wastes energy as well as
water. Once a fix is verified, the twin shows what it saves each month against the same leak left
to run until the next monthly meter reading, and the status bar shows the desalination power
carried by the water the building draws, and how much of it is leaking while an incident is open.

| Factor | Value | Source |
|---|---|---|
| Energy to make and deliver tap water | 4 kWh per m³ (reverse osmosis takes about 3 at the plant; pumping the rest) | [Taweelah RO plant](https://hydrocarbonprocessing.com/news/2019/09/world-s-largest-reverse-osmosis-desalination-project) |
| Grid CO₂ | 0.19 kg per kWh, EWEC's 2029 projection (0.33 in 2019), so the CO₂ shown is a floor | [EWEC](https://www.zawya.com/en/business/energy/ewec-leading-energy-sector-decarbonisation-efforts-and-driving-towards-net-zero-spwupfwo) |
| Tariffs | AED 7.84 per m³ of water, 20 fils per kWh (commercial) | [ADDC 2025](https://www.addc.ae/en-US/business/Pages/RatesAndTariffs2025.aspx) |
| Without monitoring | a hidden leak runs until the next monthly meter reading (assumed, 30 days) | assumption |

The leak rate and the pump power come from the twin's own readings before and after the fix,
never from the hidden truth. The water tariff already pays for desalination, so only the
building's pumping is billed as power. For the seeded hidden leak the fix saves roughly 400 to
650 m³ of water a month (about 1,900 to 2,800 kWh and AED 3,400 to 5,000); the exact figure
depends on the readings of that run.

## What is real, what is simulated, what is assumed

| | |
|---|---|
| **Real** | Campus address and map pin (published by the university). Building footprint, 12 levels and neighbouring streets (OpenStreetMap). Prayer rooms on the 4th floor (published). |
| **Reference-based** | The exterior model, built in Blender from the footprint and the university's own exterior photograph, with materials matched to that photograph: pale grey cladding panels, green-teal glazing in dark frames, a dark glazed core, glazed end walls and a side entrance on the street end. An architectural approximation, not a survey. |
| **Illustrative** | Street trees, parked cars, the window pattern and colours of neighbouring towers, and the sky. They are placed along the real OpenStreetMap streets to make the scene read as the place it is; their positions are not surveyed. |
| **Simulated** | The entire water network and every reading. *Simulated hydraulic network — not actual campus engineering drawings.* It covers both towers of the block, fed by one basement pump: two risers in each tower, 231 pipes in all. It is laid out the way towers are plumbed: risers in service shafts, washrooms stacked beside them, mains along the corridors, and the kitchen, ablution rooms and lab sinks where each floor's use puts them; see [the architecture notes](docs/ARCHITECTURE.md#3-hydraulic-model) for the references. |
| **Assumed** | Which half of the Baniyas Towers block is Tower B, level heights, and every floor use except the prayer rooms. All are labelled in the product. |

Full detail, sources, results and known limits are in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Run it

Requirements: Python 3.11 or newer, Node.js 20 or newer.

**1. Backend** (FastAPI, EPANET through WNTR)

```bash
cd backend
python -m venv .venv
.venv\Scripts\activate          # macOS / Linux: source .venv/bin/activate
pip install -r requirements.txt
python -m uvicorn app.main:app --port 8000 --timeout-graceful-shutdown 2
```

The first start simulates three weeks of normal operation to train the detector and caches it.

**2. Frontend** (Next.js)

```bash
cd web
npm install
npm run dev
```

Open http://localhost:3000.

### Deploy to Vercel

One Vercel project serves both halves (`vercel.json`, Vercel Services): the Next.js site at `/`
and the FastAPI backend as a Python function at `/api`, in the Mumbai region (bom1), the closest
to Abu Dhabi.

```bash
vercel link --project aquadetect-x
vercel deploy --prod
```

The backend keeps the simulation in memory, so a deployment acts as one shared server while
visitors keep it busy. An idle instance is eventually recycled, and the next visitor starts a
fresh simulation. A burst of simultaneous requests can make the host start a second copy with its
own, empty state. The page therefore names the copy its live stream is on with every request
(`X-AQX-Want`); any other copy refuses with 412 before touching anything and the page asks again,
so a plan waiting for approval is not lost when the stream reconnects. Without
`ANTHROPIC_API_KEY` the deployment runs the built-in policy. With a key, each
server runs at most 10 incidents an hour on the language model (`AQX_LLM_MAX_RUNS_PER_HOUR`) and
the policy after that. `backend/shared/` is the deployed backend's copy of `shared/`, and a test
keeps the two identical.

### The decision engine

The two agents run as LangGraph loops whose decision step is pluggable.

| Engine | When | What decides the next tool call |
|---|---|---|
| `llm` | an API key is configured | a language model (Anthropic `claude-sonnet-5-5` by default) |
| `policy` | no key, and always for the benchmark | the built-in decision policy |

Tools, bounds, logging, stopping rules and the safety validator are identical in both. The
interface always states which engine ran. To use a model, copy `backend/.env.example` to
`backend/.env` and set `ANTHROPIC_API_KEY`, or set it as an environment variable. If a model call
fails, the run records that and continues on the policy.

The language-model engine is covered by tests with a scripted model and has been run live once
(claude-opus-5-5, hidden leak, seed 7): the investigation agent found the exact pipe with five
readings and the response agent's plan was verified. The benchmark and the end-to-end check use
the policy engine, so they are reproducible and cost nothing to run.

## A five-minute demonstration

1. **Overview** → *Enter Digital Twin*. The map flies from the UAE to Abu Dhabi to the campus,
   then hands over to the 3D model at the same bearing.
2. Switch on **X-ray**. The facade opens and the network appears: risers, floor branches, valves,
   sensors, the booster pump and break tank in the basement. Click any pipe to read its flow and
   pressure.
3. Pick a scenario, **Start simulation**, then **Inject hidden leak**. The location is chosen by
   the backend. You are not told where.
4. An anomaly alert appears and the twin opens to X-ray on its own, then flies to the agents'
   leading suspect as the readings come in. Open **Agent Workflow** and watch real tool calls move
   across the diagram: hypotheses simulated, evidence requested, options rejected by the safety
   validator.
5. Back in the twin, review the proposed intervention and **Approve simulated action**.
6. Press **Reveal actual leak**, then **Download incident report (PDF)**: the comparison, the
   evidence trail, the options, the water and pump energy figures and the benchmark.

To rehearse, open `/twin?seed=7`: the same seed gives the same hidden event every time. The seed
of the current run is shown under the scenario description.

![After the reveal: the actual leak beside the diagnosis and the verified outcome](docs/screenshots/twin-revealed.jpg)

### Scenarios

| Scenario | What it shows |
|---|---|
| Hidden leak | Locating a leak from live sensors and requested evidence |
| False alarm | A legitimate demand increase that looks like a leak; the system should not intervene |
| Unsafe isolation | The obvious valve closure would cut off a protected service; the planner must find another way |
| Energy trade-off | Feasible options that differ in water lost, pump energy and service |

All four use the same simulator and the same two agents. Only the seeded fault differs. The twin
offers the two that tell the story best, Hidden leak and Unsafe isolation; the other two run from
the API, the smoke test and the benchmark.

## Does the AI add value?

The benchmark runs 52 seeded cases (36 leaks spread over both towers, 8 demand surges, 8 normal
periods) through three methods and measures outcomes on the hidden plant model over six simulated
hours.

| | Baseline A: fixed thresholds, rules | Baseline B: model, fixed sensors | AquaDetect X |
|---|---|---|---|
| Detection precision / recall | 0.80 / 0.22 | 0.80 / 0.89 | 1.00 / 0.89 |
| Exact pipe located | n/a | 28% | 100% |
| Successful interventions | 8% | 42% | 89% |
| Water lost per leak case | 3.03 m³ | 2.09 m³ | 0.93 m³ |
| Pump energy per case | 13.10 kWh | 12.96 kWh | 12.28 kWh |
| Unnecessary interventions | 2 | 7 | 0 |

It does not win everywhere, and the report says so: recall and detection delay equal
Baseline B, because they share the detector, and AquaDetect X spends about four or five requested
readings (19.5 technician-minutes) per incident that the baselines do not. The four leaks it
missed were all small (0.06 to 0.09 L/s) and never raised an alarm; every leak it did detect it
placed on the exact pipe. Baseline A's rule shuts a whole riser, which in the campus tower always
cuts a protected group; its few successes are leaks in Tower A. The benchmark ran on the built-in
policy engine, not a language model.

## Tests

```bash
cd backend
python -m pytest tests -q              # 58 tests: hydraulics, inference, agents, safety, API contract
python -m app.smoke all 7              # the four scenarios end to end, in one process
python -m app.eval.run --seed 7        # the benchmark → data/evaluation.json (about 3 minutes)

cd ../web
npm run typecheck && npm run lint && npm test && npm run build
npm run e2e                            # both servers running; drives a real browser
```

`npm run e2e` uses the Edge or Chrome already installed (set `AQX_BROWSER=chrome` to choose) and
clicks through the product the way a visitor would. Its 32 checks include: the map loads and
flies to the campus, the handover to the 3D twin, X-ray exposing the pipes, a hidden leak from
injection to reveal, the workflow replay reproducing the stored events, the PDF download, the twin
and the solver sharing one set of IDs, the ground truth staying hidden until revealed, a rejected
option refused by the API, no unwired control on any page, and the automated accessibility rules
(axe-core, WCAG 2.2 A and AA). `npm run e2e -- --shots` rewrites the screenshots above.

## Project layout

```
backend/app/
  network/     generator for the shared network definition, valve-segment graph
  sim/         EPANET engine, plant (ground truth) and observation gateway
  detect/      MEWMA anomaly detector
  inference/   hypothesis scoring and expected information gain
  agents/      the two LangGraph agents, their tools, LLM and policy deciders
  optimize/    intervention comparison and Pareto set
  safety/      deterministic constraint validator
  core/        live loop, incident lifecycle, scenarios
  eval/        seeded benchmark and baselines
  report/      PDF incident report
shared/        building.json and network.json: one ID per element, used by EPANET and the 3D twin
backend/shared/  the copy of shared/ that the deployed backend carries
assets/
  blender/     build_tower.py, which builds the tower and exports the GLB
  osm/         bake_context.py, which converts OpenStreetMap footprints into the scene frame
web/
  src/app/         Overview, Digital Twin, Agent Workflow
  src/components/  three/ (tower, pipes, city), twin/, workflow/, results/, landing/
  src/lib/types.ts the API contract, mirrored by backend/app/schemas.py
  e2e/             the end-to-end browser check
docs/ARCHITECTURE.md
```

### Rebuilding the assets

```bash
blender --background --python assets/blender/build_tower.py     # → web/public/models/baniyas-tower.glb
python assets/osm/bake_context.py                               # → web/public/data/context.json
cd backend && python -m app.network.generate                    # → shared/network.json
cd web && node scripts/bake-nominal.mjs                         # → public/data/nominal-state.json (backend running)
```

## Data and licences

- Map: [OpenFreeMap](https://openfreemap.org) vector tiles, © [OpenMapTiles](https://openmaptiles.org),
  data © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors (ODbL).
- Building footprint and urban context: OpenStreetMap (ODbL).
- Hydraulics: [EPANET 2.2](https://www.epa.gov/water-research/epanet) through
  [WNTR](https://github.com/USEPA/WNTR).
- No Google 3D imagery or map meshes are used. The university's photograph served as a visual
  reference only and is not redistributed.

Nothing in this project controls physical equipment.
