"""利用者ごとの回答の書き方の API（#7304）。

本人の API は、ログインしている利用者の分だけを扱い、ほかの利用者を指定する引数を持たない
（system_admin にも見せない）。監査ログには操作の種類だけを残す。
"""

from __future__ import annotations

from collections.abc import Callable
from datetime import UTC, datetime

from fastapi import APIRouter, Request
from pr_backend_core import ApiResponse
from pr_backend_core.answer_style import ANSWER_STYLE_MAX_CHARS
from pr_backend_core.timezones import UtcDatetime
from pydantic import BaseModel, ConfigDict, Field, field_validator

from ..auth.domain import Principal
from ..auth.errors import ROUTE_FORBIDDEN_CODE, SecurityApiError
from ..auth.service import AuthService
from .updater import MIN_NEW_QUESTIONS, normalize_style_text


class AnswerStyleData(BaseModel):
    # 管理者が機能をオンにしているか。
    available: bool
    enabled: bool
    text: str
    # 本人が直した（自動の更新を止めている）。
    edited: bool
    updated_at: UtcDatetime | None
    version: int
    max_chars: int = ANSWER_STYLE_MAX_CHARS
    questions_per_update: int = MIN_NEW_QUESTIONS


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
        text = normalize_style_text(value)
        if not text:
            raise ValueError("プロファイルを入力してください。")
        if len(text) > ANSWER_STYLE_MAX_CHARS:
            raise ValueError(
                f"プロファイルは {ANSWER_STYLE_MAX_CHARS} 文字以内で入力してください。"
            )
        return text


class AnswerStyleSettingsData(BaseModel):
    enabled: bool


def build_answer_style_router(
    *,
    get_service: Callable[[], AuthService],
    current_principal: Callable[[Request], Principal],
) -> APIRouter:
    """`/account/answer-style*` はログインだけで使え、`/settings/answer-style` は system_admin。"""
    router = APIRouter()

    def data(principal: Principal) -> ApiResponse[AnswerStyleData]:
        store = get_service().answer_style.store
        style = store.get(principal.user_uuid)
        return ApiResponse(
            data=AnswerStyleData(
                available=store.feature_enabled(),
                enabled=style.enabled,
                text=style.text,
                edited=style.edited,
                updated_at=style.updated_at,
                version=style.version,
            )
        )

    def require_available() -> None:
        if not get_service().answer_style.store.feature_enabled():
            raise SecurityApiError(
                409,
                "この機能は、システム設定でオフになっています。",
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
        """本人が直した内容を保存する。「自動に戻す」まで自動の更新を止める。"""
        principal = current_principal(request)
        require_available()
        if not get_service().answer_style.store.save_edited(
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

    @router.post("/account/answer-style/auto", response_model=ApiResponse[AnswerStyleData])
    def resume_answer_style_auto(request: Request) -> ApiResponse[AnswerStyleData]:
        principal = current_principal(request)
        get_service().answer_style.store.resume_auto(principal.user_uuid)
        return data(principal)

    @router.delete("/account/answer-style", response_model=ApiResponse[AnswerStyleData])
    def clear_answer_style(request: Request) -> ApiResponse[AnswerStyleData]:
        principal = current_principal(request)
        get_service().answer_style.store.clear(principal.user_uuid, datetime.now(UTC))
        return data(principal)

    def require_system_admin(request: Request) -> None:
        if not current_principal(request).is_system_admin:
            raise SecurityApiError(
                403, "この設定は system_admin だけが扱えます。", code=ROUTE_FORBIDDEN_CODE
            )

    @router.get("/settings/answer-style", response_model=ApiResponse[AnswerStyleSettingsData])
    def get_settings(request: Request) -> ApiResponse[AnswerStyleSettingsData]:
        require_system_admin(request)
        enabled = get_service().answer_style.store.feature_enabled()
        return ApiResponse(data=AnswerStyleSettingsData(enabled=enabled))

    @router.put("/settings/answer-style", response_model=ApiResponse[AnswerStyleSettingsData])
    def update_settings(
        payload: AnswerStyleEnabledUpdate, request: Request
    ) -> ApiResponse[AnswerStyleSettingsData]:
        require_system_admin(request)
        get_service().answer_style.store.set_feature_enabled(payload.enabled, datetime.now(UTC))
        return ApiResponse(data=AnswerStyleSettingsData(enabled=payload.enabled))

    return router
