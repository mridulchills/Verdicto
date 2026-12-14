"""
Retriever: issue fan-out, weighted RRF fusion, long-document handling, and the year
range on the dense (FAISS) channel.
"""
from __future__ import annotations

from typing import Any

import pytest

from app.agents import retriever as R
from app.agents.retriever import (
    RetrieverAgent,
    balance_pool,
    build_subqueries,
    fuse_rankings,
    merge_rankings,
    year_in_range,
    year_of_case,
)


def _faiss(ids: list[str]) -> list[dict[str, Any]]:
    return [{"case_id": c, "faiss_score": 1.0 - i / 100, "faiss_rank": i + 1}
            for i, c in enumerate(ids)]


def _bm25(ids: list[str]) -> list[dict[str, Any]]:
    return [{"case_id": c, "bm25_score": 1.0 - i / 100} for i, c in enumerate(ids)]


# ── fusion ────────────────────────────────────────────────────────────────


def test_merge_rankings_two_channel_result_is_unchanged() -> None:
    merged = merge_rankings(_faiss(["a", "b", "c"]), _bm25(["b", "d"]))
    assert [m["case_id"] for m in merged] == ["b", "a", "d", "c"]
    assert set(merged[0]) == {"case_id", "rrf_score", "faiss_score", "bm25_score"}
    assert merged[0]["rrf_score"] == pytest.approx(1 / 62 + 1 / 61)


def test_fuse_rankings_gives_each_channel_a_say() -> None:
    whole = _faiss(["x1", "x2", "x3", "x4"])          # dominated by issue 1
    issue2 = _faiss(["y1", "x1"])                     # issue 2's own list
    fused = fuse_rankings([(whole, "faiss", 1.0), (issue2, "faiss", 1.0)])
    ids = [r["case_id"] for r in fused]
    assert ids.index("y1") < ids.index("x3")          # issue 2's best beats whole-query #3
    by_id = {r["case_id"]: r for r in fused}
    assert by_id["x1"]["channels_hit"] == 2
    assert by_id["y1"]["channels_hit"] == 1


def test_fuse_rankings_weight_scales_contribution() -> None:
    a = _faiss(["p", "q"])
    b = _faiss(["q", "p"])
    heavy_a = fuse_rankings([(a, "faiss", 1.0), (b, "faiss", 0.5)])
    heavy_b = fuse_rankings([(a, "faiss", 0.5), (b, "faiss", 1.0)])
    assert heavy_a[0]["case_id"] == "p"
    assert heavy_b[0]["case_id"] == "q"


def test_fuse_rankings_keeps_best_score_per_kind() -> None:
    fused = fuse_rankings([
        ([{"case_id": "a", "faiss_score": 0.4}], "faiss", 1.0),
        ([{"case_id": "a", "faiss_score": 0.9}], "faiss", 1.0),
        ([{"case_id": "a", "bm25_score": 0.2}], "bm25", 1.0),
    ])
    assert fused[0]["faiss_score"] == 0.9
    assert fused[0]["bm25_score"] == 0.2


def test_fuse_rankings_empty() -> None:
    assert fuse_rankings([]) == []
    assert fuse_rankings([([], "faiss", 1.0), ([], "bm25", 1.0)]) == []


def _merged(ids: list[str]) -> list[dict[str, Any]]:
    return [{"case_id": c, "rrf_score": 1.0 / (i + 1)} for i, c in enumerate(ids)]


def test_balance_pool_reserves_seats_for_each_subquery() -> None:
    merged = _merged([f"c{i}" for i in range(10)])
    pool = balance_pool(merged, [["c8", "c9"], ["c7"]], limit=5, per_query=2)
    ids = [m["case_id"] for m in pool]
    assert len(ids) == 5
    assert {"c8", "c9", "c7"} <= set(ids)
    assert ids == sorted(ids, key=lambda c: int(c[1:]))      # fused order preserved
    assert ids[:2] == ["c0", "c1"]                           # best fused cases still there


def test_balance_pool_noop_when_pool_fits_or_nothing_reserved() -> None:
    merged = _merged(["a", "b", "c"])
    assert balance_pool(merged, [["c"]], limit=5) == merged
    assert [m["case_id"] for m in balance_pool(merged, [], limit=2)] == ["a", "b"]
    assert balance_pool(merged, [["c"]], limit=0) == []


