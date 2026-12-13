"""
GET /api/v1/health — Health check for all services (including a real Ollama probe).
GET /api/v1/stats — System statistics, run statistics and corpus graph size.
"""
from __future__ import annotations
import asyncio
import json
import statistics
from typing import Any
import httpx
import structlog
from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field
from sqlalchemy import func, select, text
from sqlalchemy.ext.asyncio import AsyncSession
from app.core.config import get_settings
from app.core.database import get_db
from app.core.faiss_index import get_faiss_index
from app.models.case import Case, Citation, QueryRecord
from app.models.query import SystemStatsResponse

logger = structlog.get_logger()
router = APIRouter()

OLLAMA_TIMEOUT_S = 1.5


def _git_version() -> str:
    """Short git SHA of the code this process was started from ("unknown" outside git)."""
    import subprocess
    from pathlib import Path
    try:
        out = subprocess.run(
            ["git", "-C", str(Path(__file__).resolve().parent), "rev-parse", "--short", "HEAD"],
            capture_output=True, text=True, timeout=3)
        return out.stdout.strip() if out.returncode == 0 and out.stdout.strip() else "unknown"
    except Exception:
        return "unknown"


# Computed once at import, so /health reports the commit the server STARTED on even if
# the working tree is later moved by `git pull` (that mismatch is what demo_up.sh detects).
APP_VERSION = _git_version()


class LLMHealth(BaseModel):
    provider: str = "ollama"
    model: str = ""
    reachable: bool = False
    loaded: bool = False
    present: bool = False  # model pulled in Ollama (/api/tags)


class SystemHealthResponse(BaseModel):
    """GET /api/v1/health response."""

    status: str = "healthy"
    version: str = APP_VERSION
    database: str = "unknown"
    faiss: str = "unknown"
    redis: str = "unknown"
    llm: LLMHealth = Field(default_factory=LLMHealth)


class RunStats(BaseModel):
    total: int = 0
    completed: int = 0
    failed: int = 0
    median_ms: int | None = None
    recent_median_ms: int | None = None
    recent_count: int = 0
    p90_ms: int | None = None
    converged_rate: float | None = None
    last_run_at: str | None = None


class SystemStatsFullResponse(SystemStatsResponse):
    runs: RunStats = Field(default_factory=RunStats)
    citation_edges: int = 0
    llm_model: str = ""


def _model_matches(configured: str, name: str) -> bool:
    """Ollama lists 'qwen2.5:7b-instruct' and bare names as 'name:latest'."""
    if name == configured:
        return True
    return ":" not in configured and name == f"{configured}:latest"


async def check_ollama() -> LLMHealth:
    """Short-timeout probe of Ollama: model pulled (/api/tags) and resident (/api/ps)."""
    settings = get_settings()
    out = LLMHealth(model=settings.ollama_model)
    base = settings.ollama_url.rstrip("/")
    try:
        async with httpx.AsyncClient(timeout=OLLAMA_TIMEOUT_S) as client:
            tags = await client.get(f"{base}/api/tags")
            tags.raise_for_status()
            out.reachable = True
            names = [m.get("name", "") for m in tags.json().get("models", [])]
            out.present = any(_model_matches(settings.ollama_model, n) for n in names)
            ps = await client.get(f"{base}/api/ps")
            ps.raise_for_status()
            loaded = [m.get("name", "") for m in ps.json().get("models", [])]
            out.loaded = any(_model_matches(settings.ollama_model, n) for n in loaded)
    except Exception as e:
        logger.info("health.ollama_unreachable", error=str(e))
    return out


def _check_redis() -> str:
    try:
        import redis as _redis
        r = _redis.from_url(get_settings().redis_url, socket_connect_timeout=1, socket_timeout=1)
        r.ping()
        return "connected"
    except Exception:
        return "not_available"


