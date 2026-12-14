"""
POST /api/v1/query — Submit a legal query for multi-agent analysis.
GET /api/v1/query/{query_id}/status — Poll query status.
"""
from __future__ import annotations
import json
import uuid
from datetime import datetime, timezone
from typing import Any
import structlog
from fastapi import APIRouter, Depends, HTTPException, BackgroundTasks
from sqlalchemy.ext.asyncio import AsyncSession
from app.agents.scheduler import SchedulerAgent, confidence_from_trace
from app.core.database import get_db, async_session_factory
from app.core.exceptions import AgentError, VerdictoError
from app.models.case import QueryRecord
from app.models.query import (ErrorResponse, QueryFilters, QueryRequest, QueryResponse, QueryStatusResponse, QueryListItem, QueryListResponse)
from sqlalchemy import select

logger = structlog.get_logger()
router = APIRouter()


def _query_not_found(query_id: str) -> HTTPException:
    return HTTPException(status_code=404, detail={"error": {
        "code": "QUERY_NOT_FOUND", "message": f"Query {query_id} not found", "query_id": query_id}})


def _parse_query_id(query_id: str) -> uuid.UUID:
    """A malformed id cannot exist in the store: answer exactly like an unknown UUID."""
    try:
        return uuid.UUID(query_id)
    except (ValueError, AttributeError, TypeError):
        raise _query_not_found(query_id) from None


async def run_pipeline_background(query_id: str, query: str, filters: dict, options: dict):
    log = logger.bind(query_id=query_id)
    try:
        async with async_session_factory() as db:
            async def trace_update_callback(trace_data):
                record = await db.get(QueryRecord, uuid.UUID(query_id))
                if record:
                    record.agent_trace = json.dumps(trace_data, default=str)
                    await db.commit()
            
            scheduler = SchedulerAgent(db_session=db)
            result = await scheduler.execute({
                "query_id": query_id, "query": query,
                "filters": filters, "options": options,
                "trace_callback": trace_update_callback
            })

            record = await db.get(QueryRecord, uuid.UUID(query_id))
            if record:
                record.status = "complete"
                record.result = json.dumps(result.get("results", []), default=str)
                record.agent_trace = json.dumps(result.get("agent_trace", {}), default=str)
                record.processing_time_ms = result.get("processing_time_ms", 0)
                record.completed_at = datetime.now(timezone.utc)
                await db.commit()
    except Exception as e:
        log.error("background_pipeline.failed", error=str(e))
        async with async_session_factory() as db:
            record = await db.get(QueryRecord, uuid.UUID(query_id))
            if record:
                record.status = "failed"
                await db.commit()

@router.post("/query", response_model=QueryResponse, responses={500: {"model": ErrorResponse}})
async def submit_query(request: QueryRequest, background_tasks: BackgroundTasks, db: AsyncSession = Depends(get_db)) -> QueryResponse:
    """Submit a legal query for multi-agent analysis."""
    query_id = str(uuid.uuid4())
    log = logger.bind(query_id=query_id)
    log.info("api.query.received", query_len=len(request.query))

    # Create query record
    record = QueryRecord(id=uuid.UUID(query_id), query_text=request.query, status="processing",
        filters=json.dumps(request.filters.model_dump()), options=json.dumps(request.options.model_dump()))
    db.add(record)
    await db.commit()
    
    background_tasks.add_task(run_pipeline_background, query_id, request.query, request.filters.model_dump(), request.options.model_dump())

    return QueryResponse(query_id=query_id, status="processing",
        processing_time_ms=0,
        results=[], agent_trace={})


@router.get("/query/{query_id}/status", response_model=QueryStatusResponse)
async def get_query_status(query_id: str, db: AsyncSession = Depends(get_db)) -> QueryStatusResponse:
    """Poll the status of a running or completed query."""
    stmt = select(QueryRecord).where(QueryRecord.id == _parse_query_id(query_id))
    result = await db.execute(stmt)
    record = result.scalar_one_or_none()
    if not record:
        raise HTTPException(status_code=404, detail={"error": {"code": "QUERY_NOT_FOUND", "message": f"Query {query_id} not found", "query_id": query_id}})
    
    trace_data = json.loads(record.agent_trace) if record.agent_trace else {}
    return QueryStatusResponse(query_id=query_id, status=record.status,
        processing_time_ms=record.processing_time_ms, created_at=record.created_at.isoformat(),
        completed_at=record.completed_at.isoformat() if record.completed_at else None,
        agent_trace=trace_data,
        # Only meaningful once the job is done: mid-run the scheduler entry is absent.
        confidence=confidence_from_trace(trace_data) if record.status == "complete" else None,
        debate_live=debate_live_from_trace(trace_data),
        stage_detail=stage_detail_from_trace(trace_data) if record.status == "processing" else None)