def test_balance_pool_ignores_unknown_ids_and_never_exceeds_limit() -> None:
    merged = _merged([f"c{i}" for i in range(6)])
    pool = balance_pool(merged, [["zzz", "c5", "c4"], ["c3"]] * 3, limit=3, per_query=3)
    assert len(pool) == 3
    assert "c5" in {m["case_id"] for m in pool}


# ── sub-queries and the long-document regime ───────────────────────────────


def test_build_subqueries_dedupes_caps_and_drops_fragments() -> None:
    plan = {
        "extracted_issues": ["Security cheque liability", "security  cheque liability", "ok"],
        "reformulated_queries": ["Part payment effect", "Blank cheque presumption",
                                 "Fifth phrasing here", "Sixth phrasing here",
                                 "Seventh phrasing here"],
    }
    subs = build_subqueries(plan)
    assert subs[0] == "Security cheque liability"
    assert "ok" not in subs                              # too short to be a query
    assert len(subs) == R.MAX_SUBQUERIES
    assert len({s.lower() for s in subs}) == len(subs)


def test_build_subqueries_puts_lead_first() -> None:
    plan = {"extracted_issues": ["Issue number one"], "reformulated_queries": ["Alt phrasing a"]}
    assert build_subqueries(plan, lead="Alt phrasing a")[0] == "Alt phrasing a"
    assert build_subqueries(plan, lead="Alt phrasing a").count("Alt phrasing a") == 1


def test_short_question_keeps_original_whole_query_behaviour() -> None:
    plan = {"original_query": "Can bail be granted under UAPA after five years?",
            "extracted_issues": ["Bail for undertrial"],
            "reformulated_queries": ["UAPA bail delay"]}
    dense, lexical, subs = RetrieverAgent.plan_queries(plan)
    assert dense == plan["original_query"] + " UAPA bail delay"
    assert lexical == plan["original_query"]
    assert subs == ["Bail for undertrial", "UAPA bail delay"]
    assert not RetrieverAgent.is_document(plan)


def test_variant_lead_replaces_whole_query_lead() -> None:
    plan = {"original_query": "Short question about arbitration of disputes?",
            "reformulated_queries": ["Alternative arbitration phrasing"]}
    dense, lexical, _ = RetrieverAgent.plan_queries(plan, lead="Alternative arbitration phrasing")
    assert dense.startswith("Alternative arbitration phrasing ")
    assert lexical == "Alternative arbitration phrasing"


def test_long_document_is_replaced_by_planner_digest() -> None:
    letterhead = "CLIENT CASE NOTE - CONFIDENTIAL. Prepared for senior counsel. " * 20
    plan = {"original_query": letterhead,
            "extracted_issues": ["Security cheque liability under Section 138"],
            "reformulated_queries": ["Part payment impact on Section 138"]}
    dense, lexical, subs = RetrieverAgent.plan_queries(plan)
    assert RetrieverAgent.is_document(plan)
    assert dense == lexical == "; ".join(subs)
    assert "CONFIDENTIAL" not in dense


def test_long_text_without_plan_falls_back_to_raw_text() -> None:
    plan = {"original_query": "word " * 200, "extracted_issues": [], "reformulated_queries": []}
    dense, lexical, subs = RetrieverAgent.plan_queries(plan)
    assert subs == [] and dense == lexical == plan["original_query"].strip() or dense.startswith("word")
    assert not RetrieverAgent.is_document(plan)


# ── full-text query: provision numbers ─────────────────────────────────────


@pytest.mark.parametrize("text,expected_first", [
    ("Section 43D(5) bar on bail", "43d"),
    ("presumption under Sections 118 and 139", "118"),
    ("Article 21 and personal liberty", "21"),
])
def test_tsquery_keeps_provision_numbers(text: str, expected_first: str) -> None:
    assert RetrieverAgent._build_or_tsquery(text).split(" | ")[0] == expected_first


def test_tsquery_without_provisions_is_plain_words() -> None:
    q = RetrieverAgent._build_or_tsquery("whether circumstantial evidence chain complete")
    assert q.startswith("whether | circumstantial")
    assert "section" not in q


def test_tsquery_caps_terms_and_dedupes() -> None:
    q = RetrieverAgent._build_or_tsquery("section 138 section 139 section 140 section 141 " + "alpha bravo charlie delta echo foxtrot golf hotel")
    terms = q.split(" | ")
    assert len(terms) == 8 and len(set(terms)) == 8
    assert terms[:3] == ["138", "139", "140"]


