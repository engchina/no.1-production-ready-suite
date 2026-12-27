"""受け付けた一件を原文から構築し、成功したら公開する。"""

import asyncio
import logging
from collections.abc import Awaitable, Callable, Mapping
from contextlib import closing
from typing import Any

from app.clients.graph_build_inputs import GraphInputs, load_graph_inputs
from app.clients.graph_candidate import Candidate, CandidateError, build_candidate
from app.clients.graph_candidate_cleanup import reclaim_candidate
from app.clients.graph_diff import apply_diff, progress, recover
from app.clients.graph_job_store import BuildConflict, BuildFailure, GraphJobs
from app.clients.graph_publication import publish
from app.clients.oracle import OracleClient, OracleConnectionProtocol
from app.schemas.graph_jobs import BuildKind, GraphBuild

_LOG = logging.getLogger(__name__)
# 差分の反映の終わりを確かめる間隔。DB の常駐ジョブは 1 分ごとに動く。
_DIFF_POLL_SECONDS = 10
# 再試行を頼んでから、失敗が残っていても待つ回数（5 分）。
_RECOVER_POLLS = 30
# 候補の検査の固定の理由。ログに出してよい値だけを挙げる。
_INSPECTIONS = ("incomplete", "counts", "fragment", "coverage", "evidence", "support")


async def run_graph_build(
    knowledge_base_id: str,
    build_id: str,
    *,
    generation: Mapping[str, Any],
    embedding: Mapping[str, Any],
    authorize: Callable[[], Awaitable[bool]],
    kind: BuildKind = "full",
    lease_seconds: int = 180,
) -> GraphBuild:
    """要求者の監査コンテキストで実行。モデルの呼び出しは再試行しない。

    `kind` が `diff` なら、公開中の Graph に変わった原文だけを反映する（D-7325）。
    """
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

    async def reflect(inputs: GraphInputs) -> None:
        """写しの表を直し、常駐ジョブが取り込み終えるのを待つ。抽出は DB の中で進む。"""

        def apply(conn: OracleConnectionProtocol) -> str:
            return apply_diff(
                conn,
                knowledge_base_id=knowledge_base_id,
                build_id=build_id,
                lease_token=token,
                inputs=inputs,
            )

        name = await db._run_transaction(apply)
        patience = 1
        if await db._run_transaction(lambda c: progress(c, name)) == "FAILED":
            # 前の反映から残った失敗。再試行は DB の中で進み、すぐには数に表れない。
            await db._run_transaction(lambda c: recover(c, name))
            patience = _RECOVER_POLLS
        while (state := await db._run_transaction(lambda c: progress(c, name))) != "DONE":
            patience -= state == "FAILED"
            if patience <= 0:
                raise CandidateError("counts", name)
            if pulse.done():
                raise PermissionError
            await asyncio.sleep(_DIFF_POLL_SECONDS)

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
            result = store.finish(build_id, token, failed=failed, failure_code=failure_code)
        except BuildConflict:
            if not store.expire(build_id):
                raise
            return store.get(build_id)
        if result.state != "REVIEW":
            return result
        try:
            return publish(
                conn,
                knowledge_base_id=knowledge_base_id,
                build_id=build_id,
                load_inputs=load_graph_inputs,
            )
        except Exception as exc:
            # 公開の途中の書き込みは savepoint まで戻っている。接続が切れていれば reject も失敗し、
            # 全体が取り消されて、リースの期限切れとして扱われる。
            _LOG.warning("Graph を公開できませんでした（%s）。", type(exc).__name__)
            return store.reject(build_id)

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
            work = reflect(inputs) if kind == "diff" else asyncio.to_thread(extract, inputs)
            # スレッドは取消で停止しない。Oracle の応答までリースと専用接続を保つ。
            task = asyncio.create_task(work)
            try:
                await asyncio.shield(task)
            except asyncio.CancelledError:
                if kind == "diff":
                    # 待つのをやめても、DB の中の反映は続く。次の「差分を反映」が続きから進める。
                    failure_code = BuildFailure.DIFF_UNFINISHED
                    task.cancel()
                await asyncio.gather(task, return_exceptions=True)
                raise
            # 長い外部処理の間に実行権限が変わる。公開する前に確かめる。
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
        # 差分の反映が使うのは公開中の Graph なので、失敗しても回収しない。
        if (
            kind == "full"
            and inputs is not None
            and result.state in ("FAILED", "STALE", "CANCELLED")
        ):
            try:
                await asyncio.to_thread(reclaim, inputs)
            except Exception as exc:
                _LOG.warning("Graph 候補の回収には再照合が必要です（%s）。", type(exc).__name__)
    return result