@router.get("/health", response_model=SystemHealthResponse)
async def health_check(db: AsyncSession = Depends(get_db)) -> SystemHealthResponse:
    """Health check for DB, FAISS, Redis and the Ollama LLM."""
    resp = SystemHealthResponse(status="healthy")

    ollama_task = asyncio.create_task(check_ollama())
    redis_task = asyncio.create_task(asyncio.to_thread(_check_redis))

    try:
        await db.execute(text("SELECT 1"))
        resp.database = "connected"
    except Exception as e:
        resp.database = f"error: {e}"
        resp.status = "degraded"

    try:
        idx = get_faiss_index()
        resp.faiss = "loaded" if idx.is_loaded else "not_loaded"
    except Exception:
        resp.faiss = "not_loaded"

    resp.redis = await redis_task
    resp.llm = await ollama_task
    if not resp.llm.reachable:
        resp.status = "degraded"
    return resp


def _percentile(sorted_vals: list[int], q: float) -> int:
    """Nearest-rank percentile over an already sorted list."""
    k = max(0, min(len(sorted_vals) - 1, int(-(-q * len(sorted_vals) // 1)) - 1))
    return int(sorted_vals[k])


def trace_converged(trace_json: str | None, threshold: float) -> bool | None:
    """Whether a stored run converged; None when the trace cannot say."""
    if not trace_json:
        return None
    try:
        details = (json.loads(trace_json).get("scheduler") or {}).get("details") or {}
    except Exception:
        return None
    if isinstance(details.get("converged"), bool):
        return details["converged"]
    best = details.get("best_confidence", details.get("final_confidence"))
    if isinstance(best, (int, float)):
        return best >= threshold
    return None


RECENT_RUNS = 10


def summarize_runs(rows: list[tuple[str, int | None, str | None]], threshold: float) -> dict[str, Any]:
    """rows: (status, processing_time_ms, agent_trace) for every stored run, oldest first.

    median_ms spans all runs; recent_median_ms covers only the last RECENT_RUNS completed
    ones so it follows the current pipeline speed instead of lagging behind old runs.
    """
    completed = [r for r in rows if r[0] == "complete"]
    times = sorted(int(r[1]) for r in completed if r[1])
    flags = [f for f in (trace_converged(r[2], threshold) for r in completed) if f is not None]
    recent = [int(r[1]) for r in completed if r[1]][-RECENT_RUNS:]
    return {
        "recent_median_ms": int(statistics.median(recent)) if recent else None,
        "recent_count": len(recent),
        "total": len(rows),
        "completed": len(completed),
        "failed": sum(1 for r in rows if r[0] == "failed"),
        "median_ms": int(statistics.median(times)) if times else None,
        "p90_ms": _percentile(times, 0.9) if times else None,
        "converged_rate": round(sum(flags) / len(flags), 4) if flags else None,
    }


@router.get("/stats", response_model=SystemStatsFullResponse)
async def system_stats(db: AsyncSession = Depends(get_db)) -> SystemStatsFullResponse:
    """System statistics: corpus, run statistics from stored queries, citation graph size."""
    settings = get_settings()
    total_cases = (await db.execute(select(func.count()).select_from(Case))).scalar() or 0
    years_result = await db.execute(select(Case.year).distinct().order_by(Case.year))
    years = [row[0] for row in years_result.fetchall()]
    total_queries = (await db.execute(select(func.count()).select_from(QueryRecord))).scalar() or 0
    edges = (await db.execute(select(func.count()).select_from(Citation))).scalar() or 0

    rows = (await db.execute(
        select(QueryRecord.status, QueryRecord.processing_time_ms, QueryRecord.agent_trace)
        .order_by(QueryRecord.created_at)
    )).fetchall()
    last = (await db.execute(select(func.max(QueryRecord.created_at)))).scalar()
    runs = summarize_runs([tuple(r) for r in rows], settings.confidence_threshold)
    runs["last_run_at"] = last.isoformat() if last else None

    idx = get_faiss_index()
    return SystemStatsFullResponse(
        total_cases=total_cases, years_covered=years, total_queries=total_queries,
        faiss_index_size=idx.total_vectors, embedding_dimension=idx.dimension,
        runs=RunStats(**runs), citation_edges=edges, llm_model=settings.ollama_model)
