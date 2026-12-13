"""Synthesis prompt carries short case titles so the rationale can name cases."""
import asyncio
import json

from app.agents import debate
from app.agents.debate import DebateAgent, _short_title


def test_short_title():
    assert _short_title("IN RE: STAMP ACT versus .") == "IN RE: STAMP ACT"
    long = "A VERY LONG CASE TITLE " * 6
    out = _short_title(long)
    assert len(out) <= 60 and not out.endswith("…") and not out.endswith(" ")
    assert _short_title("") == "untitled"


class _Client:
    def __init__(self):
        self.prompts = []

    def reset_circuit(self):
        pass

    async def generate_text(self, prompt, **kw):
        self.prompts.append(prompt)
        if "Chief Justice" in prompt:
            return json.dumps({"final_ranking": ["a", "b"], "rationale": "x", "disputes": []})
        return json.dumps({"relevance_argument": "r", "counterargument": "c", "key_principles": [],
                           "weaknesses": [], "confidence": 0.7})


def test_synthesis_prompt_has_titles(monkeypatch):
    client = _Client()
    monkeypatch.setattr(debate, "get_gemini_client", lambda: client)
    cases = [{"case_id": "a", "title": "ALPHA CORP versus BETA LTD", "year": 2017},
             {"case_id": "b", "title": "GAMMA versus DELTA", "year": 2024}]
    asyncio.run(DebateAgent().run({"query_id": "q", "original_query": "q", "ranked_cases": cases}))
    syn = [p for p in client.prompts if "Chief Justice" in p][0]
    assert "title=ALPHA CORP versus BETA LTD" in syn and "title=GAMMA versus DELTA" in syn
