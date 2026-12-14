"""GET /api/v1/query/{id} echoes the filters the query was submitted with."""
from __future__ import annotations

import json

from app.api.v1.query import filters_from_record
from app.models.query import QueryFilters, QueryResponse


def test_filters_round_trip_from_stored_json() -> None:
    stored = json.dumps(QueryFilters(year_from=2018, year_to=2022, domain="criminal").model_dump())
    f = filters_from_record(stored)
    assert f == QueryFilters(year_from=2018, year_to=2022, domain="criminal")


def test_filters_empty_filters_are_echoed_as_empty() -> None:
    f = filters_from_record(json.dumps(QueryFilters().model_dump()))
    assert f is not None and f.year_from is None and f.year_to is None and f.domain is None


def test_filters_missing_or_corrupt_record_gives_none() -> None:
    assert filters_from_record(None) is None
    assert filters_from_record("") is None
    assert filters_from_record("not json") is None
    assert filters_from_record("[1, 2]") is None
    assert filters_from_record('{"year_from": "abc"}') is None


def test_response_filters_field_is_additive() -> None:
    old_shape = QueryResponse(query_id="q")
    assert old_shape.filters is None
    body = QueryResponse(query_id="q", filters=QueryFilters(year_from=2020)).model_dump()
    assert body["filters"]["year_from"] == 2020
