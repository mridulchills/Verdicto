"""LLM controller: reply validation, fallback, budget skips, trace fields, replan feedback."""
from __future__ import annotations

import asyncio
import json

from app.agents import controller as ctl
from app.agents import scheduler as sch
from app.agents.controller import build_prompt, decide, parse_decision

ALLOWED = {"replan", "reweight"}


# ── validation ──────────────────────────────────────────────────────────────
def test_valid_reply_is_accepted() -> None:
    assert parse_decision('{"action": "replan", "reason": "issues ungrounded"}', ALLOWED) == (
        "replan", "issues ungrounded", None)


def test_stop_is_always_valid() -> None:
    assert parse_decision('{"action":"stop","reason":"done"}', ALLOWED)[0] == "stop"


def test_action_is_normalised_and_fenced_json_unwrapped() -> None:
    raw = '```json\n{"action": " Reweight ", "reason": "flat"}\n```'
    assert parse_decision(raw, ALLOWED)[0] == "reweight"


def test_disallowed_remedy_is_rejected() -> None:
    action, _, err = parse_decision('{"action":"redebate","reason":"x"}', ALLOWED)
    assert action is None and "not an allowed remedy" in err


def test_garbage_and_wrong_shapes_are_rejected() -> None:
    for raw in ["not json", "[1,2]", '{"reason":"x"}', '{"action": 3}', ""]:
        assert parse_decision(raw, ALLOWED)[0] is None


def test_reason_is_capped_at_25_words() -> None:
    reason = " ".join(f"w{i}" for i in range(60))
    _, got, _ = parse_decision(json.dumps({"action": "replan", "reason": reason}), ALLOWED)
    assert len(got.rstrip("…").split()) == 25


class _Client:
    def __init__(self, reply=None, exc=None, delay=0.0):
        self.reply, self.exc, self.delay, self.kwargs = reply, exc, delay, None

    async def generate_text(self, prompt, **kw):
        self.kwargs = kw
        if self.delay:
            await asyncio.sleep(self.delay)
        if self.exc:
            raise self.exc
        return self.reply


def test_decide_uses_json_mode_and_80_token_cap() -> None:
    c = _Client('{"action":"replan","reason":"r"}')
    d = asyncio.run(decide(c, "p", ALLOWED))
    assert d.action == "replan" and d.error is None
    assert c.kwargs["max_tokens"] == ctl.CONTROLLER_MAX_TOKENS == 80
    assert c.kwargs["json_mode"] is True


def test_decide_never_raises_on_failure_or_timeout_or_bad_reply() -> None:
    assert asyncio.run(decide(_Client(exc=RuntimeError("boom")), "p", ALLOWED)).action is None
    slow = asyncio.run(decide(_Client('{"action":"stop"}', delay=0.5), "p", ALLOWED, timeout_s=0.05))
    assert slow.action is None and "no reply" in slow.error
    assert asyncio.run(decide(_Client("hello"), "p", ALLOWED)).error == "reply was not valid JSON"


def test_prompt_carries_issues_matches_signals_remedies_and_clock() -> None:
    p = build_prompt(
        confidence=0.61, threshold=0.85, issues=["bail under UAPA", "Section 43D(5) bar"],
        cases=[{"title": "NAJEEB", "matched": [1]}, {"title": "WATALI", "matched": []}],
        signals=[{"name": "issue_coverage", "value": 0.5, "weight": 0.25, "headroom": 0.125},
                 {"name": "debate_consensus", "value": None, "weight": 0.2, "headroom": None}],
        remedies=[{"action": "replan", "cost_s": 4.2}], elapsed_s=21, budget_s=40)
    for needle in ["I1. bail under UAPA", "NAJEEB — matched: I1", "WATALI — matched: none",
                   "issue_coverage: 0.50 (weight 0.25, headroom 0.12", "not measured",
                   "- replan:", "~4.2 s", "21 s of 40 s", "0.61", "0.85"]:
        assert needle in p


# ── budget: candidates ──────────────────────────────────────────────────────
def _eval(**signals: float) -> dict:
    base = {"channel_agreement": 1.0, "issue_coverage": 1.0,
            "ranking_decisiveness": 1.0, "debate_consensus": 1.0}
    base.update(signals)
    return {"signals": base}


COSTS = {"replan": 3800, "rewiden": 500, "reweight": 100, "redebate": 21000}


def test_candidates_are_untried_measurable_with_headroom() -> None:
    ev = _eval(issue_coverage=0.2, ranking_decisiveness=0.4, channel_agreement=1.0)
    allowed, _ = sch.controller_candidates(ev, {"reweight"}, True, COSTS, 10, 3.5, 40, 45)
    assert set(allowed) == {"replan"}          # reweight tried, others saturated
    ev["signals"]["debate_consensus"] = None   # not measured -> never offered
    allowed, _ = sch.controller_candidates(ev, set(), True, COSTS, 10, 3.5, 40, 45)
    assert "redebate" not in allowed


def test_redebate_not_offered_without_debate() -> None:
    ev = _eval(debate_consensus=0.0)
    allowed, _ = sch.controller_candidates(ev, set(), False, COSTS, 5, 3.5, 40, 45)
    assert allowed == {}


