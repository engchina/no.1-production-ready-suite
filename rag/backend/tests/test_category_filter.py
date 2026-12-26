"""分類の複数選択（同じ段はどれか、段の間はすべて）と、分類の一括の変更・一覧の並べ替え（#7271）。

SQL の条件は `_classification_where` だけで作り、ベクトル・字句・Wiki・Graph の検索が共通で使う。
形は DB 無しで、当たる文書は実 Oracle で確かめる（未到達なら oracle_db fixture が skip する）。
決定 D-7271（docs/decisions/D-7271-category-multi-select.md）を確かめる。
名前の完全一致は D-7071 を保つ。
"""

from __future__ import annotations

import json
from collections.abc import Sequence
from dataclasses import replace
from datetime import date
from typing import Any
from unittest.mock import AsyncMock, Mock
from uuid import uuid4

import pytest
from pr_backend_core.observability.audit_target import AuditTarget
from pydantic import ValidationError

from app.api.routes import document_categories as categories_route
from app.api.routes import documents as documents_route
from app.clients.graph_authorized import classified_documents
from app.clients.oracle import OracleClient, _classification_where, _executemany
from app.clients.wiki_graph_store import WikiGraphStore
from app.clients.wiki_store import WikiStore
from app.main import app
from app.mcp.tools import SearchInput
from app.rag import graph_lookup as lookup
from app.rag.request_context import (
    current_audit_request_context,
    reset_audit_request_context,
    set_audit_request_context,
)
from app.schemas.classification import (
    MAX_CATEGORY_FILTER_VALUES,
    category_filter_label,
    format_category_filter,
    parse_category_filter,
)
from app.schemas.document import DocumentClassification, DocumentListSort
from app.schemas.graph_search import GraphSearchRequest
from app.schemas.search import SearchRequest, normalize_search_filters
from app.schemas.wiki_graph import WikiSearchQuery
from tests import test_document_summary_oracle as summary_documents
from tests.support import AsgiTestClient
from tests.test_document_summary_oracle import _EMBEDDING, _indexed_document
from tests.test_wiki_graph_store_oracle import _publish

client = AsgiTestClient(app)


def paths(*values: Sequence[str]) -> str:
    return json.dumps([list(value) for value in values], ensure_ascii=False)


# ---------------------------------------------------------------------------
# 値の形
# ---------------------------------------------------------------------------


def test_one_name_keeps_the_same_condition_as_before() -> None:
    """従来の 1 値の `filters` は、値も SQL も変わらない。"""
    filters = normalize_search_filters({"large_category": " 経理 ", "middle_category": "申請"})
    assert filters == {"large_category": "経理", "middle_category": "申請"}
    clauses, binds = _classification_where(filters, effective_period=False)
    assert clauses == [
        "JSON_VALUE(d.classification, '$.large_category') = :filter_large_category",
        "JSON_VALUE(d.classification, '$.middle_category') = :filter_middle_category",
    ]
    assert binds == {"filter_large_category": "経理", "filter_middle_category": "申請"}
    # 画面の送る 1 つの大分類（名前の並び）も同じ条件になる。
    assert _classification_where({"large_category": paths(["経理"])}, effective_period=False) == (
        clauses[:1],
        {"filter_large_category": "経理"},
    )


def test_values_are_normalized_and_deduplicated() -> None:
    value = '["１０_業務Ａ", ["10_業務A"], " 経理 ", ""]'
    assert parse_category_filter("large_category", value) == [("10_業務A",), ("経理",)]
    assert format_category_filter([("経理",)]) == "経理"
    assert format_category_filter([]) == ""
    assert category_filter_label("middle_category", paths(["経理", "申請"], ["人事", "申請"])) == (
        "経理 > 申請、人事 > 申請"
    )


@pytest.mark.parametrize("name", ["[社外秘] 規程", "[]", "[1]"])
def test_a_name_that_starts_with_a_bracket_is_still_a_name(name: str) -> None:
    filters = normalize_search_filters({"large_category": name})
    assert parse_category_filter("large_category", filters["large_category"]) == [(name,)]


