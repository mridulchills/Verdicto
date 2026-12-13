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
