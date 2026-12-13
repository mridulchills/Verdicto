"""
Debate Agent — Three-call adversarial deliberation per the PRD spec.

Call 1 — Advocate:   strongest relevance argument for each top case
Call 2 — Opposing:   counterarguments and weaknesses
Call 3 — Synthesis:  Chief Justice consensus ranking

Generation time is proportional to output length, so every call asks for ONE
short sentence and carries a hard token cap. The three advocate calls run
concurrently, then the three opposing calls (they need the advocate text).
Top 3 cases x 2 calls + 1 synthesis = 7 LLM calls total.

A per-call timeout is applied so the pipeline never hangs.
"""
from __future__ import annotations

import asyncio
import json
import re
import time
from typing import Any, Awaitable, Callable

import structlog

from app.agents.base_agent import BaseAgent
from app.core.config import get_settings
from app.core.exceptions import AgentError
from app.core.gemini_client import get_gemini_client
from app.core.text_clean import clean_segment

logger = structlog.get_logger()
settings = get_settings()

# Optional per-call progress hook: awaited once right after each advocate, opposing
# and synthesis LLM call returns (success or failure). Receives one live item:
# {case_id, title, role, text, points, confidence, latency_ms}. Never raises into the debate.
ProgressCallback = Callable[[dict], Awaitable[None]]


async def _emit(on_progress: ProgressCallback | None, item: dict) -> None:
    if on_progress is None:
        return
    try:
        await on_progress(item)
    except Exception as e:  # progress reporting must never break the debate
        logger.warning("debate.progress_callback_failed", error=str(e))


def _points(value: Any) -> list[str]:
    if not isinstance(value, list):
        return []
    return [str(v) for v in value if str(v).strip()]


def _opt_confidence(value: Any) -> float | None:
    try:
        return float(value)
    except (TypeError, ValueError):
        return None

# ── Prompt templates (from PRD) ──────────────────────────────────────────────

ADVOCATE_PROMPT = """You are a Senior Advocate in the Supreme Court of India.
Given the legal query and the following case, make the strongest possible argument
for why this case is highly relevant as a precedent.
Be specific about which legal principles from the case apply.
Write relevance_argument as ONE sentence of 25 to 40 words that names the specific
legal principle; key_principles at most 2 items of under 8 words each.

Query: {query}

Case:
  case_id: {case_id}
  Title: {title}
  Year: {year}
  Facts: {facts}
  Issues: {issues}
  Reasoning: {reasoning}
  Outcome: {outcome}

Respond with ONLY valid JSON (no markdown, no explanation).
Choose your own confidence between 0.5 and 0.95 for how relevant this case is:
{{"relevance_argument": "...", "key_principles": ["...", "..."], "confidence": 0.0}}"""

OPPOSING_PROMPT = """You are a Senior Advocate in the Supreme Court of India tasked with
challenging precedent selection. Identify weaknesses in the relevance argument below.
Was this case overruled? Is the factual matrix different? Are there stronger precedents?
Write counterargument as ONE sentence of 20 to 35 words naming the concrete difference
or weakness; weaknesses at most 2 items of under 8 words each.

Query: {query}

Case:
  case_id: {case_id}
  Title: {title}
  Year: {year}
  Facts: {facts}
  Issues: {issues}

Advocate's Argument: {relevance_argument}

Respond with ONLY valid JSON (no markdown, no explanation).
Choose your own confidence between 0.5 and 0.9 for how strong the counterargument is:
{{"counterargument": "...", "weaknesses": ["...", "..."], "overruled_by": null, "confidence": 0.0}}"""

SYNTHESIS_PROMPT = """You are a Chief Justice reviewing arguments from both sides.
Produce a final consensus ranking with brief justification
(rationale: one sentence of 25 to 40 words). In the rationale, refer to cases by their
short title (as given after "title="), never by year or case_id.

Query: {query}

Cases with arguments:
{debate_transcript}

Respond with ONLY valid JSON (no markdown, no explanation):
{{"final_ranking": ["case_id_1", "case_id_2", "case_id_3"], "rationale": "one sentence", "disputes": []}}"""


# Output token caps (Ollama num_predict). Generation time scales with these.
ADVOCATE_MAX_TOKENS = 170
OPPOSING_MAX_TOKENS = 150
# Synthesis: three case ids (~12 tokens each) plus a 25-40 word rationale that names cases by
# title measured 135 tokens on long-titled cases, so 120 cut the JSON off mid-rationale.
# Generation stops at the closing brace; the cap only matters for runaway output.
SYNTHESIS_MAX_TOKENS = 220


