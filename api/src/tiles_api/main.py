"""FastAPI application factory and entry point."""

import logging
import math
import time
from collections.abc import AsyncIterator, Awaitable, Callable
from contextlib import asynccontextmanager
from importlib.metadata import version
from typing import Any, Literal

import uvicorn
from fastapi import FastAPI, Request, Response
from fastapi.encoders import jsonable_encoder
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from opentelemetry import trace
from pydantic import BaseModel
from starlette.exceptions import HTTPException as StarletteHTTPException
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from tiles_api import errors, readiness, telemetry
from tiles_api.api_agents import router as agents_router
from tiles_api.api_apps import router as apps_router
from tiles_api.api_auth import router as auth_router
from tiles_api.api_backtest import router as backtest_router
from tiles_api.api_copilot import router as copilot_router
from tiles_api.api_coverage import router as coverage_router
from tiles_api.api_datasets import router as datasets_router
from tiles_api.api_detector_templates import router as detector_templates_router
from tiles_api.api_detectors import router as detectors_router
from tiles_api.api_documents import router as documents_router
from tiles_api.api_feedback import router as feedback_router
from tiles_api.api_home import router as home_router
from tiles_api.api_imports import router as imports_router
from tiles_api.api_inbox import router as inbox_router
from tiles_api.api_insights import router as insights_router
from tiles_api.api_maintenance import router as maintenance_router
from tiles_api.api_members import router as members_router
from tiles_api.api_menu import router as menu_router
from tiles_api.api_model_bindings import router as bindings_router
from tiles_api.api_models import router as models_router
from tiles_api.api_notifications import router as notifications_router
from tiles_api.api_ontology import router as ontology_router
from tiles_api.api_ontology_io import router as ontology_io_router
from tiles_api.api_org_models import router as org_models_router
from tiles_api.api_performance import router as performance_router
from tiles_api.api_planned import router as planned_router
from tiles_api.api_preferences import router as preferences_router
from tiles_api.api_recommendations import router as recommendations_router
from tiles_api.api_remaining_life import router as remaining_life_router
from tiles_api.api_reviews import router as reviews_router
from tiles_api.api_roi import router as roi_router
from tiles_api.api_runs import router as runs_router
from tiles_api.api_samples import router as samples_router
from tiles_api.api_search import router as search_router
from tiles_api.api_series import router as series_router
from tiles_api.api_signals import router as signals_router
from tiles_api.api_similar import router as similar_router
from tiles_api.api_sites import router as sites_router
from tiles_api.api_suggest import router as suggest_router
from tiles_api.api_sweeps import router as sweeps_router
from tiles_api.api_timeline import router as timeline_router
from tiles_api.api_units import router as units_router
from tiles_api.api_ux import router as ux_router
from tiles_api.api_views import router as views_router
from tiles_api.api_warnings import router as warnings_router
from tiles_api.api_wear import router as wear_router
from tiles_api.api_work_orders import router as work_orders_router
from tiles_api.logging import configure_logging, new_request_id, request_id_var
from tiles_api.org_sign_in import router as org_sign_in_router
from tiles_api.scim import ScimError, error_response
from tiles_api.scim import router as scim_router
from tiles_api.settings import Settings, get_settings
from tiles_api.store import close_pool

log = logging.getLogger("tiles_api")
DOCS_PATHS = ("/docs", "/redoc", "/openapi.json")


def too_large_detail(limit: int) -> str:
    return f"The request is larger than {limit / (1024 * 1024):g} MB"


class BodyLimit:
    """Refuses a request body larger than `limit` bytes with 413 (threat model G-A1), before the
    route reads it: at once when its Content-Length says so; a body sent without one (chunked) is
    read here first, up to the limit, then handed on. It sits inside the request middleware, so its
    answers carry the request ID, the security headers and a log line like any other."""

    def __init__(self, app: ASGIApp, limit: int) -> None:
        self.app = app
        self.limit = limit

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        headers = dict(scope["headers"])
        length = headers.get(b"content-length")
        if length is not None:
            try:
                declared = int(length)
            except ValueError:
                await JSONResponse({"detail": "Content-Length must be a number"}, 400)(scope, receive, send)
                return
            if declared > self.limit:
                await JSONResponse({"detail": too_large_detail(self.limit)}, 413)(scope, receive, send)
                return
            await self.app(scope, receive, send)
            return
        if headers.get(b"transfer-encoding", b"").lower() != b"chunked":
            await self.app(scope, receive, send)  # no body
            return
        parts: list[bytes] = []
        size = 0
        while True:
            message = await receive()
            if message["type"] != "http.request":  # the client went away
                return
            parts.append(message.get("body", b""))
            size += len(parts[-1])
            if size > self.limit:
                await JSONResponse({"detail": too_large_detail(self.limit)}, 413)(scope, receive, send)
                return
            if not message.get("more_body", False):
                break
        replayed = False

        async def replay() -> Message:
            nonlocal replayed
            if not replayed:
                replayed = True
                return {"type": "http.request", "body": b"".join(parts), "more_body": False}
            return await receive()

        await self.app(scope, replay, send)


VERSION = version("tiles-api")


class Health(BaseModel):
    status: Literal["ok"]
    version: str
    env: str


class Ready(BaseModel):
    status: Literal["ok", "unavailable"]
    checks: dict[str, readiness.CheckResult]


def _finite(value: Any) -> Any:
    """JSON can't carry NaN or infinity: name them instead (a validation error echoes the input)."""
    if isinstance(value, float) and not math.isfinite(value):
        return str(value)
    if isinstance(value, dict):
        return {k: _finite(v) for k, v in value.items()}
    if isinstance(value, list):
        return [_finite(v) for v in value]
    return value


