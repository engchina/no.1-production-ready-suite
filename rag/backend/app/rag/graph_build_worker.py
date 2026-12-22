"""受け付けた一件を原文から構築し、公開待ちで呼び出し元に返す。"""

import asyncio
import logging
from collections.abc import Awaitable, Callable, Mapping
from contextlib import closing
from typing import Any

from app.clients.graph_build_inputs import GraphInputs, load_graph_inputs
from app.clients.graph_candidate import Candidate, CandidateError, build_candidate
from app.clients.graph_candidate_cleanup import reclaim_candidate
from app.clients.graph_job_store import BuildConflict, BuildFailure, GraphJobs
from app.clients.graph_relation_map import suggest
from app.clients.oracle import OracleClient, OracleConnectionProtocol
from app.schemas.graph_jobs import GraphBuild

_LOG = logging.getLogger(__name__)
# 候補の検査の固定の理由。ログに出してよい値だけを挙げる。
_INSPECTIONS = ("incomplete", "counts", "fragment", "coverage", "evidence", "support")


async def run_graph_build(
    knowledge_base_id: str,
    build_id: str,
    *,
    generation: Mapping[str, Any],
    embedding: Mapping[str, Any],
    authorize: Callable[[], Awaitable[bool]],
    lease_seconds: int = 180,
    mapping_policy: str | None = None,
) -> GraphBuild:
    """要求者の監査コンテキストで実行。モデルの呼び出しは再試行しない。"""
    db = OracleClient()

    def jobs(conn: OracleConnectionProtocol) -> GraphJobs:
        return GraphJobs(conn, knowledge_base_id, write=True)

    token = await db._run_transaction(lambda c: jobs(c).claim(build_id, seconds=lease_seconds))
    if token is None:
        return await db._run_transaction(lambda c: GraphJobs(c, knowledge_base_id).get(build_id))

    async def renew() -> bool:
        return await db._run_transaction(
            lambda c: jobs(c).heartbeat(build_id, token, seconds=lease_seconds)
        )

    async def heartbeat() -> None:
        while True:
            await asyncio.sleep(lease_seconds / 3)
            if not await renew():
                return

    def extract(inputs: GraphInputs) -> Candidate:
        with closing(db.open_dedicated_connection()) as connection:
            return build_candidate(
                connection,
                knowledge_base_id=knowledge_base_id,
                build_id=build_id,
                lease_token=token,
                tenant_id_hash=inputs.tenant_id_hash,
                versions=inputs.versions,
                chunks=inputs.chunks,
                config=inputs.config,
                generation=generation,
                embedding=embedding,
            )

    def classify(candidate: Candidate, digest: str) -> None:
        with closing(db.open_dedicated_connection()) as connection:
            suggest(connection, candidate.scope, token, digest, generation)

    def reclaim(inputs: GraphInputs) -> None:
        with closing(db.open_dedicated_connection()) as connection:
            reclaim_candidate(
                connection,
                tenant_id_hash=inputs.tenant_id_hash,
                knowledge_base_id=knowledge_base_id,
                build_id=build_id,
            )

    def finish(conn: OracleConnectionProtocol) -> GraphBuild:
        store = jobs(conn)
        try:
            return store.finish(build_id, token, failed=failed, failure_code=failure_code)
        except BuildConflict:
            if not store.expire(build_id):
                raise
            return store.get(build_id)

    pulse = asyncio.create_task(heartbeat())
    failed = True
    failure_code = BuildFailure.BUILD_FAILED
    inputs = None
    try:
        loaded = await db._run_transaction(
            lambda c: load_graph_inputs(
                c, knowledge_base_id=knowledge_base_id, build_id=build_id, lease_token=token
            )
        )
        if await authorize() and await renew() and not pulse.done():
            inputs = loaded
            # スレッドは取消で停止しない。Oracle の応答までリースと専用接続を保つ。
            task = asyncio.create_task(asyncio.to_thread(extract, inputs))
            try:
                candidate = await asyncio.shield(task)
            except asyncio.CancelledError:
                await asyncio.gather(task, return_exceptions=True)
                raise
            if mapping_policy:
                if not await authorize() or not await renew() or pulse.done():
                    failure_code = BuildFailure.ACCESS_OR_LEASE
                    raise PermissionError
                mapping = asyncio.create_task(
                    asyncio.to_thread(classify, candidate, mapping_policy)
                )
                try:
                    await asyncio.shield(mapping)
                except asyncio.CancelledError:
                    await asyncio.gather(mapping, return_exceptions=True)
                    raise
            # 長い外部処理の間に実行権限が変わる。手動公開でも審査待ちにする前に確かめる。
            try:
                if not await authorize():
                    raise PermissionError
            except Exception:
                failure_code = BuildFailure.ACCESS_OR_LEASE
                raise
            failed = False
        else:
            failure_code = BuildFailure.ACCESS_OR_LEASE
            _LOG.warning("Graph の実行権限またはリースを確認できません。")
    except Exception as exc:
        # DB 応答や原文をログに含めない。候補作成時の応答不明は通常の失敗と区別する。
        reason = type(exc).__name__
        if isinstance(exc, CandidateError) and exc.args[0] in (
            "manifest",
            "oracle",
            "creation_unknown",
        ):
            reason = str(exc.args[0])
            failure_code = BuildFailure(reason.upper())
        elif isinstance(exc, CandidateError) and exc.args[0] in _INSPECTIONS:
            reason = str(exc.args[0])
        elif isinstance(exc, (BuildConflict, KeyError)) and inputs is None:
            # 入力確認には所属・権限・リースも含む。原文の変更と断定しない。
            failure_code = BuildFailure.INPUT_CHECK_FAILED
        _LOG.warning("Graph の構築に失敗しました（%s）。モデルは再試行しません。", reason)
    finally:
        pulse.cancel()
        outcome = (await asyncio.gather(pulse, return_exceptions=True))[0]
        if not failed and isinstance(outcome, Exception):
            failed = True
            failure_code = BuildFailure.ACCESS_OR_LEASE
        result = await db._run_transaction(finish)
        if inputs is not None and result.state in ("FAILED", "STALE", "CANCELLED"):
            try:
                await asyncio.to_thread(reclaim, inputs)
            except Exception as exc:
                _LOG.warning("Graph 候補の回収には再照合が必要です（%s）。", type(exc).__name__)
    return result
