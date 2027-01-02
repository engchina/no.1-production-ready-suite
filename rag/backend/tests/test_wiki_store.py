"""SQL の範囲と、永続化前の原文照合を接続せずに確認する。"""

import json
from types import SimpleNamespace
from typing import Any, cast
from unittest.mock import AsyncMock, Mock

import pytest

from app.clients import wiki_store as module
from app.clients.wiki_store import WikiSnapshot, WikiStore, wiki_scope
from app.rag.wiki_models import WikiContext, WikiPage, WikiUnit, fingerprint
from tests.test_wiki_compiler import units


def test_explicit_version_is_not_replaced_with_current_version() -> None:
    sql, binds = wiki_scope({"knowledge_base_id": "kb-a", "chunk_set_id": "requested-version"})
    assert "requested-version" in binds.values()
    assert "wiki_current_set.is_active=1" in sql
    assert "wiki_current_set.status='INDEXED'" in sql


async def test_queue_build_targets_only_documents_that_need_it(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    connection, oracle = object(), AsyncMock()
    oracle._run_transaction.side_effect = lambda op: op(connection)
    change = Mock(return_value=2)
    monkeypatch.setattr(module, "_execute_count", change)
    monkeypatch.setattr(module, "_fetch_one", Mock(return_value={"knowledge_base_id": "kb-a"}))
    monkeypatch.setattr(module, "_require_active_knowledge_base", Mock())
    assert await WikiStore(oracle).queue_build("kb-a", "doc-a") == 2
    _, sql, binds = change.call_args.args
    # 準備済み・待機・構築中の文書は対象にしない（D-7162）。
    assert "WHERE state IN ('NOT_BUILT','STALE','FAILED')" in sql
    # 画面の件数と同じ条件で選ぶ（旧版の文書を、件数に出さずに構築しない）。
    states, shown = WikiStore._document_states_sql(
        {"knowledge_base_id": "kb-a", "document_id": "doc-a"}
    )
    assert states in sql and binds == {**shown, "build_actor": binds["build_actor"]}
    assert "kb-a" in binds.values() and binds["filter_document_id"] == "doc-a"
    assert binds["build_actor"]


async def test_queue_build_selects_again_when_another_kb_queued_the_same_document() -> None:
    """文書を共有する別の KB と同時に押した一意制約違反だけ、もう一度選び直す（#7162）。"""
    run = AsyncMock(side_effect=[RuntimeError("ORA-00001: 合成の一意制約違反"), 1])
    store = WikiStore(cast(Any, SimpleNamespace(_run_transaction=run)))
    assert await store.queue_build("kb-a") == 1 and run.await_count == 2
    run = AsyncMock(side_effect=RuntimeError("ORA-00942: 合成の失敗"))
    store = WikiStore(cast(Any, SimpleNamespace(_run_transaction=run)))
    with pytest.raises(RuntimeError, match="ORA-00942"):
        await store.queue_build("kb-a")
    assert run.await_count == 1


@pytest.mark.asyncio
async def test_later_reads_use_the_resolved_set_and_keep_chunk_row_filters() -> None:
    """範囲は resolve の 1 回で決め、後の読取は決めた集合と chunk の行の条件だけで絞る（#5499）。"""
    statements: list[tuple[str, dict[str, Any]]] = []

    class Oracle:
        async def _fetch_all(self, sql: str, binds: Any) -> Any:
            statements.append((sql, binds))
            if "wiki_chunk_set_id" in sql:
                return [
                    {
                        "document_id": "doc-a",
                        "file_name": "合成.txt",
                        "wiki_chunk_set_id": "set-a",
                        "wiki_fingerprint": "fp-a",
                    }
                ]
            return []

    store = WikiStore(cast(Any, Oracle()))
    filters = {"knowledge_base_id": "kb-a", "content_kind": "table"}
    scope = await store.resolve(filters)
    assert scope.sources == (("doc-a", "set-a", "fp-a"),)
    assert [row["document_id"] for row in scope.catalog] == ["doc-a"]
    await store.pages(scope, query_vector=[0.1], limit=3, min_similarity=0.2)
    await store.pages(scope, unit_ids=["unit-a"])
    await store.pages(scope)
    first, *later = statements
    assert "w.chunk_sets_json" in first[0] and "kb-a" in first[1].values()
    # 公開の条件は JSON_TABLE を使わない（解析が重い。#5533）。
    assert "JSON_TABLE" not in first[0]
    assert len(later) == 3
    for sql, binds in later:
        # 重い範囲の条件（公開・所属・権限）は評価し直さず、決めた集合で読む。
        assert "chunk_sets_json" not in sql and "rag_knowledge_bases" not in sql
        assert "rag_wiki_documents" not in sql and "kb-a" not in binds.values()
        assert binds["wiki_set0_0"] == "set-a" and binds["wiki_fp0_0"] == "fp-a"
        # chunk の行の条件は集合で表せないので、後の読取でも当てる。
        assert ":filter_content_kind" in sql and binds["filter_content_kind"] == "table"
    # 範囲に案内が無ければ DB を読まない。
    empty = type(scope)()
    assert not await store.pages(empty)
    assert len(statements) == 4


@pytest.mark.asyncio
async def test_changed_body_is_not_returned_as_the_cached_original() -> None:
    unit = units()[0]

    class Oracle:
        async def _fetch_all(self, sql: str, binds: Any) -> Any:
            assert "rag_document_knowledge_bases" in sql and "kb-a" in binds.values()
            return [
                {
                    "chunk_id": unit.source_chunk_ids[0],
                    "document_id": unit.document_id,
                    "chunk_set_id": unit.chunk_set_id,
                    "chunk_text": unit.text + " 変更。",
                }
            ]

    page = WikiPage(
        unit=unit,
        navigation=WikiContext(
            unit_id=unit.unit_id,
            context="案内",
            possible_questions=[],
            dependencies=[],
            unresolved=[],
        ),
        input_fingerprint="input-a",
    )
    assert not await WikiStore(cast(Any, Oracle())).read_sources(
        [page], {"knowledge_base_id": "kb-a"}
    )


@pytest.mark.asyncio
async def test_persistence_rejects_a_page_that_changed_the_authoritative_unit() -> None:
    unit = units()[0]
    page = WikiPage(
        unit=unit.model_copy(update={"text": "生成された別本文"}),
        navigation=WikiContext(
            unit_id=unit.unit_id,
            context="案内",
            possible_questions=[],
            dependencies=[],
            unresolved=[],
        ),
        input_fingerprint="input-a",
    )
    with pytest.raises(ValueError, match="原文と構築対象"):
        await WikiStore(cast(Any, object())).checkpoint(
            WikiSnapshot("document-a", "source-a", (unit,)), "lease-a", [page]
        )


def _originals() -> list[dict[str, Any]]:
    return [
        {
            "chunk_id": f"source-{index}",
            "document_id": "document-a",
            "chunk_set_id": "version-a",
            "chunk_index": index,
            "chunk_text": text,
            "file_name": "synthetic.txt",
            "metadata_json": {
                "parent_chunk_id": "virtual-parent",
                "section_path": ["合成資料", "操作"],
                "parent_text": "原文にない写しは構築へ入れない。",
            },
        }
        for index, text in enumerate(
            ["前提を確認する。", "手順を実行する。", "警告と完了条件を確認する。"]
        )
    ]


class _OriginalStore:
    def __init__(self, rows: list[dict[str, Any]]) -> None:
        self.rows = rows

    async def _fetch_all(self, sql: str, binds: Any) -> Any:
        return self.rows


@pytest.mark.asyncio
async def test_virtual_parent_groups_originals_without_using_metadata_body() -> None:
    rows = _originals()
    source = await WikiStore(cast(Any, _OriginalStore(rows))).source_units("document-a")
    assert source is not None and len(source.units) == 1
    unit = source.units[0]
    assert unit.source_chunk_ids == [row["chunk_id"] for row in rows]
    assert unit.text == "\n\n".join(row["chunk_text"] for row in rows)
    assert unit.source_chunk_hashes == {
        row["chunk_id"]: fingerprint(row["chunk_text"]) for row in rows
    }
    assert unit.section_path == ["合成資料", "操作"]


@pytest.mark.asyncio
async def test_real_parent_is_used_and_virtual_parent_ids_do_not_cross_versions() -> None:
    rows = _originals()
    rows.append(
        {
            **rows[0],
            "chunk_id": "virtual-parent",
            "chunk_text": "保存された親の原文。",
            "metadata_json": {},
        }
    )
    rows.append({**rows[1], "chunk_id": "other-version", "chunk_set_id": "version-b"})
    source = await WikiStore(cast(Any, _OriginalStore(rows))).source_units("document-a")
    assert source is not None and len(source.units) == 2
    assert source.units[0].source_chunk_ids == ["virtual-parent"]
    assert source.units[1].source_chunk_ids == ["other-version"]
    assert source.units[0].unit_id != source.units[1].unit_id


@pytest.mark.asyncio
@pytest.mark.parametrize("failure", [None, "missing", "body", "document", "version"])
async def test_grouped_originals_are_read_only_when_every_binding_matches(
    failure: str | None,
) -> None:
    rows = _originals()
    store = WikiStore(cast(Any, _OriginalStore(rows)))
    snapshot = await store.source_units("document-a")
    assert snapshot is not None
    unit = snapshot.units[0]
    page = WikiPage(
        unit=unit,
        navigation=WikiContext(
            unit_id=unit.unit_id,
            context="案内",
            possible_questions=[],
            dependencies=[],
            unresolved=[],
        ),
        input_fingerprint="input-a",
    )
    if failure == "missing":
        rows.pop()
    elif failure is not None:
        key = {"body": "chunk_text", "document": "document_id", "version": "chunk_set_id"}[failure]
        rows[-1][key] = "changed"
    result = await store.read_sources([page], {"knowledge_base_id": "kb-a"})
    assert [chunk.chunk_id for chunk in result] == ([] if failure else unit.source_chunk_ids)


def test_multiple_originals_require_complete_hashes() -> None:
    unit = units()[0].model_dump()
    unit["source_chunk_ids"] = ["first", "second"]
    with pytest.raises(ValueError, match="個別のハッシュ"):
        WikiUnit.model_validate(unit)
    unit["source_chunk_hashes"] = {"first": fingerprint("本文")}
    with pytest.raises(ValueError, match="すべてのハッシュ"):
        WikiUnit.model_validate(unit)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("metadata", "text", "expected"),
    [
        ({"section_path": ["合成資料", "操作"]}, "本文。", "操作"),
        ({"xml_tree_citation_label": "合成規程 第三条"}, "本文。", "合成規程 第三条"),
        ({}, "前提を確認する。\n手順を実行する。", "前提を確認する。 手順を実行する。"),
        ({}, "あ" * 40, "あ" * 30 + "…"),
        # 表で始まる原文は、表の記法を除いた「セル / セル」にする（#7774）。
        (
            {},
            "| 係 | 担当曜日 |\n| --- | --- |\n| 受付 | 月曜 |",
            "係 / 担当曜日; 受付 / 月曜",
        ),
        ({}, f"| 係 | {'あ' * 40} |\n|:---|---:|", f"係 / {'あ' * 26}…"),
        (
            {},
            "<table><caption>当番</caption><tr><th>係</th><th>曜日</th></tr>"
            "<tr><td>受付</td><td></td></tr></table>\n\n注記。",
            "当番 係 / 曜日; 受付 注記。",
        ),
        # 表で始まらない原文・見出しや引用の位置のある原文は変えない。
        ({}, "絶対値 |x| を使う。\n| 係 | 曜日 |", "絶対値 |x| を使う。 | 係 | 曜日 |"),
        ({"section_path": ["当番 | 一覧"]}, "| 係 | 曜日 |", "当番 | 一覧"),
        ({"xml_tree_citation_label": "別表 | 一"}, "| 係 | 曜日 |", "別表 | 一"),
    ],
)
async def test_unit_title_never_falls_back_to_file_name(
    metadata: dict[str, Any], text: str, expected: str
) -> None:
    rows = [
        {
            "chunk_id": "chunk-1",
            "chunk_set_id": "version-a",
            "chunk_index": 0,
            "chunk_text": text,
            "file_name": "synthetic.json",
            "metadata_json": metadata,
        }
    ]
    source = await WikiStore(cast(Any, _OriginalStore(rows))).source_units("document-a")
    assert source is not None
    assert source.units[0].title == expected


