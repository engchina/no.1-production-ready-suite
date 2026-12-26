"""チャットで利用者が選べる回答のモデル（3 製品共通。#7234）。

- 選べるのは、モデルの設定で「チャットで選べる」をオンにした登録モデルだけ（既定はオフ）。
- 画面が選ばなければ、これまでどおり検索・回答プロファイル / 業務 Agent / 既定のモデルを使う。
- 選んだモデルが使えなくなったら別のモデルへ切り替えず、理由を返す（#3240）。
"""

from __future__ import annotations

from collections.abc import Callable
from typing import Any

from fastapi import APIRouter, HTTPException
from pr_backend_core.schemas import ApiResponse
from pydantic import BaseModel

from .model import enterprise_ai_model_catalog


class ChatModelOption(BaseModel):
    """チャットの選択肢。接続・上限などの設定は返さない。"""

    model_id: str
    display_name: str


def chat_model_options(settings: Any) -> list[ChatModelOption]:
    """チャットで選べる登録モデル（登録の順）。"""
    return [
        ChatModelOption(model_id=model.model_id, display_name=model.display_name or model.model_id)
        for model in enterprise_ai_model_catalog(settings)
        if model.chat_selectable
    ]


def ensure_chat_model_selectable(settings: Any, model_id: str | None) -> None:
    """選んだモデルをチャットで使えるか確かめる。使えなければ 422（未指定は何もしない）。

    質問を保存する前・モデルを呼ぶ前に呼ぶ。
    """
    if model_id and model_id not in {item.model_id for item in chat_model_options(settings)}:
        raise HTTPException(
            status_code=422,
            detail=(
                f"モデル「{model_id}」はチャットで選べません。別のモデルを選んで送信してください。"
            ),
        )


def build_chat_model_router(*, get_settings: Callable[[], Any]) -> APIRouter:
    """`GET /chat-models`（チャットの権限で読める選択肢）の router を作る。"""
    router = APIRouter(tags=["chat"])

    @router.get("/chat-models", response_model=ApiResponse[list[ChatModelOption]])
    def list_chat_models() -> ApiResponse[list[ChatModelOption]]:
        return ApiResponse(data=chat_model_options(get_settings()))

    return router
