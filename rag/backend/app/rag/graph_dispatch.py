"""受付のコミット後に一度だけ起動し、実行時の管理権限を再確認する。"""

import asyncio
import logging

from pr_system_settings.auth.visibility import can_view_all_users_data

from app.clients.graph_build_inputs import load_graph_inputs
from app.clients.graph_dispatch import Execution, execution, fail_pending
from app.clients.graph_job_store import GraphJobs
from app.clients.graph_publication import publish
from app.clients.oracle import OracleClient
from app.config import get_settings
from app.rag.graph_build_worker import run_graph_build
from app.rag.request_context import (
    audit_request_context_for_principal,
    current_audit_request_context,
)
from app.schemas.graph_jobs import GraphBuild
from app.security.domain import as_principal
from app.security.permissions import GRAPH_BUILD, GRAPH_PUBLISH, MENU_KNOWLEDGE_BASES
from app.security.service import get_security_service

_tasks: set[asyncio.Task[None]] = set()
_log = logging.getLogger(__name__)


def publish_review(
    jobs: GraphJobs,
    build_id: str,
    restore_unmatched: str | None = None,
    acknowledge_drafts: str | None = None,
) -> GraphBuild:
    return publish(
        jobs.conn,
        knowledge_base_id=jobs.kb_id,
        build_id=build_id,
        load_inputs=load_graph_inputs,
        restore_unmatched=restore_unmatched,
        acknowledge_drafts=acknowledge_drafts,
    )


async def _authorized(actor: str, action: str = GRAPH_BUILD) -> bool:
    context = current_audit_request_context()
    if context.user_uuid != actor:
        return False
    settings = get_settings()
    if settings.local_debug_enabled:
        return True
    # 受付後に付与された公開権限で、審査を予定していた候補を自動公開しない。
    if action not in context.graph_actions:
        return False
    principal = as_principal(
        await asyncio.to_thread(get_security_service().principal_for_worker, actor)
    )
    if not {action, MENU_KNOWLEDGE_BASES} <= principal.permissions:
        return False
    fresh = audit_request_context_for_principal(
        {},
        request_id="graph-worker",
        user_uuid=actor,
        allowed_search_answer_profile_ids=principal.allowed_search_answer_profile_ids,
        allowed_knowledge_base_ids=principal.allowed_knowledge_base_ids,
        all_users_visible=can_view_all_users_data(principal),
        settings=settings,
    )
    return (
        fresh.tenant_id_hash == context.tenant_id_hash
        and fresh.all_users_visible == context.all_users_visible
        and fresh.allowed_knowledge_base_ids == context.allowed_knowledge_base_ids
        and fresh.allowed_search_answer_profile_ids == context.allowed_search_answer_profile_ids
    )


async def _dispatch(kb: str, build: GraphBuild, policy: Execution) -> None:
    db = OracleClient()

    async def authorize() -> bool:
        if not await _authorized(build.actor_uuid):
            return False
        current = await db._run_transaction(lambda c: execution(GraphJobs(c, kb)))
        # 上限と設定の版は受付のときだけ確かめる。結果を変えない変更で実行中の構築を捨てない。
        return current is not None and current.result_digest == policy.result_digest

    try:
        if not await authorize():
            raise PermissionError
        # Oracle に渡した処理は中断できない。終了を待って失敗にし、公開や再送をしない。
        async with asyncio.timeout(policy.timeout_seconds):
            result = await run_graph_build(
                kb,
                build.build_id,
                generation=policy.generation,
                embedding=policy.embedding,
                authorize=authorize,
                mapping_policy=policy.digest if policy.relation_mapping_max_calls else None,
            )
        if (
            result.state == "REVIEW"
            and policy.automatic
            and await authorize()
            and await _authorized(build.actor_uuid, GRAPH_PUBLISH)
        ):
            await db._run_transaction(
                lambda c: publish_review(GraphJobs(c, kb, write=True), build.build_id)
            )
    except Exception:
        # 公開前の失敗は REVIEW のまま残し、管理者が再確認できるようにする。
        _log.warning("Graph の起動または自動公開に失敗しました。")
        try:
            await db._run_transaction(
                lambda c: fail_pending(GraphJobs(c, kb, write=True), build.build_id)
            )
        except Exception:
            _log.warning("Graph の起動失敗を記録できませんでした。")


def schedule(kb: str, build: GraphBuild, policy: Execution) -> None:
    task = asyncio.create_task(_dispatch(kb, build, policy))
    _tasks.add(task)
    task.add_done_callback(_tasks.discard)


async def cleanup(kb: str, build_id: str) -> None:
    """専用セッションの排他と帰属検査を通過した候補だけを回収する。"""
    from contextlib import closing

    from app.clients.graph_candidate_cleanup import reclaim_candidate

    def run() -> None:
        with closing(OracleClient().open_dedicated_connection()) as conn:
            reclaim_candidate(
                conn,
                tenant_id_hash=current_audit_request_context().tenant_id_hash,
                knowledge_base_id=kb,
                build_id=build_id,
            )

    try:
        await asyncio.to_thread(run)
    except Exception:
        _log.warning("Graph 候補の回収を保留しました。")
