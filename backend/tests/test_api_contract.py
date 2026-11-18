"""API contract: every payload validates against the Pydantic mirror of web/src/lib/types.ts,
and that mirror has exactly the fields the TypeScript interfaces declare."""
import json
import re
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app import config, schemas
from app.eval.run import run_evaluation
from app.main import create_app
from app.store.db import Store

TYPES_TS = config.ROOT / "web" / "src" / "lib" / "types.ts"
SKIP = {"StreamEvents"}                      # a map of event name to payload, not a payload itself


# ───────────────────────────────────────────────── types.ts ↔ schemas ──

def ts_interfaces() -> dict:
    """Top-level field names of every exported interface in types.ts."""
    src = TYPES_TS.read_text(encoding="utf-8")
    src = re.sub(r"/\*.*?\*/", "", src, flags=re.S)
    src = re.sub(r"//[^\n]*", "", src)
    out = {}
    for m in re.finditer(r"export interface (\w+)(?: extends (\w+))? \{", src):
        name, parent = m.group(1), m.group(2)
        depth, i, fields, token_start = 1, m.end(), [], m.end()
        while depth:
            ch = src[i]
            if ch in "{[(<":
                depth += 1
            elif ch in "}])>":
                depth -= 1
            elif ch == ";" and depth == 1:
                token_start = i + 1
            elif ch == ":" and depth == 1:
                key = src[token_start:i].strip().rstrip("?").strip()
                if re.fullmatch(r"\w+", key):
                    fields.append(key)
                token_start = i + 1
            i += 1
        out[name] = (parent, fields)
    resolved = {}
    for name, (parent, fields) in out.items():
        resolved[name] = set(fields) | (set(out[parent][1]) if parent else set())
    return resolved


def model_fields(model) -> set:
    return {f.alias or name for name, f in model.model_fields.items()}


def test_every_ts_interface_has_a_matching_pydantic_model():
    interfaces = ts_interfaces()
    assert len(interfaces) > 35
    for name, fields in interfaces.items():
        if name in SKIP:
            continue
        model = getattr(schemas, name, None)
        assert model is not None, f"schemas.py has no model for interface {name}"
        assert model_fields(model) == fields, f"{name}: {model_fields(model) ^ fields}"


# ───────────────────────────────────────────────────────── endpoints ──

@pytest.fixture(scope="module")
def client():
    app = create_app(store=Store(":memory:"), live=False, engine_mode="policy")
    with TestClient(app) as c:
        c.orch = app.state.orch
        yield c


def test_reference_endpoints(client, net):
    h = schemas.Health.model_validate(client.get("/api/health").json())
    assert h.engine.mode == "policy" and "EPANET" in h.solver
    n = schemas.Network.model_validate(client.get("/api/network").json())
    assert len(n.pipes) == 116 and n.meta.disclaimer.startswith("Simulated hydraulic network")
    assert client.get("/api/building").json()["geo"]["osm_way"] == 411573791
    sc = [schemas.Scenario.model_validate(s) for s in client.get("/api/scenarios").json()]
    assert [s.id for s in sc] == ["hidden_leak", "ambiguous_leak", "false_alarm", "unsafe_isolation", "energy_tradeoff"]
    ag = [schemas.AgentDescriptor.model_validate(a) for a in client.get("/api/agents").json()]
    assert len(ag) == 2
    # the network served by the API is the shared file the 3D twin loads
    shared = json.loads((config.SHARED_DIR / "network.json").read_text(encoding="utf-8"))
    assert client.get("/api/network").json() == shared


def test_idle_state_is_renderable(client):
    snap = schemas.StateSnapshot.model_validate(client.get("/api/state").json())
    assert snap.sim.phase == "idle" and not snap.sim.running and snap.incident is None
    assert snap.twin is not None and snap.twin.source == "model_estimate" and len(snap.twin.pipe_q) == 116
    assert client.post("/api/sim/inject").status_code == 409
    assert client.post("/api/incident/approve").status_code == 409
    bad = client.post("/api/sim/start", json={"scenario": "nope"})
    assert bad.status_code == 422 and isinstance(bad.json()["detail"], str) and "scenario" in bad.json()["detail"]
    assert isinstance(client.post("/api/sim/inject").json()["detail"], str)