def test_budget_counts_the_controller_call_itself() -> None:
    ev = _eval(issue_coverage=0.0, debate_consensus=0.0)
    # 12 + 3.5 + 21 = 36.5 <= 40 -> redebate fits; replan fits.
    allowed, skipped = sch.controller_candidates(ev, set(), True, COSTS, 12, 3.5, 40, 45)
    assert set(allowed) == {"replan", "redebate"} and skipped == []
    # 16 + 3.5 + 21 > 40 -> redebate would only fit without the controller call (16+21=37).
    allowed, skipped = sch.controller_candidates(ev, set(), True, COSTS, 16, 3.5, 40, 45)
    assert set(allowed) == {"replan"}
    assert skipped[0]["action"] == "redebate" and "controller" in skipped[0]["reason"]


def test_nothing_fits_near_the_ceiling() -> None:
    ev = _eval(issue_coverage=0.0, ranking_decisiveness=0.0)
    allowed, skipped = sch.controller_candidates(ev, set(), True, COSTS, 44.5, 3.5, 40, 45)
    assert allowed == {} and {s["action"] for s in skipped} == {"replan", "reweight"}


def test_resolve_controller_mode_defaults() -> None:
    assert sch.resolve_controller_mode({}, True) == "llm"
    assert sch.resolve_controller_mode({}, False) == "rule"          # Fast stays rule
    assert sch.resolve_controller_mode({"controller": None}, True) == "llm"
    assert sch.resolve_controller_mode({"controller": "rule"}, True) == "rule"
    assert sch.resolve_controller_mode({"controller": "llm"}, False) == "llm"
    assert sch.resolve_controller_mode({"controller": "bogus"}, True) == "llm"


# ── replan feedback ─────────────────────────────────────────────────────────
def _case(title: str, issues_text: str) -> dict:
    return {"title": title, "issues_text": issues_text, "facts_text": ""}


def test_replan_sends_only_unmatched_issues_and_top_titles() -> None:
    issues = ["pre-trial detention bail UAPA", "arbitration clause validity", "cheque dishonour"]
    cases = [_case("UNION OF INDIA versus K A NAJEEB", "bail pre-trial detention UAPA statute"),
             _case("SOME CO versus OTHER LTD versus .", "bail detention UAPA")]
    q = sch.replan_query("the question", issues, cases)
    assert q.startswith("the question")
    assert "arbitration clause validity" in q and "cheque dishonour" in q
    assert "pre-trial detention bail UAPA" not in q            # a top case matched it
    assert "UNION OF INDIA versus K A NAJEEB" in q             # what results are about
    assert "SOME CO versus OTHER LTD" in q and "versus ." not in q


def test_replan_falls_back_to_all_issues_when_all_matched() -> None:
    issues = ["bail UAPA"]
    q = sch.replan_query("q", issues, [_case("A", "bail UAPA")])
    assert "bail UAPA" in q


def test_replan_without_cases_has_no_about_clause() -> None:
    q = sch.replan_query("q", ["x y z"], [])
    assert "top results were about" not in q and "x y z" in q


def test_prompt_inputs_map_matches_to_issue_numbers() -> None:
    plan = {"extracted_issues": ["bail UAPA", "cheque dishonour"]}
    cases = [_case("NAJEEB", "bail UAPA"), _case("OTHER", "nothing here")]
    got = sch.controller_prompt_inputs(_eval(issue_coverage=0.5), plan, cases, {"replan": 4.0})
    assert got["cases"][0] == {"title": "NAJEEB", "matched": [1]}
    assert got["cases"][1]["matched"] == []
    assert got["remedies"] == [{"action": "replan", "cost_s": 4.0}]
    assert {s["name"] for s in got["signals"]} == set(sch.SIGNAL_WEIGHTS)


