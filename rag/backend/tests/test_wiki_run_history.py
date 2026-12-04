"""Wiki 検索の実行履歴（#6128）。

- 検索ボタンの 1 回（``record=true``）だけを Wiki 検索として 1 件残す。ページ送り・図内検索の
  読み出し（``record`` なし）と KB の範囲（プロファイルの無い Wiki）は残さない。
- 記録: 質問・プロファイル・KB の範囲・該当件数・所要時間・状態・上位 10 件の原文。
- Wiki で選んだ原文からのチャットの実行は、元の Wiki 検索の run id を持つ。
"""

from __future__ import annotations

from types import SimpleNamespace
from typing import Any
from unittest.mock import AsyncMock

import pytest
from fastapi import FastAPI
from pydantic import ValidationError
from pytest import MonkeyPatch

from app.api.routes import wiki_search as wiki_route
from app.config import Settings
from app.rag.run_history import RunRecorder
from app.schemas.chat import ChatMessageRequest
from app.schemas.knowledge_base import KnowledgeBaseRef
from app.schemas.wiki_graph import WikiSearchHit, WikiSearchHits
from tests.security_support import enable_production_auth, login
from tests.support import AsgiTestClient
from tests.test_run_history import RecordingStore, _capture, _row, client


def _hits(count: int) -> WikiSearchHits:
    return WikiSearchHits(
        items=[
            WikiSearchHit(
                id=f"{index:064x}",
                label=f"合成の原文 {index}",
                document_id=f"doc-{index}",
                document_name=f"合成の文書 {index}.md",
            )
            for index in range(count)
        ],
        total=count + 5,
        offset=0,
    )


def _app(scope: Any) -> AsgiTestClient:
    async def resolve() -> Any:
        return scope

    app = FastAPI()
    app.include_router(wiki_route.explorer_router(resolve), prefix="/wiki")
    return AsgiTestClient(app)


def _scope(*, profile_id: str | None = "p", search: AsyncMock | None = None) -> Any:
    return SimpleNamespace(
        profile_id=profile_id,
        settings=Settings(),
        oracle=object(),
        knowledge_bases=[KnowledgeBaseRef(id="kb-a", name="ナレッジベース A")],
        search=search or AsyncMock(return_value=_hits(12)),
    )


@pytest.fixture
def store(monkeypatch: MonkeyPatch) -> RecordingStore:
    recording = RecordingStore()
    monkeypatch.setattr(wiki_route, "RunHistoryStore", lambda _oracle: recording)
    return recording


def test_search_button_records_one_wiki_run(store: RecordingStore) -> None:
    scope = _scope()
    response = _app(scope).get("/wiki/search", params={"q": " 合成の質問 ", "record": "true"})
    assert response.status_code == 200, response.text
    data = response.json()["data"]
    assert len(data["items"]) == 12
    [record] = store.records
    assert data["run_id"] == record["run_id"]
    assert record["surface"] == "wiki"
    assert record["question"] == "合成の質問"
    assert record["search_answer_profile_id"] == "p"
    assert record["status"] == "success" and record["answer_generated"] is False
    assert record["elapsed_ms"] >= 0
    # 上位 10 件の原文（unit id・題名・ファイル名）。
    assert record["citation_count"] == 10
    citations = record["citations"]
    assert [item["chunk_id"] for item in citations] == [f"{i:064x}" for i in range(10)]
    assert citations[0]["text"] == "合成の原文 0"
    assert citations[0]["file_name"] == "合成の文書 0.md"
    assert citations[0]["document_id"] == "doc-0"
    assert record["stages"]["conditions"] == {
        "knowledge_bases": [{"id": "kb-a", "name": "ナレッジベース A"}],
        "total": 17,
    }


