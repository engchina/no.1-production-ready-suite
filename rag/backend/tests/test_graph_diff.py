"""公開中の Graph の写しの表を、今の原文にそろえる。合成の行だけを使う。

決定 D-7325（rag/docs/decisions/D-7325-graph-diff.md）を守る。
"""

import json
from types import SimpleNamespace
from typing import Any
from unittest.mock import Mock

import pytest

from app.clients import graph_diff as diff
from app.clients.graph_candidate_cleanup import CandidateUnconfirmed
from app.clients.graph_publication import stored_digest
from app.clients.graph_query import GraphHead
from app.schemas.document import DocumentChunkView
from app.schemas.graph_overview import member_key

NAME = "RAG_G_" + "A" * 20


def _chunk(document: str, text: str = "合成", version: str = "v") -> DocumentChunkView:
    return DocumentChunkView(
        document_id=document,
        chunk_id="c",
        text=text,
        metadata={"chunk_set_id": version},
        element_ids=["e"],
    )


def _row(number: int, chunk: DocumentChunkView) -> dict[str, object]:
    return {
        "id": number,
        "document_id": chunk.document_id,
        "chunk_set_id": chunk.metadata["chunk_set_id"],
        "chunk_id": chunk.chunk_id,
        "element_ids": json.dumps(chunk.element_ids),
        "text_sha256": stored_digest(chunk),
    }


@pytest.fixture
def db(monkeypatch: pytest.MonkeyPatch) -> Mock:
    control = Mock()
    control.failed = []
    control.exists.return_value = True
    control.source.return_value = "marker"
    control.fetch.side_effect = lambda _c, sql, _b: (
        control.failed if "status='FAILED'" in sql else control.rows
    )
    monkeypatch.setattr(diff, "GraphJobs", control.jobs)
    monkeypatch.setattr(diff, "_Job", control.job)
    monkeypatch.setattr(diff, "graph_head", lambda *_: GraphHead("kb", "live", NAME))
    monkeypatch.setattr(diff, "confirmed_source", control.source)
    monkeypatch.setattr(diff, "_graph_exists", control.exists)
    monkeypatch.setattr(diff, "_fetch_all", control.fetch)
    monkeypatch.setattr(diff, "_executemany", control.write)
    monkeypatch.setattr(diff, "_execute", control.execute)
    old = {member_key(key): "old" for key in ("same", "failed", "edited", "gone")}
    now = {member_key(key): "old" for key in ("same", "failed", "new")}
    now[member_key("edited")] = "new"
    state = {
        "member_digests": json.dumps(old),
        "failed_members": json.dumps([member_key("failed"), member_key("gone")]),
    }
    monkeypatch.setattr(diff, "diff_state", lambda _: state)
    monkeypatch.setattr(diff, "member_digests", lambda _: now)
    return control


def _apply(chunks: list[DocumentChunkView]) -> str:
    versions = {(c.document_id, str(c.metadata["chunk_set_id"])): 1 for c in chunks}
    inputs: Any = SimpleNamespace(chunks=chunks, versions=versions, tenant_id_hash=None)
    return diff.apply_diff(
        Mock(), knowledge_base_id="kb", build_id="new", lease_token="lease", inputs=inputs
    )


def test_only_changed_rows_are_replaced_and_numbers_are_not_reused(db: Mock) -> None:
    same, failed, edited, gone = (_chunk(key) for key in ("same", "failed", "edited", "gone"))
    db.rows = [_row(i, c) for i, c in enumerate((same, failed, edited, gone), 1)]
    db.failed = [{"id": 2}]
    assert _apply([same, failed, _chunk("edited", "変更後"), _chunk("new")]) == NAME
    db.job.return_value.lock.assert_called_once_with("lease")
    removed, added = (call.args for call in db.write.call_args_list)
    # 変わっていない行は触らない。失敗した行は、同じ本文でも入れ直して抽出し直す。
    assert removed[2] == [{"id": 2}, {"id": 3}, {"id": 4}]
    assert [row["document"] for row in added[2]] == ["failed", "edited", "new"]
    assert "(content," in added[1] and "id" not in added[2][0]
    payload = json.loads(db.execute.call_args.args[2]["payload"])
    assert payload == {"diff": {"added": 1, "removed": 1, "changed": 2}}
    db.jobs.return_value._event.assert_called_once_with("new", "DIFF_APPLIED")


def test_added_rows_use_the_unified_notation_and_the_original_digest(db: Mock) -> None:
    """足す行の本文だけ表記をそろえ、hash は原文のまま（D-7423）。"""
    db.rows = []
    raw = _chunk("new", "ＡＢＣ－１はｶﾞｲﾄﾞ課")
    _apply([raw])
    (row,) = db.write.call_args.args[2]
    assert (row["content"], row["digest"]) == ("ABC-1はガイド課", stored_digest(raw))


def test_repeating_after_an_interruption_changes_nothing_more(db: Mock) -> None:
    db.rows = [_row(5, _chunk("doc"))]
    _apply([_chunk("doc")])
    db.write.assert_not_called()


@pytest.mark.parametrize("missing", ["source", "exists"])
def test_unconfirmed_graph_is_not_changed(db: Mock, missing: str) -> None:
    getattr(db, missing).return_value = None
    with pytest.raises(CandidateUnconfirmed):
        _apply([_chunk("doc")])
    db.write.assert_not_called()


@pytest.mark.parametrize(
    ("change", "status", "expected"),
    [
        ({}, {}, "DONE"),
        ({"waiting": 1}, {}, "WAITING"),
        ({"leaving": 1}, {}, "WAITING"),
        ({"extracting": 1}, {}, "WAITING"),
        ({"embedding": 1}, {}, "WAITING"),
        ({}, {"kg_status": "READY_PARTIAL"}, "WAITING"),
        ({"stale": 1}, {"kg_status": "READY_PARTIAL"}, "WAITING"),
        # 抽出の失敗があっても、消した原文の内容を含む古い説明が残る間は公開しない。
        ({"stale": 1}, {"kg_status": "READY_PARTIAL", "failed_llm_extraction_count": 1}, "WAITING"),
        # 説明の作り直しに失敗したら、待ち続けず、古い説明も公開しない。
        ({"unsummarized": 1}, {"failed_llm_extraction_count": 1}, "FAILED"),
        ({}, {"failed_llm_summary_count": 1}, "FAILED"),
        # 抽出だけの失敗は、残りが終わったところで公開する。
        ({}, {"kg_status": "READY_PARTIAL", "failed_llm_extraction_count": 1}, "DONE"),
        ({"waiting": 1}, {"failed_llm_extraction_count": 1}, "WAITING"),
        ({}, {"kg_status": "READY_PARTIAL", "failed_graph_embedding_count": 1}, "FAILED"),
        ({"waiting": 1}, {"failed_dml_work_count": 1}, "FAILED"),
    ],
)
def test_progress(
    monkeypatch: pytest.MonkeyPatch,
    change: dict[str, int],
    status: dict[str, object],
    expected: str,
) -> None:
    keys = ("waiting", "leaving", "extracting", "embedding", "stale", "unsummarized")
    row = dict.fromkeys(keys, 0) | change
    info = json.dumps({"kg_status": "READY", "failed_llm_extraction_count": 0} | status)
    monkeypatch.setattr(diff, "_fetch_one", Mock(return_value=row | {"info": info}))
    assert diff.progress(Mock(), NAME) == expected
