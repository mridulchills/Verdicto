"""
GET /api/v1/cases/{case_id} — Full case details.
GET /api/v1/cases/{case_id}/similar — Similar cases.
"""
from __future__ import annotations
from typing import Any
import structlog
import io
import pypdf
from fastapi import APIRouter, Depends, HTTPException, File, UploadFile
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession
from app.core.database import get_db
from app.core.faiss_index import get_faiss_index
from app.core.text_clean import clean_segment
from app.core.gemini_client import get_gemini_client
from app.models.case import Case, Citation
from pydantic import BaseModel, Field
from app.models.query import CaseDetailResponse, SimilarCaseResponse

logger = structlog.get_logger()
router = APIRouter()


class CaseDetailFull(CaseDetailResponse):
    """CaseDetailResponse plus the segments grouped and the outgoing-citation count."""

    cites_count: int = 0
    segments: dict[str, str | None] = Field(default_factory=dict)


class CitedCase(BaseModel):
    case_id: str
    title: str
    year: int


class CaseCitationsResponse(BaseModel):
    case_id: str
    cites: list[CitedCase] = Field(default_factory=list)
    cited_by: list[CitedCase] = Field(default_factory=list)


@router.get("/cases/{case_id}", response_model=CaseDetailFull)
async def get_case_detail(case_id: str, db: AsyncSession = Depends(get_db)) -> CaseDetailFull:
    """Retrieve full details of a single case."""
    stmt = select(Case).where(Case.case_id == case_id)
    result = await db.execute(stmt)
    case = result.scalar_one_or_none()
    if not case:
        raise HTTPException(status_code=404, detail={"error": {"code": "CASE_NOT_FOUND", "message": f"Case {case_id} not found"}})

    cite_stmt = select(func.count()).where(Citation.cited_case_id == case_id)
    cite_result = await db.execute(cite_stmt)
    cite_count = cite_result.scalar() or 0
    cites_count = (await db.execute(
        select(func.count()).where(Citation.citing_case_id == case_id))).scalar() or 0

    # Display-time cleaning only; the stored corpus is never rewritten.
    facts, issues = clean_segment(case.facts_text), clean_segment(case.issues_text)
    reasoning, outcome = clean_segment(case.reasoning_text), clean_segment(case.outcome_text)
    return CaseDetailFull(
        cites_count=cites_count,
        segments={"facts": facts, "issues": issues, "reasoning": reasoning, "outcome": outcome},
        case_id=case.case_id, title=case.title, year=case.year, bench=case.bench,
        petitioner=case.petitioner, respondent=case.respondent,
        decision_date=str(case.decision_date) if case.decision_date else None,
        disposal_nature=case.disposal_nature, acts_sections=case.acts_sections or [],
        citation=case.citation, facts_text=facts, issues_text=issues,
        reasoning_text=reasoning, outcome_text=outcome, citation_count=cite_count)


@router.get("/cases/{case_id}/citations", response_model=CaseCitationsResponse)
async def get_case_citations(case_id: str, db: AsyncSession = Depends(get_db)) -> CaseCitationsResponse:
    """In-corpus citation edges in both directions, with titles and years."""
    exists = (await db.execute(select(Case.case_id).where(Case.case_id == case_id))).scalar_one_or_none()
    if exists is None:
        raise HTTPException(status_code=404, detail={"error": {"code": "CASE_NOT_FOUND", "message": f"Case {case_id} not found"}})

    cites = (await db.execute(
        select(Case.case_id, Case.title, Case.year)
        .join(Citation, Citation.cited_case_id == Case.case_id)
        .where(Citation.citing_case_id == case_id, Case.case_id != case_id)
        .order_by(Case.year.desc(), Case.case_id))).fetchall()
    cited_by = (await db.execute(
        select(Case.case_id, Case.title, Case.year)
        .join(Citation, Citation.citing_case_id == Case.case_id)
        .where(Citation.cited_case_id == case_id, Case.case_id != case_id)
        .order_by(Case.year.desc(), Case.case_id))).fetchall()
    return CaseCitationsResponse(
        case_id=case_id,
        cites=[CitedCase(case_id=r[0], title=r[1], year=r[2]) for r in cites],
        cited_by=[CitedCase(case_id=r[0], title=r[1], year=r[2]) for r in cited_by])


@router.get("/cases/{case_id}/similar", response_model=list[SimilarCaseResponse])
async def get_similar_cases(case_id: str, top_k: int = 10, db: AsyncSession = Depends(get_db)) -> list[SimilarCaseResponse]:
    """Get cases similar to a given case via FAISS."""
    faiss_idx = get_faiss_index()
    if not faiss_idx.is_loaded:
        raise HTTPException(status_code=503, detail={"error": {"code": "INDEX_NOT_LOADED", "message": "FAISS index not available"}})

    embedding = faiss_idx.get_case_embedding(case_id)
    if embedding is None:
        raise HTTPException(status_code=404, detail={"error": {"code": "CASE_NOT_FOUND", "message": f"No embedding for case {case_id}"}})

    results = faiss_idx.search(embedding, top_k=top_k + 1)
    # Exclude the case itself
    results = [r for r in results if r["case_id"] != case_id][:top_k]

    if not results:
        return []

    case_ids = [r["case_id"] for r in results]
    stmt = select(Case).where(Case.case_id.in_(case_ids))
    db_result = await db.execute(stmt)
    cases = {c.case_id: c for c in db_result.scalars().all()}

    return [
        SimilarCaseResponse(case_id=r["case_id"], title=cases[r["case_id"]].title if r["case_id"] in cases else "Unknown",
            year=cases[r["case_id"]].year if r["case_id"] in cases else 0,
            similarity_score=round(r["faiss_score"], 4), bench=cases.get(r["case_id"], Case).bench if r["case_id"] in cases else None)
        for r in results
    ]

@router.post("/cases/extract")
async def extract_text_from_file(file: UploadFile = File(...)):
    """Extract text from an uploaded document (PDF or TXT)."""
    try:
        content = await file.read()
        extracted_text = ""
        
        if file.filename.lower().endswith(".pdf"):
            reader = pypdf.PdfReader(io.BytesIO(content))
            for page in reader.pages:
                extracted_text += page.extract_text() + "\n"
        else:
            extracted_text = content.decode("utf-8")
            
        if not extracted_text.strip():
            raise HTTPException(status_code=400, detail="Could not extract text from the file. File may be empty or an image-based PDF.")
            
        return {"filename": file.filename, "text": extracted_text.strip()}
    except Exception as e:
        logger.error("file_extraction_failed", error=str(e), filename=file.filename)
        raise HTTPException(status_code=500, detail=f"Failed to process file: {str(e)}")
