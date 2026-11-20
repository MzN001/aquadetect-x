"""One copy of the backend holds a visitor's simulation. A request that names the copy it wants is
answered only by that copy; any other copy refuses it before reading or changing anything."""
import json
import re

import pytest
from fastapi.testclient import TestClient

from app import main
from app.main import create_app
from app.store.db import Store

ANOTHER = "0000beef"


@pytest.fixture(scope="module")
def client():
    app = create_app(store=Store(":memory:"), live=False, engine_mode="policy")
    with TestClient(app) as c:
        yield c


def test_every_response_names_the_copy_that_wrote_it(client):
    for path in ("/api/health", "/api/state", "/api/scenarios"):
        assert client.get(path).headers["x-aqx-instance"] == main.INSTANCE
    refused = client.post("/api/sim/inject")                    # 409: nothing is running
    assert refused.status_code == 409 and refused.headers["x-aqx-instance"] == main.INSTANCE


def test_the_wanted_copy_answers_and_any_other_refuses_without_touching_the_run(client):
    ok = client.post("/api/sim/start", json={"scenario": "hidden_leak", "seed": 7}, headers={"X-AQX-Want": main.INSTANCE})
    assert ok.status_code == 200 and ok.json()["running"]
    wrong = {"X-AQX-Want": ANOTHER}
    for method, path in (("post", "/api/sim/reset"), ("post", "/api/sim/inject"), ("get", "/api/state")):
        r = getattr(client, method)(path, headers=wrong)
        assert r.status_code == 412 and isinstance(r.json()["detail"], str)
        assert r.headers["x-aqx-instance"] == main.INSTANCE
    sim = client.get("/api/state").json()["sim"]
    assert sim["running"] and not sim["fault_injected"]         # the refused reset and inject changed nothing
    assert client.post("/api/sim/reset", headers={"X-AQX-Want": main.INSTANCE}).json()["phase"] == "idle"


def test_the_stream_says_which_copy_it_is_on(client):
    with client.stream("GET", "/api/stream") as r:
        assert r.status_code == 200
        buf = ""
        for chunk in r.iter_text():
            buf += chunk
            if "event: hello" in buf and buf.endswith("\n\n"):
                break
    events = re.findall(r"event: (\w+)\ndata: (.*)\n\n", buf)
    kinds = [k for k, _ in events]
    assert kinds[:2] == ["sim", "tick"]
    assert kinds.index("incident") < kinds.index("hello")       # the page has the whole picture before it asks for more
    assert json.loads(dict(events)["incident"]) is None         # no run: the page is told so, not left with an old one
    assert json.loads(dict(events)["hello"]) == {"instance": main.INSTANCE}


def test_the_stream_refuses_a_page_that_belongs_to_another_copy(client):
    assert client.get("/api/stream", params={"want": ANOTHER}).status_code == 412
    with client.stream("GET", "/api/stream", params={"want": main.INSTANCE}) as r:
        assert r.status_code == 200


def test_a_page_on_another_origin_can_read_the_refusal(client):
    r = client.get("/api/state", headers={"Origin": "http://localhost:3000", "X-AQX-Want": ANOTHER})
    assert r.status_code == 412
    assert r.headers["access-control-allow-origin"] == "http://localhost:3000"
    ok = client.get("/api/state", headers={"Origin": "http://localhost:3000"})
    assert "x-aqx-instance" in ok.headers["access-control-expose-headers"].lower()
