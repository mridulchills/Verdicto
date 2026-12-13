"""Judge reply cut off by the token cap: keep the complete ranking, never invent one."""
from __future__ import annotations

import asyncio
from unittest.mock import patch

from app.agents.debate import DebateAgent, _salvage_synthesis

IDS = ["2021_1_443_452_EN", "2019_5_1060_1130_EN", "2020_2_1_131_EN"]
CASES = [{"case_id": c, "title": f"Case {c}"} for c in IDS]
# Reply from the live failure (run 4c28ad27), cut off mid-rationale.
CUT_OFF = (
    '{"final_ranking": ["2021_1_443_452_EN", "2019_5_1060_1130_EN", "2020_2_1_131_EN"], '
    '"rationale": "UNION OF INDIA versus K. A. NAJEEB emphasizes undertrial detention limits, '
    "followed by NATIONAL INVESTI"
)


class FakeClient:
    def __init__(self, synthesis_reply: str) -> None:
        self.reply = synthesis_reply

    def reset_circuit(self) -> None: ...

    async def generate_text(self, prompt: str, **kw: object) -> str:
        if "Chief Justice" in prompt:
            return self.reply
        if "Advocate's Argument" in prompt:
            return '{"counterargument": "o", "weaknesses": [], "confidence": 0.6}'
        return '{"relevance_argument": "a", "key_principles": [], "confidence": 0.8}'


def _run(reply: str) -> dict:
    with patch("app.agents.debate.get_gemini_client", return_value=FakeClient(reply)):
        return asyncio.run(DebateAgent().execute({
            "query_id": "q", "original_query": "x", "ranked_cases": CASES,
        }))


def test_cut_off_reply_keeps_judges_ranking() -> None:
    out = _run(CUT_OFF)
    assert out["final_ranking"] == IDS  # judge's order kept
    assert out["consensus_rationale"] == ""  # no complete sentence ("K. A." is an initial): left empty


def test_cut_off_rationale_keeps_last_complete_sentence() -> None:
    reply = CUT_OFF.replace("followed by NATIONAL INVESTI", "Najeeb leads. Then NATIONAL INVESTI")
    s = _salvage_synthesis(reply, IDS)
    assert s["final_ranking"] == IDS
    assert s["rationale"] == "UNION OF INDIA versus K. A. NAJEEB emphasizes undertrial detention limits, Najeeb leads."


def test_ranking_is_the_judges_not_the_fallback_order() -> None:
    reordered = ["2020_2_1_131_EN", "2021_1_443_452_EN", "2019_5_1060_1130_EN"]
    reply = '{"final_ranking": ["2020_2_1_131_EN", "2021_1_443_452_EN", "2019_5_1060_1130_EN"], "rationale": "x'
    assert _run(reply)["final_ranking"] == reordered


def test_incomplete_or_unknown_ranking_is_not_salvaged() -> None:
    assert _salvage_synthesis('{"final_ranking": ["2021_1_443_452_EN", "2019_5_1', IDS) is None
    assert _salvage_synthesis('{"final_ranking": ["2021_1_443_452_EN"], "rationale": "x', IDS) is None
    assert _salvage_synthesis('{"final_ranking": ["a", "b", "c"], "rationale": "x', IDS) is None


def test_reply_without_usable_ranking_uses_existing_fallback() -> None:
    out = _run('{"rationale": "no ranking here and cut off')
    assert out["final_ranking"] == IDS  # advocate order fallback
    assert out["consensus_rationale"].startswith("Synthesis unavailable")
