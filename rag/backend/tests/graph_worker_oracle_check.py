"""Graph 実機確認用。専用プロセスから asyncio.run(check(generation, embedding)) で実行する。

全体の構築・差分の反映・一部の失敗・中断の続き・権限・回収・削除と、共有する関係の説明の
作り直し、作成の途中で切れた候補が残るときの全再作成の削除を、続けて確かめる（D-7325）。
モデル呼び出しが発生する。接続先とモデル設定は開発環境から渡し、`generation` の出力の上限は 600
トークンにする（長い原文の抽出だけを失敗させるため）。
業務表は列の形だけを読み、合成データを一時的な専用の表に格納する。
"""

import asyncio
import re
from collections.abc import Callable, Iterator, Mapping
from contextlib import ExitStack, closing, contextmanager
from threading import Thread
from time import sleep
from types import SimpleNamespace
from typing import Any
from unittest.mock import patch
from uuid import uuid4

from oracledb import DatabaseError

from app.clients import (
    graph_authorized,
    graph_build_inputs,
    graph_candidate_cleanup,
    graph_config_store,
    graph_delete,
    graph_diff,
    graph_dispatch,
    graph_expiration,
    graph_job_store,
    graph_limits,
    graph_overview,
    graph_publication,
    graph_query,
    graph_retention,
)
from app.clients.graph_build_schema import GRAPH_BUILD_SCHEMA
from app.clients.graph_job_store import GraphJobs
from app.clients.graph_publication_schema import GRAPH_PUBLICATION_SCHEMA
from app.clients.oracle import OracleClient
from app.rag import graph_build_worker, graph_lookup
from app.rag.graph_build_config import GraphBuildConfig, GraphDisplayConfig
from app.rag.oracle_schema import split_sql_statements
from app.rag.request_context import (
    AuditRequestContext,
    reset_audit_request_context,
    set_audit_request_context,
)
from app.schemas.graph_config import GraphConfigData
from app.schemas.graph_jobs import BuildConfirmation, BuildKind, GraphBuild
from app.schemas.graph_overview import GraphOverview

_TABLES = (
    "knowledge_bases",
    "documents",
    "document_knowledge_bases",
    "document_recipes",
    "chunk_sets",
    "chunks",
)
_MODULES = (
    graph_authorized,
    graph_build_inputs,
    graph_candidate_cleanup,
    graph_config_store,
    graph_delete,
    graph_diff,
    graph_dispatch,
    graph_expiration,
    graph_job_store,
    graph_overview,
    graph_publication,
    graph_query,
    graph_retention,
)
_TENANT, _ACTOR = "a" * 64, "actor"
# 出力の上限を超えて、抽出が必ず失敗する長さ。1 つの断片（400 字）に収まる。
_DENSE = "".join(f"合成店舗{i}号の店主は合成人物{i}号である。" for i in range(1, 19))


@contextmanager
def isolated(conn: Any) -> Iterator[str]:
    prefix = "RAG_T" + uuid4().hex[:12].upper() + "_"
    created = []

    def private(sql: str) -> str:
        return re.sub(r"rag_(?!g_)", prefix, sql, flags=re.I)

    def rewrite(fn: Callable[..., Any]) -> Callable[..., Any]:
        return lambda c, sql, *args, **kwargs: fn(c, private(sql), *args, **kwargs)

    with ExitStack() as stack, conn.cursor() as cur:
        for module in _MODULES:
            for attr in ("_fetch_one", "_fetch_all", "_execute", "_execute_count", "_executemany"):
                if hasattr(module, attr):
                    stack.enter_context(patch.object(module, attr, rewrite(getattr(module, attr))))
        try:
            for table in _TABLES:
                cur.execute(f"CREATE TABLE {prefix}{table} AS SELECT * FROM rag_{table} WHERE 1=0")
                created.append(prefix + table)
                required = cur.execute(
                    "SELECT column_name FROM user_tab_columns WHERE table_name=:1 AND nullable='N'",
                    [prefix + table.upper()],
                ).fetchall()
                for (column,) in required:
                    cur.execute(f'ALTER TABLE {prefix}{table} MODIFY ("{column}" NULL)')
            cur.execute(f"ALTER TABLE {prefix}knowledge_bases ADD PRIMARY KEY (knowledge_base_id)")
            for table in ("knowledge_bases", "documents"):
                # 開発の DB の移行がまだなら、持ち主の列（#7274）を一時の表にだけ足す。
                if not cur.execute(
                    """SELECT 1 FROM user_tab_columns
                    WHERE table_name=:1 AND column_name='OWNER_USER_UUID'""",
                    [prefix + table.upper()],
                ).fetchall():
                    cur.execute(f"ALTER TABLE {prefix}{table} ADD (owner_user_uuid VARCHAR2(64))")
            for sql in split_sql_statements(GRAPH_BUILD_SCHEMA + "\n" + GRAPH_PUBLICATION_SCHEMA):
                statement = private(sql)
                cur.execute(statement)
                match = re.search(r"CREATE TABLE (\w+)", statement, re.I)
                if match:
                    created.append(match[1])
            yield prefix
        finally:
            conn.rollback()
            for name in reversed(created):
                cur.execute(f"DROP TABLE {name} CASCADE CONSTRAINTS PURGE")


