"""KB 管理者が確認した小規模な試行だけを実行し、公開処理には渡さない。"""

import asyncio
import logging
from contextlib import closing
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException
from pr_backend_core.api import OffsetParams, offset_params

from app.api.routes.knowledge_graph_builds import _run
from app.clients.graph_candidate_cleanup import reclaim_candidate
from app.clients.graph_job_store import BuildConflict, GraphJobs
from app.clients.graph_trial_inputs import documents
from app.clients.graph_trial_store import Trial, estimate_trial, extract, pending_cleanup, reserve
from app.clients.oracle import OracleClient
from app.rag.graph_dispatch import _authorized
from app.rag.request_context import current_audit_request_context
from app.schemas.common import ApiResponse, Page
from app.schemas.graph_trials import (
    EstimateRequest,
    Operation,
    TrialConfirmation,
    TrialDocument,
    TrialEstimate,
    TrialResult,
)
from app.security.permissions import GRAPH_PREVIEW, GRAPH_SUGGEST

router = APIRouter(prefix="/{knowledge_base_id}/graph")
_log = logging.getLogger(__name__)
_tasks: set[asyncio.Task[TrialResult]] = set()


@router.get("/trial-documents")
async def list_documents(
    knowledge_base_id: str,
    paging: Annotated[OffsetParams, Depends(offset_params(default=50, max_limit=100))],
) -> ApiResponse[Page[TrialDocument]]:
    return await _run(knowledge_base_id, lambda jobs: documents(jobs, paging.limit, paging.offset))


def _action(operation: Operation) -> str:
    return GRAPH_SUGGEST if operation == "suggestions" else GRAPH_PREVIEW


@router.post("/trial-estimates")
async def estimate(knowledge_base_id: str, request: EstimateRequest) -> ApiResponse[TrialEstimate]:
    if _action(request.operation) not in current_audit_request_context().graph_actions:
        raise HTTPException(403, "この操作を見積もる権限がありません。")
    pending = await _run(knowledge_base_id, pending_cleanup, write=True)
    for trial_id, tenant in pending.data or []:
        await _cleanup(knowledge_base_id, trial_id, tenant)
    return await _run(knowledge_base_id, lambda jobs: estimate_trial(jobs, request))


async def _cleanup(kb: str, trial_id: str, tenant: str | None) -> bool:
    def cleanup() -> None:
        with closing(OracleClient().open_dedicated_connection()) as conn:
            reclaim_candidate(
                conn, tenant_id_hash=tenant, knowledge_base_id=kb, build_id=trial_id, trial=True
            )

    try:
        await asyncio.to_thread(cleanup)
        return True
    except Exception:
        _log.warning("Graph の試行候補を回収できませんでした。")
        return False


async def _perform(trial: Trial) -> TrialResult:
    db = OracleClient()

    def run() -> TrialResult:
        # モデルを呼ぶ区間では接続エラーでも再試行しない。
        with closing(db.open_dedicated_connection()) as conn:
            return extract(conn, trial)

    success = False
    pending = False
    try:
        if not await _authorized(trial.actor, _action(trial.sample.estimate.operation)):
            raise BuildConflict
        result = await asyncio.to_thread(run)
        if not await _authorized(trial.actor, _action(trial.sample.estimate.operation)):
            raise BuildConflict
        await db._run_transaction(lambda c: trial.check(GraphJobs(c, trial.kb)))
        success = True
    finally:
        try:
            await db._run_transaction(lambda c: trial.finish(c, success=success))
        finally:
            if trial.sample.estimate.operation == "previews":
                pending = not await _cleanup(trial.kb, trial.id, trial.sample.inputs.tenant_id_hash)
    if not await _authorized(trial.actor, _action(trial.sample.estimate.operation)):
        raise BuildConflict
    await db._run_transaction(lambda c: trial.check(GraphJobs(c, trial.kb)))
    return result.model_copy(update={"cleanup_pending": pending})


async def _start(
    kb: str, operation: Operation, request: TrialConfirmation
) -> ApiResponse[TrialResult]:
    async def execute() -> TrialResult:
        trial = await OracleClient()._run_transaction(
            lambda c: reserve(GraphJobs(c, kb, write=True), operation, request)
        )
        return await _perform(trial)

    # クライアントの切断後も候補の回収と実行記録の確定まで進める。
    task = asyncio.create_task(execute())
    _tasks.add(task)

    def done(t: asyncio.Task[TrialResult]) -> None:
        _tasks.discard(t)
        if not t.cancelled():
            t.exception()

    task.add_done_callback(done)
    try:
        return ApiResponse(data=await asyncio.shield(task))
    except KeyError:
        raise HTTPException(404, "対象が見つかりません。") from None
    except BuildConflict:
        raise HTTPException(
            409, "対象や設定、実行状況を確認してから再度見積もってください。"
        ) from None
    except Exception:
        raise HTTPException(
            503, "試行を完了できませんでした。費用が発生した可能性があります。"
        ) from None


@router.post("/suggestions")
async def suggest(knowledge_base_id: str, request: TrialConfirmation) -> ApiResponse[TrialResult]:
    return await _start(knowledge_base_id, "suggestions", request)


@router.post("/previews")
async def preview(knowledge_base_id: str, request: TrialConfirmation) -> ApiResponse[TrialResult]:
    return await _start(knowledge_base_id, "previews", request)
