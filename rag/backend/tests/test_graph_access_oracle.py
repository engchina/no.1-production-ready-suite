"""複数 KB の公開図を実 HTTP で再取得し、ページ間の閲覧範囲の変化を確かめる。"""

import asyncio
import json
import secrets
import socket
from collections.abc import AsyncIterator
from contextlib import closing
from dataclasses import dataclass, replace
from hashlib import sha256
from typing import Any
from uuid import uuid4

import httpx
import pytest
import uvicorn
from fastapi import Depends, FastAPI

from app.api.routes.graph_search import router
from app.clients.graph_candidate import create_property_graph
from app.clients.graph_candidate_cleanup import property_graph
from app.clients.oracle import (
    OracleClient,
    OracleConnectionProtocol,
    _execute,
    _fetch_all,
    _fetch_one,
)
from app.config import get_settings
from app.rag.graph_build_config import (
    EntityType,
    GraphBuildConfig,
    GraphDisplayConfig,
    RelationType,
)
from app.rag.request_context import (
    AuditRequestContext,
    current_audit_request_context,
    reset_audit_request_context,
    set_audit_request_context,
)
from app.rag.search_answer_profile_config import SearchAnswerProfileConfig
from app.schemas.graph_config import GraphConfigData
from tests.test_answer_scope_oracle import _chunk, _indexed_document


def _publish(conn: OracleConnectionProtocol, kb: str, doc: str, title: str) -> None:
    # 抽出器の出力だけを合成し、実際に索引済みの分片と対応付ける。
    config = GraphConfigData(
        config=GraphBuildConfig(schema_version=1, mode="automatic"),
        display=GraphDisplayConfig(),
        revision=1,
        display_revision=0,
    )
    _execute(
        conn,
        """INSERT INTO rag_kb_graph_configs
    (knowledge_base_id,revision,config_digest,config_json,actor_uuid)
    VALUES (:kb,1,:digest,JSON(:payload),'fixture')""",
        {"kb": kb, "digest": config.config.digest, "payload": config.model_dump_json()},
    )
    keys = {"kb": kb, "job": uuid4().hex}
    name = f"RAG_G_{uuid4().hex[:20].upper()}"
    _execute(
        conn,
        """INSERT INTO rag_kb_graph_builds
    (knowledge_base_id,build_id,request_key,config_revision,manifest_digest,
    expected_generation,actor_uuid,state,finished_at,graph_name)
    VALUES (:kb,:job,:job,1,:digest,0,'fixture','PUBLISHED',SYSTIMESTAMP,:name)""",
        {**keys, "digest": sha256(doc.encode()).hexdigest(), "name": name},
    )
    _execute(
        conn,
        """INSERT INTO rag_kb_graph_heads
    (knowledge_base_id,build_id,generation,publisher_uuid) VALUES(:kb,:job,1,'fixture')""",
        keys,
    )
    row = _fetch_one(
        conn, "SELECT chunk_set_id,chunk_id FROM rag_chunks WHERE document_id=:doc", {"doc": doc}
    )
    assert row
    proof = [
        {
            "document_id": doc,
            "chunk_set_id": row["chunk_set_id"],
            "chunk_id": row["chunk_id"],
            "chunk_pk": 1,
            "row_id": 1,
            "element_ids": [],
            "text_sha256": sha256(title.encode()).hexdigest(),
        }
    ]
    for i in range(1, 5):
        _execute(
            conn,
            """INSERT INTO rag_kb_graph_nodes
        (knowledge_base_id,build_id,node_id,node_json) VALUES(:kb,:job,:id,JSON(:payload))""",
            {**keys, "id": i, "payload": json.dumps({"title": f"{title}-{i}", "evidence": proof})},
        )
    _execute(
        conn,
        """INSERT INTO rag_kb_graph_edges
    (knowledge_base_id,build_id,edge_id,source_id,target_id,edge_json)
    VALUES(:kb,:job,1,1,2,JSON(:payload))""",
        {**keys, "payload": json.dumps({"type_name": "合成関係", "evidence": proof})},
    )
    # 公式の関数が作る表の代わり。つながりの定義は、構築と同じものを使う。
    _execute(
        conn,
        f"""CREATE TABLE "AI$GRAPH$ENT_{name}" AS SELECT node_id AS entity_id,
        JSON_VALUE(node_json,'$.title') AS entity_title,CAST(NULL AS VARCHAR2(100)) AS entity_type
        FROM rag_kb_graph_nodes WHERE knowledge_base_id='{kb}'""",
        {},
    )
    _execute(
        conn,
        f"""CREATE TABLE "AI$GRAPH$REL_{name}" AS SELECT edge_id AS relationship_id,
        source_id AS source_entity_id,target_id AS target_entity_id,
        CAST(NULL AS VARCHAR2(100)) AS relationship_type
        FROM rag_kb_graph_edges WHERE knowledge_base_id='{kb}'""",
        {},
    )
    with closing(conn.cursor()) as cursor:
        create_property_graph(cursor, name)


