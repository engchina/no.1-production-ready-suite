"""複数 KB の公開図を実 HTTP で再取得し、続きの要求までの閲覧範囲の変化を確かめる。"""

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

from app.api.routes.graph_search import kb_router, router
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
    app.include_router(kb_router, dependencies=[Depends(scope)])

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


async def test_growing_the_limit_reaches_every_readable_item(graph: Graph) -> None:
    """続きは件数を増やした同じ要求で、最後まで届く。総数と順は変わらない（D-7176）。"""
    whole = await graph.read(limit=30)
    assert len(whole["nodes"]) == 8 and len(whole["edges"]) == 2
    assert whole["total"] == 8 and whole["next_limit"] is None
    shown: list[str] = []
    for limit in (1, 3, 6, 8):
        page = await graph.read(limit=limit)
        ids = [node["id"] for node in page["nodes"]]
        assert len(ids) == limit and ids[: len(shown)] == shown
        assert page["total"] == 8 and not page["truncated"]
        assert bool(page["next_limit"]) == (limit < 8)
        shown = ids
    for key in ("nodes", "edges", "evidence"):
        assert page[key] == whole[key]


async def test_revoked_kb_disappears_from_the_next_request_and_the_total(graph: Graph) -> None:
    original = graph.actor
    assert (await graph.read())["total"] == 8
    graph.restrict()
    visible = await graph.read(limit=30)
    assert visible["total"] == 4
    for key in ["nodes", "edges", "evidence"]:
        assert {x["kb_id"] for x in visible[key]} == {graph.a}
    graph.actor = original
    assert graph.hidden in json.dumps(await graph.read(limit=30))


async def test_unreadable_document_is_not_counted_with_both_kbs_granted(graph: Graph) -> None:
    graph.actor = replace(graph.actor, allowed_document_ids=frozenset({graph.doc}))
    visible = await graph.read(limit=30)
    assert {ref["document_id"] for ref in visible["evidence"]} == {graph.doc}
    assert visible["total"] == 4 and graph.hidden not in json.dumps(visible)


async def test_lost_profile_access_outweighs_retained_kb_permissions(graph: Graph) -> None:
    await graph.read()
    graph.actor = replace(graph.actor, allowed_search_answer_profile_ids=frozenset())
    await graph.read(404)
    await graph.read(404, kb_ids=[graph.a])


async def test_explicit_revoked_scope_is_not_silently_narrowed(graph: Graph) -> None:
    selected = [graph.a, graph.b]
    await graph.read(kb_ids=selected)
    graph.restrict()
    await graph.read(404, kb_ids=selected)
    await graph.read(404, kb_ids=[graph.b])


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
    for key in ("nodes", "edges", "paths", "evidence", "source_labels"):
        assert not denied[key]


async def test_names_find_only_readable_items_with_their_relations(graph: Graph) -> None:
    """名前の検索は、図に出ていないものも見つけ、読めないものは件数にも出さない（D-7176）。"""
    nodes = {node["id"]: node for node in (await graph.read(limit=30))["nodes"]}
    url = f"/knowledge-bases/{graph.b}/graph/find"

    async def find(name: str, **args: Any) -> httpx.Response:
        return await graph.client.post(url, json={"name": name, **args})

    data = (await find(f"{graph.hidden.upper()}-1", limit=1)).json()["data"]
    assert [nodes[key]["label"] for key in data["hits"]] == [f"{graph.hidden}-1"]
    assert data["total"] == 1 and len(data["nodes"]) == 2 and len(data["edges"]) == 1
    data = (await find(graph.hidden, limit=3)).json()["data"]
    assert data["total"] == 4 and data["next_limit"]
    graph.actor = replace(graph.actor, allowed_document_ids=frozenset({graph.doc}))
    data = (await find(graph.hidden)).json()["data"]
    assert data["total"] == 0 and not data["nodes"]
    graph.restrict()
    assert (await find(graph.hidden)).status_code == 404


async def test_an_unreadable_relation_between_readable_items_leaves_no_trace(graph: Graph) -> None:
    """両端は読めるが関係は読めないとき、並び・件数・相手のどれからも分からない（D-7176）。"""
    nodes = {
        node["label"]: node["id"]
        for node in (await graph.read(kb_ids=[graph.b], limit=30))["nodes"]
    }
    center, other = nodes[f"{graph.hidden}-4"], nodes[f"{graph.hidden}-3"]

    async def responses() -> list[dict[str, Any]]:
        find = await graph.client.post(
            f"/knowledge-bases/{graph.b}/graph/find", json={"name": f"{graph.hidden}-4"}
        )
        return [
            await graph.read(kb_ids=[graph.b], limit=2),
            await graph.read(kb_ids=[graph.b], limit=30),
            find.json()["data"],
            await graph.read(endpoint="neighbors", node_id=center),
            await graph.read(endpoint="paths", source_id=center, target_id=other),
        ]

    before = await responses()

    def hide(conn: OracleConnectionProtocol) -> None:
        row = _fetch_one(
            conn,
            """SELECT build_id,JSON_SERIALIZE(edge_json) AS payload FROM rag_kb_graph_edges
            WHERE knowledge_base_id=:kb AND edge_id=1""",
            {"kb": graph.b},
        )
        assert row
        payload = json.loads(str(row["payload"]))
        # 根拠の 1 つが、今は読めない原文を指す関係。
        payload["evidence"].append({**payload["evidence"][0], "chunk_id": uuid4().hex})
        for number in range(2, 6):
            _execute(
                conn,
                """INSERT INTO rag_kb_graph_edges
            (knowledge_base_id,build_id,edge_id,source_id,target_id,edge_json)
            VALUES(:kb,:job,:id,4,3,JSON(:payload))""",
                {
                    "kb": graph.b,
                    "job": row["build_id"],
                    "id": number,
                    "payload": json.dumps(payload),
                },
            )

    await OracleClient()._run_transaction(hide)
    assert await responses() == before
    assert [node["id"] for node in before[2]["nodes"]] == [center]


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
    await graph.read()
    await OracleClient().update_search_answer_profile(
        graph.profile,
        config=SearchAnswerProfileConfig(knowledge_base_ids=[graph.a]),
        update_fields={"config"},
    )
    await graph.read(404, kb_ids=[graph.b])
    assert {node["kb_id"] for node in (await graph.read(limit=30))["nodes"]} == {graph.a}


async def test_archived_kb_is_not_shown_again(graph: Graph) -> None:
    await graph.read(kb_ids=[graph.b])
    await OracleClient().archive_knowledge_base(graph.b)
    await graph.read(404, kb_ids=[graph.b])
    current = await graph.read(limit=30)
    assert graph.hidden not in json.dumps(current)
    assert len(current["nodes"]) == 4


async def test_superseded_document_drops_nodes_without_kb_revocation(graph: Graph) -> None:
    first = await graph.read(limit=30)
    old = next(ref["document_id"] for ref in first["evidence"] if ref["kb_id"] == graph.b)
    await OracleClient().set_document_superseded_by(old, graph.doc)
    empty = await graph.read(kb_ids=[graph.b])
    assert not empty["nodes"] and not empty["edges"] and not empty["evidence"]
    assert graph.hidden not in json.dumps(empty)