@pytest.mark.parametrize(
    "value",
    [
        paths(["経理", "申請", "旅費"]),  # 中分類に 3 段
        paths(["経理", ""]),
        '[["経理", 1]]',
        json.dumps([str(index) for index in range(MAX_CATEGORY_FILTER_VALUES + 1)]),
    ],
)
def test_invalid_conditions_are_rejected_at_every_entry(value: str) -> None:
    filters = {"middle_category": value}
    with pytest.raises(ValidationError):
        SearchRequest(query="合成の質問", filters=filters)
    with pytest.raises(ValidationError):
        WikiSearchQuery.model_validate({"question": "合成の質問", "filters": filters})
    with pytest.raises(ValidationError):
        GraphSearchRequest.model_validate({"profile_id": "p", "filters": filters})
    assert client.post(
        "/api/chat/conversations/none/messages/stream", json={"content": "合成", "filters": filters}
    ).status_code in {404, 422}


def test_only_categories_narrow_the_wiki_graph_and_chat_searches() -> None:
    """分類のほかの条件（文書の範囲など）は、画面の分類の欄からは受けない。"""
    for other in ({"document_id": "d"}, {"knowledge_base_id": "kb"}, {"as_of": "2026-01-01"}):
        with pytest.raises(ValidationError):
            WikiSearchQuery.model_validate({"question": "合成の質問", "filters": other})


def test_mcp_accepts_one_name_and_a_list() -> None:
    one = SearchInput.model_validate({"query": "合成", "filters": {"large_category": "経理"}})
    many = SearchInput.model_validate(
        {"query": "合成", "filters": {"large_category": ["経理", "人事"]}}
    )
    assert SearchRequest(query="合成", filters=one.filters).filters == {"large_category": "経理"}
    assert parse_category_filter(
        "large_category",
        SearchRequest(query="合成", filters=many.filters).filters["large_category"],
    ) == [("経理",), ("人事",)]


# ---------------------------------------------------------------------------
# Graph（合成の Graph の上で、分類に合うファイルだけに絞る）
# ---------------------------------------------------------------------------


