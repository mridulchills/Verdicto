"""Tests for the LLM-speed changes: token caps, JSON mode, concurrent debate."""
from __future__ import annotations

import asyncio
import json
from unittest.mock import AsyncMock, MagicMock, patch

import pytest

from app.agents import debate
from app.agents.debate import DebateAgent, _clean_case_id


@pytest.mark.parametrize(
    "raw, expected",
    [
        ("2020_9_878_905_EN", "2020_9_878_905_EN"),
        ("case_id=2020_9_878_905_EN", "2020_9_878_905_EN"),
        ("case_id: 2020_9_878_905_EN", "2020_9_878_905_EN"),
        ("case_id_2020_9_878_905_EN", "2020_9_878_905_EN"),
        ('"case_id_2020_9_878_905_EN"', "2020_9_878_905_EN"),
        ("Case ID 2020_9_878_905_EN", "2020_9_878_905_EN"),
    ],
)
def test_clean_case_id(raw, expected):
    assert _clean_case_id(raw) == expected


def test_prompts_do_not_contain_copyable_confidences():
    for prompt in (debate.ADVOCATE_PROMPT, debate.OPPOSING_PROMPT):
        assert "0.85" not in prompt and "0.75" not in prompt
        assert '"confidence": 0.0' in prompt
        assert "ONE sentence" in prompt


@pytest.mark.asyncio
async def test_debate_concurrent_capped_with_titles():
    cases = [{"case_id": f"c{i}", "title": f"Case {i}", "year": 2020} for i in range(3)]
    in_flight = 0
    peak = {"adv": 0, "opp": 0}
    kwargs_seen: list[dict] = []

    async def fake_generate(prompt, **kw):
        nonlocal in_flight
        kwargs_seen.append(kw)
        if "Chief Justice" in prompt:
            return json.dumps({"final_ranking": ["case_id_c2", "c0", "c1"],
                               "rationale": "One sentence.", "disputes": []})
        kind = "adv" if "strongest possible argument" in prompt else "opp"
        in_flight += 1
        peak[kind] = max(peak[kind], in_flight)
        await asyncio.sleep(0.02)
        in_flight -= 1
        if kind == "adv":
            return json.dumps({"relevance_argument": "A.", "key_principles": [], "confidence": 0.8})
        return json.dumps({"counterargument": "B.", "weaknesses": [], "overruled_by": None, "confidence": 0.6})

    client = MagicMock()
    client.generate_text = fake_generate
    client.reset_circuit = MagicMock()
    with patch("app.agents.debate.get_gemini_client", return_value=client):
        result = await DebateAgent().execute(
            {"query_id": "q", "original_query": "x", "ranked_cases": cases}
        )

    assert peak == {"adv": 3, "opp": 3}  # each phase fully concurrent
    entries = result["debate_rounds"][0]["entries"]
    assert [e["title"] for e in entries] == ["Case 0", "Case 1", "Case 2"]
    assert result["final_ranking"] == ["c2", "c0", "c1"]
    assert all(kw["json_mode"] for kw in kwargs_seen)
    assert sorted(kw["max_tokens"] for kw in kwargs_seen) == [120, 150, 150, 150, 170, 170, 170]


@pytest.mark.asyncio
async def test_planner_trimmed_schema_and_call_kwargs():
    resp = json.dumps({
        "legal_domain": "criminal",
        "extracted_issues": ["a", "b", "c", "d"],
        "reformulated_queries": ["q1", "q2", "q3"],
    })
    client = MagicMock()
    client.generate_text = AsyncMock(return_value=resp)
    with patch("app.agents.query_planner.get_gemini_client", return_value=client):
        from app.agents.query_planner import QueryPlannerAgent
        out = await QueryPlannerAgent().execute({"query_id": "q", "query": "my query"})
    kw = client.generate_text.call_args.kwargs
    assert kw["max_tokens"] == 220 and kw["json_mode"] is True
    assert out["legal_domain"] == "criminal"
    assert out["extracted_issues"] == ["a", "b", "c"]
    assert out["reformulated_queries"] == ["q1", "q2"]
    for key in ("extracted_facts", "target_outcome", "temporal_hint", "confidence"):
        assert key in out


@pytest.mark.asyncio
async def test_llm_client_payload():
    from app.core import gemini_client as gc

    captured = {}

    class FakeResp:
        def raise_for_status(self): pass
        def json(self): return {"response": "{}", "eval_count": 1, "prompt_eval_count": 1}

    class FakeHttp:
        async def post(self, url, json):
            captured.clear()
            captured.update(json)
            return FakeResp()

    with patch.object(gc, "_get_http_client", return_value=FakeHttp()):
        c = gc.GeminiClient()
        await c.generate_text("p", max_tokens=77, json_mode=True)
        assert captured["options"]["num_predict"] == 77
        assert captured["keep_alive"] == "30m"
        assert captured["format"] == "json"
        await c.generate_text("p")
        assert captured["options"]["num_predict"] == 1024
        assert "format" not in captured
