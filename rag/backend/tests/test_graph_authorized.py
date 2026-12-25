"""公開中の KB と読める原文の積集合。順位付けより前に不可視の経路を落とす。"""

import re
from hashlib import sha256
from pathlib import Path
from unittest.mock import Mock

import pytest

from app.clients import graph_authorized as auth
from app.clients.oracle_read_stats import rows_per_round_trip
from app.rag.graph_build_config import EntityType, GraphBuildConfig, GraphDisplayConfig
from app.rag.request_context import (
    AuditRequestContext,
    reset_audit_request_context,
    set_audit_request_context,
)
from app.schemas.graph_config import GraphConfigData


def _row(item_id: int, **changes: object) -> dict[str, object]:
    return {
        "item_id": item_id,
        "ref_count": 1,
        "type_id": None,
        "type_name": "合成型",
        "title": "合成名",
        "document_id": "d",
        "chunk_set_id": "v",
        "chunk_id": "c",
        "chunk_text": "合成原文",
        "chunk_index": 0,
        "element_ids": "[]",
        "metadata_json": {},
        "row_id": 1,
        "chunk_pk": 1,
        "text_sha256": sha256("合成原文".encode()).hexdigest(),
        **changes,
    }


@pytest.fixture
def db(monkeypatch: pytest.MonkeyPatch) -> Mock:
    data = Mock()
    config = GraphConfigData(
        config=GraphBuildConfig(schema_version=1, mode="automatic"),
        display=GraphDisplayConfig(),
        revision=1,
        display_revision=1,
    )
    data.head.return_value = {
        "name": "合成 KB",
        "build_id": "b",
        "generation": 1,
        "revision": 1,
        "latest_revision": 1,
        "config_json": config.model_dump_json(),
        "config_digest": config.config.digest,
    }
    monkeypatch.setattr(auth, "_head", data.head)
    monkeypatch.setattr(auth, "_rows", data.rows)
    return data


@pytest.mark.parametrize(
    "changed",
    [
        {"document_id": None},
        {"chunk_text": "変更後"},
        {"metadata_json": {"nav_summary": True}},
        {"element_ids": '["unmatched"]'},
        {"metadata_json": {"chunk_set_id": "other"}},
        {"chunk_pk": None},
    ],
)
def test_hidden_or_changed_source_hides_aggregate_and_incident_edges(
    db: Mock, changed: dict[str, object]
) -> None:
    db.rows.side_effect = [
        [_row(1), _row(2, ref_count=2), _row(2, ref_count=2, **changed), _row(3)],
        [
            _row(11, source_id=1, target_id=2),
            _row(12, source_id=2, target_id=3),
            _row(13, source_id=1, target_id=3),
            _row(14, source_id=1, target_id=3, **changed),
        ],
    ]
    graph = auth.load_authorized_graph(Mock(), knowledge_base_ids=["a", "a"])
    assert not graph.partial
    assert [n.item_id for n in graph.nodes] == [1, 3]
    assert [e.item_id for e in graph.edges] == [13]
    assert graph.edges[0].evidence[0].text == "合成原文"
    assert db.rows.call_count == 2
    assert db.rows.call_args.kwargs["node_ids"] == (1, 3)


def test_empty_scope_does_not_query(db: Mock) -> None:
    assert auth.load_authorized_graph(Mock(), knowledge_base_ids=[]) == auth.AuthorizedGraph(
        (), (), False
    )
    db.head.assert_not_called()


def test_each_kb_keeps_its_identity_and_excludes_stale_or_missing_versions(db: Mock) -> None:
    head = db.head.return_value
    db.head.side_effect = [head, head, head, head, None, head, {**head, "generation": 2}]
    db.rows.side_effect = [[_row(1)], []] * 3
    graph = auth.load_authorized_graph(Mock(), knowledge_base_ids=["a", "missing", "moved", "b"])
    assert graph.partial
    assert [(n.knowledge_base_id, n.item_id) for n in graph.nodes] == [("a", 1), ("b", 1)]


