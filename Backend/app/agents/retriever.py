"""
Retriever Agent — Performs hybrid semantic (FAISS) + keyword (BM25/tsvector) retrieval.
Merges results using Reciprocal Rank Fusion (RRF).
"""

from __future__ import annotations

import asyncio
import re
from typing import Any

import structlog
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.agents.base_agent import BaseAgent
from app.core.config import get_settings
from app.core.exceptions import AgentError
from app.core.faiss_index import get_faiss_index
from app.services.embedding_service import get_embedding

logger = structlog.get_logger()
settings = get_settings()


def rrf_score(rank: int, k: int = 60) -> float:
    """Reciprocal Rank Fusion score for a given rank."""
    return 1.0 / (k + rank)


def fuse_rankings(
    channels: list[tuple[list[dict[str, Any]], str, float]],
) -> list[dict[str, Any]]:
    """
    Fuse any number of ranked channels with weighted RRF.

    Each channel is ``(results, kind, weight)``: ``results`` is best-first, ``kind``
    is "faiss" or "bm25" (which score field the channel carries) and ``weight``
    scales the channel's RRF contribution. A case's ``faiss_score`` / ``bm25_score``
    is the best score it got in any channel of that kind; ``channels_hit`` counts the
    channels that returned it (how many issues/phrasings agree on it).
    Returns best-first ``{case_id, rrf_score, faiss_score, bm25_score, channels_hit}``.
    """
    scores: dict[str, dict[str, float]] = {}
    for results, kind, weight in channels:
        score_key = "faiss_score" if kind == "faiss" else "bm25_score"
        for rank, result in enumerate(results, start=1):
            cid = result["case_id"]
            entry = scores.setdefault(
                cid,
                {"rrf_score": 0.0, "faiss_score": 0.0, "bm25_score": 0.0, "channels_hit": 0},
            )
            entry["rrf_score"] += weight * rrf_score(rank)
            entry["channels_hit"] += 1
            entry[score_key] = max(entry[score_key], result.get(score_key, 0.0))

    merged = [{"case_id": cid, **data} for cid, data in scores.items()]
    merged.sort(key=lambda x: x["rrf_score"], reverse=True)
    return merged