def create_app(settings: Settings | None = None) -> FastAPI:
    settings = settings or get_settings()
    configure_logging(settings.log_level)

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        yield
        close_pool(app.state)

    app = FastAPI(title="Tiles API", version=VERSION, lifespan=lifespan)
    app.state.settings = settings
    app.state.pool = None
    app.state.db_slots = None  # store.db_slot
    app.state.side_pool = None  # store.side_pool
    app.state.verifiers = None  # auth.verifiers: the token verifiers, made on first use
    app.state.copilot_model = None  # tests set a stand-in for Claude
    app.state.copilot_client = None

    # The body limit (G-A1) first, so the request middleware below (added after it) wraps it, and its
    # 413 has a request ID, the security headers and a log line.
    app.add_middleware(BodyLimit, limit=settings.max_body_bytes)

    @app.middleware("http")
    async def request_context(request: Request, call_next: Callable[[Request], Awaitable[Response]]) -> Response:
        request_id = new_request_id(request.headers.get("x-request-id"))
        token = request_id_var.set(request_id)
        trace.get_current_span().set_attribute("tiles.request_id", request_id)  # traces meet the logs
        started = time.perf_counter()
        try:
            response = await call_next(request)
        except Exception:
            # Answer here rather than re-raising, so a failed request keeps its
            # request ID header and completion log like any other.
            log.exception("request failed", extra={"method": request.method, "path": request.url.path})
            response = JSONResponse({"detail": "Internal Server Error"}, status_code=500)
        finally:
            request_id_var.reset(token)
        response.headers["X-Request-ID"] = request_id
        # Security headers (G-B1): nothing here is a page to frame or a script to run, but the
        # interactive docs, and a document's file, which sets its own (sandbox).
        response.headers.setdefault("X-Content-Type-Options", "nosniff")
        response.headers.setdefault("Referrer-Policy", "no-referrer")
        if not request.url.path.startswith(DOCS_PATHS):
            response.headers.setdefault("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'")
        log.info(
            "request",
            extra={
                "request_id": request_id,
                "method": request.method,
                "path": request.url.path,
                "status": response.status_code,
                "duration_ms": round((time.perf_counter() - started) * 1000, 2),
            },
        )
        return response

    # Added after the request-context middleware so it wraps it and also
    # decorates the 500 responses produced there.
    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.cors_origins,
        allow_methods=["*"],
        allow_headers=["*"],
        expose_headers=["X-Request-ID"],
    )

    @app.exception_handler(RequestValidationError)
    async def invalid_request(request: Request, exc: RequestValidationError) -> JSONResponse:
        """FastAPI's own answer, except that a NaN in the request doesn't turn it into a 500."""
        detail = _finite(jsonable_encoder(exc.errors()))
        return JSONResponse({"detail": detail, "code": "validation", "params": {}}, status_code=422)

    # Every other error carries its code (U6.01, errors.py).
    app.add_exception_handler(StarletteHTTPException, errors.answer)

    @app.get("/health", response_model=Health, tags=["meta"])
    def health() -> Health:
        """Liveness: the process is up. Does not touch dependencies."""
        return Health(status="ok", version=VERSION, env=settings.env)

    @app.get("/ready", response_model=Ready, tags=["meta"], responses={503: {"model": Ready}})
    def ready() -> JSONResponse:
        """Readiness: the database and Redis are reachable. 503 if either is not."""
        checks = readiness.run_checks(settings)
        ok = all(result == "ok" for result in checks.values())
        body = Ready(status="ok" if ok else "unavailable", checks=checks)
        return JSONResponse(body.model_dump(), status_code=200 if ok else 503)

    app.include_router(auth_router)
    app.include_router(ontology_router)
    app.include_router(ontology_io_router)
    app.include_router(members_router)
    app.include_router(sites_router)
    app.include_router(org_sign_in_router)
    app.include_router(scim_router)
    app.include_router(apps_router)
    app.include_router(documents_router)
    app.add_exception_handler(ScimError, error_response)
    app.include_router(models_router)
    app.include_router(org_models_router)
    app.include_router(bindings_router)
    app.include_router(detectors_router)
    app.include_router(backtest_router)
    app.include_router(warnings_router)
    app.include_router(notifications_router)
    app.include_router(performance_router)
    app.include_router(coverage_router)
    app.include_router(planned_router)
    app.include_router(detector_templates_router)
    app.include_router(roi_router)
    app.include_router(datasets_router)
    app.include_router(reviews_router)
    app.include_router(agents_router)
    app.include_router(samples_router)
    app.include_router(units_router)
    app.include_router(imports_router)
    app.include_router(maintenance_router)
    app.include_router(suggest_router)  # before signals: /signals/suggestions is not a signal id
    app.include_router(signals_router)
    app.include_router(series_router)
    app.include_router(wear_router)
    app.include_router(remaining_life_router)
    app.include_router(timeline_router)
    app.include_router(similar_router)
    app.include_router(work_orders_router)
    app.include_router(recommendations_router)
    app.include_router(insights_router)
    app.include_router(runs_router)
    app.include_router(sweeps_router)
    app.include_router(copilot_router)
    app.include_router(ux_router)
    app.include_router(feedback_router)
    app.include_router(home_router)
    app.include_router(preferences_router)
    app.include_router(views_router)
    app.include_router(inbox_router)
    app.include_router(menu_router)
    app.include_router(search_router)
    telemetry.instrument(app, settings)
    return app


def run() -> None:
    settings = get_settings()
    uvicorn.run(
        "tiles_api.main:create_app",
        factory=True,
        host=settings.host,
        port=settings.port,
        workers=settings.workers,
        log_config=None,
    )
