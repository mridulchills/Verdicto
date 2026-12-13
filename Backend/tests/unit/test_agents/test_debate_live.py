"""Contract C7: live debate items, concurrent-safe, one per LLM call."""
from __future__ import annotations

import asyncio
import json
from unittest.mock import MagicMock, patch

from app.agents.debate import DebateAgent
from app.api.v1.query import debate_live_from_trace, stage_detail_from_trace

CASES = [{"case_id": f"c{i}", "title": f"Case {i}"} for i in range(3)]


class FakeClient:
    """Advocate calls finish in reverse order (c2 first) to exercise concurrency."""

    def reset_circuit(self) -> None: ...

    async def generate_text(self, prompt: str, **kw: object) -> str:
        if "Chief Justice" in prompt:
            return json.dumps({"final_ranking": ["c1", "c0", "c2"], "rationale": "R", "disputes": []})
        idx = int([c["case_id"] for c in CASES if f"case_id: {c['case_id']}" in prompt][0][1])
        await asyncio.sleep(0.01 * (3 - idx))
        if "Advocate's Argument" in prompt:
            return json.dumps({"counterargument": f"opp{idx}", "weaknesses": ["w"], "confidence": 0.6})
        return json.dumps({"relevance_argument": f"adv{idx}", "key_principles": ["p"], "confidence": 0.8})


async def _run(on_progress):
    with patch("app.agents.debate.get_gemini_client", return_value=FakeClient()):
        return await DebateAgent().execute({
            "query_id": "q", "original_query": "x", "ranked_cases": CASES, "on_progress": on_progress,
        })


def test_callback_fires_once_per_call_in_completion_order() -> None:
    items: list[dict] = []

    async def cb(item: dict) -> None:
        items.append(item)

    asyncio.run(_run(cb))
    assert len(items) == 7
    assert [i["role"] for i in items] == ["advocate"] * 3 + ["opposing"] * 3 + ["synthesis"]
    assert [i["case_id"] for i in items[:3]] == ["c2", "c1", "c0"]  # completion, not input, order
    assert items[0]["text"] == "adv2" and items[0]["points"] == ["p"] and items[0]["confidence"] == 0.8
    assert items[-1]["text"] == "R" and items[-1]["confidence"] is None
    assert all(isinstance(i["latency_ms"], int) for i in items)


def test_no_callback_and_failing_callback_do_not_break_debate() -> None:
    assert asyncio.run(_run(None))["final_ranking"] == ["c1", "c0", "c2"]

    async def boom(item: dict) -> None:
        raise RuntimeError("db down")

    assert asyncio.run(_run(boom))["final_ranking"] == ["c1", "c0", "c2"]


def test_concurrent_appends_keep_unique_gapless_seq() -> None:
    """Mirror of the scheduler handler: lock makes seq+append+persist atomic."""
    live: list[dict] = []
    lock = asyncio.Lock()
    persisted: list[int] = []

    async def handler(item: dict) -> None:
        async with lock:
            live.append({"seq": len(live) + 1, **item})
            snapshot = len(live)
            await asyncio.sleep(0.001)  # simulated DB write; must not interleave
            assert len(live) == snapshot
            persisted.append(snapshot)

    asyncio.run(_run(handler))
    assert [i["seq"] for i in live] == list(range(1, 8))
    assert persisted == list(range(1, 8))


def test_status_helpers() -> None:
    trace = {"debate": {"status": "in_progress", "details": {"live": [{"seq": 1}], "calls_total": 7}}}
    assert debate_live_from_trace(trace) == [{"seq": 1}]
    assert stage_detail_from_trace(trace) == {"stage": "debate", "calls_done": 1, "calls_total": 7}
    trace["debate"]["status"] = "complete"
    assert stage_detail_from_trace(trace) is None
    assert debate_live_from_trace({}) == []
    assert stage_detail_from_trace(None) is None
