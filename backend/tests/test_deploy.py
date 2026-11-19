"""What a deployment relies on: the backend's own copy of the shared files, the live
stream's length cap and the hourly allowance of language-model runs."""
import json

from fastapi.testclient import TestClient

from app import config
from app.agents import llm
from app.main import create_app
from app.store.db import Store


def test_backend_copy_of_shared_files_is_current():
    for name in ("network.json", "building.json"):
        source = config.ROOT / "shared" / name
        copy = config.BACKEND_DIR / "shared" / name
        assert copy.exists(), f"backend/shared/{name} is missing"
        if source.exists():
            assert json.loads(copy.read_text(encoding="utf-8")) == json.loads(source.read_text(encoding="utf-8")), \
                f"backend/shared/{name} is out of date: copy shared/{name} over it"


def test_language_model_runs_per_hour_are_capped(monkeypatch):
    monkeypatch.setattr(llm, "_llm_runs", llm.deque())
    monkeypatch.setattr(config, "LLM_MAX_RUNS_PER_HOUR", 2)
    assert [llm.take_llm_run() for _ in range(3)] == [True, True, False]
    monkeypatch.setattr(config, "LLM_MAX_RUNS_PER_HOUR", 0)
    assert all(llm.take_llm_run() for _ in range(5))


def test_stream_ends_itself_at_the_cap(monkeypatch):
    monkeypatch.setattr(config, "STREAM_MAX_S", 0.2)
    app = create_app(store=Store(":memory:"), live=False, engine_mode="policy")
    with TestClient(app) as c:
        with c.stream("GET", "/api/stream") as r:
            assert r.headers["x-aqx-instance"]
            body = "".join(r.iter_text())        # returns because the server closes the stream
    assert "event: sim" in body
