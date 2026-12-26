"""Wiki 検索の実行履歴（#6128）。

- 検索ボタンの 1 回（``POST …/search/stream``）だけを Wiki 検索として 1 件残す。ページ送り・図内
  検索の読み出し（``POST …/search``）は残さず、KB の範囲（プロファイルの無い Wiki）に配信は無い。
- 記録: 質問・プロファイル・KB の範囲・該当件数・所要時間・状態・上位 10 件の原文・処理の経過
  （trace と利用量。#6247）。配信は最初に実行の id を送る。
- Wiki で選んだ原文からのチャットの実行は、元の Wiki 検索の run id を持つ。
"""

from __future__ import annotations

import json
from types import SimpleNamespace
from typing import Any
from unittest.mock import AsyncMock

import pytest
from fastapi import FastAPI, HTTPException
from pr_backend_core.observability.audit_target import AuditTarget, audit_target_var
from pytest import MonkeyPatch

from app.api.routes import wiki_search as wiki_route
from app.config import Settings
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


def _events(body: str) -> list[tuple[str, Any]]:
    """SSE の本文を（event, data）の並びにする。"""
    events = []
    for block in body.strip().split("\n\n"):
        name, data = block.split("\n", 1)
        events.append((name.removeprefix("event: "), json.loads(data.removeprefix("data: "))))
    return events


@pytest.fixture
def store(monkeypatch: MonkeyPatch) -> RecordingStore:
    recording = RecordingStore()
    monkeypatch.setattr(wiki_route, "RunHistoryStore", lambda _oracle: recording)
    return recording


def test_search_button_records_one_wiki_run(store: RecordingStore) -> None:
    scope = _scope()
    response = _app(scope).post(
        "/wiki/search/stream",
        json={"question": " 合成の質問 ", "document_ids": ["d1", "d2", "d1"]},
    )
    assert response.status_code == 200, response.text
    assert response.headers["content-type"].startswith("text/event-stream")
    (first, run), (second, data), (last, _) = _events(response.text)
    # 最初に実行の id を送る（画面が処理の経過を読み始める）。
    assert (first, second, last) == ("run", "result", "done")
    assert len(data["items"]) == 12
    [record] = store.records
    assert run["trace_id"] == data["run_id"] == record["run_id"]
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
    stages = record["stages"]
    assert stages["conditions"] == {
        "knowledge_bases": [{"id": "kb-a", "name": "ナレッジベース A"}],
        "files": 2,
        "filters": {},
        "total": 17,
    }
    scope.search.assert_awaited_once_with("合成の質問", 0, 100, documents=["d1", "d2"], filters={})
    # 処理の経過（表を引く trace id）と利用量（LLM を呼ばないので実測の 0）を残す。
    assert stages["trace"]["trace_id"]
    assert stages["usage"]["requests"] == 0 and stages["usage"]["total_tokens"] == 0


def test_too_many_files_are_rejected(store: RecordingStore) -> None:
    """絞り込みの上限（D-7187）は API でも守る。"""
    scope = _scope()
    body = {"question": "合成", "document_ids": [str(i) for i in range(51)]}
    for path in ("/wiki/search", "/wiki/search/stream"):
        assert _app(scope).post(path, json=body).status_code == 422
    scope.search.assert_not_awaited()
    assert not store.records


@pytest.mark.parametrize("path", ["/wiki/search", "/wiki/search/stream"])
def test_question_is_accepted_only_in_the_body(store: RecordingStore, path: str) -> None:
    """長い質問が URL の上限に当たらず、アクセスログにも残らない（#7195）。"""
    scope = _scope()
    app = _app(scope)
    longest = "あ" * 8000
    assert app.post(path, json={"question": longest}).status_code == 200
    scope.search.assert_awaited_once_with(longest, 0, 100, documents=[], filters={})
    for rejected in (longest + "あ", " ", ""):
        assert app.post(path, json={"question": rejected}).status_code == 422
    assert app.get(path, params={"q": "合成"}).status_code == 405


@pytest.mark.parametrize(
    "body",
    [{"question": "合成の質問", "offset": 25}, {"question": "合成の質問"}],
    ids=["page", "first-page"],
)
def test_plain_reads_record_nothing(store: RecordingStore, body: dict[str, object]) -> None:
    """ページ送り・図内検索の読み出し（配信でない読み出し）は残さない。"""
    response = _app(_scope()).post("/wiki/search", json=body)
    assert response.status_code == 200, response.text
    assert response.json()["data"]["run_id"] is None
    assert store.records == []


def test_kb_scope_has_no_recorded_search(store: RecordingStore) -> None:
    """KB の範囲の Wiki（プロファイルが無い）に、記録する検索は無い。"""
    response = _app(_scope(profile_id=None)).post(
        "/wiki/search/stream", json={"question": "合成の質問"}
    )
    assert response.status_code == 404
    assert store.records == []


def test_failed_search_records_an_error_run(store: RecordingStore) -> None:
    scope = _scope(search=AsyncMock(side_effect=RuntimeError("合成の失敗")))
    response = _app(scope).post("/wiki/search/stream", json={"question": "合成の質問"})
    assert response.status_code == 200
    (first, run), (last, error) = _events(response.text)
    assert (first, last) == ("run", "error")
    # 例外の文は利用者へ出さない（定型の文と種類だけ）。
    assert error["trace_id"] == run["trace_id"]
    assert error["message"] == wiki_route.STREAM_ERROR_MESSAGE
    assert "合成の失敗" not in response.text
    [record] = store.records
    assert record["surface"] == "wiki" and record["status"] == "error"
    assert record["error_type"] == "RuntimeError"
    assert record["run_id"] == run["trace_id"]


@pytest.mark.parametrize("error", [RuntimeError("合成の失敗"), HTTPException(409, "合成の失敗")])
def test_failed_stream_is_a_failure_in_the_audit_log(
    store: RecordingStore, error: Exception
) -> None:
    """HTTP 200 の配信の中の失敗も、監査ログでは失敗にする（#7231）。"""
    target = AuditTarget()
    token = audit_target_var.set(target)
    try:
        _app(_scope(search=AsyncMock(side_effect=error))).post(
            "/wiki/search/stream", json={"question": "合成の質問"}
        )
    finally:
        audit_target_var.reset(token)
    assert target.failed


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
        # 絞ったファイルの数を残す前の記録は 0 として読む（#7187）。
        "files": 0,
        "filters": {},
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
