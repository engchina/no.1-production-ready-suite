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
from app.clients import graph_query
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
    GraphBuildConfig,
    GraphDisplayConfig,
)
from app.rag.request_context import (
    AuditRequestContext,
    current_audit_request_context,
    reset_audit_request_context,
    set_audit_request_context,
)
from app.rag.search_answer_profile_config import SearchAnswerProfileConfig
from app.schemas.document import DocumentClassification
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
        for table in (f'"AI$GRAPH$REL_{name}"', f'"AI$GRAPH$ENT_{name}"', f"{name}_S"):
            _execute(conn, f"DROP TABLE IF EXISTS {table} PURGE", {})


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


async def test_categories_narrow_the_graph_to_matching_documents(graph: Graph) -> None:
    """分類で絞ると、合う文書のノードだけになり、総数とファイルの候補も同じ範囲になる（#7271）。"""
    db = OracleClient()
    await db.save_document_classification(graph.doc, DocumentClassification(large_category="経理"))
    for value in ("経理", '["経理","人事"]'):
        found = await graph.read(limit=30, filters={"large_category": value})
        assert found["total"] == len(found["nodes"]) == 4
        assert {node["kb_id"] for node in found["nodes"]} == {graph.a}
        assert [file["id"] for file in found["files"]] == [graph.doc]
    assert (await graph.read(limit=30, filters={"large_category": "人事"}))["nodes"] == []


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


async def test_a_removed_file_does_not_use_up_the_counts(
    graph: Graph, monkeypatch: pytest.MonkeyPatch
) -> None:
    """KB から外したファイルの関係は、数で切る前に `WHERE` で除く（#7221）。再構築は要らない。"""
    db = OracleClient()
    other = await _indexed_document(
        db, file_name="外す.pdf", chunks=[_chunk(0, "外す原文")], knowledge_base_ids=[graph.a]
    )

    def extend(conn: OracleConnectionProtocol) -> graph_query.GraphHead:
        """エンティティ 1 から、後で外すファイルのエンティティ 5 つと、残る 1 つへつなぐ。"""
        head = graph_query.graph_head(conn, graph.a)
        assert head
        keys = {"kb": graph.a, "job": head.build_id}
        rows = _fetch_all(
            conn,
            """SELECT document_id,chunk_set_id,chunk_id FROM rag_chunks
            WHERE document_id IN (:a,:b) ORDER BY DECODE(document_id,:a,1,2)""",
            {"a": graph.doc, "b": other},
        )
        _execute(
            conn,
            f"""CREATE TABLE {head.name}_S (id NUMBER PRIMARY KEY,document_id VARCHAR2(256),
            chunk_set_id VARCHAR2(256),chunk_id VARCHAR2(256),text_sha256 CHAR(64))""",
            {},
        )
        proofs = []
        for number, row in enumerate(rows, 1):
            proof = {**row, "text_sha256": "0" * 64}
            _execute(
                conn,
                f"""INSERT INTO {head.name}_S
                VALUES (:id,:document_id,:chunk_set_id,:chunk_id,:text_sha256)""",
                {"id": number, **proof},
            )
            proofs.append({**proof, "row_id": number, "chunk_pk": number, "element_ids": []})
        # 16 は残すファイルのエンティティ。番号は、外すファイルのものより後。
        for number in range(11, 17):
            only = proofs[:1] if number == 16 else proofs[1:]
            node = json.dumps({"title": f"合成-{number}", "evidence": only})
            # 関係 11 は、残すファイルにも根拠がある。相手を読めないので、外した後は出さない。
            edge = json.dumps({"evidence": proofs if number == 11 else only})
            _execute(
                conn,
                "INSERT INTO rag_kb_graph_nodes(knowledge_base_id,build_id,node_id,node_json) "
                "VALUES(:kb,:job,:id,JSON(:payload))",
                {**keys, "id": number, "payload": node},
            )
            _execute(
                conn,
                """INSERT INTO rag_kb_graph_edges
                (knowledge_base_id,build_id,edge_id,source_id,target_id,edge_json)
                VALUES(:kb,:job,:id,1,:id,JSON(:payload))""",
                {**keys, "id": number, "payload": edge},
            )
            _execute(
                conn,
                f'INSERT INTO "AI$GRAPH$ENT_{head.name}"(entity_id,entity_title) VALUES(:id,:id)',
                {"id": number},
            )
            _execute(
                conn,
                f"""INSERT INTO "AI$GRAPH$REL_{head.name}"
                (relationship_id,source_entity_id,target_entity_id) VALUES(:id,1,:id)""",
                {"id": number},
            )
        # 型の一覧に無いために公開しなかったもの。Oracle の表にだけある。
        _execute(
            conn,
            f'INSERT INTO "AI$GRAPH$ENT_{head.name}"(entity_id,entity_title) VALUES(5,:t)',
            {"t": "公開しなかった合成名"},
        )
        _execute(
            conn,
            f"""INSERT INTO "AI$GRAPH$REL_{head.name}"
            (relationship_id,source_entity_id,target_entity_id) VALUES(5,1,5)""",
            {},
        )
        return head

    head = await db._run_transaction(extend)

    async def read(**args: Any) -> tuple[set[int], bool]:
        return await db._run_transaction(
            lambda conn: graph_query.walk(
                conn, head, {1}, direction="both", hops=2, **{"filters": {}, **args}
            )
        )

    async def usable(**filters: str) -> graph_query.Usable:
        scope = {"knowledge_base_id": graph.a, **filters}
        return await db._run_transaction(lambda conn: graph_query.usable(conn, head, scope, {}))

    everything = {1, 2, *range(11, 17)}
    assert await read() == (everything, False)
    before = await usable()
    assert {hit.document_id for hit in before.sources} == {graph.doc, other}
    assert before.entities == {1, 2, 3, 4, *range(11, 17)}
    assert before.relations == {1, *range(11, 17)}
    # MCP で資料を外したときも、同じ所で除く。
    assert await read(filters={"exclude_document_ids": json.dumps([other])}) == ({1, 2, 16}, False)
    # チャットの検索条件で狭めると、根拠の一部しか入らない関係は使わない。
    assert (await usable(document_id=graph.doc)).relations == {1, 16}
    assert await read(ends={16}) == ({1, 16}, False)

    await db.remove_document_from_knowledge_base(graph.a, other)
    monkeypatch.setattr(graph_query, "_MAX_REACHED", 3)
    # 外したファイルの 5 つが枠（起点を含めて 3 つ）を使うと、16 が見つからない。
    assert await read() == ({1, 2, 16}, False)
    after = await usable()
    assert {hit.document_id for hit in after.sources} == {graph.doc}
    assert after.entities == {1, 2, 3, 4, 16} and after.relations == {1, 16}
    monkeypatch.undo()

    # 戻すと、再構築しなくてもまた使う。
    await db.assign_documents_to_knowledge_base(graph.a, [other])
    assert await read() == (everything, False)


