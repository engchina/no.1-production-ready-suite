"""Wiki の構築の API が対象範囲を確認し、操作したときだけ構築を始めることを確認する。"""

from types import SimpleNamespace
from typing import Any

import httpx
import pytest
from fastapi import FastAPI, HTTPException
from pr_backend_core.api import OffsetParams

from app.api.routes import wiki as module
from app.security.permissions import WIKI_BUILD, permission_for_route

PAGE = OffsetParams(limit=25, offset=0)


@pytest.fixture
def api(monkeypatch: pytest.MonkeyPatch) -> Any:
    data: dict[str, Any] = {
        "exists": True,
        "active": True,
        "queued": [],
        "notified": 0,
        "pages": [],
        "status": "FAILED",
    }

    class Oracle:
        async def get_knowledge_base_config(self, kb: str) -> Any:
            return SimpleNamespace() if data["exists"] else None

    class Store:
        def __init__(self, oracle: Any) -> None:
            pass

        async def status_counts(self, filters: Any) -> Any:
            assert filters == {"knowledge_base_id": "kb-a"}
            return {data["status"]: 1}

        async def document_statuses(self, filters: Any, *, limit: int, offset: int) -> Any:
            assert filters == {"knowledge_base_id": "kb-a"}
            data["pages"].append((limit, offset))
            return [
                {
                    "document_id": "doc-a",
                    "file_name": "synthetic-a.pdf",
                    "status": data["status"],
                    "failure_code": "timeout" if data["status"] == "FAILED" else None,
                    "updated_at": None,
                }
            ]

        async def document_ids(self, filters: Any) -> list[str]:
            return ["doc-a"] if filters["document_id"] == "doc-a" else []

        async def queue_build(self, kb: str, did: str | None = None) -> int:
            if not data["active"]:
                raise ValueError("アーカイブ済みナレッジベースは変更できません。")
            data["queued"].append((kb, did))
            data["status"] = "QUEUED"
            return 1

    def notify() -> None:
        data["notified"] += 1

    monkeypatch.setattr(module, "OracleClient", Oracle)
    monkeypatch.setattr(module, "WikiStore", Store)
    monkeypatch.setattr(module, "wiki_jobs", SimpleNamespace(notify=notify))
    return data


async def test_reading_status_never_starts_a_build(api: Any) -> None:
    """決定 D-7162: 構築はボタンの操作だけで始まる。"""
    before = await module.get_wiki_status("kb-a", PAGE)
    assert before.data is not None
    assert before.data.counts == {"FAILED": 1} and before.data.documents.total == 1
    assert before.data.documents.items[0].failure_code == "timeout"
    assert before.data.queued_count is None
    assert api["pages"] == [(PAGE.limit, PAGE.offset)]
    assert not api["queued"] and not api["notified"]


async def test_build_queues_the_kb_and_returns_the_state_after_queueing(api: Any) -> None:
    result = await module.build_wiki("kb-a", PAGE)
    assert result.data is not None and result.data.counts == {"QUEUED": 1}
    assert result.data.queued_count == 1
    assert result.data.documents.items[0].failure_code is None
    assert api["queued"] == [("kb-a", None)] and api["notified"] == 1


async def test_archived_or_invisible_kb_does_not_start_a_build(api: Any) -> None:
    api["active"] = False
    with pytest.raises(HTTPException) as caught:
        await module.build_wiki("kb-a", PAGE)
    assert caught.value.status_code == 409
    api["exists"] = False
    with pytest.raises(HTTPException) as caught:
        await module.build_wiki("kb-a", PAGE)
    assert caught.value.status_code == 404
    assert not api["queued"] and not api["notified"]


async def test_document_build_queues_only_a_member_document(api: Any) -> None:
    """ルーターを通して、所属する文書だけを待機に入れる。

    integration: component
    """
    prefix = "/knowledge-bases/{knowledge_base_id}/wiki"
    for path in ("/build", "/documents/{document_id}/build"):
        assert permission_for_route("POST", prefix + path) == frozenset({WIKI_BUILD})
    app = FastAPI()
    app.include_router(module.router)
    uri = "/kb-a/wiki/documents/doc-a/build"
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://rag.test"
    ) as client:
        for invalid in ("a,b", " "):
            assert (await client.post(uri.replace("doc-a", invalid))).status_code == 422
        assert (await client.post(uri.replace("doc-a", "other"))).status_code == 404
        assert not api["queued"]
        assert (await client.post(uri)).status_code == 202
    assert api["queued"] == [("kb-a", "doc-a")] and api["notified"] == 1