def test_inaccessible_profile_never_degrades_to_global_scope(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(auth, "_fetch_one", Mock(return_value=None))
    all_rows = Mock()
    monkeypatch.setattr(auth, "_fetch_all", all_rows)
    with pytest.raises(KeyError):
        auth.get_profile_scope(Mock(), "missing")
    all_rows.assert_not_called()


def test_color_changes_without_rebuilding_the_published_graph(db: Mock) -> None:
    entity = EntityType(id="entity", name="実体")
    current = GraphConfigData(
        config=GraphBuildConfig(schema_version=1, mode="guided", entity_types=(entity,)),
        display=GraphDisplayConfig(roles=(("entity", "detail"),)),
        revision=2,
        display_revision=1,
    )
    db.head.return_value.update(
        latest_revision=2,
        latest_digest=current.config.digest,
        latest_json=current.model_dump_json(),
    )
    db.rows.side_effect = [[_row(1, type_id="entity")], []]
    graph = auth.load_authorized_graph(Mock(), knowledge_base_ids=["a"])
    assert graph.nodes[0].color_role == "detail"
    assert graph.nodes[0].build_id == "b"


def test_default_budget_reads_every_relation_of_a_small_knowledge_base(db: Mock) -> None:
    # 原文 3 万文字ほどの KB でも、実体の後に読む関係が欠けない（#7020）。
    nodes = [_row(i) for i in range(1, 1601)]
    edges = [_row(i, source_id=1, target_id=2) for i in range(1, 1601)]

    def fetch(
        *_args: object, edge: bool, remaining: int, **_kwargs: object
    ) -> list[dict[str, object]]:
        return (edges if edge else nodes)[:remaining]

    db.rows.side_effect = fetch
    graph = auth.load_authorized_graph(Mock(), knowledge_base_ids=["a"])
    assert not graph.partial
    assert (len(graph.nodes), len(graph.edges)) == (1600, 1600)


def test_management_reads_share_the_search_budget() -> None:
    # 図に出た項目を管理の画面でも開けるように、上限の値を書き分けない（#7020）。
    for path in Path(auth.__file__).parent.glob("graph_*.py"):
        assert not re.search(r"_Budget\([1-9]", path.read_text(encoding="utf-8")), path.name


def test_budget_is_shared_and_a_split_item_is_never_visible(db: Mock) -> None:
    db.rows.side_effect = [[_row(1)], [_row(2)], [_row(3, ref_count=2)]]
    graph = auth.load_authorized_graph(
        Mock(), knowledge_base_ids=["a", "b", "c"], max_evidence_rows=3
    )
    assert graph.partial
    assert [(n.knowledge_base_id, n.item_id) for n in graph.nodes] == [("a", 1), ("b", 2)]
    assert [c.kwargs["remaining"] for c in db.rows.call_args_list] == [1, 1, 1]
    assert db.head.call_count == 6


@pytest.mark.parametrize("edge", [True, False])
def test_sql_filters_member_source_tenant_and_version_before_budget(
    monkeypatch: pytest.MonkeyPatch, edge: bool
) -> None:
    round_trips: list[int | None] = []

    def read(*_: object) -> list[dict[str, object]]:
        round_trips.append(rows_per_round_trip())
        return []

    fetch = Mock(side_effect=read)
    monkeypatch.setattr(auth, "_fetch_all", fetch)
    token = set_audit_request_context(
        AuditRequestContext(
            user_uuid="actor",
            tenant_id_hash="a" * 64,
            allowed_knowledge_base_ids=frozenset({"A"}),
            allowed_document_ids=frozenset({"doc"}),
        )
    )
    try:
        auth._rows(Mock(), "A", "build", {}, edge=edge, remaining=7, node_ids=(1, 2))
    finally:
        reset_audit_request_context(token)
    assert round_trips == [1000]
    _, sql, binds = fetch.call_args.args
    assert binds["tenant_id_hash"] == "a" * 64 and binds["access_knowledge_base_id_0"] == "A"
    assert binds["access_document_id_0"] == "doc" and binds["row_limit"] == 7
    for alias in ("d", "member_doc"):
        assert f"{alias}.document_id IN (:access_document_id_0)" in sql
        assert f"{alias}.superseded_by_document_id IS NULL" in sql
        assert f"DECODE({alias}.tenant_id_hash,k.tenant_id_hash,1,0)=1" in sql
    assert "m.knowledge_base_id=k.knowledge_base_id" in sql
    # 自前の索引を持つ重複は、通常の検索と同じく自分の原文を使う（#7022）。
    assert "own_cs.document_id = member_doc.document_id" in sql
    assert "THEN member_doc.document_id ELSE member_doc.duplicate_of_document_id END" in sql
    # 所属の確認は KB の文書を先に 1 回だけ集計する。テナントの全文書に 1 件ずつ行わない（#7020）。
    assert "members AS (" in sql and "d.document_id=member_info.source_id" in sql
    assert "CROSS APPLY (" not in sql
    assert "r.chunk_set_id=e.ver" in sql and "s.is_active=1" in sql
    assert sql.index("visible_count=ref_count") < sql.index("FETCH FIRST :row_limit")


def test_hidden_edge_and_revision_during_read(db: Mock) -> None:
    db.rows.side_effect = [
        [_row(1, edit_json={"name": "訂正", "aliases": ["別名"]}), _row(2)],
        [_row(11, source_id=1, target_id=2, edit_json={"hidden": True})],
    ]
    graph = auth.load_authorized_graph(Mock(), knowledge_base_ids=["a"])
    # 旧形式の別名は訂正画面には残すが、出典が確定するまでは検索に使わない。
    assert graph.nodes[0].title == "訂正" and graph.nodes[0].aliases == ()
    assert not graph.edges
    head = db.head.return_value
    db.head.side_effect = [dict(head, edit_count=1), dict(head, edit_count=2)]
    db.rows.side_effect = [[_row(1)], []]
    graph = auth.load_authorized_graph(Mock(), knowledge_base_ids=["a"])
    assert not graph.nodes and graph.partial


def test_direction_uses_published_type_and_current_edit(db: Mock) -> None:
    from app.rag.graph_build_config import RelationType

    settings = GraphConfigData(
        config=GraphBuildConfig(
            schema_version=1,
            mode="guided",
            entity_types=(EntityType(id="n", name="合成型"),),
            relation_types=(
                RelationType(id="r", name="相互", directed=False),
                RelationType(id="s", name="一方向"),
            ),
        ),
        display=GraphDisplayConfig(),
        revision=1,
        display_revision=1,
    )
    db.head.return_value.update(
        config_json=settings.model_dump_json(), config_digest=settings.config.digest
    )
    db.rows.side_effect = [
        [_row(1), _row(2)],
        [
            _row(1, source_id=1, target_id=2, type_id="r"),
            _row(2, source_id=1, target_id=2, type_id="r", edit_json='{"type_id":"s"}'),
            _row(
                3,
                source_id=1,
                target_id=2,
                type_id="s",
                edit_json='{"type_id":"r"}',
                edge_origin="manual",
            ),
            _row(4, source_id=1, target_id=2),
        ],
    ]
    graph = auth.load_authorized_graph(Mock(), knowledge_base_ids=["a"])
    assert [(e.directed, e.manual) for e in graph.edges] == [
        (False, False),
        (True, False),
        (False, True),
        (True, False),
    ]


@pytest.mark.parametrize("enabled", [True, False])
def test_normalization_uses_the_published_config_and_respects_splits(
    db: Mock, enabled: bool
) -> None:
    head = db.head.return_value
    for revision, active, prefix in [(1, enabled, "config_"), (2, not enabled, "latest_")]:
        data = GraphConfigData(
            config=GraphBuildConfig(schema_version=1, mode="automatic", normalize_entities=active),
            display=GraphDisplayConfig(),
            revision=revision,
            display_revision=1,
        )
        head.update(
            {prefix + "json": data.model_dump_json(), prefix + "digest": data.config.digest}
        )
    head["latest_revision"] = 2
    rows = [_row(1), _row(2, edit_json={"merge_into": None})]
    db.rows.side_effect = [rows, []] * 2
    graph = auth.load_authorized_graph(Mock(), knowledge_base_ids=["a"])
    assert [n.normalize_mention for n in graph.nodes] == [enabled, False]
    original = auth._read(Mock(), "a", {}, auth._Budget(20), original=True)
    assert not any(n.normalize_mention for n in original.nodes)


def test_proven_aliases_are_separated_and_checked_again(db: Mock) -> None:
    from app.rag.graph_search import _id

    db.rows.side_effect = [[_row(1)], []]
    node = auth.load_authorized_graph(Mock(), knowledge_base_ids=["a"]).nodes[0]
    key = _id(node, "s", "d", "v", "c")
    edit = {
        "aliases": ["合成", "原文"],
        "alias_proofs": [
            {"value": "合成", "scope": "kb", "source_id": key, "start": 0},
            {"value": "原文", "scope": "document", "source_id": key, "start": 2},
        ],
    }
    db.rows.side_effect = [[_row(1, edit_json=edit)], []]
    node = auth.load_authorized_graph(Mock(), knowledge_base_ids=["a"]).nodes[0]
    assert node.aliases == ("合成",) and node.document_aliases == (("d", "原文"),)
    db.rows.side_effect = [
        [
            _row(
                1,
                edit_json=edit,
                chunk_text="更新本文",
                text_sha256=sha256("更新本文".encode()).hexdigest(),
            )
        ],
        [],
    ]
    node = auth.load_authorized_graph(Mock(), knowledge_base_ids=["a"]).nodes[0]
    assert not node.aliases and not node.document_aliases


@pytest.mark.parametrize("scope", ["A", None])
async def test_published_description_ranges_are_exclusive_to_current_ui_results(
    db: Mock, monkeypatch: pytest.MonkeyPatch, scope: str | None
) -> None:
    from collections.abc import Callable

    from app.api.routes import graph_search as routes
    from app.rag.graph_search import search_graph
    from app.schemas.common import ApiResponse
    from app.schemas.graph_search import GraphSearchRequest, GraphSearchResult

    raw = "𠮷の合成原文"
    node = _row(
        1,
        chunk_text=raw,
        text_sha256=sha256(raw.encode()).hexdigest(),
        edit_json={"description": "合成原文"},
    )
    other = _row(2, chunk_id="other", edit_json={"description": "出典にない記述"})
    edge = _row(3, chunk_id="edge", source_id=1, target_id=2, edit_json={"description": "原文"})

    async def read(
        operation: Callable[[Mock], GraphSearchResult], timeout: float | None = None
    ) -> ApiResponse[GraphSearchResult]:
        return ApiResponse(data=operation(db))

    monkeypatch.setattr(routes, "_read", read)
    monkeypatch.setattr(routes, "_resolve", lambda *_: ["A"])
    db.rows.side_effect = [[node, other], [edge]] * 3
    req = GraphSearchRequest(mode="browse", profile_id=None if scope else "p")
    graph = auth.load_authorized_graph(db, knowledge_base_ids=["A"])
    plain = search_graph(graph, req)
    assert not plain.description_ranges
    result = (await routes._explore(req, "search", scope)).data
    assert result is not None
    assert "出典にない記述" not in result.model_dump_json()
    assert set(result.description_ranges) == {result.nodes[0].id, result.edges[0].id}
    sources = {ref.id: ref.text for ref in result.evidence}
    for span in result.description_ranges.values():
        assert sources[span.source_id][span.start : span.end] in ("合成原文", "原文")
    assert result.description_ranges[result.nodes[0].id].start == 2
    assert not routes._details(graph, plain.model_copy(update={"evidence": []})).description_ranges
    assert not routes._details(graph, plain.model_copy(update={"partial": True})).description_ranges

    # 読み出し中に訂正が取り消された場合、名前と型が同じでも旧版を返さない。
    db.rows.side_effect = [[node, other], [edge], [{**node, "edit_json": None}, other], [edge]]
    with pytest.raises(KeyError):
        await routes._explore(req, "search", scope)


@pytest.mark.parametrize("size", [0, 1, 999, 1000, 1001, 1999])
def test_both_endpoints_use_one_bound_list_before_row_limit(
    monkeypatch: pytest.MonkeyPatch, size: int
) -> None:
    import json

    fetch = Mock(return_value=[])
    monkeypatch.setattr(auth, "_fetch_all", fetch)
    ids = tuple(range(100000, 100000 + size))
    assert auth._rows(Mock(), "A", "b", {}, edge=True, remaining=1, node_ids=ids) == []
    if not ids:
        fetch.assert_not_called()
        return
    _, sql, binds = fetch.call_args.args
    assert json.loads(binds["visible_nodes_json"]) == list(ids)
    assert "100000" not in sql and sql.count(":visible_nodes_json") == 1
    for predicate in ("src.id=g.source_id", "tgt.id=g.target_id"):
        assert sql.index(predicate) < sql.index("FETCH FIRST :row_limit")


@pytest.mark.parametrize("keys", ["ab", "ba", "cba", "baac"])
def test_share_and_resume_at_the_next_source(db: Mock, keys: str) -> None:
    used = 0
    samples = {
        "a": [
            _row(1, seq=1),
            _row(2, seq=1, ref_count=2),
            _row(2, seq=2, ref_count=2, chunk_id="other"),
            _row(3, seq=1),
        ],
        "b": [_row(1, seq=1)],
        "c": [],
    }

    def fetch(
        _: object,
        kb: str,
        *args: object,
        remaining: int,
        edge: bool,
        after: tuple[int, int] | None,
        **kwargs: object,
    ) -> list[dict[str, object]]:
        nonlocal used
        if edge:
            return []
        rows = [
            r
            for r in samples[kb]
            if not after or (int(str(r["item_id"])), int(str(r["seq"]))) > after
        ][:remaining]
        used += len(rows)
        return rows

    db.rows.side_effect = fetch
    graph = auth.load_authorized_graph(Mock(), knowledge_base_ids=list(keys), max_evidence_rows=4)
    assert graph.partial and used == 4
    assert [(n.knowledge_base_id, n.item_id) for n in graph.nodes] == [("a", 1), ("a", 2), ("b", 1)]
    assert [e.chunk_id for e in graph.nodes[1].evidence] == ["c", "other"]


def test_change_while_the_unused_budget_is_returned_drops_the_projection(db: Mock) -> None:
    head = db.head.return_value
    db.head.side_effect = [head, head, head, {**head, "generation": 2}]
    db.rows.side_effect = [[_row(1, seq=1), _row(2, seq=1)], [], [], [_row(3, seq=1)], []]
    graph = auth.load_authorized_graph(Mock(), knowledge_base_ids=["a", "b"], max_evidence_rows=4)
    assert graph.partial and not graph.nodes
    assert db.rows.call_args_list[3].kwargs["after"] == (2, 1)


def test_tiny_budget_does_not_open_every_kb(db: Mock) -> None:
    db.rows.side_effect = [[], [], [_row(1, seq=1)]]
    graph = auth.load_authorized_graph(Mock(), knowledge_base_ids=list("dcba"), max_evidence_rows=1)
    assert graph.partial and [n.knowledge_base_id for n in graph.nodes] == ["b"]
    assert {c.args[1] for c in db.head.call_args_list} == {"a", "b"}


@pytest.mark.parametrize("scope", ["A", None])
async def test_source_labels_only_reach_the_current_display(
    db: Mock, monkeypatch: pytest.MonkeyPatch, scope: str | None
) -> None:
    from collections.abc import Callable
    from dataclasses import replace

    from app.api.routes import graph_search as routes
    from app.rag import graph_run_proof
    from app.rag.graph_export import ExportScope, fingerprints, select_export
    from app.rag.graph_search import search_graph
    from app.schemas.common import ApiResponse
    from app.schemas.graph_search import GraphSearchRequest, GraphSearchResult

    async def read(
        operation: Callable[[Mock], GraphSearchResult], timeout: float | None = None
    ) -> ApiResponse[GraphSearchResult]:
        return ApiResponse(data=operation(db))

    monkeypatch.setattr(routes, "_read", read)
    monkeypatch.setattr(routes, "_resolve", lambda *_: ["A"])
    a = _row(
        1,
        direct_member=1,
        document_name="合成.txt",
        chunk_index=0,
        metadata_json={"chunk_index": 45},
    )
    b = _row(2, direct_member=0, document_name="複製.txt", chunk_id="other")
    rows = [[a, b], []]
    db.rows.side_effect = rows * 3
    req = GraphSearchRequest(mode="browse", profile_id=None if scope else "p")
    graph = auth.load_authorized_graph(db, knowledge_base_ids=["A"])
    plain = search_graph(graph, req)
    response = await routes._explore(req, "search", scope)
    assert response.data
    presented = response.data
    key = next(e.id for e in presented.evidence if e.chunk_id == "c")
    assert response.model_dump()["data"]["source_labels"] == {
        key: {"file_name": "合成.txt", "chunk_index": 0}
    }
    assert "複製.txt" not in response.model_dump_json()
    assert fingerprints(plain) == presented.fingerprints
    proof = graph_run_proof.capture(presented)
    assert proof == graph_run_proof.capture(plain)
    restored = graph_run_proof.restore(graph, proof)
    exported = select_export(graph, ExportScope(format="json", items=presented.fingerprints))
    for transient in (plain, restored, exported, routes._details(graph, plain)):
        assert "合成.txt" not in transient.model_dump_json()
        assert "source_labels" not in transient.model_dump()
    assert not routes._details(replace(graph, partial=True), plain)._source_labels
    assert not routes._details(graph, plain.model_copy(update={"evidence": []}))._source_labels
    for field in ("text", "id", "kb_id", "build_id", "document_id", "chunk_set_id", "chunk_id"):
        mismatch = [ref.model_copy(update={field: "changed"}) for ref in plain.evidence]
        assert not routes._details(
            graph, plain.model_copy(update={"evidence": mismatch})
        )._source_labels
    db.rows.side_effect = [*rows, [{**a, "direct_member": 0}, b], []]
    with pytest.raises(KeyError):
        await routes._explore(req, "search", scope)


def test_inconsistent_position_or_duplicate_membership_does_not_guess_a_label(db: Mock) -> None:
    from app.api.routes import graph_search as routes
    from app.rag.graph_search import search_graph
    from app.schemas.graph_search import GraphSearchRequest

    a = _row(1, direct_member=1, document_name="合成.txt", chunk_index=0)
    for other in ({"chunk_index": 2}, {"direct_member": 0}, {"document_name": "別名.txt"}):
        db.rows.side_effect = [[a, {**a, "item_id": 2, **other}], []]
        graph = auth.load_authorized_graph(db, knowledge_base_ids=["A"])
        plain = search_graph(graph, GraphSearchRequest(mode="browse"))
        assert plain.evidence and not routes._details(graph, plain)._source_labels
    assert auth._label({"direct_member": 0, "document_name": "別名.txt", "chunk_index": 1}) is None
    for bad in (None, -1, 2**53, "1", False, 0.5):
        for path in ("dir/file.txt", r"dir\file.txt", "", "a\nb"):
            assert (
                auth._label({"direct_member": 1, "document_name": path, "chunk_index": bad}) is None
            )
