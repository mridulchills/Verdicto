"""
Tests for the "pipeline truth" fixes: scores that match rank without floors, debated cases kept
after re-weighting, best-pass evaluator/confidence selection, score components, and the
per-case issue grounding.
"""
from __future__ import annotations

import asyncio
from types import SimpleNamespace
from typing import Any
from unittest.mock import AsyncMock, MagicMock, patch

from hypothesis import given, settings as h_settings
from hypothesis import strategies as st

from app.agents.evaluator import matched_issues_for_case
from app.agents.precedent_weighter import PrecedentWeighterAgent
from app.agents.scheduler import (
    SchedulerAgent,
    _debate_fields,
    _debated_first,
    _with_debated,
    _order_by_score,
    confidence_from_trace,
)


# ── Score ordering ────────────────────────────────────────────────────────────


@given(st.lists(st.floats(min_value=0.0, max_value=1.0), min_size=0, max_size=12))
@h_settings(max_examples=200)
def test_order_by_score_is_non_increasing_and_invents_nothing(scores: list[float]) -> None:
    cases = [{"case_id": str(i), "authority_score": v} for i, v in enumerate(scores)]
    out = [c["authority_score"] for c in _order_by_score(cases)]
    assert out == sorted(scores, reverse=True)       # same numbers, none averaged or added


def test_order_by_score_ties_only_equal_scores_and_keeps_weighter_order() -> None:
    cases = [{"case_id": "a", "authority_score": 0.5}, {"case_id": "b", "authority_score": 0.8},
             {"case_id": "c", "authority_score": 0.5}]
    assert [c["case_id"] for c in _order_by_score(cases)] == ["b", "a", "c"]


def test_debate_fields() -> None:
    assert _debate_fields("c2", ["c2", "c1"]) == (1, True)
    assert _debate_fields("c1", ["c2", "c1"]) == (2, False)
    assert _debate_fields("c9", ["c2", "c1"]) == (None, False)


# ── Fixtures for a full scheduler run with mocked agents ──────────────────────


def _case(cid: str, rrf: float, auth: float, **extra: Any) -> dict[str, Any]:
    return {
        "case_id": cid, "title": f"State v. {cid}", "year": 2020, "bench": "3 Judges",
        "rrf_score": rrf, "authority_score": auth, "facts_text": "facts about arbitration",
        "issues_text": "whether arbitration clause binds", "reasoning_text": f"reasoning {cid}",
        "outcome_text": f"outcome {cid}",
        "score_components": {"citation": 0.1, "bench": 0.6, "recency": 0.5,
                             "domain": 1.0, "factual": 0.4},
        **extra,
    }


def _entry(cid: str) -> dict[str, Any]:
    return {"case_id": cid,
            "advocate": {"relevance_argument": f"for {cid}", "confidence": 0.8},
            "opposing": {"counterargument": f"against {cid}"}}


async def _run(eval_confidences: list[float], weighter_orders: list[list[str]],
               debate_order: list[str], enable_debate: bool = True) -> dict[str, Any]:
    """Run the real SchedulerAgent with every sub-agent mocked."""
    cases = {cid: _case(cid, rrf, auth) for cid, rrf, auth in
             [("c1", 0.010, 0.70), ("c2", 0.025, 0.55), ("c3", 0.020, 0.52),
              ("c4", 0.030, 0.40), ("c5", 0.015, 0.30)]}
    plan = {"legal_domain": "arbitration", "extracted_issues": ["arbitration clause binds"],
            "reformulated_queries": ["q"], "confidence": 0.5}
    w_calls = iter(weighter_orders + [weighter_orders[-1]] * 10)
    e_calls = iter(eval_confidences + [eval_confidences[-1]] * 10)

    async def weigh(_inp: Any) -> dict[str, Any]:
        ids = next(w_calls)
        return {"ranked_cases": [dict(cases[i]) for i in ids], "reranked_count": len(ids)}

    async def evaluate(_inp: Any) -> dict[str, Any]:
        conf = next(e_calls)
        return {"confidence": conf, "needs_refinement": conf < 0.85,
                "signals": {"channel_agreement": 0.5, "issue_coverage": 0.6,
                            "ranking_decisiveness": 0.4, "debate_consensus": 0.9},
                "signals_missing": []}

    async def debate(_inp: Any) -> dict[str, Any]:
        return {"debate_rounds": [{"round": 1, "entries": [_entry(c) for c in debate_order]}],
                "final_ranking": debate_order, "consensus_rationale": "because",
                "disagreement_flags": []}

    def agent(fn: Any) -> MagicMock:
        inst = MagicMock()
        inst.execute = AsyncMock(side_effect=fn)
        return MagicMock(return_value=inst)

    async def plan_fn(_inp: Any) -> dict[str, Any]:
        return dict(plan)

    async def retrieve(_inp: Any) -> dict[str, Any]:
        return {"candidates": [dict(c) for c in cases.values()]}

    with patch("app.agents.scheduler.QueryPlannerAgent", agent(plan_fn)), \
         patch("app.agents.scheduler.RetrieverAgent", agent(retrieve)), \
         patch("app.agents.scheduler.PrecedentWeighterAgent", agent(weigh)), \
         patch("app.agents.scheduler.DebateAgent", agent(debate)), \
         patch("app.agents.scheduler.EvaluatorAgent", agent(evaluate)):
        return await SchedulerAgent().run({
            "query_id": "q", "query": "does the arbitration clause bind a non-signatory",
            "options": {"enable_debate": enable_debate, "top_k": 5}})


