"""製品が使う添付のサービスの入口（3 製品共通。#7123）。

製品が渡すのは、製品の名前・設定・共通認証のサービス・既定の Vision モデルの呼び出しだけ。
"""

from __future__ import annotations

import threading
from collections.abc import Callable
from typing import Any

from ..model import enterprise_ai_connection_for_model, enterprise_ai_vision_model_id
from .models import ChatAttachmentProduct
from .parsing import ImageReader
from .service import ChatAttachmentService


def vision_model_id(settings: Any) -> str | None:
    """画像を読み取る既定の Vision モデル（モデル・接続が無ければ None）。"""
    model_id = enterprise_ai_vision_model_id(settings)
    if not model_id or not enterprise_ai_connection_for_model(settings, model_id).is_configured():
        return None
    return str(model_id)


class ChatAttachmentServiceProvider:
    """process で 1 つの添付のサービス（初めて使うときに作る。保存先は共通認証と同じ DB）。"""

    def __init__(
        self,
        product: ChatAttachmentProduct,
        *,
        settings: Callable[[], Any],
        security: Callable[[], Any],
        image_reader: ImageReader,
    ) -> None:
        self._product: ChatAttachmentProduct = product
        self._settings = settings
        self._security = security
        self._image_reader = image_reader
        self._service: ChatAttachmentService | None = None
        self._lock = threading.Lock()

    def __call__(self) -> ChatAttachmentService:
        with self._lock:
            if self._service is None:
                security = self._security()
                self._service = ChatAttachmentService(
                    security.chat_attachment_store,
                    product=self._product,
                    settings=self._settings,
                    image_reader=self._image_reader,
                    image_model_id=lambda: vision_model_id(self._settings()),
                    # 運用設定 › チャットの添付（製品ごと。既定は無効）。
                    enabled=security.chat_attachment_settings.enabled,
                    settings_failure=security.chat_attachment_settings.failure,
                )
            return self._service

    def set(self, service: ChatAttachmentService | None) -> None:
        """テスト用: service を差し替える（None で既定に戻す）。"""
        with self._lock:
            self._service = service