# ── JSON parser ───────────────────────────────────────────────────────────────

def _parse_json(text: str) -> dict:
    """Robustly extract a JSON object from LLM output."""
    # Strip deepseek-r1 thinking blocks
    cleaned = re.sub(r"<think>.*?</think>", "", text, flags=re.DOTALL).strip()
    # Strip markdown code fences
    if cleaned.startswith("```"):
        m = re.search(r"```(?:json)?\s*\n?(.*?)\n?\s*```", cleaned, re.DOTALL)
        if m:
            cleaned = m.group(1).strip()
    # Direct parse
    try:
        return json.loads(cleaned)
    except json.JSONDecodeError:
        pass
    # Find first {...} block
    m = re.search(r"\{.*\}", cleaned, re.DOTALL)
    if m:
        try:
            return json.loads(m.group(0))
        except json.JSONDecodeError:
            pass
    raise ValueError(f"No valid JSON in response (first 200 chars): {cleaned[:200]}")


def _salvage_synthesis(text: str, debated_ids: list[str]) -> dict | None:
    """
    Recover the judge's verdict from a reply cut off by the token cap.

    Keeps `final_ranking` only when its list is closed and names every debated case exactly
    once (never invents or completes a ranking). Keeps the rationale only up to its last
    complete sentence, or empty when none is complete. Returns None when no usable ranking.
    """
    m = re.search(r'"final_ranking"\s*:\s*(\[[^\]]*\])', text)
    if not m:
        return None
    try:
        ranking = [_clean_case_id(c) for c in json.loads(m.group(1))]
    except (json.JSONDecodeError, TypeError):
        return None
    if len(ranking) != len(debated_ids) or set(ranking) != set(debated_ids):
        return None
    rationale = ""
    r = re.search(r'"rationale"\s*:\s*"((?:[^"\\]|\\.)*)("?)', text)
    if r:
        try:
            raw = json.loads(f'"{r.group(1)}"')
        except json.JSONDecodeError:
            raw = ""
        if r.group(2):  # closing quote present: rationale is complete
            rationale = raw.strip()
        else:
            # A sentence end is two lowercase letters/digits then . ? ! — so "K. A. NAJEEB" is not one.
            ends = [m.end() for m in re.finditer(r"[a-z0-9)]{2}[.?!](?=\s|$)", raw)]
            rationale = raw[:ends[-1]].strip() if ends else ""
    return {"final_ranking": ranking, "rationale": rationale, "disputes": []}


def _clean_case_id(value: Any) -> str:
    """
    Normalise a case id returned by the model.

    The prompts present each case as `case_id: <id>`, and the model frequently echoes
    that shape back inside final_ranking — "case_id=2023_15_1081_1212_EN" or
    "case_id: 2023_15_1081_1212_EN" instead of the bare id. An unnormalised value
    matches nothing in the scheduler's case_map, so the whole reordering is silently
    dropped (scheduler.py) while the trace still records a reordering that never
    happened. Strip the echoed key, surrounding quotes and whitespace.
    """
    s = str(value).strip().strip("\"'").strip()
    m = re.match(r"^case[_ ]?id[\s:=_]+(.+)$", s, re.IGNORECASE)
    if m:
        s = m.group(1)
    return s.strip().strip("\"'").strip()


# ── Per-case calls ────────────────────────────────────────────────────────────

def _case_fields(case: dict) -> dict:
    return {
        "case_id":   case.get("case_id", "?"),
        "title":     str(case.get("title", ""))[:100],
        "year":      case.get("year", ""),
        "facts":     clean_segment(case.get("facts_text"), 500),
        "issues":    clean_segment(case.get("issues_text"), 350),
        "reasoning": clean_segment(case.get("reasoning_text"), 400),
        "outcome":   clean_segment(case.get("outcome_text"), 150),
    }


async def _advocate(client: Any, query: str, case: dict, per_call_timeout: float,
                    on_progress: ProgressCallback | None = None) -> dict:
    """Advocate call for one case. Failures return safe defaults (case never dropped)."""
    f = _case_fields(case)
    prompt = ADVOCATE_PROMPT.format(query=query[:500], **f)
    adv: dict = {"relevance_argument": "", "key_principles": [], "confidence": 0.5}
    t0 = time.monotonic()
    ok = False
    try:
        raw = await asyncio.wait_for(
            client.generate_text(
                prompt, model="flash", temperature=0.3,
                max_tokens=ADVOCATE_MAX_TOKENS, json_mode=True,
            ),
            timeout=per_call_timeout,
        )
        adv = _parse_json(raw)
        ok = True
        logger.info("debate.advocate_ok", case_id=f["case_id"])
    except Exception as e:
        logger.warning("debate.advocate_failed", case_id=f["case_id"], error=str(e))
    await _emit(on_progress, {
        "case_id": f["case_id"], "title": str(case.get("title", "")), "role": "advocate",
        "text": str(adv.get("relevance_argument", "")),
        "points": _points(adv.get("key_principles")),
        "confidence": _opt_confidence(adv.get("confidence")) if ok else None,
        "latency_ms": int((time.monotonic() - t0) * 1000),
    })
    return adv


