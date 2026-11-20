"""AquaDetect X backend API.

    uvicorn app.main:app --port 8000        (run from backend/)

REST for commands and queries, Server-Sent Events for live state. Payload shapes
are defined in web/src/lib/types.ts and mirrored in app/schemas.py.
"""
from __future__ import annotations

import asyncio
import json
import secrets
import threading
from contextlib import asynccontextmanager
from urllib.parse import parse_qs

import wntr
from fastapi import FastAPI, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, Response, StreamingResponse

from . import config
from .agents.descriptors import agent_descriptors
from .core.orchestrator import Orchestrator, StateError
from .core.scenarios import SCENARIOS
from .network.model import load_building, load_network
from .schemas import ApproveRequest, EvalRequest, SpeedRequest, StartRequest
from .store.db import Store

SOLVER = f"EPANET 2.2 (via WNTR {wntr.__version__})"
INSTANCE = secrets.token_hex(4)          # names the serving process; a host may run several


def _sse(kind: str, payload) -> str:
    return f"event: {kind}\ndata: {json.dumps(payload, separators=(',', ':'))}\n\n"


class InstanceGuard:
    """Keeps a visitor on the one copy of this process that holds their simulation.

    The simulation lives in memory. A serverless host starts a second copy when requests arrive
    together, and that copy knows nothing of a run in progress: asked for the state it says
    "idle", and a page that believes it loses the plan it was showing. So every response names
    the copy that wrote it, and a request that says which copy it wants (the `X-AQX-Want` header,
    or `?want=` on the stream, which cannot send headers) is refused with 412 by any other copy,
    before it reads or changes anything. The page asks again and reaches the right one.

    412, not 421: browsers and proxies give 421 a meaning of their own on HTTP/2 connections and
    may retry or rewrite it; 412 reaches the page as it is.

    Written as plain ASGI so the event stream passes through untouched."""

    REFUSED = 412

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        want = None
        for key, value in scope.get("headers") or ():
            if key == b"x-aqx-want":
                want = value.decode("latin-1").strip()
        if not want:
            want = (parse_qs((scope.get("query_string") or b"").decode("latin-1")).get("want") or [""])[0].strip()
        own = INSTANCE.encode("ascii")
        if want and want != INSTANCE and scope.get("method") != "OPTIONS":
            body = json.dumps({"detail": "Another copy of the simulation answered. Ask again."}).encode("utf-8")
            await send({"type": "http.response.start", "status": self.REFUSED,
                        "headers": [(b"content-type", b"application/json"), (b"content-length", str(len(body)).encode()),
                                    (b"cache-control", b"no-store"), (b"x-aqx-instance", own)]})
            await send({"type": "http.response.body", "body": body})
            return

        async def named(message):
            if message["type"] == "http.response.start":
                headers = [(k, v) for k, v in message.get("headers") or () if k.lower() != b"x-aqx-instance"]
                message = {**message, "headers": [*headers, (b"x-aqx-instance", own)]}
            await send(message)

        await self.app(scope, receive, named)


