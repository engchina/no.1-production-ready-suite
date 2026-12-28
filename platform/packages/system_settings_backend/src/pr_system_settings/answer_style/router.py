"""利用者ごとの回答の書き方の API（#7304）。

本人の API は、ログインしている利用者の分だけを扱い、ほかの利用者を指定する引数を持たない
（system_admin にも見せない）。監査ログには操作の種類だけを残す。
"""

from __future__ import annotations

import re
from collections.abc import Callable
from datetime import UTC, datetime

from fastapi import APIRouter, Request
from pr_backend_core import ApiResponse
from pr_backend_core.answer_style import ANSWER_STYLE_MAX_CHARS
from pr_backend_core.timezones import UtcDatetime
from pydantic import BaseModel, ConfigDict, Field, field_validator

from ..auth.domain import Principal
from ..auth.errors import SecurityApiError
from ..auth.service import AuthService

_CONTROL_CHAR_RE = re.compile(r"[\x00-\x08\x0b-\x1f\x7f]")


class AnswerStyleData(BaseModel):
    enabled: bool
    text: str
    updated_at: UtcDatetime | None
    version: int
    max_chars: int = ANSWER_STYLE_MAX_CHARS


class AnswerStyleEnabledUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    enabled: bool


class AnswerStyleTextUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    text: str
    version: int = Field(ge=1)

    @field_validator("text")
    @classmethod
    def _text(cls, value: str) -> str:
        text = value.replace("\r\n", "\n").replace("\r", "\n").strip()
        if _CONTROL_CHAR_RE.search(text):
            raise ValueError("改行とタブ以外の制御文字は使えません。")
        if not text:
            raise ValueError("プロファイルを入力してください。")
        if len(text) > ANSWER_STYLE_MAX_CHARS:
            raise ValueError(
                f"プロファイルは {ANSWER_STYLE_MAX_CHARS} 文字以内で入力してください。"
            )
        return text


def build_answer_style_router(
    *,
    get_service: Callable[[], AuthService],
    current_principal: Callable[[Request], Principal],
) -> APIRouter:
    """`/account/answer-style*`。ログインだけで使える。機能がオフの間は、オンにする・直すを断る。"""
    router = APIRouter()

    def data(principal: Principal) -> ApiResponse[AnswerStyleData]:
        style = get_service().answer_style.store.get(principal.user_uuid)
        return ApiResponse(
            data=AnswerStyleData(
                enabled=style.enabled,
                text=style.text,
                updated_at=style.updated_at,
                version=style.version,
            )
        )

    def require_available() -> None:
        if not get_service().answer_style.enabled:
            raise SecurityApiError(
                409,
                "この機能は、管理者がオフにしています。",
                code="ANSWER_STYLE_DISABLED",
            )

    @router.get("/account/answer-style", response_model=ApiResponse[AnswerStyleData])
    def get_answer_style(request: Request) -> ApiResponse[AnswerStyleData]:
        return data(current_principal(request))

    @router.put("/account/answer-style/enabled", response_model=ApiResponse[AnswerStyleData])
    def set_answer_style_enabled(
        payload: AnswerStyleEnabledUpdate, request: Request
    ) -> ApiResponse[AnswerStyleData]:
        principal = current_principal(request)
        if payload.enabled:
            require_available()
        get_service().answer_style.store.set_enabled(
            principal.user_uuid, payload.enabled, datetime.now(UTC)
        )
        return data(principal)

    @router.put("/account/answer-style", response_model=ApiResponse[AnswerStyleData])
    def update_answer_style(
        payload: AnswerStyleTextUpdate, request: Request
    ) -> ApiResponse[AnswerStyleData]:
        """本人が書いた内容を保存する。"""
        principal = current_principal(request)
        require_available()
        if not get_service().answer_style.store.save_text(
            principal.user_uuid,
            payload.text,
            expected_version=payload.version,
            now=datetime.now(UTC),
        ):
            raise SecurityApiError(
                409,
                "ほかの操作で変更されています。最新の内容を読み込んでください。",
                code="ANSWER_STYLE_VERSION_CONFLICT",
            )
        return data(principal)

    @router.delete("/account/answer-style", response_model=ApiResponse[AnswerStyleData])
    def clear_answer_style(request: Request) -> ApiResponse[AnswerStyleData]:
        principal = current_principal(request)
        get_service().answer_style.store.clear(principal.user_uuid)
        return data(principal)

    return router