def run(*a: Any, **k: Any) -> dict[str, Any]:
    return asyncio.run(_run(*a, **k))


# ── Floor removal + monotonicity end to end ───────────────────────────────────


def test_scores_have_no_artificial_floor_and_are_monotone() -> None:
    out = run([0.9], [["c1", "c2", "c3", "c4", "c5"]], ["c1", "c2", "c3"])
    scores = [r["final_score"] for r in out["results"]]
    assert scores == [0.7, 0.55, 0.52, 0.4, 0.3]
    # Old code forced rank 1/2/3 up to >= 0.75 / 0.70 / 0.65.
    assert scores[0] < 0.75 and scores[1] < 0.70 and scores[2] < 0.65


def test_debate_verdict_never_reorders_or_alters_scores() -> None:
    # Debate prefers c3 over c1 (the weighter's top case): list stays in score order and
    # the verdict is reported through debate_rank / debate_pick instead.
    out = run([0.9], [["c1", "c2", "c3", "c4", "c5"]], ["c3", "c2", "c1"])
    rows = out["results"]
    assert [r["case_id"] for r in rows] == ["c1", "c2", "c3", "c4", "c5"]
    scores = [r["final_score"] for r in rows]
    assert scores == [0.7, 0.55, 0.52, 0.4, 0.3]
    assert len(set(scores)) == len(scores)            # no artificial ties
    assert all(r["final_score"] == r["authority_score"] for r in rows)
    assert [r["debate_rank"] for r in rows] == [3, 2, 1, None, None]
    assert [r["debate_pick"] for r in rows] == [False, False, True, False, False]


def test_tied_scores_only_when_underlying_scores_are_equal() -> None:
    # An inversion that used to be averaged (0.60 above 0.80) now just sorts.
    out = run([0.9], [["c3", "c1", "c2", "c4", "c5"]], ["c3", "c1", "c2"])
    scores = [r["final_score"] for r in out["results"]]
    assert scores == sorted(scores, reverse=True)
    assert len(set(scores)) == len(scores)


# ── Weighter fields carried through ───────────────────────────────────────────


def test_results_carry_ratio_relief_components_and_matched_issues() -> None:
    row = run([0.9], [["c1", "c2", "c3", "c4", "c5"]], ["c1", "c2", "c3"])["results"][0]
    assert row["ratio_decidendi"] == "reasoning c1"
    assert row["relief"] == "outcome c1"
    assert set(row["score_components"]) == {"citation", "bench", "recency", "domain", "factual"}
    assert row["matched_issues"] == ["arbitration clause binds"]


def test_weighter_meta_keeps_reasoning_and_outcome() -> None:
    case = SimpleNamespace(case_id="x", title="T", year=2020, bench="3 Judges",
                           decision_date=None, facts_text="f", issues_text="i",
                           disposal_nature="Dismissed", acts_sections=[], citation=None,
                           reasoning_text="the reasoning", outcome_text=None)
    db = MagicMock()
    db.execute = AsyncMock(return_value=MagicMock(
        scalars=MagicMock(return_value=MagicMock(all=MagicMock(return_value=[case])))))
    meta = asyncio.run(PrecedentWeighterAgent(db_session=db)._meta(["x"]))
    assert meta["x"]["reasoning_text"] == "the reasoning"
    assert meta["x"]["outcome_text"] == ""