@router.get("/query/{query_id}", response_model=QueryResponse)
async def get_query(query_id: str, db: AsyncSession = Depends(get_db)) -> QueryResponse:
    """Get the full details of a completed query."""
    stmt = select(QueryRecord).where(QueryRecord.id == _parse_query_id(query_id))
    result = await db.execute(stmt)
    record = result.scalar_one_or_none()
    if not record:
        raise HTTPException(status_code=404, detail={"error": {"code": "QUERY_NOT_FOUND", "message": f"Query {query_id} not found", "query_id": query_id}})
    if record.status not in ("complete",):
        raise HTTPException(status_code=400, detail={"error": {"code": "QUERY_NOT_COMPLETE", "message": f"Query {query_id} is not complete (status: {record.status})", "query_id": query_id}})
        
    results_data = json.loads(record.result) if record.result else []
    trace_data = json.loads(record.agent_trace) if record.agent_trace else {}
    
    return QueryResponse(
        query_id=query_id,
        status=record.status,
        processing_time_ms=record.processing_time_ms or 0,
        results=results_data,
        agent_trace=trace_data,
        confidence=confidence_from_trace(trace_data),
        filters=filters_from_record(record.filters),
    )


def filters_from_record(raw: str | None) -> QueryFilters | None:
    """The stored request filters; None for old records or unreadable JSON."""
    data = _loads(raw)
    if not isinstance(data, dict):
        return None
    try:
        return QueryFilters(**data)
    except (TypeError, ValueError):
        return None


def debate_live_from_trace(trace: dict[str, Any] | None) -> list[dict[str, Any]]:
    """Live debate items (contract C7); empty when the debate is disabled or not started."""
    live = (((trace or {}).get("debate") or {}).get("details") or {}).get("live")
    return list(live) if isinstance(live, list) else []


def stage_detail_from_trace(trace: dict[str, Any] | None) -> dict[str, Any] | None:
    """Progress inside the debate or controller stage while it runs; None otherwise."""
    ctrl = (trace or {}).get("controller") or {}
    if ctrl.get("status") == "in_progress":
        details = ctrl.get("details") or {}
        return {"stage": "controller", "iteration": details.get("iteration"),
                "options": details.get("options") or []}
    debate = (trace or {}).get("debate") or {}
    if debate.get("status") != "in_progress":
        return None
    details = debate.get("details") or {}
    return {
        "stage": "debate",
        "calls_done": len(debate_live_from_trace(trace)),
        "calls_total": details.get("calls_total"),
    }


def _loads(raw: str | None) -> Any:
    try:
        return json.loads(raw) if raw else None
    except (TypeError, ValueError):
        return None


def _list_item(r: QueryRecord) -> QueryListItem:
    """History row, with summary fields derived from the stored result and trace.

    Older runs lack some trace fields; whatever cannot be derived is returned as None
    rather than guessed.
    """
    results = _loads(r.result) if r.status == "complete" else None
    trace = _loads(r.agent_trace) or {}
    confidence = confidence_from_trace(trace) if r.status == "complete" else None

    debate_enabled = ((trace.get("scheduler") or {}).get("details") or {}).get("debate_enabled")
    if debate_enabled is None:
        debate_enabled = (_loads(r.options) or {}).get("enable_debate")

    top_title = None
    if isinstance(results, list) and results and isinstance(results[0], dict):
        top_title = results[0].get("title")
    return QueryListItem(
        query_id=str(r.id),
        query_text=r.query_text[:200],  # Truncate for list view
        status=r.status,
        processing_time_ms=r.processing_time_ms,
        created_at=r.created_at.isoformat(),
        completed_at=r.completed_at.isoformat() if r.completed_at else None,
        top_result_title=top_title,
        confidence=confidence["value"] if confidence else None,
        debate_enabled=debate_enabled if isinstance(debate_enabled, bool) else None,
        result_count=len(results) if isinstance(results, list) else None,
    )


@router.get("/queries", response_model=QueryListResponse)
async def list_queries(limit: int = 50, offset: int = 0, db: AsyncSession = Depends(get_db)) -> QueryListResponse:
    """List past query records, ordered by most recent first."""
    from sqlalchemy import func as sqlfunc
    total_stmt = select(sqlfunc.count()).select_from(QueryRecord)
    total = (await db.execute(total_stmt)).scalar() or 0

    stmt = select(QueryRecord).order_by(QueryRecord.created_at.desc()).offset(offset).limit(limit)
    result = await db.execute(stmt)
    records = result.scalars().all()

    items = [_list_item(r) for r in records]
    return QueryListResponse(queries=items, total=total)
