"""
Query Planner Agent — Parses and decomposes the user's natural language legal query.
Uses Gemini structured output to extract legal domain, issues, facts, and reformulated queries.
"""

from __future__ import annotations

import json
import uuid
from typing import Any

import structlog

from app.agents.base_agent import BaseAgent
from app.core.exceptions import AgentError
from app.core.gemini_client import get_gemini_client

logger = structlog.get_logger()

QUERY_PLANNER_PROMPT = """You are an expert Indian Supreme Court legal researcher.

Legal Query:
{query}

Respond with ONLY this JSON, nothing else. Be terse.
{{"legal_domain": "one of: constitutional, civil, criminal, tax, labour, commercial, environmental, family, property, arbitration, administrative, general",
 "extracted_issues": ["at most 3 legal issues, each under 12 words"],
 "reformulated_queries": ["2 alternative search queries, each under 15 words"]}}
"""

# Output cap: the trimmed JSON is ~100-150 tokens; generation time scales with it.
PLANNER_MAX_TOKENS = 220


class QueryPlannerAgent(BaseAgent):
    """
    Parses raw user queries into structured legal analysis parameters.
    Stateless — all state passes through input_data → return dict.
    """

    name: str = "query_planner"

    async def run(self, input_data: dict[str, Any]) -> dict[str, Any]:
        """
        Execute query planning.

        Input: {"query_id": str, "query": str}
        Output: QueryPlannerOutput-compatible dict
        """
        query = input_data.get("query", "")
        query_id = input_data.get("query_id", str(uuid.uuid4()))

        if not query.strip():
            raise AgentError("Empty query provided", query_id=query_id)

        client = get_gemini_client()

        prompt = QUERY_PLANNER_PROMPT.format(query=query)

        try:
            raw_response = await client.generate_text(
                prompt,
                model="flash",
                temperature=0.1,
                max_tokens=PLANNER_MAX_TOKENS,
                json_mode=True,
            )

            # Clean the response of potential markdown formatting and think blocks
            cleaned_response = raw_response.strip()
            # Strip <think>...</think> blocks (deepseek-r1 reasoning traces)
            import re as _re
            cleaned_response = _re.sub(r"<think>.*?</think>", "", cleaned_response, flags=_re.DOTALL).strip()
            if cleaned_response.startswith("```"):
                import re
                match = re.search(r"```(?:json)?\n?(.*?)\n?```", cleaned_response, re.DOTALL)
                if match:
                    cleaned_response = match.group(1)
            # Try to find JSON object if not clean JSON
            if not cleaned_response.startswith("{"):
                import re
                match = re.search(r"\{.*\}", cleaned_response, re.DOTALL)
                if match:
                    cleaned_response = match.group(0)
            
            # Parse the JSON response
            parsed = json.loads(cleaned_response)
            if not isinstance(parsed, dict):
                raise json.JSONDecodeError("expected a JSON object", cleaned_response, 0)

            issues = parsed.get("extracted_issues") or []
            issues = [str(i) for i in issues][:3] if isinstance(issues, list) else []
            reformulated = parsed.get("reformulated_queries") or []
            reformulated = [str(q) for q in reformulated][:2] if isinstance(reformulated, list) else []
            # The trimmed schema has no self-reported confidence; keep the field
            # (trace + API read it) at the neutral value used before.
            try:
                confidence = float(parsed.get("confidence", 0.5))
            except (TypeError, ValueError):
                confidence = 0.5

            return {
                "query_id": query_id,
                "original_query": query,
                "legal_domain": parsed.get("legal_domain", "general"),
                "extracted_issues": issues,
                "extracted_facts": parsed.get("extracted_facts", query),
                "target_outcome": parsed.get("target_outcome", ""),
                "temporal_hint": parsed.get("temporal_hint", "any"),
                "reformulated_queries": reformulated,
                "confidence": confidence,
            }

        except json.JSONDecodeError as e:
            logger.warning(
                "query_planner.json_parse_failed",
                error=str(e),
                query_id=query_id,
            )
            # Graceful degradation — return basic structure
            return {
                "query_id": query_id,
                "original_query": query,
                "legal_domain": "general",
                "extracted_issues": [query],
                "extracted_facts": query,
                "target_outcome": "",
                "temporal_hint": "any",
                "reformulated_queries": [query],
                "confidence": 0.3,
            }
        except Exception as e:
            raise AgentError(
                f"Query planner failed: {e}", query_id=query_id
            ) from e