def create_app(store: Store | None = None, live: bool = True, pacing_ms: int | None = None,
               engine_mode: str | None = None) -> FastAPI:
    state: dict = {"orch": None, "eval": {"running": False, "done": 0, "total": 0, "message": "idle"}}
    init_lock = threading.Lock()

    def orch() -> Orchestrator:
        # Built at startup, or on first use where a serverless host skips the ASGI lifespan.
        if state["orch"] is None:
            with init_lock:
                if state["orch"] is None:
                    state["orch"] = Orchestrator(live=live, store=store, pacing_ms=pacing_ms,
                                                 engine_mode=engine_mode)
        return state["orch"]

    @asynccontextmanager
    async def lifespan(_app: FastAPI):
        _app.state.orch = orch()
        yield
        if state["orch"] is not None:
            state["orch"].shutdown()

    app = FastAPI(title="AquaDetect X", version=config.VERSION, lifespan=lifespan)
    # the guard sits inside CORS, so a page on another origin (local development) can read a refusal too
    app.add_middleware(InstanceGuard)
    app.add_middleware(CORSMiddleware, allow_origin_regex=r"https?://(localhost|127\.0\.0\.1)(:\d+)?",
                       allow_methods=["*"], allow_headers=["*"], expose_headers=["X-AQX-Instance"])

    @app.exception_handler(StateError)
    async def _state_error(_request: Request, exc: StateError):
        return JSONResponse(status_code=exc.status, content={"detail": exc.message})

    @app.exception_handler(RequestValidationError)
    async def _invalid_request(_request: Request, exc: RequestValidationError):
        # One readable sentence, the same {"detail": str} shape as every other error.
        parts = []
        for err in exc.errors():
            field = ".".join(str(x) for x in err.get("loc", ()) if x != "body")
            msg = str(err.get("msg", "invalid value"))
            parts.append(f"{field}: {msg}" if field else msg)
        return JSONResponse(status_code=422, content={"detail": "; ".join(parts) or "Invalid request."})

    # ------------------------------------------------------------- reference
    @app.get("/api/health")
    def health():
        return {"status": "ok", "version": config.VERSION, "engine": orch().engine, "solver": SOLVER}

    @app.get("/api/network")
    def network():
        return load_network().raw

    @app.get("/api/building")
    def building():
        return load_building()

    @app.get("/api/scenarios")
    def scenarios():
        return SCENARIOS

    @app.get("/api/agents")
    def agents():
        return agent_descriptors(load_network())

    # ------------------------------------------------------------ simulation
    @app.get("/api/state")
    def get_state():
        return orch().snapshot()

    @app.post("/api/sim/start")
    def sim_start(body: StartRequest | None = None):
        body = body or StartRequest()
        return orch().start(body.scenario, body.seed)

    @app.post("/api/sim/pause")
    def sim_pause():
        return orch().pause()

    @app.post("/api/sim/resume")
    def sim_resume():
        return orch().resume()

    @app.post("/api/sim/speed")
    def sim_speed(body: SpeedRequest):
        return orch().set_speed(body.speed)

    @app.post("/api/sim/reset")
    def sim_reset():
        return orch().reset()

    @app.post("/api/sim/inject")
    def sim_inject():
        return orch().inject()

    # -------------------------------------------------------------- incident
    @app.post("/api/incident/approve")
    def incident_approve(body: ApproveRequest | None = None):
        return orch().approve(body.intervention_id if body else None)

    @app.post("/api/incident/reject")
    def incident_reject():
        return orch().reject()

    @app.post("/api/incident/reveal")
    def incident_reveal():
        return orch().reveal()

    # -------------------------------------------------------------- sessions
    @app.get("/api/sessions")
    def sessions():
        return orch().store.list_sessions()

    @app.get("/api/sessions/{session_id}")
    def session(session_id: str):
        rec = orch().store.get_session(session_id)
        if rec is None:
            raise HTTPException(404, f"unknown session {session_id}")
        return rec

    @app.get("/api/sessions/{session_id}/events")
    def session_events(session_id: str):
        if orch().store.get_session(session_id) is None:
            raise HTTPException(404, f"unknown session {session_id}")
        return orch().store.events(session_id)

    @app.get("/api/sessions/{session_id}/report.pdf")
    def session_report(session_id: str):
        rec = orch().store.get_session(session_id)
        if rec is None:
            raise HTTPException(404, f"unknown session {session_id}")
        from .report.pdf import build_report
        evaluation = None
        if config.EVALUATION_PATH.exists():
            evaluation = json.loads(config.EVALUATION_PATH.read_text(encoding="utf-8"))
        pdf = build_report(rec, orch().store.events(session_id), load_network(), load_building(), evaluation)
        return Response(content=pdf, media_type="application/pdf",
                        headers={"Content-Disposition": f'attachment; filename="aquadetect-{session_id}.pdf"'})

    # ------------------------------------------------------------ evaluation
    @app.get("/api/evaluation")
    def evaluation():
        if not config.EVALUATION_PATH.exists():
            raise HTTPException(404, "no evaluation has been run yet")
        return json.loads(config.EVALUATION_PATH.read_text(encoding="utf-8"))

    @app.post("/api/evaluation/run")
    def evaluation_run(body: EvalRequest | None = None):
        if state["eval"]["running"]:
            raise HTTPException(409, "an evaluation is already running")
        body = body or EvalRequest()
        from .eval.run import run_evaluation

        def progress(done: int, total: int, message: str, running: bool = True):
            state["eval"] = {"running": running, "done": done, "total": total, "message": message}
            orch().bus.publish("eval", state["eval"])

        def work():
            try:
                run_evaluation(seed=body.seed if body.seed is not None else 7, n=body.n, progress=progress)
                progress(state["eval"]["total"], state["eval"]["total"], "finished", running=False)
            except Exception as exc:  # noqa: BLE001
                progress(state["eval"]["done"], state["eval"]["total"],
                         f"failed: {type(exc).__name__}: {exc}"[:200], running=False)

        state["eval"] = {"running": True, "done": 0, "total": 0, "message": "starting"}
        threading.Thread(target=work, name="aqx-eval", daemon=True).start()
        return {"started": True, **state["eval"]}

    @app.get("/api/evaluation/status")
    def evaluation_status():
        return state["eval"]

    # ---------------------------------------------------------------- stream
    @app.get("/api/stream")
    async def stream(request: Request):
        o = orch()
        q = o.bus.subscribe(asyncio.get_running_loop())

        async def gen():
            loop = asyncio.get_running_loop()
            opened = loop.time()
            try:
                snap = o.snapshot()
                yield _sse("sim", snap["sim"])
                if snap["twin"] is not None:
                    yield _sse("tick", snap["twin"])
                # always, even when there is none: a page reconnecting after a reset must drop the old one
                yield _sse("incident", snap["incident"])
                yield _sse("eval", state["eval"])
                # which copy this stream is on; the page then sends its commands to the same one
                yield _sse("hello", {"instance": INSTANCE})
                idle = 0
                while True:
                    if await request.is_disconnected():
                        break
                    if config.STREAM_MAX_S and loop.time() - opened > config.STREAM_MAX_S:
                        break           # the host caps request length; the browser reconnects at once
                    try:
                        kind, payload = await asyncio.wait_for(q.get(), timeout=1.0)
                        idle = 0
                        yield _sse(kind, payload)
                    except asyncio.TimeoutError:
                        idle += 1
                        if idle >= 15:          # comment line every 15 s keeps proxies from closing the stream
                            idle = 0
                            yield ": heartbeat\n\n"
            finally:
                o.bus.unsubscribe(q)

        return StreamingResponse(gen(), media_type="text/event-stream",
                                 headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})

    return app


app = create_app()