async def _opposing(client: Any, query: str, case: dict, adv: dict, per_call_timeout: float,
                    on_progress: ProgressCallback | None = None) -> dict:
    """Opposing call for one case, given the advocate's argument."""
    f = _case_fields(case)
    prompt = OPPOSING_PROMPT.format(
        query=query[:500],
        case_id=f["case_id"], title=f["title"], year=f["year"],
        facts=f["facts"], issues=f["issues"],
        relevance_argument=str(adv.get("relevance_argument", ""))[:350],
    )
    opp: dict = {"counterargument": "", "weaknesses": [], "overruled_by": None, "confidence": 0.5}
    t0 = time.monotonic()
    ok = False
    try:
        raw = await asyncio.wait_for(
            client.generate_text(
                prompt, model="flash", temperature=0.3,
                max_tokens=OPPOSING_MAX_TOKENS, json_mode=True,
            ),
            timeout=per_call_timeout,
        )
        opp = _parse_json(raw)
        ok = True
        logger.info("debate.opposing_ok", case_id=f["case_id"])
    except Exception as e:
        logger.warning("debate.opposing_failed", case_id=f["case_id"], error=str(e))
    await _emit(on_progress, {
        "case_id": f["case_id"], "title": str(case.get("title", "")), "role": "opposing",
        "text": str(opp.get("counterargument", "")),
        "points": _points(opp.get("weaknesses")),
        "confidence": _opt_confidence(opp.get("confidence")) if ok else None,
        "latency_ms": int((time.monotonic() - t0) * 1000),
    })
    return opp


def _short_title(title: str) -> str:
    """Short case name for the synthesis prompt: whitespace collapsed, at most 60 chars."""
    t = re.sub(r"\s+", " ", str(title or "")).strip()
    t = re.sub(r"\s+versus\s*\.?$", "", t, flags=re.IGNORECASE)   # "X versus ." has no respondent
    if len(t) > 60:   # cut at a word, no ellipsis: the model copies what it sees
        t = t[:60].rsplit(" ", 1)[0].rstrip(" ,;:&-")
    return t or "untitled"


def _confidence(value: Any) -> float:
    try:
        return float(value)
    except (TypeError, ValueError):
        return 0.5


def _entry(case: dict, adv: dict, opp: dict) -> dict:
    return {
        "case_id": case.get("case_id", "?"),
        "title": str(case.get("title", "")),
        "advocate": {
            "relevance_argument": str(adv.get("relevance_argument", "")),
            "key_principles":     adv.get("key_principles", []),
            "confidence":         _confidence(adv.get("confidence", 0.5)),
        },
        "opposing": {
            "counterargument": str(opp.get("counterargument", "")),
            "weaknesses":      opp.get("weaknesses", []),
            "overruled_by":    opp.get("overruled_by"),
            "confidence":      _confidence(opp.get("confidence", 0.5)),
        },
    }


# ── Agent ─────────────────────────────────────────────────────────────────────