def test_run_through_the_api_and_validate_every_payload(client):
    r = client.post("/api/sim/start", json={"scenario": "hidden_leak", "seed": 7})
    status = schemas.SimStatus.model_validate(r.json())
    assert status.running and status.phase == "monitoring" and status.seed == 7 and status.clock == "Mon 09:00"
    client.orch.advance(6)
    inj = client.post("/api/sim/inject").json()
    assert set(inj) == {"ok", "injected", "sim_time_min", "clock"} and inj["ok"] is True
    assert schemas.SimStatus.model_validate(client.get("/api/state").json()["sim"]).fault_injected
    while client.orch.phase in ("monitoring", "anomaly"):
        client.orch.tick()
    snap = schemas.StateSnapshot.model_validate(client.get("/api/state").json())
    assert snap.sim.phase == "awaiting_approval"
    inc = snap.incident
    assert inc.anomaly and inc.investigation and inc.plan and inc.truth is None
    assert len(snap.history.inflow_lps) == len(snap.history.sim_time_min) > 10
    # sessions and events
    sessions = [schemas.SessionSummary.model_validate(s) for s in client.get("/api/sessions").json()]
    sid = sessions[0].id
    assert sid == inc.session_id
    events = [schemas.WorkflowEvent.model_validate(e) for e in client.get(f"/api/sessions/{sid}/events").json()]
    assert len(events) == sessions[0].event_count > 30
    # approve, verify, reveal
    assert client.post("/api/incident/approve", json={"intervention_id": "NOPE"}).status_code == 404
    schemas.Incident.model_validate(client.post("/api/incident/approve", json={}).json())
    client.orch.advance(config.VERIFY_TICKS)
    done = schemas.Incident.model_validate(client.post("/api/incident/reveal").json())
    assert done.verification.status == "verified" and done.truth.kind == "leak" and done.comparison is not None
    rec = schemas.SessionRecord.model_validate(client.get(f"/api/sessions/{sid}").json())
    assert rec.revealed and rec.incident.truth.element_id == done.truth.element_id
    assert client.get("/api/sessions/unknown").status_code == 404
    # controls
    assert schemas.SimStatus.model_validate(client.post("/api/sim/pause").json()).paused
    assert not schemas.SimStatus.model_validate(client.post("/api/sim/resume").json()).paused
    assert schemas.SimStatus.model_validate(client.post("/api/sim/speed", json={"speed": 4}).json()).speed == 4
    # PDF report
    pdf = client.get(f"/api/sessions/{sid}/report.pdf")
    assert pdf.status_code == 200 and pdf.headers["content-type"] == "application/pdf"
    assert pdf.content[:5] == b"%PDF-" and len(pdf.content) > 6000 and pdf.content.rstrip().endswith(b"%%EOF")
    # reset
    assert schemas.SimStatus.model_validate(client.post("/api/sim/reset").json()).phase == "idle"
    assert client.get("/api/state").json()["incident"] is None


def test_stream_sends_the_current_state_first(client):
    with client.stream("GET", "/api/stream") as r:
        assert r.status_code == 200 and r.headers["content-type"].startswith("text/event-stream")
        seen, buf = [], ""
        for chunk in r.iter_text():
            buf += chunk
            seen = re.findall(r"event: (\w+)\ndata: (.*)\n\n", buf)
            if len(seen) >= 3:
                break
    kinds = [k for k, _ in seen]
    assert kinds[:2] == ["sim", "tick"]
    schemas.SimStatus.model_validate(json.loads(seen[0][1]))
    schemas.TwinState.model_validate(json.loads(seen[1][1]))


# ──────────────────────────────────────────────────────── evaluation ──

def strip(result: dict) -> dict:
    return {k: v for k, v in result.items() if k not in ("generated_at", "duration_s")}


def test_evaluation_is_reproducible_and_matches_the_schema():
    a = run_evaluation(seed=3, n=4, write=False)
    b = run_evaluation(seed=3, n=4, write=False)
    assert strip(a) == strip(b)                               # same seed, same numbers
    ev = schemas.Evaluation.model_validate(a)
    assert [m.id for m in ev.methods] == ["baseline_a", "baseline_b", "aquadetect"]
    assert ev.n_cases == 4 == ev.composition.leak + ev.composition.demand_surge + ev.composition.normal
    assert all(set(c.outcomes) == {"baseline_a", "baseline_b", "aquadetect"} for c in ev.cases)
    c = run_evaluation(seed=4, n=4, write=False)
    assert strip(c)["cases"] != strip(a)["cases"]            # a different seed is a different benchmark


def test_committed_evaluation_file_is_valid(client):
    if not config.EVALUATION_PATH.exists():
        pytest.skip("run `python -m app.eval.run --seed 7` to produce backend/data/evaluation.json")
    ev = schemas.Evaluation.model_validate(client.get("/api/evaluation").json())
    assert ev.n_cases == len(ev.cases) and ev.engine.mode == "policy"
    assert any("simulated" in n.lower() for n in ev.notes)