def merge_rankings(
    faiss_results: list[dict[str, Any]],
    bm25_results: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    """
    Merge one FAISS list and one BM25 list using RRF (the two-channel case of
    ``fuse_rankings``; the evaluation harness imports this).
    Returns sorted list of {case_id, rrf_score, faiss_score, bm25_score}.
    """
    merged = fuse_rankings([(faiss_results, "faiss", 1.0), (bm25_results, "bm25", 1.0)])
    for row in merged:
        row.pop("channels_hit", None)
    return merged


# A query longer than this is a pasted/uploaded document, not a question. MiniLM reads
# ~256 word pieces (the embedding service cuts at 1000 characters) and the OR-tsquery
# keeps only the first 8 distinct words, so on a long text both channels would see just
# its letterhead ("client case note confidential matter ...").
LONG_QUERY_CHARS = 400
# Sub-queries (issues + reformulations) searched in addition to the whole query.
MAX_SUBQUERIES = 5
# Depth of each sub-query list. The fused pool is cut to ``final_candidates`` anyway.
SUBQUERY_DEPTH = 30
# Cases each sub-query is guaranteed in the final pool (see balance_pool).
RESERVE_PER_SUBQUERY = 3
# RRF weight of one sub-query channel relative to a whole-query channel (1.0).
# Short question: the whole query is a full statement of the problem and the planner's
# fragments ("Same corporate group implication?") are terse, so they only add recall.
# Long document: the whole-query channels search a digest of those same fragments, so
# the fragments are first-class.
SUBQUERY_WEIGHT_QUESTION = 0.5
SUBQUERY_WEIGHT_DOCUMENT = 1.0

_YEAR_PREFIX = re.compile(r"^(\d{4})_")
# "Section 43D(5)", "ss. 118 and 139", "Article 21": the number is the most selective
# term of a legal query, and the plain-word extraction below throws it away.
_PROVISION = re.compile(
    r"\b(?:sections?|secs?\.?|ss?\.|articles?|arts?\.|rule|order)\s*(\d{1,3}[a-z]?)\b", re.I
)
_PROVISION_LIST = re.compile(r"\b(?:sections?|ss\.?)\s*((?:\d{1,3}[a-z]?(?:\s*(?:,|and|&|/)\s*)?)+)", re.I)
MAX_PROVISIONS = 3


def year_of_case(case_id: str) -> int | None:
    """Year encoded in a case id ("2021_1_443_452_EN" -> 2021); None if absent."""
    m = _YEAR_PREFIX.match(case_id)
    return int(m.group(1)) if m else None


def year_in_range(case_id: str, year_from: int | None, year_to: int | None) -> bool:
    """True if the case's year lies in [year_from, year_to] (open ends allowed).

    Cases whose year cannot be read are kept only when no bound is set: dropping
    them silently under a filter would hide valid precedents, but keeping them
    would break the user's range.
    """
    if not year_from and not year_to:
        return True
    year = year_of_case(case_id)
    if year is None:
        return False
    if year_from and year < year_from:
        return False
    if year_to and year > year_to:
        return False
    return True


def balance_pool(
    merged: list[dict[str, Any]],
    reserved_ids: list[list[str]],
    limit: int,
    per_query: int = RESERVE_PER_SUBQUERY,
) -> list[dict[str, Any]]:
    """
    Cut ``merged`` (best-first) to ``limit`` while guaranteeing every sub-query a seat.

    Plain RRF lets the whole-query lists crowd out a case that only one issue found:
    a rank-1 hit in a single weighted list scores below the whole query's rank-40
    cases. ``reserved_ids[i]`` is sub-query i's own best-first ranking; its first
    ``per_query`` cases are kept even if the plain cut would drop them, displacing the
    lowest-ranked unreserved cases. The result keeps the fused (RRF) order.
    """
    if limit <= 0 or len(merged) <= limit:
        return merged[:limit] if limit > 0 else []
    by_id = {m["case_id"]: m for m in merged}
    reserved: list[str] = []
    for ids in reserved_ids:
        taken = 0
        for cid in ids:
            if cid not in by_id:
                continue
            if cid not in reserved:
                reserved.append(cid)
            taken += 1
            if taken >= per_query:
                break
    reserved = reserved[:limit]
    keep = set(reserved)
    for m in merged:
        if len(keep) >= limit:
            break
        keep.add(m["case_id"])
    return [m for m in merged if m["case_id"] in keep]


def _clean(text: str) -> str:
    return " ".join(str(text).split())


def build_subqueries(plan: dict[str, Any], lead: str | None = None) -> list[str]:
    """
    The planner's issues and alternative phrasings, deduplicated, as separate queries.

    Each one is searched on its own (dense + full-text) so that every issue of a
    multi-issue question puts candidates in the pool, instead of the pool being filled
    by whichever issue dominates the whole-query embedding. ``lead`` (the reformulation
    the scheduler asked to lead with on a re-retrieval) goes first.
    """
    candidates: list[str] = []
    if lead:
        candidates.append(lead)
    candidates += [str(i) for i in plan.get("extracted_issues") or []]
    candidates += [str(q) for q in plan.get("reformulated_queries") or []]
    seen: set[str] = set()
    out: list[str] = []
    for c in candidates:
        c = _clean(c)
        # Too short to mean anything; the whole-query channels still cover it.
        if len(c) < 8:
            continue
        key = c.lower()
        if key in seen:
            continue
        seen.add(key)
        out.append(c)
    return out[:MAX_SUBQUERIES]


class RetrieverAgent(BaseAgent):
    """
    Hybrid retrieval: FAISS vector search + PostgreSQL BM25 tsvector search.

    Issue-balanced: besides the whole-query pair of channels it searches every issue and
    alternative phrasing from the planner separately, and fuses all lists with RRF.
    Stateless.
    """

    name: str = "retriever"

    def __init__(self, db_session: AsyncSession | None = None) -> None:
        self._db_session = db_session

    async def _faiss_search(
        self,
        query_text: str,
        top_k: int,
        filters: dict[str, Any] | None = None,
    ) -> list[dict[str, Any]]:
        """FAISS semantic search; honours the year range of ``filters``."""
        faiss_idx = get_faiss_index()

        if not faiss_idx.is_loaded:
            logger.warning("retriever.faiss_not_loaded")
            return []

        query_embedding = await get_embedding(query_text)
        return self._search_embedding(faiss_idx, query_embedding, top_k, filters)

    @staticmethod
    def _search_embedding(
        faiss_idx: Any,
        query_embedding: list[float],
        top_k: int,
        filters: dict[str, Any] | None,
    ) -> list[dict[str, Any]]:
        year_from = (filters or {}).get("year_from")
        year_to = (filters or {}).get("year_to")
        if not year_from and not year_to:
            return faiss_idx.search(query_embedding, top_k=top_k)

        # FAISS cannot filter, so fetch deeper and filter afterwards, doubling the
        # depth until k cases survive or the whole index has been read.
        total = int(getattr(faiss_idx, "total_vectors", 0) or 0) or top_k
        fetch = min(max(top_k * 4, 200), total)
        while True:
            raw = faiss_idx.search(query_embedding, top_k=fetch)
            kept = [r for r in raw if year_in_range(r["case_id"], year_from, year_to)]
            if len(kept) >= top_k or fetch >= total or len(raw) < fetch:
                break
            fetch = min(fetch * 2, total)
        kept = kept[:top_k]
        # Ranks are consumed by RRF: renumber after filtering.
        return [{**r, "faiss_rank": i} for i, r in enumerate(kept, start=1)]

    @staticmethod
    def _build_or_tsquery(query_text: str) -> str:
        """
        Convert a natural language query into a PostgreSQL OR-based tsquery.
        Extracts meaningful words (length >= 4) and joins with | (OR).
        This gives much better recall than plainto_tsquery (AND logic).
        """
        # Remove common stop words and short words
        stop_words = {
            "the", "and", "for", "that", "this", "with", "from", "have",
            "been", "were", "they", "their", "what", "when", "where", "which",
            "under", "into", "upon", "also", "such", "case", "court", "high",
            "supreme", "india", "indian",
            # Present in nearly every judgment; the provision NUMBER is kept separately.
            "section", "sections", "article", "articles",
        }
        # Extract words, filter stop words and short words
        words = re.findall(r'\b[a-zA-Z]{4,}\b', query_text.lower())
        keywords = [w for w in words if w not in stop_words]
        provisions = RetrieverAgent._provision_tokens(query_text)
        # Deduplicate while preserving order
        seen: set[str] = set()
        unique = []
        for w in keywords:
            if w not in seen:
                seen.add(w)
                unique.append(w)
        # Provision numbers first (they are the rarest terms), then words, 8 terms max
        # to avoid overly complex queries.
        terms = provisions + [w for w in unique if w not in provisions]
        return " | ".join(terms[:8]) if terms else query_text

    @staticmethod
    def _provision_tokens(query_text: str) -> list[str]:
        """Provision numbers cited in the text ("Section 43D(5)" -> "43d"), lower-case."""
        found: list[str] = []
        spans = [m.group(1) for m in _PROVISION_LIST.finditer(query_text)]
        spans += [m.group(1) for m in _PROVISION.finditer(query_text)]
        for span in spans:
            for tok in re.findall(r"\d{1,3}[a-zA-Z]?", span):
                tok = tok.lower()
                if tok not in found:
                    found.append(tok)
        return found[:MAX_PROVISIONS]

    async def _bm25_search(
        self,
        query_text: str,
        top_k: int,
        filters: dict[str, Any] | None = None,
    ) -> list[dict[str, Any]]:
        """
        Perform BM25 search via PostgreSQL tsvector.
        Uses OR-based tsquery for better recall than plainto_tsquery (AND logic).
        """
        if self._db_session is None:
            logger.warning("retriever.no_db_session_for_bm25")
            return []

        # Build OR-based tsquery for better recall
        or_query = self._build_or_tsquery(query_text)
        if not or_query:
            return []

        # Build the SQL query with optional year filters
        sql = text("""
            SELECT case_id,
                   ts_rank(text_search_vector, to_tsquery('english', :tsquery)) AS bm25_score
            FROM cases
            WHERE text_search_vector @@ to_tsquery('english', :tsquery)
            {year_filter}
            ORDER BY bm25_score DESC
            LIMIT :top_k
        """.format(
            year_filter=self._build_year_filter(filters)
        ))

        params: dict[str, Any] = {"tsquery": or_query, "top_k": top_k}
        if filters:
            if filters.get("year_from"):
                params["year_from"] = filters["year_from"]
            if filters.get("year_to"):
                params["year_to"] = filters["year_to"]

        try:
            result = await self._db_session.execute(sql, params)
            rows = result.fetchall()
            logger.info(
                "retriever.bm25_complete",
                tsquery=or_query,
                hits=len(rows),
            )
            return [
                {"case_id": row[0], "bm25_score": float(row[1])}
                for row in rows
            ]
        except Exception as e:
            logger.error("retriever.bm25_failed", error=str(e), tsquery=or_query)
            return []

    @staticmethod
    def _build_year_filter(filters: dict[str, Any] | None) -> str:
        """Build year filter clause. Uses parameter placeholders, not f-strings."""
        if not filters:
            return ""
        parts: list[str] = []
        if filters.get("year_from"):
            parts.append("AND year >= :year_from")
        if filters.get("year_to"):
            parts.append("AND year <= :year_to")
        return " ".join(parts)

    @staticmethod
    def is_document(plan: dict[str, Any], subqueries: list[str] | None = None) -> bool:
        """A long pasted/uploaded text whose planner digest should replace it."""
        if subqueries is None:
            subqueries = build_subqueries(plan)
        return len(str(plan.get("original_query", ""))) > LONG_QUERY_CHARS and bool(subqueries)

    @staticmethod
    def plan_queries(
        plan: dict[str, Any], lead: str | None = None
    ) -> tuple[str, str, list[str]]:
        """
        Decide what each whole-query channel searches and which sub-queries fan out.

        Returns ``(dense_text, lexical_text, subqueries)``; ``is_document`` below tells
        which regime applied.
        Short question: unchanged from before (dense: original + first alternative,
        lexical: original, or the lead phrasing on a re-retrieval).
        Long document: a compact digest of the planner's issues and phrasings, because
        the raw text defeats both channels (see LONG_QUERY_CHARS).
        """
        original = str(plan.get("original_query", ""))
        reformulated = [str(q) for q in plan.get("reformulated_queries") or []]
        subqueries = build_subqueries(plan, lead)

        if RetrieverAgent.is_document(plan, subqueries):
            digest = "; ".join(subqueries)
            return digest, digest, subqueries

        if lead:
            return f"{lead} {original}", lead, subqueries
        return " ".join([original] + reformulated[:1]), original, subqueries

    async def run(self, input_data: dict[str, Any]) -> dict[str, Any]:
        """
        Execute hybrid retrieval.

        Input: {
            "query_id": str,
            "original_query": str,
            "reformulated_queries": list[str],
            "extracted_issues": list[str],
            "filters": {year_from, year_to, domain},
            ...
        }
        Output: RetrieverOutput-compatible dict
        """
        query_id = input_data.get("query_id", "")
        reformulated = input_data.get("reformulated_queries", [])
        filters = input_data.get("filters", {})

        # The scheduler re-runs this agent with a different reformulation when the
        # evaluator reports a weak candidate pool. variant_index selects which of the
        # planner's alternatives to lead with; without it we would re-issue the same
        # search and get a bit-identical result (the fixed point this loop used to hit).
        variant_index = int(input_data.get("variant_index", 0) or 0)
        lead = None
        if reformulated and variant_index > 0:
            lead = reformulated[(variant_index - 1) % len(reformulated)]
        dense_text, lexical_text, subqueries = self.plan_queries(input_data, lead)
        sub_weight = (SUBQUERY_WEIGHT_DOCUMENT if self.is_document(input_data, subqueries)
                      else SUBQUERY_WEIGHT_QUESTION)

        top_k = int(input_data.get("top_k_override") or settings.max_query_k)
        sub_k = min(top_k, SUBQUERY_DEPTH)

        try:
            # FAISS (async: embedding runs in a thread) and the SQL searches are
            # independent, but one AsyncSession runs one statement at a time, so the
            # SQL ones are chained while the dense ones run alongside.
            async def dense_all() -> list[list[dict[str, Any]]]:
                # One after another: concurrent encode() calls on the shared
                # SentenceTransformer crash the process (native torch code).
                out = [await self._faiss_search(dense_text, top_k, filters)]
                for q in subqueries:
                    out.append(await self._faiss_search(q, sub_k, filters))
                return out

            async def lexical_all() -> list[list[dict[str, Any]]]:
                out = [await self._bm25_search(lexical_text, top_k, filters)]
                for q in subqueries:
                    out.append(await self._bm25_search(q, sub_k, filters))
                return out

            dense_lists, lexical_lists = await asyncio.gather(dense_all(), lexical_all())

            channels: list[tuple[list[dict[str, Any]], str, float]] = []
            for lists, kind in ((dense_lists, "faiss"), (lexical_lists, "bm25")):
                channels.append((lists[0], kind, 1.0))
                channels += [(r, kind, sub_weight) for r in lists[1:]]

            merged = fuse_rankings(channels)
            # Each sub-query's own fused ranking, to reserve it a few seats.
            own = [
                [r["case_id"] for r in fuse_rankings(
                    [(dense_lists[i], "faiss", 1.0), (lexical_lists[i], "bm25", 1.0)])]
                for i in range(1, len(dense_lists))
            ]
            final = balance_pool(merged, own, settings.final_candidates)

            return {
                "query_id": query_id,
                "candidates": final,
                "faiss_hits": len(dense_lists[0]),
                "bm25_hits": len(lexical_lists[0]),
                "after_rrf": len(final),
                "variant_index": variant_index,
                "top_k_used": top_k,
                "subqueries": subqueries,
                "channels": len(channels),
            }

        except Exception as e:
            raise AgentError(
                f"Retriever failed: {e}", query_id=query_id
            ) from e
