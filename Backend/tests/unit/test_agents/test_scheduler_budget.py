"""The scheduler's time budget: LLM-calling remedies are skipped when they cannot fit."""
from __future__ import annotations

from app.agents.scheduler import _diagnose


def _eval(**signals: float) -> dict:
    base = {"channel_agreement": 1.0, "issue_coverage": 1.0,
            "ranking_decisiveness": 1.0, "debate_consensus": 1.0}
    base.update(signals)
    return {"signals": base}


def test_redebate_chosen_when_affordable() -> None:
    action, _ = _diagnose(_eval(debate_consensus=0.0), set(), True)
    assert action == "redebate"


def test_unaffordable_redebate_is_skipped_for_next_best_remedy() -> None:
    action, _ = _diagnose(_eval(debate_consensus=0.0, ranking_decisiveness=0.5),
                          set(), True, frozenset({"redebate"}))
    assert action == "reweight"


def test_unaffordable_only_remedy_ends_the_run() -> None:
    action, _ = _diagnose(_eval(issue_coverage=0.2), set(), True, frozenset({"replan"}))
    assert action is None


def test_free_remedies_are_never_blocked_by_the_budget() -> None:
    action, _ = _diagnose(_eval(channel_agreement=0.2), set(), True,
                          frozenset({"replan", "redebate"}))
    assert action == "rewiden"


# ── Replan ceiling: replan is cheap, redebate is the one the budget exists to stop ──

from app.agents.scheduler import _affordability  # noqa: E402

BUDGET, CEILING = 40.0, 45.0
# Measured on the demo stack: planner ~3.3 s + retrieval/weighting ~0.5 s; debate ~21 s.
COSTS = {"replan": 3800, "redebate": 21000}


def test_replan_allowed_past_the_budget_but_under_the_ceiling() -> None:
    # The captain's run: 38 s elapsed after pass 1. Replan (~4 s) ends at ~42 s < 45 s.
    blocked = _affordability(38.0, COSTS, BUDGET, CEILING)
    assert "replan" not in blocked
    assert "redebate" in blocked          # 38 + 21 > 40: still blocked, strictly


def test_replan_blocked_when_it_would_pass_the_ceiling() -> None:
    blocked = _affordability(42.0, COSTS, BUDGET, CEILING)   # 42 + 3.8 > 45
    assert "replan" in blocked
    assert "would exceed time budget" in blocked["replan"]


def test_redebate_stays_strict_under_the_budget_only() -> None:
    assert "redebate" not in _affordability(15.0, COSTS, BUDGET, CEILING)   # 15 + 21 <= 40
    assert "redebate" in _affordability(20.0, COSTS, BUDGET, CEILING)       # 20 + 21 > 40
    # The higher replan ceiling must NOT loosen redebate: 22 + 21 = 43 is under the
    # ceiling (45) but over the budget (40) -> still blocked.
    assert "redebate" in _affordability(22.0, COSTS, BUDGET, CEILING)


def test_ceiling_never_below_the_budget() -> None:
    blocked = _affordability(30.0, COSTS, 40.0, 10.0)   # misconfigured ceiling
    assert "replan" not in blocked                       # falls back to the budget


def test_diagnose_picks_replan_when_affordable_in_the_captains_run() -> None:
    # issue_coverage 0.0 has the largest headroom (0.25); reweight (0.164) is second.
    ev = _eval(issue_coverage=0.0, ranking_decisiveness=0.35)
    blocked = _affordability(38.0, COSTS, BUDGET, CEILING)
    skipped: list = []
    action, _ = _diagnose(ev, set(), True, blocked, skipped)
    assert action == "replan"
    assert skipped == []                                 # nothing larger was passed over


def test_skipped_records_which_remedy_was_passed_over_and_why() -> None:
    ev = _eval(issue_coverage=0.0, ranking_decisiveness=0.35)
    blocked = _affordability(44.0, COSTS, BUDGET, CEILING)   # 44 + 3.8 > 45
    skipped: list = []
    action, _ = _diagnose(ev, set(), True, blocked, skipped)
    assert action == "reweight"
    assert [s["action"] for s in skipped] == ["replan"]
    assert skipped[0]["reason"].startswith("would exceed time budget")


def test_skipped_ignores_remedies_ranked_below_the_chosen_one() -> None:
    ev = _eval(channel_agreement=0.2, issue_coverage=0.9)    # rewiden wins; replan is minor
    skipped: list = []
    action, _ = _diagnose(ev, set(), True, frozenset({"replan"}), skipped)
    assert action == "rewiden"
    assert skipped == []


def test_skipped_with_plain_set_gets_a_default_reason() -> None:
    skipped: list = []
    action, _ = _diagnose(_eval(issue_coverage=0.2), set(), True, frozenset({"replan"}), skipped)
    assert action is None
    assert skipped == [{"action": "replan", "reason": "would exceed time budget"}]
