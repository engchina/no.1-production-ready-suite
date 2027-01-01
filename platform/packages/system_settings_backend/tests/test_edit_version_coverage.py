"""版を求めない更新の API を見つける検査そのものの確認（#7588）。"""

from __future__ import annotations

from typing import Annotated

import pytest
from fastapi import FastAPI, Header
from pydantic import BaseModel

from pr_system_settings.edit_version_coverage import (
    assert_updates_require_version,
    updates_without_version,
)


class _Plain(BaseModel):
    name: str


class _Versioned(_Plain):
    version: int


class _Optional(_Plain):
    base_revision: str | None = None


def _openapi() -> dict[str, object]:
    app = FastAPI()

    @app.patch("/plain/{item_id}")
    def plain(item_id: str, body: _Plain) -> None: ...

    @app.put("/optional")
    def optional(body: _Optional) -> None: ...

    @app.put("/body")
    def body_version(body: _Versioned) -> None: ...

    @app.patch("/header")
    def header_version(
        body: _Plain, if_match: Annotated[str | None, Header(alias="If-Match")] = None
    ) -> None: ...

    @app.post("/create")
    def create(body: _Plain) -> None: ...

    return app.openapi()


def test_only_updates_that_require_a_version_pass() -> None:
    openapi = _openapi()
    plain, optional = "PATCH /plain/{item_id}", "PUT /optional"
    assert updates_without_version(openapi) == {plain, optional}

    assert_updates_require_version(openapi, {plain: "理由", optional: "理由"})
    with pytest.raises(AssertionError, match="/optional"):
        assert_updates_require_version(openapi, {plain: "理由"})
    with pytest.raises(AssertionError, match="/body"):
        assert_updates_require_version(
            openapi, {plain: "理由", optional: "理由", "PUT /body": "もう要らない"}
        )


def test_shared_list_also_drops_apis_that_now_require_a_version() -> None:
    app = FastAPI()

    @app.put("/api/settings/trace-recording")
    def versioned(if_match: Annotated[str | None, Header(alias="If-Match")] = None) -> None: ...

    with pytest.raises(AssertionError, match="trace-recording"):
        assert_updates_require_version(app.openapi(), {})