class _Data:
    """一時の表だけに書く合成の KB「A」。"""

    def __init__(self, conn: Any, prefix: str) -> None:
        self.conn, self.prefix = conn, prefix
        settings = GraphConfigData(
            config=GraphBuildConfig(schema_version=1, mode="automatic"),
            display=GraphDisplayConfig(),
            revision=1,
            display_revision=0,
        )
        self._insert("knowledge_bases", knowledge_base_id="A", name="合成", status="ACTIVE")
        with conn.cursor() as cur:
            cur.execute(
                f"""INSERT INTO {prefix}kb_graph_configs
                (knowledge_base_id,revision,config_digest,config_json,actor_uuid)
                VALUES ('A',1,:1,JSON(:2),:3)""",
                [settings.config.digest, settings.model_dump_json(), _ACTOR],
            )
        conn.commit()

    def _insert(self, table: str, **values: object) -> None:
        values["tenant_id_hash"] = _TENANT
        with self.conn.cursor() as cur:
            cur.execute(
                f"INSERT INTO {self.prefix}{table} ({','.join(values)}) "
                f"VALUES ({','.join(':' + key for key in values)})",
                values,
            )

    def write(self, key: str, text: str, version: int = 1) -> None:
        """文書を足すか、解析し直した新しい版に替える。"""
        chunk_set = f"{key}{version}"
        if version == 1:
            self._insert(
                "documents",
                document_id=key,
                file_name=f"合成 {key}.md",
                content_sha256=key * 64,
                status="INDEXED",
            )
            self._insert("document_knowledge_bases", document_id=key, knowledge_base_id="A")
            self._insert("document_recipes", document_id=key, recipe_id=key)
        else:
            with self.conn.cursor() as cur:
                cur.execute(
                    f"UPDATE {self.prefix}chunk_sets SET is_active=0 WHERE document_id=:1", [key]
                )
        self._insert(
            "chunk_sets",
            document_id=key,
            recipe_id=key,
            chunk_set_id=chunk_set,
            status="INDEXED",
            is_active=1,
            chunk_count=1,
        )
        self._insert(
            "chunks",
            document_id=key,
            chunk_set_id=chunk_set,
            chunk_id=chunk_set,
            chunk_index=1,
            chunk_text=text,
            metadata_json="{}",
        )
        self.conn.commit()

    def remove(self, key: str) -> None:
        with self.conn.cursor() as cur:
            cur.execute(
                f"DELETE FROM {self.prefix}document_knowledge_bases WHERE document_id=:1", [key]
            )
        self.conn.commit()

    def expire(self) -> None:
        with self.conn.cursor() as cur:
            cur.execute(
                f"""UPDATE {self.prefix}kb_graph_heads
                SET published_at=published_at-INTERVAL '2' HOUR"""
            )
        self.conn.commit()

    def rows(self, sql: str, *binds: object) -> list[tuple[Any, ...]]:
        with self.conn.cursor() as cur:
            cur.execute(sql.replace("rag_", self.prefix), list(binds))
            return list(cur.fetchall())


def _context(documents: frozenset[str] | None = None) -> AuditRequestContext:
    return AuditRequestContext(
        user_uuid=_ACTOR,
        tenant_id_hash=_TENANT,
        allowed_knowledge_base_ids=frozenset({"A"}),
        allowed_document_ids=documents,
    )


