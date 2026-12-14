"""
Scheduler Agent — orchestrates the pipeline and decides what to re-run.

On a low-confidence pass it does NOT re-run everything. The evaluator's confidence is a
weighted sum of independent signals, each owned by exactly one agent; the scheduler
re-runs the owner of the signal with the largest headroom, plus everything downstream
of it. See _SIGNAL_OWNER below and app/agents/evaluator.py for the decomposition.

Up to min(settings.scheduler_max_iterations, 5) passes: the initial one plus at most
one attempt at each of the four remedies.
"""
from __future__ import annotations
import asyncio
import re
import time
from typing import Any, Mapping
import structlog
from sqlalchemy.ext.asyncio import AsyncSession
from app.agents.base_agent import BaseAgent
from app.agents.query_planner import QueryPlannerAgent
from app.agents.retriever import RetrieverAgent
from app.agents.precedent_weighter import PrecedentWeighterAgent
from app.agents import controller as controller_mod
from app.agents.debate import DebateAgent, _short_title
from app.core.text_clean import clean_segment
from app.agents.evaluator import SIGNAL_WEIGHTS, EvaluatorAgent, matched_issues_for_case
from app.core.config import get_settings
from app.core.exceptions import AgentError

logger = structlog.get_logger()
settings = get_settings()


def _ms(start: float) -> int:
    """Return elapsed milliseconds since start."""
    return int((time.monotonic() - start) * 1000)


# ── Adaptive re-scheduling ───────────────────────────────────────────────────
# Re-running everything on a low-confidence pass is both wasteful and a no-op: the
# pipeline is deterministic, so unchanged input re-derives identical output.
#
# Each confidence signal is owned by exactly one agent, so a deficient signal names the
# agent that can repair it. This mapping is the whole routing policy — it is not a
# heuristic bolted on top of the evaluator, it IS the evaluator's decomposition.
# Exactly one signal per remedy and one remedy per signal. An earlier version had
# reweight owning both score_dispersion and top_margin, which it moved in opposite
# directions — so the remedy fought itself and netted almost nothing.
_SIGNAL_OWNER = {
    "channel_agreement": "rewiden",       # channels disagree  -> the query is wrong for them
    "issue_coverage": "replan",           # issues ungrounded  -> the question is wrong
    "ranking_decisiveness": "reweight",   # ranking is flat    -> the weighting is wrong
    "debate_consensus": "redebate",       # advocates disagree -> re-argue it
}
# What each action re-runs, in pipeline order. The scheduler runs the named agent
# and then everything downstream of it — that is the "pass its work to the next
# agent" part; a re-ranked list still has to be re-evaluated to score the change.
_DOWNSTREAM = {
    "replan":   ("query_planner", "retriever", "precedent_weighting", "evaluator"),
    "rewiden":  ("retriever", "precedent_weighting", "evaluator"),
    "reweight": ("precedent_weighting", "evaluator"),
    "redebate": ("debate", "evaluator"),
}
# Ordering is wrong -> trust query-alignment over global fame. Renormalised to 1.0.
_REWEIGHT_OVERRIDES = {
    "factual_alignment": 0.40,
    "citation_count": 0.15,
    "bench_size": 0.15,
    "recency": 0.15,
    "domain_match": 0.15,
}