def test_weighter_emits_components_in_unit_range() -> None:
    cands = [{"case_id": "a", "rrf_score": 0.03}, {"case_id": "b", "rrf_score": 0.01}]
    agent = PrecedentWeighterAgent(db_session=MagicMock())
    meta = {"a": {"bench": "5 Judges", "year": 2024, "issues_text": "arbitration"},
            "b": {"bench": "2 Judges", "year": 1995, "issues_text": ""}}
    with patch.object(agent, "_meta", AsyncMock(return_value=meta)), \
         patch.object(agent, "_cites", AsyncMock(return_value={"a": 9, "b": 1})):
        out = asyncio.run(agent.run({"candidates": cands, "legal_domain": "arbitration"}))
    for row in out["ranked_cases"]:
        comps = row["score_components"]
        assert set(comps) == {"citation", "bench", "recency", "domain", "factual"}
        assert all(0.0 <= v <= 1.0 for v in comps.values())


# ── Debated cases survive re-weighting ────────────────────────────────────────


def test_debated_first_puts_debated_cases_on_top_in_debate_order() -> None:
    ranked = [{"case_id": i} for i in ("c4", "c5", "c1", "c2", "c3")]
    out = _debated_first(ranked, ["c2", "c1", "c3"])
    assert [c["case_id"] for c in out] == ["c2", "c1", "c3", "c4", "c5"]


def test_debated_first_never_reinserts_cases_the_pass_did_not_retrieve() -> None:
    out = _debated_first([{"case_id": "c9"}, {"case_id": "c1"}], ["c2", "c1"])
    assert [c["case_id"] for c in out] == ["c1", "c9"]


def test_best_pass_after_reweight_still_has_debate_entries() -> None:
    # Pass 2 (reweight) is best, and its raw weighter order has no debated case on top.
    out = run([0.5, 0.9],
              [["c1", "c2", "c3", "c4", "c5"], ["c4", "c5", "c1", "c2", "c3"]],
              ["c2", "c1", "c3"])
    rows = out["results"]
    assert [r["case_id"] for r in rows[:3]] == ["c1", "c2", "c3"]     # by score
    assert [r["debate_rank"] for r in rows[:3]] == [2, 1, 3]
    assert all(r["relevance_argument"] and r["weakness"] for r in rows[:3])
    assert out["agent_trace"]["scheduler"]["details"]["best_pass"] == 2


def test_later_pass_that_drops_debated_cases_still_shows_them() -> None:
    # Debate ran on pass 1 over c1,c2,c3. Pass 2 (best) retrieved only c4,c5.
    out = run([0.5, 0.9], [["c1", "c2", "c3", "c4", "c5"], ["c4", "c5"]], ["c2", "c1", "c3"])
    rows = {r["case_id"]: r for r in out["results"]}
    assert set(rows) == {"c1", "c2", "c3", "c4", "c5"}
    assert [rows[c]["debate_rank"] for c in ("c2", "c1", "c3")] == [1, 2, 3]
    # Carried cases keep the score the debating pass gave them; nothing invented.
    assert rows["c1"]["final_score"] == 0.7 and rows["c3"]["final_score"] == 0.52
    assert [rows[c]["carried_over"] for c in ("c1", "c2", "c3", "c4", "c5")] == \
        [True, True, True, False, False]
    scores = [r["final_score"] for r in out["results"]]
    assert scores == sorted(scores, reverse=True)
    det = out["agent_trace"]["scheduler"]["details"]
    assert det["best_pass"] == 2
    assert sorted(det["carried_debated_cases"]["case_ids"]) == ["c1", "c2", "c3"]
    assert det["carried_debated_cases"]["debated_in_pass"] == 1


def test_debated_cases_the_best_pass_has_are_not_carried() -> None:
    out = run([0.5, 0.9], [["c1", "c2", "c3", "c4", "c5"], ["c4", "c5", "c1", "c2", "c3"]],
              ["c2", "c1", "c3"])
    assert not any(r["carried_over"] for r in out["results"])
    assert "carried_debated_cases" not in out["agent_trace"]["scheduler"]["details"]