class DebateAgent(BaseAgent):
    name: str = "debate"

    async def run(self, input_data: dict[str, Any]) -> dict[str, Any]:
        qid          = input_data.get("query_id", "")
        query        = input_data.get("original_query", "")
        ranked_cases = input_data.get("ranked_cases", [])
        on_progress: ProgressCallback | None = input_data.get("on_progress")

        if not ranked_cases:
            return {
                "query_id": qid,
                "debate_rounds": [],
                "final_ranking": [],
                "consensus_rationale": "",
                "disagreement_flags": [],
            }

        # Top 3 cases — keeps total LLM calls to 7 (3×2 + 1 synthesis)
        top_cases = ranked_cases[:3]
        client = get_gemini_client()
        client.reset_circuit()

        # Per-call timeout: 120 s each (calls queue on the shared Ollama server).
        per_call_timeout = 120.0

        logger.info("debate.start", query_id=qid, cases=len(top_cases))

        try:
            # ── Rounds 1 & 2: all advocates concurrently, then all opposers ──
            advs = await asyncio.gather(
                *[_advocate(client, query, c, per_call_timeout, on_progress) for c in top_cases]
            )
            opps = await asyncio.gather(
                *[_opposing(client, query, c, a, per_call_timeout, on_progress)
                  for c, a in zip(top_cases, advs)]
            )
            entries: list[dict] = [
                _entry(c, a, o) for c, a, o in zip(top_cases, advs, opps)
            ]

            # ── Round 3: Synthesis ────────────────────────────────────────
            transcript_lines = []
            for e in entries:
                adv_arg = e["advocate"].get("relevance_argument", "")[:250]
                opp_arg = e["opposing"].get("counterargument", "")[:150]
                transcript_lines.append(
                    f"case_id={e['case_id']}\n"
                    f"  title={_short_title(e['title'])}\n"
                    f"  Advocate: {adv_arg}\n"
                    f"  Opposing: {opp_arg}"
                )

            synthesis_prompt = SYNTHESIS_PROMPT.format(
                query=query[:500],
                debate_transcript="\n\n".join(transcript_lines),
            )

            synthesis: dict = {}
            syn_t0 = time.monotonic()
            syn_ok = False
            try:
                syn_raw = await asyncio.wait_for(
                    client.generate_text(
                        synthesis_prompt, model="flash", temperature=0.1,
                        max_tokens=SYNTHESIS_MAX_TOKENS, json_mode=True,
                    ),
                    timeout=per_call_timeout,
                )
                debated = [e["case_id"] for e in entries]
                try:
                    synthesis = _parse_json(syn_raw)
                    logger.info("debate.synthesis_ok", query_id=qid)
                except ValueError:
                    salvaged = _salvage_synthesis(syn_raw, debated)
                    if salvaged is None:
                        raise
                    synthesis = salvaged
                    logger.warning("debate.synthesis_salvaged", query_id=qid,
                                   rationale_kept=bool(salvaged["rationale"]))
                syn_ok = True
            except Exception as e:
                logger.warning("debate.synthesis_failed", query_id=qid, error=str(e))
                synthesis = {
                    "final_ranking": [e["case_id"] for e in entries],
                    "rationale": "Synthesis unavailable — using advocate confidence ranking.",
                    "disputes": [],
                }
            await _emit(on_progress, {
                "case_id": "", "title": "Chief Justice synthesis", "role": "synthesis",
                "text": str(synthesis.get("rationale", "")) if syn_ok else "",
                "points": [_clean_case_id(c) for c in synthesis.get("final_ranking", [])]
                          if syn_ok and isinstance(synthesis.get("final_ranking"), list) else [],
                "confidence": None,
                "latency_ms": int((time.monotonic() - syn_t0) * 1000),
            })

            # ── Build final ranking — never drop cases ────────────────────
            # Only cases that were actually debated may appear: the model both echoes
            # the "case_id=" key (see _clean_case_id) and occasionally invents ids, and
            # either one silently voids the reordering downstream.
            debated_ids = [e["case_id"] for e in entries]
            final_ranking: list[str] = []
            dropped: list[str] = []
            for raw in synthesis.get("final_ranking", []):
                cid = _clean_case_id(raw)
                if cid in debated_ids and cid not in final_ranking:
                    final_ranking.append(cid)
                elif cid not in debated_ids:
                    dropped.append(str(raw))
            if dropped:
                logger.warning("debate.synthesis_unknown_case_ids",
                               query_id=qid, dropped=dropped)
            for cid in debated_ids:
                if cid not in final_ranking:
                    final_ranking.append(cid)

            debate_rounds = [
                {
                    "round_number": 1,
                    "type": "advocate_opposing",
                    "entries": entries,
                },
                {
                    "round_number": 2,
                    "type": "synthesis",
                    "result": {
                        "final_ranking": final_ranking,
                        "rationale":     synthesis.get("rationale", ""),
                        "disputes":      synthesis.get("disputes", []),
                    },
                },
            ]

            logger.info(
                "debate.complete",
                query_id=qid,
                cases_debated=len(entries),
                final_ranking=final_ranking,
            )

            return {
                "query_id":            qid,
                "debate_rounds":       debate_rounds,
                "final_ranking":       final_ranking,
                "consensus_rationale": synthesis.get("rationale", ""),
                "disagreement_flags":  synthesis.get("disputes", []),
            }

        except Exception as e:
            raise AgentError(f"Debate agent failed: {e}", query_id=qid) from e