# ── year range on the dense channel ────────────────────────────────────────


def test_year_helpers() -> None:
    assert year_of_case("2021_1_443_452_EN") == 2021
    assert year_of_case("garbage") is None
    assert year_in_range("2021_1_1_2_EN", 2020, 2021)
    assert not year_in_range("2019_1_1_2_EN", 2020, None)
    assert not year_in_range("2022_1_1_2_EN", None, 2021)
    assert year_in_range("garbage", None, None)
    assert not year_in_range("garbage", 2020, None)


class FakeIndex:
    """Stands in for FAISSIndex: a fixed best-first list of case ids."""

    def __init__(self, ids: list[str]) -> None:
        self.ids = ids
        self.calls: list[int] = []

    @property
    def total_vectors(self) -> int:
        return len(self.ids)

    def search(self, _emb: list[float], top_k: int = 50) -> list[dict[str, Any]]:
        self.calls.append(top_k)
        return _faiss(self.ids[:top_k])


def _ids(years: list[int]) -> list[str]:
    return [f"{y}_{i}_1_2_EN" for i, y in enumerate(years)]


def test_dense_without_year_filter_is_a_plain_search() -> None:
    idx = FakeIndex(_ids([2016, 2017, 2018, 2019]))
    out = RetrieverAgent._search_embedding(idx, [0.0], 2, {})
    assert [r["case_id"] for r in out] == _ids([2016, 2017])[:2]
    assert idx.calls == [2]


def test_dense_year_filter_drops_out_of_range_and_returns_k() -> None:
    # Best-first: 6 old cases, then in-range ones. k=3 needs a deeper fetch than k.
    years = [2016] * 6 + [2021, 2022, 2021, 2023, 2021]
    idx = FakeIndex(_ids(years))
    out = RetrieverAgent._search_embedding(idx, [0.0], 3, {"year_from": 2021, "year_to": 2022})
    got = [r["case_id"] for r in out]
    assert len(got) == 3
    assert all(year_of_case(c) in (2021, 2022) for c in got)
    assert [r["faiss_rank"] for r in out] == [1, 2, 3]        # renumbered after filtering
    assert got == [_ids(years)[6], _ids(years)[7], _ids(years)[8]]  # order preserved


def test_dense_year_filter_deepens_until_enough_survive() -> None:
    years = [2016] * 500 + [2022] * 5
    idx = FakeIndex(_ids(years))
    out = RetrieverAgent._search_embedding(idx, [0.0], 5, {"year_from": 2022})
    assert len(out) == 5
    assert len(idx.calls) >= 2 and idx.calls == sorted(idx.calls)
    assert idx.calls[-1] <= len(years)


def test_dense_year_filter_with_no_match_terminates_empty() -> None:
    idx = FakeIndex(_ids([2016, 2017, 2018]))
    assert RetrieverAgent._search_embedding(idx, [0.0], 5, {"year_from": 2030}) == []
    assert idx.calls[-1] <= 3


def test_dense_open_ended_year_to() -> None:
    idx = FakeIndex(_ids([2023, 2019, 2024, 2018]))
    out = RetrieverAgent._search_embedding(idx, [0.0], 2, {"year_to": 2019})
    assert [year_of_case(r["case_id"]) for r in out] == [2019, 2018]


# ── run(): the fan-out ─────────────────────────────────────────────────────


class Recorder(RetrieverAgent):
    """Retriever whose channels return canned lists keyed by query text."""

    def __init__(self, dense: dict[str, list[str]], lexical: dict[str, list[str]]) -> None:
        super().__init__(db_session=None)
        self.dense_map, self.lex_map = dense, lexical
        self.dense_calls: list[tuple[str, int, Any]] = []
        self.lex_calls: list[tuple[str, int, Any]] = []

    async def _faiss_search(self, query_text, top_k, filters=None):
        self.dense_calls.append((query_text, top_k, filters))
        return _faiss(self.dense_map.get(query_text, []))

    async def _bm25_search(self, query_text, top_k, filters=None):
        self.lex_calls.append((query_text, top_k, filters))
        return _bm25(self.lex_map.get(query_text, []))