def test_with_debated_keeps_top_k_and_prefers_current_record() -> None:
    cur = [{"case_id": "c4", "authority_score": 0.9}, {"case_id": "c1", "authority_score": 0.8},
           {"case_id": "c5", "authority_score": 0.7}]
    rec = {"c1": {"case_id": "c1", "authority_score": 0.1},
           "c2": {"case_id": "c2", "authority_score": 0.6}}
    shown, carried = _with_debated(cur, ["c2", "c1"], rec, 3)
    assert [c["case_id"] for c in shown] == ["c2", "c1", "c4"] and carried == ["c2"]
    assert shown[1]["authority_score"] == 0.8          # best pass's own record wins
    assert _with_debated(cur, [], rec, 2) == (cur[:2], [])


def test_evaluator_trace_best_pass_is_the_pass_number() -> None:
    out = run([0.5, 0.9], [["c1", "c2", "c3", "c4", "c5"]], ["c1", "c2", "c3"])
    assert out["agent_trace"]["evaluator"]["details"]["best_pass"] == 2


def test_debate_entries_carry_titles() -> None:
    out = run([0.9], [["c1", "c2", "c3", "c4", "c5"]], ["c1", "c2", "c3"])
    entries = out["agent_trace"]["debate"]["details"]["debate_rounds"][0]["entries"]
    assert [e["title"] for e in entries] == ["State v. c1", "State v. c2", "State v. c3"]


# ── Best-pass confidence selection ────────────────────────────────────────────


def test_trace_evaluator_is_the_best_pass_not_the_last() -> None:
    out = run([0.80, 0.60, 0.55, 0.50, 0.40],
              [["c1", "c2", "c3", "c4", "c5"]], ["c1", "c2", "c3"])
    trace = out["agent_trace"]
    assert trace["evaluator"]["details"]["confidence"] == 0.80
    assert trace["evaluator"]["details"]["iteration"] == 1
    det = trace["scheduler"]["details"]
    assert det["best_pass"] == 1 and det["best_confidence"] == 0.80
    assert det["confidence_trajectory"][0] == 0.80 and det["iterations"] > 1
    assert det["converged"] is False
    assert det["best_signals"]["channel_agreement"] == 0.5


def test_confidence_object_describes_best_pass() -> None:
    out = run([0.80, 0.60, 0.55, 0.50, 0.40],
              [["c1", "c2", "c3", "c4", "c5"]], ["c1", "c2", "c3"])
    conf = confidence_from_trace(out["agent_trace"])
    assert conf is not None
    assert conf["value"] == 0.80 and conf["best_pass"] == 1
    assert conf["threshold"] == 0.85 and conf["converged"] is False
    assert conf["passes"] == len(conf["trajectory"])
    assert conf["signals"] == {"decisiveness": 0.4, "agreement": 0.5,
                               "coverage": 0.6, "consensus": 0.9}


def test_confidence_converged_flag() -> None:
    out = run([0.5, 0.9], [["c1", "c2", "c3", "c4", "c5"]], ["c1", "c2", "c3"])
    conf = confidence_from_trace(out["agent_trace"])
    assert conf["converged"] is True and conf["best_pass"] == 2 and conf["value"] == 0.9


def test_confidence_derived_for_runs_stored_before_best_pass_was_recorded() -> None:
    old = {"scheduler": {"details": {
        "iterations": 2, "best_confidence": 0.74, "converged": False,
        "confidence_trajectory": [0.74, 0.67],
        "iteration_history": [
            {"iteration": 1, "confidence": 0.74, "signals": {"channel_agreement": 0.3}},
            {"iteration": 2, "confidence": 0.67, "signals": {"channel_agreement": 0.9}}]}}}
    conf = confidence_from_trace(old)
    assert conf["best_pass"] == 1 and conf["value"] == 0.74
    assert conf["signals"]["agreement"] == 0.3 and conf["signals"]["coverage"] is None


def test_confidence_none_without_scheduler_entry() -> None:
    assert confidence_from_trace({}) is None
    assert confidence_from_trace({"query_planner": {}}) is None
    assert confidence_from_trace(None) is None


# ── Per-case issue grounding ──────────────────────────────────────────────────


def test_matched_issues_only_lists_issues_the_case_text_grounds() -> None:
    case = {"issues_text": "whether a non-signatory can be bound by the arbitration agreement",
            "facts_text": ""}
    issues = ["non-signatory bound by arbitration agreement", "demonetisation validity"]
    assert matched_issues_for_case(issues, case) == [issues[0]]
    assert matched_issues_for_case(issues, {"issues_text": "", "facts_text": ""}) == []
