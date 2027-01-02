"""旧 scope の読み捨てで対象範囲を拡大しない。"""

import asyncio
import logging
from collections.abc import MutableMapping
from typing import Any

import pytest
from fastapi import Depends

from app.api.removed_fields import reject_removed_profile_fields
from app.main import CLIENT_CLOSED_REQUEST, app, create_app
from app.mcp.tools import SearchInput
from tests.support import AsgiTestClient


@pytest.mark.parametrize(
    "field", ["business_view_id", "business_view_ids", "allowed_business_view_ids"]
)
def test_rest_rejects_removed_scope_in_query_and_json(field: str) -> None:
    client = AsgiTestClient(app)
    assert client.get(f"/api/search/answers?{field}=bv-1").status_code == 422
    response = client.post("/api/search", json={"query": "規程", field: "bv-1"})
    assert response.status_code == 422
    assert "旧指定" in response.text or "旧対象" in response.text


def test_mcp_rejects_removed_scope_even_when_current_scope_is_present() -> None:
    with pytest.raises(ValueError):
        SearchInput.model_validate(
            {"query": "規程", "business_view_id": "bv-1", "search_answer_profile_id": "bv-2"}
        )


@pytest.mark.parametrize(
    ("method", "status"), [("GET", 200), ("POST", CLIENT_CLOSED_REQUEST)], ids=["get", "post"]
)
def test_disconnect_before_body_is_not_logged_as_an_error(
    method: str, status: int, caplog: pytest.LogCaptureFixture
) -> None:
    """読み込み中に画面を離れた要求を、未処理の例外として記録しない（#7970）。"""
    probe_app = create_app()

    @probe_app.api_route(
        "/probe", methods=["GET", "POST"], dependencies=[Depends(reject_removed_profile_fields)]
    )
    async def probe() -> dict[str, bool]:
        return {"ok": True}

    statuses: list[int] = []

    async def receive() -> dict[str, str]:
        return {"type": "http.disconnect"}

    async def send(message: MutableMapping[str, Any]) -> None:
        if message["type"] == "http.response.start":
            statuses.append(message["status"])

    scope = {
        "type": "http",
        "asgi": {"version": "3.0"},
        "http_version": "1.1",
        "method": method,
        "scheme": "http",
        "path": "/probe",
        "raw_path": b"/probe",
        "query_string": b"",
        "headers": [(b"content-type", b"application/json")],
        "client": ("127.0.0.1", 1),
        "server": ("127.0.0.1", 80),
    }
    with caplog.at_level(logging.ERROR):
        asyncio.run(probe_app(scope, receive, send))

    assert statuses == [status]
    assert [item for item in caplog.records if item.levelno >= logging.ERROR] == []