def _plan(**over: Any) -> dict[str, Any]:
    base = {
        "query_id": "q1",
        "original_query": "Short multi issue question about cheques and presumptions?",
        "extracted_issues": ["Security cheque liability", "Presumption in blank cheque"],
        "reformulated_queries": ["Part payment on cheque"],
        "filters": {"year_from": 2016},
    }
    base.update(over)
    return base


async def test_run_searches_every_issue_in_both_channels() -> None:
    agent = Recorder({}, {})
    out = await agent.run(_plan())
    searched_dense = [c[0] for c in agent.dense_calls]
    searched_lex = [c[0] for c in agent.lex_calls]
    for issue in ("Security cheque liability", "Presumption in blank cheque", "Part payment on cheque"):
        assert issue in searched_dense and issue in searched_lex
    assert out["subqueries"] == ["Security cheque liability", "Presumption in blank cheque",
                                 "Part payment on cheque"]
    assert out["channels"] == 2 * (1 + 3)
    # The year range reaches every dense and lexical call.
    assert all(c[2] == {"year_from": 2016} for c in agent.dense_calls + agent.lex_calls)


async def test_run_issue_only_case_enters_the_pool() -> None:
    whole_dense = [f"d{i}" for i in range(60)]           # whole query dominated by issue 1
    whole_lex = [f"l{i}" for i in range(60)]
    q = "Short multi issue question about cheques and presumptions?"
    agent = Recorder(
        dense={f"{q} Part payment on cheque": whole_dense,
               "Presumption in blank cheque": ["blank_case", "d3"]},
        lexical={q: whole_lex},
    )
    out = await agent.run(_plan(top_k_override=50))
    ids = [c["case_id"] for c in out["candidates"]]
    # Without the fan-out the pool is d0..d24 + l0..l24 and the second issue's case is absent.
    assert "blank_case" in ids


async def test_run_document_issue_lists_weigh_as_much_as_the_digest() -> None:
    raw = "CLIENT CASE NOTE - CONFIDENTIAL. " * 30
    digest = "Security cheque liability; Presumption in blank cheque; Part payment on cheque"
    agent = Recorder(
        dense={digest: [f"d{i}" for i in range(60)],
               "Presumption in blank cheque": ["blank_case"]},
        lexical={digest: [f"l{i}" for i in range(60)],
                 "Presumption in blank cheque": ["blank_case"]},
    )
    out = await agent.run(_plan(original_query=raw, top_k_override=50))
    ids = [c["case_id"] for c in out["candidates"]]
    assert ids.index("blank_case") == 0                  # found by both channels of its issue
    assert out["candidates"][0]["channels_hit"] == 2


async def test_run_without_plan_issues_matches_two_channel_behaviour() -> None:
    plan = _plan(extracted_issues=[], reformulated_queries=[], filters={})
    agent = Recorder({plan["original_query"]: ["a", "b"]}, {plan["original_query"]: ["b", "c"]})
    out = await agent.run(plan)
    assert out["subqueries"] == []
    assert [c["case_id"] for c in out["candidates"]] == [c["case_id"] for c in merge_rankings(_faiss(["a", "b"]), _bm25(["b", "c"]))]
    assert out["faiss_hits"] == 2 and out["bm25_hits"] == 2


async def test_run_long_document_searches_digest_not_raw_text() -> None:
    raw = "CLIENT CASE NOTE - CONFIDENTIAL. " * 30
    agent = Recorder({}, {})
    out = await agent.run(_plan(original_query=raw))
    assert all("CONFIDENTIAL" not in c[0] for c in agent.dense_calls + agent.lex_calls)
    assert agent.dense_calls[0][0] == "; ".join(out["subqueries"])


async def test_run_subquery_depth_is_capped_but_whole_query_uses_top_k() -> None:
    agent = Recorder({}, {})
    await agent.run(_plan(top_k_override=200))
    depths = {c[0]: c[1] for c in agent.dense_calls}
    assert depths["Security cheque liability"] == R.SUBQUERY_DEPTH
    assert max(depths.values()) == 200


async def test_run_variant_index_leads_with_alternative() -> None:
    agent = Recorder({}, {})
    plan = _plan(variant_index=1)
    out = await agent.run(plan)
    assert out["variant_index"] == 1
    assert agent.lex_calls[0][0] == "Part payment on cheque"      # whole lexical = lead
    assert agent.dense_calls[0][0].startswith("Part payment on cheque ")