def _found(conn: Any, documents: frozenset[str] | None = None) -> graph_lookup.Found:
    """`documents` だけを読める利用者の検索。"""
    context = set_audit_request_context(_context(documents))
    try:
        found = graph_lookup.find(
            conn, ["A"], "合成人物 B の担当", limit=20, filters={}, entity_filters={}
        )
        assert found.error is None, found.error
        return found
    finally:
        reset_audit_request_context(context)


def _status(conn: Any, name: str) -> str | None:
    """Graph の `kg_status`。まだ無ければ None。"""
    with conn.cursor() as cur:
        try:
            cur.execute(
                """SELECT JSON_VALUE(DBMS_AI_GRAPHRAG.GET_KNOWLEDGE_GRAPH_STATUS(kg_name=>:1),
                '$.kg_status') FROM dual""",
                [name],
            )
        except DatabaseError as error:
            assert "does not exist" in str(error)
            return None
        return str(cur.fetchone()[0])


async def _yes() -> bool:
    return True


async def check(generation: Mapping[str, Any], embedding: Mapping[str, Any]) -> None:
    policy = SimpleNamespace(digest="d" * 64, result_digest="r" * 64, summary=dict)
    context = set_audit_request_context(_context())
    # 接続は最後に閉じる。先に閉じると、一時の表を消せない。
    with closing(OracleClient().open_dedicated_connection()) as conn, ExitStack() as stack:
        stack.callback(reset_audit_request_context, context)
        for module, attr, value in (
            (graph_dispatch, "execution", lambda _: policy),
            (graph_overview, "execution", lambda _: policy),
            (graph_limits, "inputs", lambda _: (1, 1)),
            (graph_limits, "lock", lambda _: None),
            (graph_limits, "policy", lambda *_: (0, None)),
            (graph_limits, "blocked", lambda *_, **__: None),
        ):
            stack.enter_context(patch.object(module, attr, value))
        data = _Data(conn, stack.enter_context(isolated(conn)))

        def overview() -> GraphOverview:
            conn.rollback()
            return graph_overview.overview(GraphJobs(conn, "A"))

        async def build(kind: BuildKind, timeout: float | None = None) -> GraphBuild:
            jobs = GraphJobs(conn, "A", write=True)
            now = jobs.preview()
            job, _ = graph_dispatch.prepare(
                jobs,
                BuildConfirmation(
                    request_key=uuid4().hex,
                    kind=kind,
                    manifest_digest=now.manifest_digest,
                    config_revision=1,
                    generation=now.generation,
                    policy_digest=policy.digest,
                ),
            )
            conn.commit()
            try:
                async with asyncio.timeout(timeout):
                    await graph_build_worker.run_graph_build(
                        "A",
                        job.build_id,
                        kind=kind,
                        generation=generation,
                        embedding=embedding,
                        authorize=_yes,
                    )
            except TimeoutError:
                assert timeout
            result = GraphJobs(conn, "A").get(job.build_id)
            print(kind, result.state, result.error_code, result.diff, flush=True)
            return result

        def assert_gone(graph: str) -> None:
            assert graph
            for table, column in (
                ("user_objects", "object_name"),
                ("user_scheduler_jobs", "job_name"),
                ("user_property_graphs", "graph_name"),
            ):
                assert not data.rows(f"SELECT 1 FROM {table} WHERE {column} LIKE :1", f"%{graph}%")

        def fragments(name: str) -> dict[str, tuple[Any, ...]]:
            return {
                str(row[0]): row[1:]
                for row in data.rows(
                    f"""SELECT s.document_id,s.id,c.chunk_pk,c.extraction_last_updated
                    FROM {name}_S s
                    JOIN "AI$GRAPH$CH_{name}" c
                    ON JSON_VALUE(JSON(c.doc_key),'$.KEY.ID' RETURNING NUMBER)=s.id"""
                )
            }

        name = ""
        try:
            data.write("a", "合成部署 A の担当者は合成人物 B です。")
            data.write("b", "合成人物 B は合成製品 C を担当しています。")
            data.write("d", "合成製品 D の保管場所は合成倉庫 E です。")
            assert overview().diff_blocked == "NOT_BUILT"
            full = await build("full")
            assert full.state == "PUBLISHED", full.error_code
            ((name,),) = data.rows("SELECT graph_name FROM rag_kb_graph_builds")
            assert overview().diff_blocked == "NO_CHANGE"
            before = fragments(name)

            # 1 回の反映で、追加・更新・削除をまとめて行う。
            data.write("b", "合成人物 B は合成製品 F を担当しています。", 2)
            data.write("c", "合成部署 A の担当者は合成人物 B で、内線は 9876 番です。")
            data.remove("d")
            assert overview().diff_blocked is None
            unpublished: list[str] = []

            def progress(c: Any, graph: str) -> str:
                """取り込みが終わり、まだ公開していないときの検索を確かめる。"""
                state = graph_diff.progress(c, graph)
                if state == "DONE":
                    raw = data.rows(f'SELECT relationship_summary FROM "AI$GRAPH$REL_{graph}"')
                    unpublished.extend(str(row[0]) for row in raw)
                    # 原文は、今の権限で読めるものだけ。関係は、公開した版の説明だけ。
                    for readable in ({"a", "b", "c"}, {"a", "b"}):
                        found = _found(c, frozenset(readable))
                        assert {hit.document_id for hit in found.sources} <= readable
                        assert found.relations and "9876" not in str(found.relations)
                return state

            with patch.object(graph_build_worker, "progress", progress):
                diff = await build("diff")
            assert diff.state == "PUBLISHED" and diff.error_code is None and diff.diff
            assert diff.diff.model_dump() == {"added": 1, "removed": 1, "changed": 1}
            print("公開の前の Oracle の説明に新しい内容:", "9876" in str(unpublished), flush=True)
            after = fragments(name)
            # 変わらない原文は抽出し直さず、消した行の番号も使い回さない。
            assert after["a"] == before["a"] and after.keys() == {"a", "b", "c"}
            assert min(after["b"][0], after["c"][0]) > max(row[0] for row in before.values())
            assert {hit.document_id for hit in _found(conn).sources} == {"a", "b", "c"}
            limited = _found(conn, frozenset({"a", "b"}))
            assert {hit.document_id for hit in limited.sources} == {"a", "b"}
            assert "9876" not in str(limited.relations)

            # 一部の失敗は、残りを使えるようにしたうえで、ファイルの名前を示す。
            data.write("e", _DENSE)
            partial = await build("diff")
            assert (partial.state, partial.error_code) == ("PUBLISHED", "DIFF_PARTIAL")
            now = overview()
            assert now.failed_files == ["合成 e.md"] and now.diff_blocked is None
            assert _found(conn).relations

            # 途中で止まっても、同じ操作で続きから進む。
            data.write("e", "合成店舗 1 号の店主は合成人物 1 号です。", 2)
            stopped = await build("diff", 5)
            assert (stopped.state, stopped.error_code) == ("FAILED", "DIFF_UNFINISHED")
            assert overview().diff_unfinished and _found(conn).relations
            done = await build("diff")
            assert done.state == "PUBLISHED" and done.error_code is None and done.diff
            assert done.diff.model_dump() == {"added": 0, "removed": 0, "changed": 1}
            now = overview()
            assert not now.failed_files and not now.diff_unfinished
            assert now.diff_blocked == "NO_CHANGE"

            # 置き換えた版は行だけを回収し、使い続けている Graph には触らない。
            # 公開から 1 時間が過ぎたことにする。
            data.expire()
            old = graph_retention.pending(conn, None)
            assert old and all(item.rows and not item.objects for item in old)
            for item in old:
                graph_retention.retire(conn, item)
            assert not graph_retention.pending(conn, None) and _found(conn).relations
        finally:
            conn.rollback()
            for item in graph_delete.delete_graph(GraphJobs(conn, "A", write=True)):
                conn.commit()
                graph_retention.retire(conn, item)
            conn.commit()
        assert_gone(name)

        # 同じ関係を述べる文書を外す。説明は残った原文だけから作り直し、終わるまで公開しない。
        shared = stuck = ""
        try:
            data.remove("a")
            data.remove("b")
            data.remove("c")
            data.write("f", "合成人物 G は合成組織 H の代表である。")
            data.write("g", "合成人物 G は合成組織 H の代表を九年務めている。")
            data.write("h", "合成人物 G は合成組織 H の代表で、合言葉はヒスイ四七である。")
            assert (await build("full")).state == "PUBLISHED"
            ((shared,),) = data.rows(
                "SELECT graph_name FROM rag_kb_graph_builds b WHERE graph_name IS NOT NULL"
                " AND EXISTS (SELECT 1 FROM rag_kb_graph_heads h WHERE h.build_id=b.build_id)"
            )

            def summaries() -> str:
                return str(
                    [
                        data.rows(
                            f"SELECT DBMS_LOB.SUBSTR({column}_summary,1000)"
                            f' FROM "AI$GRAPH${table}_{shared}"'
                        )
                        for table, column in (("ENT", "entity"), ("REL", "relationship"))
                    ]
                )

            described = summaries()
            assert "九年" in described and "ヒスイ" in described, described
            waited: list[str] = []

            def rewritten(c: Any, graph: str) -> str:
                """1 秒ごとに見て、終わりと判定したときに古い内容が無いことを確かめる。"""
                state = graph_diff.progress(c, graph)
                waited.append(state)
                if state == "DONE":
                    assert removed not in summaries()
                return state

            with (
                patch.object(graph_build_worker, "progress", rewritten),
                patch.object(graph_build_worker, "_DIFF_POLL_SECONDS", 1),
            ):
                for key, removed, dense in (("g", "九年", False), ("h", "ヒスイ", True)):
                    data.remove(key)
                    if dense:
                        # 別の 1 件の抽出が失敗しても、同じように待つ。
                        data.write("i", _DENSE)
                    result = await build("diff")
                    assert result.state == "PUBLISHED" and "WAITING" in waited
                    assert result.error_code == ("DIFF_PARTIAL" if dense else None)
                    published = data.rows(
                        "SELECT JSON_SERIALIZE(edge_json) FROM rag_kb_graph_edges e WHERE EXISTS"
                        " (SELECT 1 FROM rag_kb_graph_heads h WHERE h.build_id=e.build_id)"
                    )
                    assert published and removed not in str(published)
                    assert removed not in str(_found(conn).relations)

            # 作成の途中で DB の処理が切れると、Oracle の Graph は FAILED のまま残る。
            check_lease = graph_candidate_cleanup.CandidateReservation.check_lease

            def interrupt(reservation: graph_candidate_cleanup.CandidateReservation) -> None:
                nonlocal stuck
                stuck = reservation.name
                check_lease(reservation)

                def cancel(worker: Any = reservation._job.connection) -> None:
                    with closing(OracleClient().open_dedicated_connection()) as watcher:
                        while _status(watcher, stuck) != "CREATING":
                            sleep(0.1)
                    worker.cancel()

                Thread(target=cancel).start()

            with patch.object(
                graph_candidate_cleanup.CandidateReservation, "check_lease", interrupt
            ):
                assert (await build("full")).state == "FAILED"
            assert _status(conn, stuck) == "FAILED"
            (target,) = graph_retention.pending(conn, None)
            try:
                graph_retention.retire(conn, target)
                raise AssertionError
            except graph_candidate_cleanup.CandidateUnconfirmed:
                conn.rollback()

            # 所有を確かめられない間は、公開中の Graph を残して止まる。
            reserved = "UPDATE rag_kb_graph_build_events SET step_code=:1"
            reserved += " WHERE build_id=:2 AND step_code=:3"
            for step, previous in (
                ("HIDDEN", "CANDIDATE_RESERVED"),
                ("CANDIDATE_RESERVED", "HIDDEN"),
            ):
                with data.conn.cursor() as cur:
                    cur.execute(
                        reserved.replace("rag_", data.prefix), [step, target.build, previous]
                    )
                conn.commit()
                if step == "HIDDEN":
                    try:
                        graph_delete.delete_all_graphs(conn, lambda: None)
                        raise AssertionError
                    except graph_delete.GraphsRemain as error:
                        assert not error.unpublished
                    assert _found(conn).relations and _status(conn, stuck) == "FAILED"
        finally:
            # システムテーブルの全再作成と同じ削除で片付ける。
            conn.rollback()
            graph_delete.delete_all_graphs(conn, lambda: None)
        assert_gone(shared)
        assert_gone(stuck)
        assert not data.rows("SELECT 1 FROM rag_kb_graph_nodes")