def _drop_graphs(conn: OracleConnectionProtocol, kbs: dict[str, str]) -> None:
    for row in _fetch_all(
        conn,
        "SELECT graph_name FROM rag_kb_graph_builds WHERE knowledge_base_id IN (:a,:b)",
        kbs,
    ):
        name = str(row["graph_name"])
        _execute(conn, f'DROP PROPERTY GRAPH IF EXISTS "{property_graph(name)}"', {})
        for part in ("REL", "ENT"):
            _execute(conn, f'DROP TABLE IF EXISTS "AI$GRAPH${part}_{name}" PURGE', {})


@dataclass
class Graph:
    client: httpx.AsyncClient
    actor: AuditRequestContext
    profile: str
    a: str
    b: str
    doc: str
    hidden: str

    def restrict(self) -> None:
        self.actor = replace(self.actor, allowed_knowledge_base_ids=frozenset({self.a}))

    async def read(
        self, status: int = 200, *, endpoint: str = "search", **args: Any
    ) -> dict[str, Any]:
        payload = {"profile_id": self.profile, **args}
        if endpoint == "search":
            payload = {"mode": "browse", "limit": 3, **payload}
        response = await self.client.post("/graph/" + endpoint, json=payload)
        assert response.status_code == status, response.text[:200]
        if status != 200 or self.actor.allowed_knowledge_base_ids == frozenset({self.a}):
            assert self.hidden not in response.text and self.b not in response.text
        return dict(response.json()["data"]) if status == 200 else {}


@pytest.fixture
async def graph(oracle_db: None, monkeypatch: pytest.MonkeyPatch) -> AsyncIterator[Graph]:
    monkeypatch.setattr(get_settings(), "app_service_token_secret", secrets.token_hex(32))
    db = OracleClient()
    a, b = uuid4().hex, uuid4().hex
    docs = {}
    for title in [a, b]:
        kb = await db.create_knowledge_base(name=title)
        doc = await _indexed_document(
            db, file_name=title + ".pdf", chunks=[_chunk(0, title)], knowledge_base_ids=[kb.id]
        )
        docs[kb.id] = doc
    left, right = docs
    profile = await db.create_search_answer_profile(
        name=uuid4().hex, config=SearchAnswerProfileConfig(knowledge_base_ids=list(docs))
    )
    actor = replace(
        current_audit_request_context(),
        user_uuid=uuid4().hex,
        allowed_search_answer_profile_ids=frozenset({profile.id}),
        allowed_knowledge_base_ids=frozenset(docs),
    )

    # 認証後に渡される利用者の範囲だけを制御する。クライアントからの権限指定は受け付けない。
    async def scope() -> AsyncIterator[None]:
        token = set_audit_request_context(case.actor)
        try:
            yield
        finally:
            reset_audit_request_context(token)

    app = FastAPI()
    app.include_router(router, dependencies=[Depends(scope)])

    def publish(conn: OracleConnectionProtocol) -> None:
        _publish(conn, left, docs[left], a)
        _publish(conn, right, docs[right], b)

    def cleanup(conn: OracleConnectionProtocol) -> None:
        _drop_graphs(conn, {"a": left, "b": right})
        # KB の削除だけでは公開中の版を参照する外部キーが残る。
        for table in ("heads", "edges", "nodes", "builds", "configs"):
            _execute(
                conn,
                f"DELETE FROM rag_kb_graph_{table} WHERE knowledge_base_id IN (:a,:b)",
                {"a": left, "b": right},
            )
        _execute(
            conn,
            "DELETE FROM rag_search_answer_profiles WHERE search_answer_profile_id=:pid",
            {"pid": profile.id},
        )

    with closing(socket.socket()) as sock:
        sock.bind(("127.0.0.1", 0))
        server = uvicorn.Server(
            uvicorn.Config(app, lifespan="off", access_log=False, log_level="error", ws="none")
        )
        task = asyncio.create_task(server.serve(sockets=[sock]))
        try:
            await db._run_transaction(publish)
            async with asyncio.timeout(10):
                while not server.started:
                    if task.done():
                        await task
                        pytest.fail("HTTP サーバーを起動できません")
                    await asyncio.sleep(0.01)
            async with httpx.AsyncClient(
                base_url=f"http://127.0.0.1:{sock.getsockname()[1]}", trust_env=False, timeout=30
            ) as client:
                case = Graph(client, actor, profile.id, left, right, docs[left], b)
                yield case
        finally:
            server.should_exit = True
            try:
                await task
            finally:
                await db._run_transaction(cleanup)