# ── scheduler integration: trace fields, fallback, stage_detail marker ──────
def _run_scheduler(monkeypatch, reply, options, evals=None):
    class Planner:
        prompts: list = []

        async def execute(self, d):
            Planner.prompts.append(d["query"])
            return {"legal_domain": "criminal", "extracted_issues": ["bail UAPA", "cheque x"],
                    "reformulated_queries": ["a", "b"]}

    class Retriever:
        def __init__(self, **kw): ...
        async def execute(self, d):
            return {"candidates": [], "faiss_hits": 1, "bm25_hits": 1, "after_rrf": 1}

    class Weighter:
        def __init__(self, **kw): ...
        async def execute(self, d):
            return {"ranked_cases": [{"case_id": "c1", "title": "NAJEEB", "authority_score": .5,
                                      "issues_text": "bail UAPA"}], "reranked_count": 1}

    seq = list(evals or [
        {"confidence": 0.5, "needs_refinement": True,
         "signals": {"channel_agreement": 1.0, "issue_coverage": 0.0,
                     "ranking_decisiveness": 0.9, "debate_consensus": 1.0}},
        {"confidence": 0.9, "needs_refinement": False,
         "signals": {"channel_agreement": 1.0, "issue_coverage": 0.9,
                     "ranking_decisiveness": 0.9, "debate_consensus": 1.0}}])

    class Evaluator:
        async def execute(self, d):
            return seq.pop(0)

    class Client:
        calls = 0

        def reset_circuit(self): ...
        def get_usage_stats(self): return {}

        async def generate_text(self, prompt, **kw):
            Client.calls += 1
            if isinstance(reply, Exception):
                raise reply
            return reply

    markers: list = []
    monkeypatch.setattr(sch, "QueryPlannerAgent", Planner)
    monkeypatch.setattr(sch, "RetrieverAgent", Retriever)
    monkeypatch.setattr(sch, "PrecedentWeighterAgent", Weighter)
    monkeypatch.setattr(sch, "EvaluatorAgent", Evaluator)
    monkeypatch.setattr("app.core.gemini_client.get_gemini_client", lambda: Client())

    async def cb(trace):
        if "controller" in trace:
            markers.append(dict(trace["controller"]))

    out = asyncio.run(sch.SchedulerAgent().execute({
        "query_id": "q", "query": "Q", "options": options, "trace_callback": cb}))
    return out["agent_trace"]["scheduler"]["details"], markers, Client, Planner


def test_fast_mode_defaults_to_the_rule(monkeypatch) -> None:
    d, markers, client, planner = _run_scheduler(
        monkeypatch, '{"action": "replan", "reason": "coverage is zero"}',
        {"enable_debate": False})
    assert d["controller_mode"] == "rule" and client.calls == 0


def test_llm_mode_records_decided_by_and_marker(monkeypatch) -> None:
    d, markers, client, planner = _run_scheduler(
        monkeypatch, '{"action": "replan", "reason": "coverage is zero"}',
        {"enable_debate": False, "controller": "llm"})
    row = d["iteration_history"][1]
    assert row["action"] == "replan" and row["decided_by"] == "llm"
    assert row["controller_reason"] == "coverage is zero"
    assert isinstance(row["controller_latency_ms"], int)
    assert row["rule_choice"] == "replan"
    assert d["iteration_history"][0]["decided_by"] is None       # pass 1 has no decision
    assert d["controller_calls"] == 1
    assert markers and markers[0]["status"] == "in_progress"
    assert markers[0]["details"]["options"] == ["replan", "reweight"]
    assert "bail UAPA" not in planner.prompts[1] and "cheque x" in planner.prompts[1]


def test_invalid_reply_falls_back_to_the_rule(monkeypatch) -> None:
    d, *_ = _run_scheduler(monkeypatch, '{"action": "redebate", "reason": "x"}',
                           {"enable_debate": False, "controller": "llm"})
    row = d["iteration_history"][1]
    assert row["action"] == "replan" and row["decided_by"] == "rule"   # the rule's pick
    assert "fell back to rule" in row["controller_reason"]
    assert row["rule_choice"] == "replan"


def test_failed_call_falls_back_to_the_rule(monkeypatch) -> None:
    d, *_ = _run_scheduler(monkeypatch, RuntimeError("ollama down"),
                           {"enable_debate": False, "controller": "llm"})
    assert d["iteration_history"][1]["decided_by"] == "rule"
    assert d["converged"] is True


def test_controller_can_stop_the_loop(monkeypatch) -> None:
    d, *_ = _run_scheduler(monkeypatch, '{"action": "stop", "reason": "not worth it"}',
                           {"enable_debate": False, "controller": "llm"})
    assert d["iterations"] == 1 and d["converged"] is False
    stop = d["iteration_history"][0]["stop_decision"]
    assert stop["decided_by"] == "llm" and stop["rule_choice"] == "replan"


def test_rule_mode_never_calls_the_llm_and_still_traces(monkeypatch) -> None:
    d, markers, client, _ = _run_scheduler(
        monkeypatch, "unused", {"enable_debate": True, "controller": "rule"})
    row = d["iteration_history"][1]
    assert client.calls == 0 and not markers
    assert row["decided_by"] == "rule" and row["rule_choice"] == "replan"
    assert row["controller_reason"] is None and row["controller_latency_ms"] is None


def test_budget_skip_uses_the_rule_without_a_call(monkeypatch) -> None:
    monkeypatch.setattr(sch.settings, "scheduler_time_budget_s", 0.0)
    monkeypatch.setattr(sch.settings, "scheduler_replan_ceiling_s", 0.0)
    d, markers, client, _ = _run_scheduler(
        monkeypatch, '{"action":"stop","reason":"x"}',
        {"enable_debate": False, "controller": "llm"})
    assert client.calls == 0 and not markers


def test_stage_detail_reports_the_controller() -> None:
    from app.api.v1.query import stage_detail_from_trace
    trace = {"controller": {"status": "in_progress",
                            "details": {"iteration": 1, "options": ["replan"]}},
             "debate": {"status": "complete"}}
    assert stage_detail_from_trace(trace) == {"stage": "controller", "iteration": 1,
                                              "options": ["replan"]}
    assert stage_detail_from_trace({"debate": {"status": "complete"}}) is None
