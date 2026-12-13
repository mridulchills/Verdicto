"""Malformed ids answer 404 QUERY_NOT_FOUND, exactly like an unknown well-formed UUID."""
from __future__ import annotations

import uuid
from unittest.mock import AsyncMock, MagicMock

import pytest
from fastapi import HTTPException

from app.api.v1 import query


def _db_without_record() -> MagicMock:
    db = MagicMock()
    db.execute = AsyncMock(return_value=MagicMock(scalar_one_or_none=MagicMock(return_value=None)))
    return db


@pytest.mark.asyncio
@pytest.mark.parametrize("handler", [query.get_query, query.get_query_status])
@pytest.mark.parametrize("bad_id", ["not-a-real-id", "123", "", "zzzzzzzz-zzzz-zzzz-zzzz-zzzzzzzzzzzz"])
async def test_malformed_id_is_404_query_not_found(handler, bad_id) -> None:
    with pytest.raises(HTTPException) as exc:
        await handler(bad_id, _db_without_record())
    assert exc.value.status_code == 404
    err = exc.value.detail["error"]
    assert err["code"] == "QUERY_NOT_FOUND" and err["query_id"] == bad_id


@pytest.mark.asyncio
@pytest.mark.parametrize("handler", [query.get_query, query.get_query_status])
async def test_unknown_uuid_has_the_same_shape(handler) -> None:
    unknown = str(uuid.uuid4())
    with pytest.raises(HTTPException) as exc:
        await handler(unknown, _db_without_record())
    assert exc.value.status_code == 404
    assert exc.value.detail["error"] == {
        "code": "QUERY_NOT_FOUND", "message": f"Query {unknown} not found", "query_id": unknown}
