"""利用者に合わせた回答の書き方（3 製品共通。D-7304）の NL2SQL の分。

チャットの説明の文は SQL と同じ 1 回の生成で書く。プロファイルをその生成へ渡すと SQL が変わりうる
ので、SQL を実行した後に、説明の文だけを別の 1 回で書き直す（結果の表の値は送らない）。
"""

from __future__ import annotations

import logging
from collections.abc import Callable
from datetime import datetime
from typing import TYPE_CHECKING

from pr_backend_core.answer_style import (
    RewrittenAnswer,
    accept_rewritten,
    rewrite_input,
    rewrite_system_prompt,
)
from pr_backend_core.observability.model_purpose import call_with_model_purpose
from pr_backend_core.observability.tracing import observed_span
from pr_system_settings.answer_style.updater import (
    AnswerStyleUpdater,
    StyleQuestion,
    SummarizedStyle,
)
from pydantic import BaseModel

from app.security.service import get_security_service

from .structured_outputs import response_format

if TYPE_CHECKING:
    from .service import Nl2SqlService

logger = logging.getLogger(__name__)

# 書き直しは補助なので、短く区切って元の説明を返す。
REWRITE_TIMEOUT_SECONDS = 60.0


def styled_explanation(
    user_uuid: str, question: str, explanation: str, generate: Callable[..., str]
) -> str:
    """利用者に合わせた書き方の説明。使わない・書き直せないときは元の説明のまま。"""
    profile = get_security_service().answer_style.current(user_uuid)
    if not profile.strip() or not explanation.strip():
        return explanation
    with observed_span("nl2sql.answer_style") as span:
        try:
            raw = _generate(
                "answer.style",
                generate,
                rewrite_system_prompt(profile),
                rewrite_input(question, explanation),
                RewrittenAnswer,
                timeout_seconds=REWRITE_TIMEOUT_SECONDS,
                max_retries=0,
            )
            styled = accept_rewritten(explanation, RewrittenAnswer.model_validate_json(raw).answer)
        except Exception as exc:  # 書き方は補助。元の説明で回答する
            logger.warning("nl2sql_answer_style_failed", extra={"error_type": type(exc).__name__})
            styled = None
        if styled is None:
            span.set_status("skipped")
        return styled or explanation


def _generate(
    purpose: str,
    generate: Callable[..., str],
    system: str,
    payload: str,
    output: type[BaseModel],
    **options: float | int,
) -> str:
    return call_with_model_purpose(
        purpose,
        generate,
        prompt=payload,
        context="",
        system_prompt=system,
        response_format=response_format(output),
        **options,
    )


def build_answer_style_updater(
    service: Callable[[], Nl2SqlService],
) -> AnswerStyleUpdater:
    """チャットの本人の質問から、プロファイルを裏で更新する。"""

    def questions(user_uuid: str, after: datetime) -> list[StyleQuestion]:
        return service().own_chat_questions(user_uuid, after=after)

    def generate(system: str, payload: str) -> str:
        client = service()._enterprise_ai_client
        return _generate(
            "answer_style.summarize", client.generate, system, payload, SummarizedStyle
        )

    return AnswerStyleUpdater(
        product="nl2sql",
        store=lambda: get_security_service().answer_style.store,
        questions=questions,
        generate=generate,
    )
