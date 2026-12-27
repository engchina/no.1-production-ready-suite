"""利用者に合わせた回答の書き方（3 製品共通。#7304。D-7304）の Agent の分。

1 つのモデルがツールの選択と回答の両方を行うので、書き方を業務 Agent の指示に入れると、呼ぶツール・
スキル・引数まで変わりうる。検査を終えた最終の回答の文だけを、ツールを持たない別の 1 回で書き直す。
"""

from __future__ import annotations

import asyncio
import logging
from collections.abc import Awaitable, Callable
from copy import copy
from datetime import datetime
from typing import Any

from agents import Agent, RunContextWrapper, Runner
from pr_backend_core.answer_style import (
    REWRITE_TIMEOUT_SECONDS,
    RewrittenAnswer,
    accept_rewritten,
    rewrite_input,
    rewrite_system_prompt,
)
from pr_backend_core.observability.model_purpose import async_call_with_model_purpose
from pr_backend_core.observability.tracing import observed_span
from pr_system_settings.answer_style.records import AnswerStyleStore
from pr_system_settings.answer_style.updater import (
    AnswerStyleUpdater,
    StyleQuestion,
    SummarizedStyle,
)

from app.features.agent.answer_data_patches import applied_result
from app.features.agent.answer_passages import is_clarification_only
from app.features.agent.confirmation import RESPONSE_METADATA_KEY, is_confirmation_payload
from app.features.agent.run_facts import RUN_SOURCE_USER, run_source
from app.features.agent.tools import mcp_base_tool_name
from app.security.service import get_security_service

logger = logging.getLogger(__name__)

# 資料（RAG）のツールの名前の先頭。
_RAG_TOOL_PREFIX = "rag_"


def _asked_by_owner(run: Any) -> bool:
    """本人が自分の会話で、公開中の業務 Agent に質問した Run か。

    自動実行・MCP・品質評価・再実行・下書き・system_admin が他の利用者の会話を続けた Run は違う。
    """
    owner = run.thread_owner_user_uuid or run.created_by_user_uuid
    return bool(
        run.thread_id
        and run.created_by_user_uuid
        and run.created_by_user_uuid == owner
        and run.metadata.get("agent_version") != "draft"
        and run_source(run.metadata) == RUN_SOURCE_USER
    )


async def with_answer_style(
    run: Any,
    sdk_agent: Agent[Any],
    result: Any,
    run_sdk: Callable[..., Awaitable[Any]],
    check: Callable[[str], None],
) -> Any:
    """最終の回答の文を、本人に合わせた書き方にした結果。使わない・書き直せないときは元のまま。

    `check` は、引用とデータ参照を確定のときと同じに展開できるか確かめ、だめなら例外を出す。
    """
    from app.features.agent.builtin_runtime import RunCancelledError

    answer = result.final_output
    if (
        not _asked_by_owner(run)
        or list(getattr(result, "interruptions", []) or [])
        or not isinstance(answer, str)
        or not answer.strip()
        or is_clarification_only(answer)
        or is_confirmation_payload(answer)
    ):
        return result
    profile = await asyncio.to_thread(
        get_security_service().answer_style.current, run.created_by_user_uuid
    )
    if not profile.strip():
        return result
    context: RunContextWrapper[Any] = RunContextWrapper(context=result.context_wrapper.context)
    context.usage.add(result.context_wrapper.usage)
    styler = copy(sdk_agent)
    styler.tools = []
    styler.mcp_servers = []
    styler.handoffs = []
    styler.instructions = rewrite_system_prompt(profile)
    styler.output_type = RewrittenAnswer
    styled: Any = None
    with observed_span("agent.answer_style") as span:
        try:
            async with asyncio.timeout(REWRITE_TIMEOUT_SECONDS):
                styled = await async_call_with_model_purpose(
                    "answer.style",
                    run_sdk,
                    run.id,
                    styler,
                    rewrite_input(run.goal, answer),
                    context=context,
                )
            output = RewrittenAnswer.model_validate(styled.final_output)
            text = accept_rewritten(answer, output.answer)
            if text is not None:
                check(text)
        except RunCancelledError:
            raise
        except Exception as exc:  # 書き方は補助。元の回答を出す
            logger.warning(
                "agent_answer_style_failed",
                extra={"run_id": run.id, "error_type": type(exc).__name__},
            )
            text = None
        if text is None:
            span.set_status("skipped")
            # 使わなかった呼び出しの利用量も、Run の利用量に数える。
            result = copy(result)
            result.context_wrapper = styled.context_wrapper if styled is not None else context
            return result
        return applied_result(result, styled, text)


def notify_answer_style(run: Any) -> None:
    """本人の Run が終わったことを知らせる（要るときだけ、裏で更新する）。"""
    if _asked_by_owner(run):
        answer_style_updater.notify(run.created_by_user_uuid)


def own_thread_questions(user_uuid: str, after: datetime) -> list[StyleQuestion]:
    """`after` より後に、本人が自分の会話で送った質問。

    消した会話・下書きの会話は `list_threads` に出ない。RAG の結果に個人用の資料（D-7274）が
    入ったかは Agent から分からないので、資料のツールを使った会話の質問は、すべて材料にしない。
    """
    from app.features.agent.runtime import runtime_repository

    threads = {
        item.thread_id
        for item in runtime_repository.list_threads(user_uuid=user_uuid)
        if item.updated_at > after
    }
    summaries = [item for item in runtime_repository.list_run_summaries() if item.thread_id]
    asked = [
        item
        for item in summaries
        if item.thread_id in threads
        and item.created_by_user_uuid == user_uuid
        and item.source == RUN_SOURCE_USER
        and item.created_at > after
    ]
    candidates = {item.thread_id for item in asked}
    runs = {
        item.id: runtime_repository.get_run(item.id)
        for item in summaries
        if item.thread_id in candidates
    }
    used_documents = {
        run.thread_id
        for run in runs.values()
        if any(
            step.tool_call is not None
            and mcp_base_tool_name(step.tool_call.name).startswith(_RAG_TOOL_PREFIX)
            for step in run.steps
        )
    }
    return [
        StyleQuestion(item.goal, item.created_at)
        for item in asked
        # 回答前の確認への答えは、利用者の質問の文ではない。
        if item.thread_id not in used_documents
        and RESPONSE_METADATA_KEY not in runs[item.id].metadata
    ]


def _generate(system: str, payload: str) -> str:
    from app.features.agent import builtin_runtime

    target = builtin_runtime.resolve_model_target()
    summarizer: Agent[Any] = Agent(
        name="answer_style_summary",
        instructions=system,
        model=builtin_runtime.model_factory(target),
        model_settings=builtin_runtime.model_settings_for(target),
        output_type=SummarizedStyle,
    )

    async def run() -> str:
        result = await async_call_with_model_purpose(
            "answer_style.summarize", Runner.run, summarizer, payload, max_turns=1
        )
        return SummarizedStyle.model_validate(result.final_output).model_dump_json()

    return asyncio.run(run())


def _store() -> AnswerStyleStore:
    return get_security_service().answer_style.store


answer_style_updater = AnswerStyleUpdater(
    product="agent", store=_store, questions=own_thread_questions, generate=_generate
)