@pytest.mark.parametrize(
    ("params", "profile_id"),
    [
        # ページ送り・図内検索の読み出し（画面は record を付けない）。
        ({"q": "合成の質問", "offset": "25"}, "p"),
        ({"q": "合成の質問"}, "p"),
        # KB の範囲の Wiki（プロファイルが無い）は記録しない。
        ({"q": "合成の質問", "record": "true"}, None),
    ],
    ids=["page", "no-record", "kb-scope"],
)
def test_other_reads_record_nothing(
    store: RecordingStore, params: dict[str, str], profile_id: str | None
) -> None:
    response = _app(_scope(profile_id=profile_id)).get("/wiki/search", params=params)
    assert response.status_code == 200, response.text
    assert response.json()["data"]["run_id"] is None
    assert store.records == []


def test_failed_search_records_an_error_run(store: RecordingStore) -> None:
    scope = _scope(search=AsyncMock(side_effect=RuntimeError("合成の失敗")))
    with pytest.raises(RuntimeError):
        _app(scope).get("/wiki/search", params={"q": "合成の質問", "record": "true"})
    [record] = store.records
    assert record["surface"] == "wiki" and record["status"] == "error"
    assert record["error_type"] == "RuntimeError"


async def test_chat_run_keeps_the_source_wiki_run() -> None:
    store = RecordingStore()
    recorder = RunRecorder(surface="chat", settings=Settings(), store=store, wiki_run_id="w" * 32)
    await recorder.record(
        run_id="chat-1",
        question="合成の質問",
        search_answer_profile_id="p",
        answer_generated=True,
        status="success",
        elapsed_ms=1.0,
    )
    assert store.records[0]["stages"]["wiki_run_id"] == "w" * 32


def test_chat_request_rejects_a_malformed_wiki_run_id() -> None:
    assert ChatMessageRequest(content="q", wiki_run_id="a" * 32).wiki_run_id == "a" * 32
    with pytest.raises(ValidationError):
        ChatMessageRequest(content="q", wiki_run_id="../x")


def test_detail_api_returns_the_wiki_scope_and_the_source_run(monkeypatch: MonkeyPatch) -> None:
    auth = enable_production_auth(monkeypatch)
    auth.user_with_permissions("viewer", ["menu.history"])
    viewer = login(client, "viewer")
    _capture(
        monkeypatch,
        [
            [
                {
                    **_row("run-wiki", surface="wiki"),
                    "question_full": "合成の質問",
                    "error_type": None,
                    "stages_json": {
                        "conditions": {
                            "knowledge_bases": [{"id": "kb-a", "name": "ナレッジベース A"}],
                            "total": 17,
                        }
                    },
                    "citations_json": None,
                }
            ],
            [],
        ],
    )
    detail = client.get("/api/history/runs/run-wiki", headers=viewer)
    assert detail.status_code == 200, detail.text
    data = detail.json()["data"]
    assert data["surface"] == "wiki"
    assert data["wiki_search"] == {
        "knowledge_bases": [{"id": "kb-a", "name": "ナレッジベース A"}],
        "total": 17,
    }
    assert data["search_conditions"] is None and data["wiki_run_id"] is None

    _capture(
        monkeypatch,
        [
            [
                {
                    **_row("run-chat", surface="chat"),
                    "question_full": "合成の質問",
                    "error_type": None,
                    "stages_json": {"wiki_run_id": "run-wiki"},
                    "citations_json": None,
                }
            ],
            [],
        ],
    )
    detail = client.get("/api/history/runs/run-chat", headers=viewer)
    assert detail.status_code == 200, detail.text
    assert detail.json()["data"]["wiki_run_id"] == "run-wiki"
    assert detail.json()["data"]["wiki_search"] is None


def test_history_list_accepts_the_wiki_surface(monkeypatch: MonkeyPatch) -> None:
    auth = enable_production_auth(monkeypatch)
    auth.user_with_permissions("viewer", ["menu.history"])
    viewer = login(client, "viewer")
    pool = _capture(monkeypatch, [[_row("run-wiki", surface="wiki")], [{"count_value": 1}]])
    response = client.get("/api/history/runs", params={"surface": "wiki"}, headers=viewer)
    assert response.status_code == 200, response.text
    assert response.json()["data"]["items"][0]["surface"] == "wiki"
    assert all(call.parameters["run_surface"] == "wiki" for call in pool.connection.calls)