def _order_by_score(cases: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Order cases by the score that is displayed (authority_score), highest first.

    final_score is the weighter's own computed score, shown unmodified. Sorting by it
    makes rank and displayed score agree by construction; Python's sort is stable, so
    cases with genuinely equal scores keep the weighter's relative order and only those
    can tie. No score is averaged, floored or invented.
    """
    return sorted(cases, key=lambda c: -_clamp01(c.get("authority_score")))


def _clamp01(v: Any) -> float:
    return min(1.0, max(0.0, float(v or 0)))


def _debate_fields(case_id: str, final_ranking: list[str]) -> tuple[int | None, bool]:
    """(debate_rank, debate_pick) for a case: its 1-based place in the debate's verdict.

    None / False when the case was not debated. The debate's verdict is reported as
    separate fields instead of reordering the list, so it never contradicts the scores.
    """
    if case_id in final_ranking:
        rank = final_ranking.index(case_id) + 1
        return rank, rank == 1
    return None, False


def _debated_first(ranked_cases: list[dict[str, Any]],
                   final_ranking: list[str]) -> list[dict[str, Any]]:
    """Order the debated cases first, in the debate's order; keep the rest in place.

    Re-running the weighter (reweight/rewiden) re-sorts the whole list and would push the
    debated cases out of the shown top-k, leaving results with no debate text. The debate
    ran once and its verdict still stands, so later passes keep it in the candidate set.
    Debated cases that the new pass no longer retrieved are absent here; the evaluator
    scores only what the pass retrieved. When the results are built, _with_debated carries
    them back in from the pass that debated them. The display order is set by score.
    """
    if not final_ranking:
        return ranked_cases
    case_map = {c["case_id"]: c for c in ranked_cases}
    head = [case_map[cid] for cid in final_ranking if cid in case_map]
    head_ids = {c["case_id"] for c in head}
    return head + [c for c in ranked_cases if c["case_id"] not in head_ids]


def _with_debated(ranked_cases: list[dict[str, Any]], final_ranking: list[str],
                  debated_records: Mapping[str, dict[str, Any]], top_k: int,
                  ) -> tuple[list[dict[str, Any]], list[str]]:
    """The candidates to show: the best pass's top_k, plus every debated case it lost.

    The debate that is reported (best_debate) may have run on an earlier pass than the
    best one. A later pass (reweight, rewiden, replan) can retrieve a different pool, so a
    case the debate ranked may be absent from it, or sit below top_k. Showing the debate's
    verdict and synthesis without those cases is a contradiction, so each missing debated
    case is carried over as the record the debating pass scored (its real score, never
    recomputed). A debated case the best pass still has is taken from the best pass.
    Carried cases take the place of the lowest-ranked non-debated cases so the list stays
    at top_k. Returns (cases, ids of the carried-over cases).
    """
    if not final_ranking:
        return ranked_cases[:top_k], []
    current = {c["case_id"]: c for c in ranked_cases}
    debated: list[dict[str, Any]] = []
    carried: list[str] = []
    for cid in final_ranking:
        if cid in current:
            debated.append(current[cid])
        elif cid in debated_records:
            debated.append(debated_records[cid])
            carried.append(cid)
    debated_ids = {c["case_id"] for c in debated}
    room = max(top_k - len(debated), 0)
    rest = [c for c in ranked_cases if c["case_id"] not in debated_ids][:room]
    return debated + rest, carried


# Evaluator signal name -> the short name used in the API's confidence object.
_API_SIGNALS = {
    "decisiveness": "ranking_decisiveness",
    "agreement": "channel_agreement",
    "coverage": "issue_coverage",
    "consensus": "debate_consensus",
}


def confidence_from_trace(trace: dict[str, Any] | None) -> dict[str, Any] | None:
    """Build the API `confidence` object (contract C2) from a stored agent trace.

    Describes the BEST pass — the one whose results are returned. Runs stored before the
    scheduler recorded best_pass/best_signals are handled by deriving them from
    iteration_history; None is returned when the trace has no finished scheduler entry.
    """
    details = ((trace or {}).get("scheduler") or {}).get("details") or {}
    history = details.get("iteration_history") or []
    value = details.get("best_confidence")
    if value is None and not history:
        return None
    if value is None:
        value = max(float(h.get("confidence") or 0.0) for h in history)

    best_pass = details.get("best_pass")
    signals_src = details.get("best_signals")
    if best_pass is None and history:
        # The scheduler keeps the FIRST pass reaching the maximum (strict >).
        top = max(history, key=lambda h: float(h.get("confidence") or 0.0))
        best_pass = top.get("iteration")
        if signals_src is None:
            signals_src = top.get("signals")
    if signals_src is None:
        for h in history:
            if h.get("iteration") == best_pass:
                signals_src = h.get("signals")
    signals_src = signals_src or {}

    trajectory = details.get("confidence_trajectory")
    if trajectory is None:
        trajectory = [h.get("confidence") for h in history]
    passes = details.get("iterations") or len(history) or None
    return {
        "value": round(float(value), 4),
        "threshold": settings.confidence_threshold,
        "converged": bool(details.get("converged", False)),
        "passes": passes,
        "best_pass": best_pass,
        "signals": {api: (None if signals_src.get(src) is None else float(signals_src[src]))
                    for api, src in _API_SIGNALS.items()},
        "trajectory": [float(v) for v in trajectory if v is not None],
    }


def _affordability(elapsed_s: float, costs_ms: dict[str, float], budget_s: float,
                   replan_ceiling_s: float) -> dict[str, str]:
    """Return {action: reason} for each LLM-calling remedy that does not fit the clock.

    Two different limits, because the two remedies cost very different amounts:
      * redebate (~7 LLM calls, ~20 s) must keep the run inside `budget_s`; it is the
        remedy the budget exists to stop.
      * replan (one planner call plus a retrieval, ~4 s) may run as long as the whole run
        still ends inside the higher `replan_ceiling_s`, using its measured cost.
    reweight and rewiden never call the LLM (well under a second) and are never blocked.
    """
    limits = {"redebate": budget_s, "replan": max(replan_ceiling_s, budget_s)}
    blocked: dict[str, str] = {}
    for name, limit in limits.items():
        cost_s = float(costs_ms.get(name, 0) or 0) / 1000.0
        if elapsed_s + cost_s > limit:
            blocked[name] = (f"would exceed time budget "
                             f"({elapsed_s:.0f} s elapsed + ~{cost_s:.0f} s > {limit:.0f} s)")
    return blocked


def _diagnose(eval_result: dict[str, Any], tried: set[str],
              debate_enabled: bool,
              unaffordable: Mapping[str, str] | frozenset[str] = frozenset(),
              skipped: list[dict[str, str]] | None = None) -> tuple[str | None, str]:
    """Pick the one agent most likely to raise confidence. Returns (action, reason).

    Chooses by *headroom* — weight x (1 - value) — not by raw value, because a weak
    signal carrying little weight is worth less than a middling one carrying a lot.
    Signals the evaluator could not measure are skipped: there is no evidence they are
    deficient, so re-running their owner would be guesswork.

    Actions in `unaffordable` (LLM-calling remedies that would blow the time budget)
    are skipped the same way as tried ones. When `skipped` is given, each such action that
    ranked ahead of the chosen one is appended to it as {"action", "reason"}, so the trace
    can say which remedy was passed over and why. (`unaffordable` may be a plain set, or a
    mapping action -> reason.)

    An action is only ever attempted once per query. If a remedy did not help, the next
    pass moves to the next-best one rather than repeating a known no-op.
    """
    signals = eval_result.get("signals", {}) or {}
    headroom: dict[str, float] = {}
    for signal, weight in SIGNAL_WEIGHTS.items():
        value = signals.get(signal)
        if value is None:               # not measurable this pass — no evidence either way
            continue
        headroom[signal] = weight * (1.0 - float(value))

    for signal, gap in sorted(headroom.items(), key=lambda kv: kv[1], reverse=True):
        action = _SIGNAL_OWNER[signal]
        if action in tried:
            continue
        if action == "redebate" and not debate_enabled:
            continue
        if gap <= 0.0:                  # signal is already saturated; nothing to win
            continue
        if action in unaffordable:
            if skipped is not None:
                why = (unaffordable.get(action) if isinstance(unaffordable, Mapping)
                       else None) or "would exceed time budget"
                skipped.append({"action": action, "reason": why})
            continue
        return action, (f"{signal}={float(signals[signal]):.3f} leaves the largest "
                        f"confidence headroom ({gap:.3f})")

    return None, "no remedy left with measurable headroom"


# ── LLM controller support ───────────────────────────────────────────────────
_CONTROLLER_MODES = ("llm", "rule")


def resolve_controller_mode(options: Mapping[str, Any], enable_debate: bool) -> str:
    """options.controller if valid, else "llm" in Full mode (debate on) and "rule" in Fast."""
    mode = options.get("controller")
    if mode in _CONTROLLER_MODES:
        return mode
    return "llm" if enable_debate else "rule"


def _signal_value(eval_result: dict[str, Any], signal: str) -> float | None:
    v = (eval_result.get("signals", {}) or {}).get(signal)
    return None if v is None else float(v)


def controller_candidates(eval_result: dict[str, Any], tried: set[str], debate_enabled: bool,
                          costs_ms: Mapping[str, float], elapsed_s: float, call_cost_s: float,
                          budget_s: float, ceiling_s: float,
                          ) -> tuple[dict[str, float], list[dict[str, str]]]:
    """The remedies the controller may pick: ({action: cost_s}, skipped).

    Same eligibility as the rule (untried; redebate only with debate on; the signal was
    measured and has headroom) plus the clock: the run must still end inside the limit AFTER
    the controller call itself (`call_cost_s`) and the remedy. Limits mirror _affordability —
    redebate must fit `budget_s`, everything else the higher `ceiling_s`.
    """
    limits = {"redebate": budget_s}
    allowed: dict[str, float] = {}
    skipped: list[dict[str, str]] = []
    for signal, owner in _SIGNAL_OWNER.items():
        value = _signal_value(eval_result, signal)
        if value is None or owner in tried:
            continue
        if owner == "redebate" and not debate_enabled:
            continue
        if SIGNAL_WEIGHTS[signal] * (1.0 - value) <= 0.0:
            continue
        cost_s = float(costs_ms.get(owner, 0) or 0) / 1000.0
        limit = limits.get(owner, max(ceiling_s, budget_s))
        if elapsed_s + call_cost_s + cost_s > limit:
            skipped.append({"action": owner,
                            "reason": (f"would exceed time budget ({elapsed_s:.0f} s elapsed + "
                                       f"~{call_cost_s:.0f} s controller + ~{cost_s:.0f} s > "
                                       f"{limit:.0f} s)")})
            continue
        allowed[owner] = cost_s
    return allowed, skipped


def controller_prompt_inputs(eval_result: dict[str, Any], plan_result: dict[str, Any],
                             ranked_cases: list[dict[str, Any]], allowed: Mapping[str, float],
                             ) -> dict[str, Any]:
    """Planner issues, top-5 case matches (short titles) and the signal table for the prompt."""
    issues = list(plan_result.get("extracted_issues", []) or [])[:3]
    cases = [{"title": _short_title(c.get("title")),
              "matched": [i for i, issue in enumerate(issues, 1)
                          if issue in matched_issues_for_case(issues, c)]}
             for c in ranked_cases[:5]]
    signals = []
    for signal, weight in SIGNAL_WEIGHTS.items():
        value = _signal_value(eval_result, signal)
        signals.append({"name": signal, "value": value, "weight": weight,
                        "headroom": None if value is None else weight * (1.0 - value)})
    return {"issues": issues, "cases": cases, "signals": signals,
            "remedies": [{"action": a, "cost_s": c} for a, c in allowed.items()]}


def replan_query(query: str, issues: list[str], ranked_cases: list[dict[str, Any]]) -> str:
    """The text the planner is re-run on: feedback from what the last pass actually found.

    Only the issues that NO top case grounded are sent (the ones the search really failed
    on), with a one-line description of what the top results are about, so the rewrite is
    aimed. If every issue was grounded somewhere the full list is used, as before.
    """
    issues = [i for i in (issues or [])[:3] if i]
    top = ranked_cases[:10]
    unmatched = [i for i in issues
                 if not any(i in matched_issues_for_case(issues, c) for c in top)] or issues
    titles = [_short_title(c.get("title")) for c in ranked_cases[:3]]
    about = f" The top results were about: {'; '.join(titles)}." if titles else ""
    return (f"{query}\n\n[Refine: an earlier search returned cases that did not address "
            f"these issues: {'; '.join(unmatched)}.{about} Rewrite the issues and produce "
            f"alternative search phrasings that would reach the unaddressed points.]")


class SchedulerAgent(BaseAgent):
    name: str = "scheduler"

    def __init__(self, db_session: AsyncSession | None = None) -> None:
        self._db = db_session

    async def run(self, input_data: dict[str, Any]) -> dict[str, Any]:
        qid = input_data.get("query_id", "")
        query = input_data.get("query", "")
        filters = input_data.get("filters", {})
        options = input_data.get("options", {})
        enable_debate = options.get("enable_debate", True)
        top_k = options.get("top_k", 10)
        controller_mode = resolve_controller_mode(options, enable_debate)

        pipeline_start = time.monotonic()
        trace: dict[str, Any] = {}
        iteration = 0

        # Up to 5 passes: the initial one plus at most one attempt at each of the four
        # remedies. There is no point going beyond that — every remedy is tried once.
        max_iter = min(settings.scheduler_max_iterations, 5)

        # Reset circuit breaker at pipeline start so stale failures don't block agents
        from app.core.gemini_client import get_gemini_client as _get_client
        _get_client().reset_circuit()

        # Snapshot token usage so the trace can record THIS query's cost.
        # The client is a process-wide singleton, so its counters are cumulative —
        # we record the delta rather than the running total (Q37).
        _usage_baseline = dict(_get_client().get_usage_stats())

        async def _callback():
            if "trace_callback" in input_data:
                await input_data["trace_callback"](trace)

        try:
            # ── Step 1: Query Planner ──────────────────────────────────────
            t0 = time.monotonic()
            planner = QueryPlannerAgent()
            plan_result = await planner.execute({"query_id": qid, "query": query})
            planner_ms = _ms(t0)

            trace["query_planner"] = {
                "agent_name": "query_planner",
                "status": "complete",
                "latency_ms": planner_ms,
                "input_size": len(query),
                "output_size": len(str(plan_result)),
                "details": {
                    "legal_domain": plan_result.get("legal_domain"),
                    "issues_count": len(plan_result.get("extracted_issues", [])),
                    "confidence": plan_result.get("confidence"),
                    "reformulated_queries": len(plan_result.get("reformulated_queries", [])),
                    "extracted_issues": list(plan_result.get("extracted_issues", [])),
                    "reformulated_query_list": list(plan_result.get("reformulated_queries", [])),
                },
            }
            await _callback()

            best_result: dict[str, Any] = {}
            best_eval: dict[str, Any] = {}
            best_debate: dict[str, Any] = {}
            best_confidence = -1.0
            best_iteration = 0
            best_eval_trace: dict[str, Any] = {}
            best_debated_records: dict[str, dict[str, Any]] = {}

            # Adaptive-scheduling state, carried across iterations.
            retrieval_result: dict[str, Any] = {}
            weight_result: dict[str, Any] = {}
            ranked_cases: list[dict[str, Any]] = []
            debate_result: dict[str, Any] = {}
            # The case records the current debate_result ranked, as the debating pass
            # scored them. Lets the results keep every debated case (see _with_debated).
            debated_records: dict[str, dict[str, Any]] = {}
            tried_actions: set[str] = set()
            variant_index = 0
            weight_overrides: dict[str, float] = {}
            history: list[dict[str, Any]] = []
            action, reason = "initial", "first pass"
            # How the NEXT pass's action was chosen; stamped on that pass's history row.
            pending_decision: dict[str, Any] = {}
            controller_calls = 0
            controller_cost_s = controller_mod.CONTROLLER_COST_ESTIMATE_S

            while iteration < max_iter:
                iteration += 1
                # Which agents run this pass. The first pass is the full pipeline;
                # every later pass runs only the diagnosed agent and its downstream.
                stages = (("retriever", "precedent_weighting", "debate", "evaluator")
                          if iteration == 1 else _DOWNSTREAM[action])
                logger.info("scheduler.iteration", iteration=iteration, query_id=qid,
                            action=action, reason=reason, stages=list(stages))

                # ── Step 1b: Query Planner (re-plan only) ──────────────────
                if "query_planner" in stages:
                    t0 = time.monotonic()
                    # Feedback-driven: only the issues no top case matched, plus what the
                    # top results are actually about (see replan_query).
                    replan_text = replan_query(
                        query, plan_result.get("extracted_issues", []), ranked_cases)
                    plan_result = await QueryPlannerAgent().execute(
                        {"query_id": qid, "query": replan_text})
                    trace["query_planner"] = {
                        "agent_name": "query_planner",
                        "status": "complete",
                        "latency_ms": _ms(t0),
                        "input_size": len(replan_text),
                        "output_size": len(str(plan_result)),
                        "details": {
                            "legal_domain": plan_result.get("legal_domain"),
                            "issues_count": len(plan_result.get("extracted_issues", [])),
                            "confidence": plan_result.get("confidence"),
                            "reformulated_queries": len(plan_result.get("reformulated_queries", [])),
                            "extracted_issues": list(plan_result.get("extracted_issues", [])),
                            "reformulated_query_list": list(plan_result.get("reformulated_queries", [])),
                            "iteration": iteration,
                            "replanned": True,
                        },
                    }
                    await _callback()

                # ── Step 2: Retriever ──────────────────────────────────────
                if "retriever" in stages:
                    t0 = time.monotonic()
                    retriever = RetrieverAgent(db_session=self._db)
                    # A re-retrieval must differ from the one that just failed, or it
                    # re-derives the same candidates: advance to the next reformulation
                    # and widen the pool.
                    if iteration > 1:
                        variant_index += 1
                    retriever_input = {
                        **plan_result,
                        "filters": filters,
                        "variant_index": variant_index,
                        "top_k_override": settings.max_query_k * (1 + variant_index),
                    }
                    retrieval_result = await retriever.execute(retriever_input)
                    retriever_ms = _ms(t0)

                    trace["retriever"] = {
                        "agent_name": "retriever",
                        "status": "complete",
                        "latency_ms": retriever_ms,
                        "input_size": len(str(retriever_input)),
                        "output_size": len(str(retrieval_result)),
                        "details": {
                            "faiss_hits": retrieval_result.get("faiss_hits", 0),
                            "bm25_hits": retrieval_result.get("bm25_hits", 0),
                            "after_rrf": retrieval_result.get("after_rrf", 0),
                            "iteration": iteration,
                            "variant_index": retrieval_result.get("variant_index", 0),
                            "top_k_used": retrieval_result.get("top_k_used"),
                        },
                    }
                    await _callback()

                # ── Step 3: Precedent Weighting ────────────────────────────
                if "precedent_weighting" in stages:
                    t0 = time.monotonic()
                    weighter = PrecedentWeighterAgent(db_session=self._db)
                    weight_input = {**plan_result,
                                    "candidates": retrieval_result.get("candidates", []),
                                    "weight_overrides": weight_overrides}
                    weight_result = await weighter.execute(weight_input)
                    weighter_ms = _ms(t0)

                    trace["precedent_weighting"] = {
                        "agent_name": "precedent_weighting",
                        "status": "complete",
                        "latency_ms": weighter_ms,
                        "input_size": len(retrieval_result.get("candidates", [])),
                        "output_size": weight_result.get("reranked_count", 0),
                        "details": {
                            "reranked": weight_result.get("reranked_count", 0),
                            "iteration": iteration,
                            "reweighted": bool(weight_overrides),
                        },
                    }
                    await _callback()

                    ranked_cases = weight_result.get("ranked_cases", [])
                    # A pass that does not re-run the debate must not lose its verdict.
                    if "debate" not in stages and debate_result:
                        ranked_cases = _debated_first(
                            ranked_cases, debate_result.get("final_ranking", []))

                # ── Step 4: Debate ─────────────────────────────────────────
                # Runs on the first pass, and again only if the evaluator reports the
                # advocates disagreed (action == "redebate").
                if "debate" in stages and enable_debate and ranked_cases:
                    # Write "in_progress" marker so frontend knows debate is running
                    trace["debate"] = {
                        "agent_name": "debate",
                        "status": "in_progress",
                        "latency_ms": 0,
                        "input_size": len(ranked_cases),
                        "output_size": 0,
                        "details": {},
                    }
                    await _callback()

                    t0 = time.monotonic()
                    debater = DebateAgent()

                    # Live feed: each finished LLM call appends one item to
                    # trace["debate"]["details"]["live"] and persists the trace once.
                    # The lock makes seq assignment, the append and the DB write atomic,
                    # so the concurrent advocate/opposing calls can neither lose,
                    # duplicate nor reorder items, and never share the DB session.
                    live: list[dict[str, Any]] = []
                    live_lock = asyncio.Lock()
                    calls_total = 2 * min(len(ranked_cases), 3) + 1
                    trace["debate"]["details"] = {
                        "live": live, "calls_total": calls_total,
                    }

                    async def _on_debate_progress(item: dict[str, Any]) -> None:
                        async with live_lock:
                            live.append({"seq": len(live) + 1, **item})
                            await _callback()

                    debate_input = {
                        "query_id": qid,
                        "original_query": query,
                        "ranked_cases": ranked_cases,
                        "on_progress": _on_debate_progress,
                    }
                    try:
                        debate_result = await debater.execute(debate_input)
                    except Exception as debate_exc:
                        logger.warning(
                            "scheduler.debate_failed",
                            query_id=qid,
                            error=str(debate_exc),
                        )
                        debate_result = {
                            "query_id": qid,
                            "debate_rounds": [],
                            "final_ranking": [c["case_id"] for c in ranked_cases[:3]],
                            "consensus_rationale": f"Debate failed: {debate_exc}",
                            "disagreement_flags": [],
                        }
                    debate_ms = _ms(t0)
                    debated_records = {c["case_id"]: c for c in ranked_cases}

                    # Let consumers show case names instead of raw ids.
                    _titles = {c["case_id"]: c.get("title") for c in ranked_cases}
                    for _round in debate_result.get("debate_rounds", []):
                        for _entry in _round.get("entries", []):
                            if not _entry.get("title"):
                                _entry["title"] = _titles.get(_entry.get("case_id"))

                    trace["debate"] = {
                        "agent_name": "debate",
                        "status": "complete",
                        "latency_ms": debate_ms,
                        "input_size": len(ranked_cases),
                        "output_size": len(debate_result.get("final_ranking", [])),
                        "details": {
                            "live": live,
                            "calls_total": calls_total,
                            # existing summary counts — keep these
                            "rounds": len(debate_result.get("debate_rounds", [])),
                            "disputes": len(debate_result.get("disagreement_flags", [])),
                            "rationale_len": len(debate_result.get("consensus_rationale", "")),
                            # NEW — full data for frontend consumption
                            "debate_rounds": debate_result.get("debate_rounds", []),
                            "final_ranking": debate_result.get("final_ranking", []),
                            "consensus_rationale": debate_result.get("consensus_rationale", ""),
                            "disagreement_flags": debate_result.get("disagreement_flags", []),
                        },
                    }
                    await _callback()

                    # Re-order based on debate final ranking — never drop cases
                    final_ranking = debate_result.get("final_ranking", [])
                    if final_ranking:
                        case_map = {c["case_id"]: c for c in ranked_cases}
                        reordered = [case_map[cid] for cid in final_ranking if cid in case_map]
                        # Append any cases not mentioned in the ranking at the end
                        ranked_ids_set = set(final_ranking)
                        remaining = [c for c in ranked_cases if c["case_id"] not in ranked_ids_set]
                        ranked_cases = reordered + remaining

                # ── Step 5: Evaluator ──────────────────────────────────────
                # Write "in_progress" marker
                trace["evaluator"] = {
                    "agent_name": "evaluator",
                    "status": "in_progress",
                    "latency_ms": 0,
                    "input_size": len(ranked_cases),
                    "output_size": 0,
                    "details": {},
                }
                await _callback()

                t0 = time.monotonic()
                evaluator = EvaluatorAgent()
                eval_input = {
                    "query_id": qid,
                    "ranked_cases": ranked_cases,
                    "extracted_issues": plan_result.get("extracted_issues", []),
                    "debate_result": debate_result,
                    # Per-channel scores survive RRF, and channel agreement is the
                    # heaviest confidence signal — the evaluator needs the raw pool.
                    "candidates": retrieval_result.get("candidates", []),
                }
                eval_result = await evaluator.execute(eval_input)
                evaluator_ms = _ms(t0)

                trace["evaluator"] = {
                    "agent_name": "evaluator",
                    "status": "complete",
                    "latency_ms": evaluator_ms,
                    "input_size": len(ranked_cases),
                    "output_size": len(str(eval_result)),
                    "details": {
                        **(eval_result.get("signals") or {}),
                        "confidence": eval_result.get("confidence"),
                        "needs_refinement": eval_result.get("needs_refinement"),
                        "signals_missing": eval_result.get("signals_missing", []),
                        "iteration": iteration,
                    },
                }
                this_pass_trace = trace["evaluator"]
                await _callback()

                confidence = float(eval_result.get("confidence", 0.0) or 0.0)
                history.append({
                    "iteration": iteration,
                    "action": action,
                    "reason": reason,
                    "stages_run": list(stages),
                    # Who chose this pass's action (additive trace fields): "llm" (the
                    # controller) or "rule" (headroom rule), the controller's reason and
                    # latency, and what the rule would have picked. None on pass 1.
                    "decided_by": pending_decision.get("decided_by"),
                    "controller_reason": pending_decision.get("controller_reason"),
                    "controller_latency_ms": pending_decision.get("controller_latency_ms"),
                    "rule_choice": pending_decision.get("rule_choice"),
                    # Remedies passed over for lack of time when choosing what follows
                    # this pass: [{"action", "reason"}]. Filled in by the diagnosis below.
                    "skipped": [],
                    "confidence": confidence,
                    "signals": eval_result.get("signals") or {},
                })

                # Keep the BEST pass, not the last one. A remedy can make things
                # worse, and when it does we must not ship the degraded ranking.
                if confidence > best_confidence:
                    best_confidence = confidence
                    best_iteration = iteration
                    best_eval_trace = this_pass_trace
                    best_result = {"ranked_cases": ranked_cases}
                    best_eval = eval_result
                    best_debate = debate_result
                    best_debated_records = debated_records

                # Decision: iterate or finalize
                if not eval_result.get("needs_refinement", False):
                    logger.info("scheduler.converged", iteration=iteration,
                                confidence=confidence)
                    break

                if iteration >= max_iter:
                    logger.info("scheduler.cap_reached", iteration=iteration,
                                confidence=confidence)
                    break

                # Diagnose which single agent to re-run next.
                if action != "initial":
                    tried_actions.add(action)
                # LLM-calling remedies are only worth starting if they can finish in time:
                # redebate (~7 calls) inside the strict budget, replan (one planner call +
                # a retrieval) inside the higher replan ceiling. The no-LLM remedies
                # (reweight, rewiden) cost well under a second and are never blocked.
                elapsed_s = time.monotonic() - pipeline_start
                lat = lambda k: (trace.get(k) or {}).get("latency_ms", 0) or 0
                unaffordable = _affordability(
                    elapsed_s,
                    {"replan": planner_ms + lat("retriever") + lat("precedent_weighting"),
                     "redebate": lat("debate")},
                    settings.scheduler_time_budget_s,
                    settings.scheduler_replan_ceiling_s)
                skipped: list[dict[str, str]] = []
                rule_action, rule_reason = _diagnose(
                    eval_result, tried_actions, enable_debate, unaffordable, skipped)
                action, reason = rule_action, rule_reason
                pending_decision = {"decided_by": "rule",
                                    "rule_choice": rule_action or "stop"}

                if controller_mode == "llm":
                    remedy_costs = {
                        "replan": planner_ms + lat("retriever") + lat("precedent_weighting"),
                        "rewiden": lat("retriever") + lat("precedent_weighting"),
                        "reweight": lat("precedent_weighting"),
                        "redebate": lat("debate")}
                    allowed, c_skipped = controller_candidates(
                        eval_result, tried_actions, enable_debate, remedy_costs, elapsed_s,
                        controller_cost_s, settings.scheduler_time_budget_s,
                        settings.scheduler_replan_ceiling_s)
                    if not allowed:
                        pending_decision["controller_reason"] = (
                            "controller skipped: no remedy fits the time budget after its call"
                            if c_skipped else "controller skipped: no remedy left")
                        for sk in c_skipped:
                            if sk not in skipped:
                                skipped.append(sk)
                    else:
                        # Live marker so Progress can show "Controller deciding".
                        trace["controller"] = {
                            "agent_name": "controller", "status": "in_progress",
                            "latency_ms": 0, "input_size": len(allowed), "output_size": 0,
                            "details": {"iteration": iteration, "options": sorted(allowed)},
                        }
                        await _callback()
                        prompt = controller_mod.build_prompt(
                            confidence=confidence, threshold=settings.confidence_threshold,
                            elapsed_s=elapsed_s, budget_s=settings.scheduler_time_budget_s,
                            **controller_prompt_inputs(eval_result, plan_result,
                                                       ranked_cases, allowed))
                        decision = await controller_mod.decide(
                            _get_client(), prompt, set(allowed))
                        controller_calls += 1
                        controller_cost_s = max(decision.latency_ms / 1000.0,
                                                controller_cost_s * 0.5)
                        trace.pop("controller", None)
                        pending_decision["controller_latency_ms"] = decision.latency_ms
                        if decision.action is None:
                            pending_decision["controller_reason"] = (
                                f"fell back to rule: {decision.error}")
                        else:
                            pending_decision.update(decided_by="llm",
                                                    controller_reason=decision.reason)
                            if decision.action == controller_mod.STOP:
                                action, reason = None, "controller chose to stop"
                            else:
                                action = decision.action
                                reason = decision.reason or "chosen by the controller"
                        logger.info("scheduler.controller", iteration=iteration,
                                    action=decision.action, rule_choice=rule_action,
                                    latency_ms=decision.latency_ms, error=decision.error)
                # Recorded on the pass whose result prompted the decision.
                history[-1]["skipped"] = skipped
                for sk in skipped:
                    logger.info("scheduler.remedy_skipped", iteration=iteration,
                                skipped_action=sk["action"], reason=sk["reason"])
                if action is None:
                    # No next pass to carry the decision: keep it on the last row.
                    history[-1]["stop_decision"] = {**pending_decision, "reason": reason}
                    logger.info("scheduler.remedies_exhausted", iteration=iteration,
                                confidence=confidence, tried=sorted(tried_actions))
                    break

                # Configure the remedy before the next pass runs it.
                if action == "reweight":
                    weight_overrides = dict(_REWEIGHT_OVERRIDES)
                logger.info("scheduler.requery", iteration=iteration,
                            confidence=confidence, next_action=action, reason=reason)

            elapsed_ms = _ms(pipeline_start)

            # The trace must describe the pass whose results are returned, not whichever
            # pass happened to run last.
            if best_eval_trace:
                trace["evaluator"] = {**best_eval_trace, "details": {
                    **best_eval_trace["details"], "best_pass": best_iteration}}

            trace["scheduler"] = {
                "agent_name": "scheduler",
                "status": "complete",
                "latency_ms": elapsed_ms,
                "input_size": len(query),
                "output_size": len(best_result.get("ranked_cases", [])),
                "details": {
                    "iterations": iteration,
                    "final_confidence": best_eval.get("confidence", 0),
                    "total_pipeline_ms": elapsed_ms,
                    "debate_enabled": enable_debate,
                    "controller_mode": controller_mode,
                    "controller_calls": controller_calls,
                    # Adaptive-scheduling record (Q27/Q28): which agent was re-run on
                    # each pass, why, and what it did to confidence.
                    "iteration_history": history,
                    "actions_taken": [h["action"] for h in history],
                    "confidence_trajectory": [h["confidence"] for h in history],
                    "confidence_gain": (round(history[-1]["confidence"] - history[0]["confidence"], 4)
                                        if len(history) > 1 else 0.0),
                    "best_confidence": round(best_confidence, 4) if best_confidence >= 0 else 0.0,
                    "best_pass": best_iteration or None,
                    "best_signals": best_eval.get("signals") or {},
                    "threshold": settings.confidence_threshold,
                    "converged": bool(best_eval and not best_eval.get("needs_refinement", False)),
                    # Per-query LLM cost, as a delta against the pipeline-start snapshot.
                    # Read back by scripts/eval/trace_stats.py (Q37).
                    "token_usage": {
                        k: _get_client().get_usage_stats().get(k, 0) - _usage_baseline.get(k, 0)
                        for k in ("total_prompt_tokens", "total_completion_tokens", "total_calls")
                    },
                },
            }
            await _callback()

            # ── Build final results ────────────────────────────────────────
            # Build per-case debate analysis map for rich result data
            per_case_debate: dict[str, dict] = {}
            if best_debate:
                for round_data in best_debate.get("debate_rounds", []):
                    for entry in round_data.get("entries", []):
                        cid = entry.get("case_id")
                        if cid and cid not in per_case_debate:
                            per_case_debate[cid] = {
                                "relevance": entry.get("advocate", {}).get("relevance_argument", ""),
                                "weakness": entry.get("opposing", {}).get("counterargument", ""),
                                "confidence": entry.get("advocate", {}).get("confidence", 0.5),
                            }

            results = []
            final_ranking = list(best_debate.get("final_ranking") or [])
            ranked, carried_ids = _with_debated(
                best_result.get("ranked_cases", []), final_ranking, best_debated_records, top_k)
            if carried_ids:
                trace["scheduler"]["details"]["carried_debated_cases"] = {
                    "case_ids": carried_ids,
                    "debated_in_pass": next((h["iteration"] for h in history
                                             if h["stages_run"] and "debate" in h["stages_run"]), None),
                    "best_pass": best_iteration,
                    "note": ("Debated cases the best pass did not retrieve, shown with the "
                             "score the debating pass gave them."),
                }
                logger.info("scheduler.debated_cases_carried", query_id=qid, case_ids=carried_ids)

            # Normalize RRF scores to [0,1] across the result set so final_score is meaningful
            rrf_vals = [c.get("rrf_score", 0) or 0 for c in ranked]
            rrf_max = max(rrf_vals) if rrf_vals else 1.0
            rrf_min = min(rrf_vals) if rrf_vals else 0.0
            rrf_range = rrf_max - rrf_min if rrf_max != rrf_min else 1.0

            # final_score is the weighter's own authority_score (which already folds in
            # query alignment), shown unmodified. The shown list is the top_k candidates
            # (debated cases first, so each carries its debate text) re-ordered by that
            # score, so rank and score can never disagree and ties appear only when two
            # scores are genuinely equal. The debate's verdict is exposed per result as
            # debate_rank / debate_pick rather than by reordering.
            norm_rrfs: dict[str, float] = {}
            for case in ranked:
                raw_rrf = case.get("rrf_score", 0) or 0
                # Normalize RRF to [0.5, 1.0] range — top result gets 1.0, last gets 0.5
                norm_rrfs[case.get("case_id", "")] = 0.5 + 0.5 * (raw_rrf - rrf_min) / rrf_range
            ranked = _order_by_score(ranked)
            issues_for_match = plan_result.get("extracted_issues", [])

            for rank, case in enumerate(ranked, start=1):
                norm_rrf = norm_rrfs[case.get("case_id", "")]
                auth = case.get("authority_score", 0) or 0
                final = _clamp01(auth)
                debate_rank, debate_pick = _debate_fields(case.get("case_id", ""), final_ranking)

                # Clean title
                raw_title = (case.get("title", "") or "").strip()
                clean_title = re.sub(r"\s+", " ", raw_title).strip()
                if not clean_title or len(clean_title) < 5:
                    clean_title = f"Case {case.get('case_id', '')}"

                # Per-case reasoning: use reasoning_text as ratio decidendi
                # Cleaned of OCR/page-header artefacts, cut at a sentence boundary (<= 500 chars)
                ratio_decidendi = clean_segment(case.get("reasoning_text"), 500)

                # Per-case outcome: use outcome_text as relief
                relief = clean_segment(case.get("outcome_text"), 300)

                # Per-case debate analysis
                case_debate = per_case_debate.get(case.get("case_id", ""), {})
                relevance_arg = case_debate.get("relevance", "")
                weakness_arg = case_debate.get("weakness", "")

                # Snippet: first 300 chars of facts
                snippet = clean_segment(case.get("facts_text"), 300)

                # Issues from this case
                case_issues_text = clean_segment(case.get("issues_text"))
                # Extract first 2 sentences as precedent issues
                sentences = re.split(r'(?<=[.?])\s+', case_issues_text)
                precedent_issues = [s.strip() for s in sentences[:3] if len(s.strip()) > 20]

                results.append({
                    "rank": rank,
                    "case_id": case.get("case_id", ""),
                    "title": clean_title,
                    "year": case.get("year", 0),
                    "citation": case.get("citation"),
                    "bench": case.get("bench"),
                    "decision_date": str(case.get("decision_date", "") or ""),
                    "disposal_nature": case.get("disposal_nature"),
                    "relevance_score": round(norm_rrf, 4),
                    "authority_score": round(auth, 4),
                    "final_score": round(final, 4),
                    "debate_rank": debate_rank,
                    "debate_pick": debate_pick,
                    "carried_over": case.get("case_id", "") in carried_ids,
                    "score_components": case.get("score_components"),
                    "matched_issues": matched_issues_for_case(issues_for_match, case),
                    "snippet": snippet,
                    # Rich fields for the modal
                    "ratio_decidendi": ratio_decidendi,
                    "relief": relief,
                    "relevance_argument": relevance_arg,
                    "weakness": weakness_arg,
                    "precedent_issues": precedent_issues,
                    # Shared debate fields
                    "explanation": best_debate.get("consensus_rationale", ""),
                    "debate_notes": weakness_arg or ", ".join(best_debate.get("disagreement_flags", [])[:2]),
                    "acts_sections": case.get("acts_sections") or [],
                })

            return {
                "query_id": qid,
                "status": "complete",
                "processing_time_ms": elapsed_ms,
                "results": results,
                "agent_trace": trace,
            }

        except Exception as e:
            raise AgentError(f"Scheduler pipeline failed: {e}", query_id=qid) from e