def test_backfill_retitles_saved_pages_without_touching_guidance(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """前に構築した案内の題名を今の決め方で付け直す。案内の文は変えず、流し直しても同じ（#6244）。"""

    def page(title: str, path: list[str], text: str) -> dict[str, Any]:
        return {
            "unit": {"unit_id": title, "title": title, "section_path": path, "text": text},
            "navigation": {"context": "合成の案内"},
        }

    stale = page("synthetic.json", [], "あ" * 40)
    rows: list[dict[str, Any]] = [
        # 章節が無く、題名がファイル名のまま → 原文の冒頭。
        {"page_id": "p1", "page_json": json.dumps(stale), "metadata_json": {}},
        # 引用の位置がある → その位置。
        {
            "page_id": "p2",
            "page_json": json.dumps(stale),
            "metadata_json": {"xml_tree_citation_label": "第1条"},
        },
        # 章節の見出しが題名 → 変えない。
        {
            "page_id": "p3",
            "page_json": json.dumps(page("第一章", ["第一章"], "本文")),
            "metadata_json": {},
        },
        # 表の記法が題名に残っている → 平文（#7774）。
        {
            "page_id": "p4",
            "page_json": json.dumps(
                page("| 係 | 曜日 | | --- | --- |", [], "| 係 | 曜日 |\n| --- | --- |")
            ),
            "metadata_json": {},
        },
    ]
    for row in rows:
        title = json.loads(row["page_json"])["unit"]["title"]
        row["search_text"] = f"{title}\n\n合成の案内\n本文"
    updates: list[dict[str, Any]] = []

    def fetch_all(_: Any, sql: str, binds: dict[str, Any]) -> list[dict[str, Any]]:
        return rows if "doc" in binds else [{"document_id": "document-a"}]

    def execute(_: Any, sql: str, binds: dict[str, Any], **__: Any) -> None:
        updates.append(binds)
        row = next(row for row in rows if row["page_id"] == binds["id"])
        row["page_json"], row["search_text"] = binds["page"], binds["text"]

    monkeypatch.setattr(module, "_fetch_all", fetch_all)
    monkeypatch.setattr(module, "_execute", execute)
    monkeypatch.setattr(module, "_json_input_sizes", lambda *names: {})
    connection = SimpleNamespace(commit=lambda: None)

    module.backfill_unit_titles(connection)

    excerpt = "あ" * 30 + "…"
    assert [(u["id"], json.loads(u["page"])["unit"]["title"]) for u in updates] == [
        ("p1", excerpt),
        ("p2", "第1条"),
        ("p4", "係 / 曜日"),
    ]
    assert updates[0]["text"] == f"{excerpt}\n\n合成の案内\n本文"
    assert json.loads(updates[0]["page"])["navigation"] == stale["navigation"]
    module.backfill_unit_titles(connection)
    assert len(updates) == 3
