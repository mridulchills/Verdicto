"""
Controller — the LLM that decides each refinement step of the confidence loop.

After an evaluated pass that is still below the threshold, the scheduler asks this module
which single remedy to run next. The model sees the planner's issues, the four confidence
signals, which issues each top case grounded, the remedies it may still pick (each with
its expected cost in seconds) and the clock. It answers with one short JSON object.

The model only ever *chooses*; code keeps every guardrail:
  * the allowed list is built by the scheduler (untried, affordable, measurable headroom);
    an answer outside it is rejected;
  * a reply that is not valid JSON, names a remedy that is not allowed, or never arrives
    is dropped and the scheduler falls back to the fixed headroom rule (`decided_by: rule`);
  * the call is capped at CONTROLLER_MAX_TOKENS and CONTROLLER_TIMEOUT_S;
  * the scheduler skips the call entirely when the clock cannot cover it plus a remedy.
"""
from __future__ import annotations

import asyncio
import json
import re
import time
from dataclasses import dataclass
from typing import Any

import structlog

logger = structlog.get_logger()

# Output cap: {"action": "...", "reason": "<= 25 words"} is ~45 tokens.
CONTROLLER_MAX_TOKENS = 80
CONTROLLER_TIMEOUT_S = 10.0
# Planning figure for the budget check until a real call has been timed (measured ~2-3 s
# on the demo Mac: ~450 prompt tokens + ~45 output tokens).
CONTROLLER_COST_ESTIMATE_S = 3.5
REASON_MAX_WORDS = 25

STOP = "stop"

REMEDY_HELP = {
    "rewiden": "re-run retrieval on the next query variant with a wider pool; "
               "fixes channels that disagree",
    "replan": "rewrite the query and issues from what no case matched; "
              "fixes issues the results do not address",
    "reweight": "re-rank the same cases by factual alignment; fixes a flat ranking",
    "redebate": "re-run the advocate debate; fixes advocates that disagree",
}

_PROMPT = """You steer a legal-precedent search. The last pass scored confidence {confidence:.2f}, below the {threshold:.2f} target. Choose ONE next remedy, or "stop" if no remedy is worth its cost.

Issues from the question:
{issues}

Top cases and the issues each matched:
{cases}

Confidence signals (value, weight, headroom = weight x (1 - value)):
{signals}

Remedies you may pick (expected cost):
{remedies}

Time used: {elapsed:.0f} s of {budget:.0f} s.

Reply with ONLY this JSON: {{"action": "<one remedy above or stop>", "reason": "<at most 25 words>"}}"""


@dataclass
class Decision:
    """Outcome of one controller call. `action` is None when the reply was unusable."""
    action: str | None
    reason: str = ""
    latency_ms: int = 0
    error: str | None = None   # why the reply was dropped (None when `action` is set)


def build_prompt(*, confidence: float, threshold: float, issues: list[str],
                 cases: list[dict[str, Any]], signals: list[dict[str, Any]],
                 remedies: list[dict[str, Any]], elapsed_s: float, budget_s: float) -> str:
    """Render the controller prompt.

    cases:    [{"title": str, "matched": [issue numbers, 1-based]}] — top 5, best first.
    signals:  [{"name", "value" (float|None), "weight", "headroom" (float|None)}].
    remedies: [{"action", "cost_s"}] — only what the controller may choose.
    """
    issue_lines = "\n".join(f"I{i}. {t}" for i, t in enumerate(issues, 1)) or "(none extracted)"
    case_lines = "\n".join(
        f"{i}. {c['title']} — matched: "
        + (", ".join(f"I{n}" for n in c["matched"]) if c.get("matched") else "none")
        for i, c in enumerate(cases, 1)) or "(no cases)"
    signal_lines = "\n".join(
        f"- {s['name']}: " + (
            f"{s['value']:.2f} (weight {s['weight']:.2f}, headroom {s['headroom']:.2f})"
            if s.get("value") is not None else "not measured this pass")
        for s in signals)
    remedy_lines = "\n".join(
        f"- {r['action']}: {REMEDY_HELP.get(r['action'], '')} (~{max(r['cost_s'], 0.1):.1f} s)"
        for r in remedies)
    return _PROMPT.format(confidence=confidence, threshold=threshold, issues=issue_lines,
                          cases=case_lines, signals=signal_lines, remedies=remedy_lines,
                          elapsed=elapsed_s, budget=budget_s)


def parse_decision(raw: str, allowed: set[str]) -> tuple[str | None, str, str | None]:
    """Validate a model reply. Returns (action, reason, error); action is None on error."""
    text = re.sub(r"<think>.*?</think>", "", raw or "", flags=re.DOTALL).strip()
    if text.startswith("```"):
        m = re.search(r"```(?:json)?\s*(.*?)\s*```", text, re.DOTALL)
        if m:
            text = m.group(1)
    if not text.startswith("{"):
        m = re.search(r"\{.*\}", text, re.DOTALL)
        if m:
            text = m.group(0)
    try:
        data = json.loads(text)
    except (TypeError, ValueError):
        return None, "", "reply was not valid JSON"
    if not isinstance(data, dict):
        return None, "", "reply was not a JSON object"
    action = data.get("action")
    if not isinstance(action, str):
        return None, "", "reply had no action"
    action = action.strip().lower()
    if action != STOP and action not in allowed:
        return None, "", f"action '{action[:30]}' is not an allowed remedy"
    reason = " ".join(str(data.get("reason") or "").split())
    words = reason.split(" ")
    if len(words) > REASON_MAX_WORDS:       # cap in code: never trust the model's length
        reason = " ".join(words[:REASON_MAX_WORDS]).rstrip(",;:") + "…"
    return action, reason, None


async def decide(client: Any, prompt: str, allowed: set[str],
                 timeout_s: float = CONTROLLER_TIMEOUT_S) -> Decision:
    """One capped, timed JSON-mode call. Never raises: any failure yields action=None."""
    t0 = time.monotonic()
    try:
        raw = await asyncio.wait_for(
            client.generate_text(prompt, model="flash", temperature=0.1,
                                 max_tokens=CONTROLLER_MAX_TOKENS, json_mode=True),
            timeout=timeout_s)
    except asyncio.CancelledError:
        raise
    except asyncio.TimeoutError:
        return Decision(None, latency_ms=int((time.monotonic() - t0) * 1000),
                        error=f"no reply within {timeout_s:.0f} s")
    except Exception as exc:  # noqa: BLE001 - controller must never break the run
        logger.warning("controller.call_failed", error=str(exc))
        return Decision(None, latency_ms=int((time.monotonic() - t0) * 1000),
                        error=f"call failed: {str(exc)[:80]}")
    latency_ms = int((time.monotonic() - t0) * 1000)
    action, reason, error = parse_decision(raw, allowed)
    if error:
        logger.warning("controller.invalid_reply", error=error, raw=(raw or "")[:120])
    return Decision(action, reason, latency_ms, error)