def test_graph_counts_and_nodes_stay_inside_the_categories(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def node(*documents: str) -> Mock:
        return Mock(documents=set(documents))

    graph = Mock(
        nodes={1: node("a"), 2: node("b"), 3: node("c"), 4: node("c")},
        edges=[(1, 3)],
        files={"a": "a.txt", "b": "b.txt", "c": "c.txt"},
        build_id="build",
    )
    monkeypatch.setattr(lookup, "readable_graph", lambda _conn, _kb: graph)

    def shown(documents: set[str], classified: set[str] | None) -> tuple[set[int], set[str]]:
        found = lookup.overview(Mock(), ["kb"], 100, documents, classified)
        return found.only.get("kb", set()), {file.id for file in found.files}

    assert shown(set(), None) == ({1, 2, 3, 4}, {"a", "b", "c"})
    # 分類に合うファイルのノードと、直接つながるノード。選べるファイルは分類の中だけ。
    assert shown(set(), {"a", "b"}) == ({1, 2, 3}, {"a", "b"})
    # ファイルの選択とは両方に合うものだけ。
    assert shown({"b", "c"}, {"a", "b"}) == ({2}, {"a", "b"})
    assert shown({"c"}, {"a"}) == (set(), {"a"})
    assert shown(set(), set()) == (set(), set())


# ---------------------------------------------------------------------------
# 分類の外の文書・一括の変更（API）
# ---------------------------------------------------------------------------


def test_outside_documents_are_the_ones_that_do_not_match(monkeypatch: pytest.MonkeyPatch) -> None:
    oracle = Mock(accessible_document_ids=AsyncMock(return_value={"a"}))
    monkeypatch.setattr(categories_route, "OracleClient", lambda: oracle)
    body = {"document_ids": ["a", "b"], "filters": {"large_category": '["経理","人事"]'}}
    response = client.post("/api/document-categories/outside", json=body)
    assert response.json()["data"] == {"document_ids": ["b"]}
    oracle.accessible_document_ids.assert_awaited_once_with(
        ["a", "b"], categories={"large_category": '["経理","人事"]'}
    )


def _bulk(monkeypatch: pytest.MonkeyPatch, *, exists: bool, updated: set[str]) -> AsyncMock:
    change = AsyncMock(return_value=updated)
    monkeypatch.setattr(
        documents_route, "OracleClient", lambda: Mock(change_document_categories=change)
    )
    monkeypatch.setattr(
        documents_route,
        "DocumentCategoryStore",
        lambda: Mock(path_exists=AsyncMock(return_value=exists)),
    )
    return change


def _audited(monkeypatch: pytest.MonkeyPatch) -> AuditTarget:
    """一括の変更が監査ログに渡した対象と結果を写す。"""
    target = AuditTarget()

    def record(*, name: str | None = None, failed: bool | None = None) -> None:
        target.target_name = target.target_name if name is None else name
        target.failed = target.failed if failed is None else failed

    monkeypatch.setattr(documents_route, "set_audit_target", record)
    return target


def test_bulk_change_returns_the_result_of_each_document(monkeypatch: pytest.MonkeyPatch) -> None:
    change = _bulk(monkeypatch, exists=True, updated={"a"})
    audited = _audited(monkeypatch)
    body = {"document_ids": ["a", "hidden", "a"], "large_category": " 経理 ", "middle_category": ""}
    data = client.post("/api/documents/classifications/bulk", json=body).json()["data"]
    assert (data["updated_count"], data["rejected_count"]) == (1, 1)
    assert data["items"][0]["updated"] is True
    # 見る権限の無い文書は、無い文書と同じ理由にする。
    assert data["items"][1] == {
        "document_id": "hidden",
        "updated": False,
        "reason": "not_found",
        "message": "ドキュメントが見つかりません。",
    }
    change.assert_awaited_once_with(
        ["a", "hidden"],
        {"large_category": "経理", "middle_category": None, "small_category": None},
    )
    # 監査には分類と件数を残す。1 件でも変えたら成功。
    assert (audited.target_name, audited.failed) == ("経理（2 件）", False)
    # どの文書も変えられなければ失敗にする。
    _bulk(monkeypatch, exists=True, updated=set())
    client.post("/api/documents/classifications/bulk", json=body)
    assert audited.failed


def test_bulk_change_to_an_unknown_category_changes_nothing(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    change = _bulk(monkeypatch, exists=False, updated=set())
    audited = _audited(monkeypatch)
    body = {"document_ids": ["a", "b"], "large_category": "一覧に無い分類"}
    data = client.post("/api/documents/classifications/bulk", json=body).json()["data"]
    assert (data["updated_count"], data["rejected_count"]) == (0, 2)
    assert {item["reason"] for item in data["items"]} == {"category_not_found"}
    assert {item["message"] for item in data["items"]} == {"選んだ分類が分類の一覧にありません。"}
    change.assert_not_awaited()
    assert (audited.target_name, audited.failed) == ("一覧に無い分類（2 件）", True)


# ---------------------------------------------------------------------------
# 実 Oracle
# ---------------------------------------------------------------------------

# 印 → 分類。「申請」は 2 つの大分類の下にある。
_DOCUMENTS = {
    "経理申請": ("経理", "申請", None),
    "経理規程": ("経理", "規程", None),
    "人事申請": ("人事", "申請", None),
    "人事規程": ("人事", "規程", "旅費"),
    "総務": ("総務", None, None),
    "なし": (None, None, None),
}
_CASES: list[tuple[dict[str, str], set[str]]] = [
    ({"large_category": "経理"}, {"経理申請", "経理規程"}),
    ({"middle_category": "申請"}, {"経理申請", "人事申請"}),
    # 同じ段はどれか。
    ({"large_category": '["経理","総務"]'}, {"経理申請", "経理規程", "総務"}),
    # 段をまたぐと両方。
    (
        {"large_category": '["経理","人事"]', "middle_category": "規程"},
        {"経理規程", "人事規程"},
    ),
    # 親からの並びは、同じ名前の別の中分類を混ぜない。
    (
        {"large_category": '["経理","人事"]', "middle_category": '[["経理","申請"]]'},
        {"経理申請"},
    ),
    (
        {"middle_category": '[["経理","規程"],["人事","申請"]]'},
        {"経理規程", "人事申請"},
    ),
    ({"small_category": '[["人事","規程","旅費"],["経理","規程","旅費"]]'}, {"人事規程"}),
    ({"large_category": '["経","一覧に無い分類"]'}, set()),
]


async def _classified_documents(
    monkeypatch: pytest.MonkeyPatch, oracle: OracleClient, kb: str
) -> dict[str, str]:
    """分類を付けた、索引と Wiki の案内がある文書（ID → 印）。"""
    marks: dict[str, str] = {}
    body = summary_documents._body_chunks
    for mark, (large, middle, small) in _DOCUMENTS.items():
        # 同じ本文は検索で 1 件にまとまるので、文書ごとに変える。
        monkeypatch.setattr(
            summary_documents,
            "_body_chunks",
            lambda mark=mark: [replace(chunk, text=f"{mark}の{chunk.text}") for chunk in body()],
        )
        did, _, _ = await _indexed_document(oracle, knowledge_base_id=kb, token=uuid4().hex[:12])
        await oracle.save_document_classification(
            did,
            DocumentClassification(
                large_category=large, middle_category=middle, small_category=small
            ),
        )
        await _publish(WikiStore(oracle), did, "架空の装置 A の点検の案内。")
        marks[did] = mark
    return marks


@pytest.mark.usefixtures("oracle_db")
async def test_every_search_route_uses_the_same_category_condition_on_real_oracle(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """ベクトル・字句・Wiki（意味と字句）・Graph で、同じ条件に同じ文書が当たる。"""
    oracle = OracleClient()
    kb = await oracle.create_knowledge_base(name=f"category-{uuid4().hex[:12]}")
    marks = await _classified_documents(monkeypatch, oracle, kb.id)
    wiki, graph = WikiStore(oracle), WikiGraphStore(oracle)

    async def found(filters: dict[str, str]) -> dict[str, set[str]]:
        scope = {"knowledge_base_id": kb.id, **normalize_search_filters(filters)}
        categories = normalize_search_filters(filters)
        pages = await wiki.pages(await wiki.resolve(dict(scope)), query_vector=_EMBEDDING)
        words = await graph.search(kb.id, "点検", offset=0, limit=100, filters=categories)
        inside = await oracle._run_transaction(lambda conn: classified_documents(conn, categories))
        routes = {
            "vector": {c.document_id for c in await oracle.vector_search(_EMBEDDING, 100, scope)},
            "keyword": {c.document_id for c in await oracle.keyword_search("点検", 100, scope)},
            "wiki_vector": {page.unit.document_id for page in pages},
            "wiki_keyword": {item["document_id"] for item in words["items"]},
            "graph": (set(marks) if inside is None else inside) & set(marks),
            "outside": await oracle.accessible_document_ids(list(marks), categories=categories),
        }
        return {route: {marks[did] for did in ids} for route, ids in routes.items()}

    for filters, expected in [({}, set(_DOCUMENTS)), *_CASES]:
        assert await found(filters) == dict.fromkeys(
            ("vector", "keyword", "wiki_vector", "wiki_keyword", "graph", "outside"), expected
        ), filters


@pytest.mark.usefixtures("oracle_db")
async def test_bulk_change_keeps_the_period_and_skips_unreadable_documents_on_real_oracle() -> None:
    oracle = OracleClient()
    token = uuid4().hex[:12]
    documents = [
        await oracle.create_document(
            file_name=f"bulk-{token}-{index}.txt",
            object_storage_path=f"local://bulk/{token}/{index}.txt",
            content_type="text/plain",
        )
        for index in range(3)
    ]
    changed, same, hidden = (document.id for document in documents)
    period = {"effective_from": date(2026, 4, 1), "effective_to": date(2027, 4, 1)}
    await oracle.save_document_classification(
        changed, DocumentClassification(large_category="経理", small_category=None, **period)
    )
    await oracle.save_document_classification(same, DocumentClassification(large_category="人事"))
    before = {item.id: item for item in await oracle.list_documents(query=token, limit=10)}

    token_context = set_audit_request_context(
        replace(current_audit_request_context(), allowed_document_ids=frozenset({changed, same}))
    )
    try:
        updated = await oracle.change_document_categories(
            [changed, same, hidden, "missing"],
            {"large_category": "人事", "middle_category": None, "small_category": None},
        )
    finally:
        reset_audit_request_context(token_context)

    assert updated == {changed, same}
    after = {item.id: item for item in await oracle.list_documents(query=token, limit=10)}
    assert after[changed].classification == DocumentClassification(large_category="人事", **period)
    assert after[hidden].classification is None
    # 更新日時は、変わった文書だけが進む。
    old, new = before[changed].updated_at, after[changed].updated_at
    assert old and new and new > old
    assert after[same].updated_at == before[same].updated_at
    assert after[hidden].updated_at == before[hidden].updated_at

    # 分類を外しても有効期間は残る。
    await oracle.change_document_categories([changed, same], dict.fromkeys(("large_category",)))
    after = {item.id: item for item in await oracle.list_documents(query=token, limit=10)}
    assert after[changed].classification == DocumentClassification(**period)
    assert after[same].classification is None
    # 表記をそろえる CLI の書き込みも、更新日時を進める。
    old = after[same].updated_at
    await oracle.update_document_classification_for_normalization(same, {"large_category": "経理"})
    after = {item.id: item for item in await oracle.list_documents(query=token, limit=10)}
    new = after[same].updated_at
    assert old and new and new > old


@pytest.mark.usefixtures("oracle_db")
async def test_every_sort_holds_across_pages_on_real_oracle() -> None:
    """どの列・向きでも、ページをつないだ順が全体の順になり、全件選択の ID も同じ順になる。"""
    oracle = OracleClient()
    token = uuid4().hex[:12]
    rows: list[tuple[str, str | None, int | None]] = [
        ("10", "2_経理", 300),
        ("2", "10_経理", 100),
        ("あ", None, 200),
        ("30", "2_経理", 100),
        ("3", None, None),
    ]
    marks: dict[str, str] = {}
    for name, large, size in rows:
        document = await oracle.create_document(
            file_name=f"{name}_{token}.txt",
            object_storage_path=f"local://sort/{token}/{name}.txt",
            content_type="text/plain",
            file_size_bytes=size,
        )
        marks[document.id] = name
        if large:
            await oracle.save_document_classification(
                document.id, DocumentClassification(large_category=large)
            )
    # アップロード日時は秒の単位なので、順が決まるように 1 分ずつずらす。
    await oracle._run_transaction(
        lambda conn: _executemany(
            conn,
            """UPDATE rag_documents SET uploaded_at = uploaded_at - NUMTODSINTERVAL(:back, 'MINUTE')
            WHERE document_id = :document_id""",
            [{"back": 9 - index, "document_id": key} for index, key in enumerate(marks)],
        )
    )
    # 最後に触った文書が「更新日時」の先頭になる。
    first = next(key for key, name in marks.items() if name == "10")
    await oracle.change_document_categories([first], {"middle_category": "申請"})

    async def order(sort: DocumentListSort, descending: bool) -> list[str]:
        pages: list[str] = []
        for offset in range(0, len(rows), 2):
            page = await oracle.list_documents(
                query=token, limit=2, offset=offset, sort=sort, descending=descending
            )
            pages += [document.id for document in page]
        ids, total = await oracle.list_document_ids(
            query=token, limit=100, sort=sort, descending=descending
        )
        assert ids == pages and total == len(rows)
        return [marks[document_id] for document_id in pages]

    assert await order(DocumentListSort.FILE_NAME, False) == ["2", "3", "10", "30", "あ"]
    assert await order(DocumentListSort.FILE_NAME, True) == ["あ", "30", "10", "3", "2"]
    # 値の無い文書は、向きによらず最後（同じ値はファイル名の順）。
    assert await order(DocumentListSort.CATEGORY, False) == ["10", "30", "2", "3", "あ"]
    assert await order(DocumentListSort.CATEGORY, True) == ["2", "10", "30", "3", "あ"]
    assert (await order(DocumentListSort.SIZE, False))[:4] == ["2", "30", "あ", "10"]
    assert (await order(DocumentListSort.SIZE, True))[:4] == ["10", "あ", "2", "30"]
    assert await order(DocumentListSort.UPLOADED_AT, False) == [name for name, *_ in rows]
    assert await order(DocumentListSort.UPLOADED_AT, True) == [name for name, *_ in rows][::-1]
    assert (await order(DocumentListSort.UPDATED_AT, True))[0] == "10"

    async def named(query: str) -> set[Any]:
        return {marks.get(document.id) for document in await oracle.list_documents(query=query)}

    # 検索欄は、ファイル名のほかに分類の名前にも当たる。
    assert {"10", "30"} <= await named("2_経理")
    assert "あ" not in await named("2_経理")
