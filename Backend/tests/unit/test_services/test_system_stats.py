"""Unit tests for /health Ollama probe and /stats run statistics."""
from __future__ import annotations
import json
import time
import pytest
from app.api.v1 import system


def _trace(converged=None, best=None):
    d = {}
    if converged is not None:
        d["converged"] = converged
    if best is not None:
        d["best_confidence"] = best
    return json.dumps({"scheduler": {"details": d}})


def test_trace_converged_variants():
    assert system.trace_converged(_trace(converged=True), 0.85) is True
    assert system.trace_converged(_trace(best=0.9), 0.85) is True
    assert system.trace_converged(_trace(best=0.8), 0.85) is False
    assert system.trace_converged(json.dumps({}), 0.85) is None
    assert system.trace_converged("not json", 0.85) is None
    assert system.trace_converged(None, 0.85) is None


def test_summarize_runs():
    rows = [("complete", 1000, _trace(converged=True)), ("complete", 3000, _trace(converged=False)),
            ("complete", 2000, "{}"), ("failed", None, None), ("processing", None, None)]
    s = system.summarize_runs(rows, 0.85)
    assert (s["total"], s["completed"], s["failed"]) == (5, 3, 1)
    assert s["median_ms"] == 2000 and s["p90_ms"] == 3000
    assert s["converged_rate"] == 0.5


def test_summarize_runs_empty():
    s = system.summarize_runs([], 0.85)
    assert s["median_ms"] is None and s["p90_ms"] is None and s["converged_rate"] is None


def test_model_matches():
    assert system._model_matches("qwen2.5:7b-instruct", "qwen2.5:7b-instruct")
    assert system._model_matches("llama3", "llama3:latest")
    assert not system._model_matches("qwen2.5:7b-instruct", "deepseek-r1:8b")


@pytest.mark.asyncio
async def test_check_ollama_down_is_fast(monkeypatch):
    class S:
        ollama_model = "qwen2.5:7b-instruct"
        ollama_url = "http://127.0.0.1:1"
    monkeypatch.setattr(system, "get_settings", lambda: S())
    t = time.monotonic()
    h = await system.check_ollama()
    assert time.monotonic() - t < 3
    assert h.reachable is False and h.loaded is False and h.model == "qwen2.5:7b-instruct"


def test_recent_median_follows_last_ten_completed_runs():
    old = [("complete", 65000, "{}")] * 8
    new = [("complete", 25000, "{}")] * 10
    s = system.summarize_runs(old + [("failed", None, None)] + new, 0.85)
    assert s["median_ms"] == 25000 or s["median_ms"] > 25000   # all-time mix
    assert s["recent_median_ms"] == 25000 and s["recent_count"] == 10
    few = system.summarize_runs([("complete", 4000, "{}"), ("complete", 2000, "{}")], 0.85)
    assert few["recent_median_ms"] == 3000 and few["recent_count"] == 2
    none = system.summarize_runs([("failed", None, None)], 0.85)
    assert none["recent_median_ms"] is None and none["recent_count"] == 0