async def test_revocation_invalidates_cursor_and_filters_new_search(graph: Graph) -> None:
    original = graph.actor
    other = replace(original, user_uuid=uuid4().hex)
    graph.actor = other
    unaffected = await graph.read()
    assert unaffected["next_cursor"]
    graph.actor = original
    page = await graph.read()
    assert page["next_cursor"]
    graph.restrict()
    await graph.read(409, cursor=page["next_cursor"])
    visible = await graph.read(limit=30)
    for key in ["nodes", "edges", "evidence"]:
        assert {x["kb_id"] for x in visible[key]} == {graph.a}
    graph.actor = other
    assert (await graph.read(cursor=unaffected["next_cursor"]))["page"] == 2
    assert graph.hidden in json.dumps(await graph.read(limit=30))


async def test_unchanged_grants_round_trip_all_pages(graph: Graph) -> None:
    whole = await graph.read(limit=30)
    assert len(whole["nodes"]) == 8 and len(whole["edges"]) == 2
    pages = [await graph.read()]
    while cursor := pages[-1]["next_cursor"]:
        assert len(pages) < 8
        page = await graph.read(cursor=cursor)
        assert page["page"] == len(pages) + 1
        pages.append(page)
    assert len(pages) > 1
    for key in ("nodes", "edges", "evidence"):
        assert {item["id"] for page in pages for item in page[key]} == {
            item["id"] for item in whole[key]
        }
    previous = await graph.read(cursor=pages[-1]["previous_cursor"])
    assert previous["nodes"] == pages[-2]["nodes"]


async def test_previous_page_rechecks_document_access_with_both_kbs_granted(graph: Graph) -> None:
    first = await graph.read()
    second = await graph.read(cursor=first["next_cursor"])
    assert second["previous_cursor"]
    graph.actor = replace(graph.actor, allowed_document_ids=frozenset({graph.doc}))
    await graph.read(409, cursor=second["previous_cursor"])
    visible = await graph.read(limit=30)
    assert {ref["document_id"] for ref in visible["evidence"]} == {graph.doc}
    assert graph.hidden not in json.dumps(visible)


async def test_lost_profile_access_outweighs_retained_kb_permissions(graph: Graph) -> None:
    first = await graph.read()
    assert first["next_cursor"]
    graph.actor = replace(graph.actor, allowed_search_answer_profile_ids=frozenset())
    await graph.read(404, cursor=first["next_cursor"])
    await graph.read(404, kb_ids=[graph.a])


async def test_explicit_revoked_scope_is_not_silently_narrowed(graph: Graph) -> None:
    selected = [graph.a, graph.b]
    first = await graph.read(kb_ids=selected)
    assert first["next_cursor"]
    graph.restrict()
    await graph.read(404, cursor=first["next_cursor"], kb_ids=selected)
    await graph.read(404, kb_ids=[graph.b])


async def test_revocation_outside_selected_kb_keeps_cursor_usable(graph: Graph) -> None:
    first = await graph.read(kb_ids=[graph.a])
    assert first["next_cursor"]
    graph.restrict()
    second = await graph.read(cursor=first["next_cursor"], kb_ids=[graph.a])
    assert second["page"] == 2 and second["nodes"]


async def test_expanded_grants_require_new_query_for_new_ranking(graph: Graph) -> None:
    original = graph.actor
    graph.restrict()
    first = await graph.read()
    assert first["next_cursor"]
    graph.actor = original
    await graph.read(409, cursor=first["next_cursor"])
    assert graph.hidden in json.dumps(await graph.read(limit=30))


async def test_cursor_is_personal_even_for_same_scope(graph: Graph) -> None:
    first = await graph.read()
    assert first["next_cursor"]
    graph.actor = replace(graph.actor, user_uuid=uuid4().hex)
    await graph.read(409, cursor=first["next_cursor"])
    fresh = await graph.read()
    assert fresh["nodes"] == first["nodes"]