async def test_a_shared_entity_stays_with_the_readable_evidence_only(graph: Graph) -> None:
    """2 つのファイルに根拠があるエンティティは、読める方の根拠だけで残る（D-7225）。

    関係は、根拠を 1 つでも読めなければ出さない。再構築は要らない。
    """
    db = OracleClient()
    secret = f"外す-{uuid4().hex}"
    other = await _indexed_document(
        db, file_name=f"{secret}.pdf", chunks=[_chunk(0, secret)], knowledge_base_ids=[graph.a]
    )

    def share(conn: OracleConnectionProtocol) -> str:
        """エンティティ 1 と関係 1 に、`other` の根拠を足す。4 の根拠は `other` だけにする。

        関係 2（1→3）と 3（2→1）は、残すファイルだけに根拠がある。
        """
        head = graph_query.graph_head(conn, graph.a)
        assert head
        for number, start, end in ((2, 1, 3), (3, 2, 1)):
            _execute(
                conn,
                """INSERT INTO rag_kb_graph_edges
                (knowledge_base_id,build_id,edge_id,source_id,target_id,edge_json)
                SELECT knowledge_base_id,build_id,:id,:s,:t,edge_json FROM rag_kb_graph_edges
                WHERE knowledge_base_id=:kb AND edge_id=1""",
                {"kb": graph.a, "id": number, "s": start, "t": end},
            )
            _execute(
                conn,
                f"""INSERT INTO "AI$GRAPH$REL_{head.name}"
                (relationship_id,source_entity_id,target_entity_id) VALUES(:id,:s,:t)""",
                {"id": number, "s": start, "t": end},
            )
        row = _fetch_one(
            conn, "SELECT chunk_set_id,chunk_id FROM rag_chunks WHERE document_id=:d", {"d": other}
        )
        assert row
        proof = {
            **row,
            "document_id": other,
            "chunk_pk": 2,
            "row_id": 2,
            "element_ids": [],
            "text_sha256": sha256(secret.encode()).hexdigest(),
        }
        name = ""
        for kind, number in (("node", 1), ("edge", 1), ("node", 4)):
            found = _fetch_one(
                conn,
                f"""SELECT JSON_SERIALIZE({kind}_json) AS payload FROM rag_kb_graph_{kind}s
                WHERE knowledge_base_id=:kb AND {kind}_id=:id""",
                {"kb": graph.a, "id": number},
            )
            assert found
            payload = json.loads(str(found["payload"]))
            name = payload.get("title") or name
            payload["evidence"] = [*(payload["evidence"] if number == 1 else []), proof]
            _execute(
                conn,
                f"""UPDATE rag_kb_graph_{kind}s SET {kind}_json=JSON(:payload)
                WHERE knowledge_base_id=:kb AND {kind}_id=:id""",
                {"kb": graph.a, "id": number, "payload": json.dumps(payload)},
            )
        return name.rsplit("-", 1)[0]

    title = await db._run_transaction(share)

    async def shown() -> tuple[dict[str, list[str]], int, str]:
        """エンティティの番号ごとの根拠の文書と、関係の数と、応答の全部。"""
        responses = [
            await graph.read(kb_ids=[graph.a], limit=30),
            (
                await graph.client.post(
                    f"/knowledge-bases/{graph.a}/graph/find", json={"name": title}
                )
            ).json()["data"],
        ]
        found = []
        for data in responses:
            files = {ref["id"]: ref["document_id"] for ref in data["evidence"]}
            found.append(
                (
                    {
                        node["label"].rsplit("-", 1)[1]: sorted(
                            files[key] for key in node["evidence_ids"]
                        )
                        for node in data["nodes"]
                    },
                    len(data["edges"]),
                )
            )
            assert data["total"] == len(data["nodes"])
        # 図の全体と名前の検索で、同じ規則になる。
        assert found[0] == found[1]
        return *found[0], json.dumps(responses, ensure_ascii=False)

    mine = [graph.doc]
    whole = {"1": sorted([graph.doc, other]), "2": mine, "3": mine, "4": [other]}
    left = {"1": mine, "2": mine, "3": mine}
    assert (await shown())[:2] == (whole, 3)
    ids = {
        node["label"].rsplit("-", 1)[1]: node["id"]
        for node in (await graph.read(kb_ids=[graph.a], limit=30))["nodes"]
    }

    async def reached() -> None:
        """隣と経路でも、起点・途中として残る。"""
        near = await graph.read(endpoint="neighbors", node_id=ids["1"])
        assert {node["id"] for node in near["nodes"]} == {ids["1"], ids["2"], ids["3"]}
        path = await graph.read(endpoint="paths", source_id=ids["2"], target_id=ids["3"])
        assert [found["nodes"] for found in path["paths"]] == [[ids["2"], ids["1"], ids["3"]]]
        for data in (near, path):
            assert other not in json.dumps(data) and len(data["edges"]) == 2
        # 根拠を 1 つも読めない実体は、起点にもならない。
        assert not (await graph.read(endpoint="neighbors", node_id=ids["4"]))["nodes"]

    await db.remove_document_from_knowledge_base(graph.a, other)
    nodes, edges, text = await shown()
    assert (nodes, edges) == (left, 2)
    assert other not in text and secret not in text
    await reached()

    await db.assign_documents_to_knowledge_base(graph.a, [other])
    assert (await shown())[:2] == (whole, 3)

    # 権限が無いファイルも同じ。あることを示さない。
    graph.actor = replace(graph.actor, allowed_document_ids=frozenset({graph.doc}))
    nodes, edges, text = await shown()
    assert (nodes, edges) == (left, 2)
    assert other not in text and secret not in text
    await reached()