async def test_export_reauthorizes_all_items_without_partial_download(graph: Graph) -> None:
    both = await graph.read(limit=30)
    kept = await graph.read(kb_ids=[graph.a], limit=30)
    exported = await graph.read(endpoint="export", format="json", items=both["fingerprints"])
    assert len(exported["evidence"]) == 2
    graph.restrict()
    await graph.read(409, endpoint="export", format="json", items=both["fingerprints"])
    allowed = await graph.read(endpoint="export", format="json", items=kept["fingerprints"])
    assert allowed["evidence"] == kept["evidence"]


@pytest.mark.parametrize("endpoint", ["neighbors", "paths"])
async def test_saved_endpoints_cannot_expose_revoked_relations(graph: Graph, endpoint: str) -> None:
    page = await graph.read(kb_ids=[graph.b], limit=30)
    edge = page["edges"][0]
    args = (
        {"node_id": edge["source"]}
        if endpoint == "neighbors"
        else {"source_id": edge["source"], "target_id": edge["target"]}
    )
    allowed = await graph.read(endpoint=endpoint, **args)
    assert edge["id"] in {item["id"] for item in allowed["edges"]}
    graph.restrict()
    denied = await graph.read(endpoint=endpoint, **args)
    for key in ("nodes", "edges", "paths", "evidence", "source_labels", "fingerprints"):
        assert not denied[key]


async def test_undirected_relation_is_followed_against_its_stored_direction(graph: Graph) -> None:
    """向きを区別しない種類は、保存した設定から判定して逆向きにもたどる（#7171）。"""
    edge = (await graph.read(kb_ids=[graph.b], limit=30))["edges"][0]
    args = {"endpoint": "neighbors", "node_id": edge["target"], "direction": "out"}
    assert not (await graph.read(**args))["edges"]
    config = GraphConfigData(
        config=GraphBuildConfig(
            schema_version=1,
            mode="guided",
            entity_types=(EntityType(id="e", name="合成型"),),
            relation_types=(RelationType(id="r", name="合成関係", directed=False),),
        ),
        display=GraphDisplayConfig(),
        revision=1,
        display_revision=0,
    )

    def change(conn: OracleConnectionProtocol) -> None:
        _execute(
            conn,
            """UPDATE rag_kb_graph_configs SET config_digest=:digest,config_json=JSON(:payload)
            WHERE knowledge_base_id=:kb""",
            {
                "kb": graph.b,
                "digest": config.config.digest,
                "payload": config.model_dump_json(),
            },
        )
        _execute(
            conn,
            """UPDATE rag_kb_graph_edges
            SET edge_json=JSON_TRANSFORM(edge_json,SET '$.type_id'='r')
            WHERE knowledge_base_id=:kb""",
            {"kb": graph.b},
        )

    await OracleClient()._run_transaction(change)
    found = await graph.read(**args)
    assert [item["id"] for item in found["edges"]] == [edge["id"]]


async def test_profile_membership_change_rechecks_scope_in_oracle(graph: Graph) -> None:
    first = await graph.read()
    assert first["next_cursor"]
    await OracleClient().update_search_answer_profile(
        graph.profile,
        config=SearchAnswerProfileConfig(knowledge_base_ids=[graph.a]),
        update_fields={"config"},
    )
    await graph.read(409, cursor=first["next_cursor"])
    await graph.read(404, kb_ids=[graph.b])
    assert {node["kb_id"] for node in (await graph.read(limit=30))["nodes"]} == {graph.a}


async def test_archived_kb_cannot_be_reopened_with_saved_cursor(graph: Graph) -> None:
    first = await graph.read(kb_ids=[graph.b])
    assert first["next_cursor"]
    await OracleClient().archive_knowledge_base(graph.b)
    await graph.read(404, kb_ids=[graph.b], cursor=first["next_cursor"])
    current = await graph.read(limit=30)
    assert graph.hidden not in json.dumps(current)
    assert len(current["nodes"]) == 4


async def test_superseded_document_drops_nodes_without_kb_revocation(graph: Graph) -> None:
    first = await graph.read(limit=30)
    old = next(ref["document_id"] for ref in first["evidence"] if ref["kb_id"] == graph.b)
    page = await graph.read(kb_ids=[graph.b])
    assert page["next_cursor"]
    await OracleClient().set_document_superseded_by(old, graph.doc)
    await graph.read(409, kb_ids=[graph.b], cursor=page["next_cursor"])
    empty = await graph.read(kb_ids=[graph.b])
    assert not empty["nodes"] and not empty["edges"] and not empty["evidence"]
    assert graph.hidden not in json.dumps(empty)
