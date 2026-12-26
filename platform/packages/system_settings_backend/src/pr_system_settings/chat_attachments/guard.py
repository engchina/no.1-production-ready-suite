"""添付の文の安全チェック（OCI Guardrails。3 製品共通。#7123）。

安全チェックの設定（`PLATFORM_GUARDRAILS_INPUT_ENABLED`）がオンのとき、添付の文をモデルに渡す直前に
検査する。検査するのは渡す文だけで、分割して並列に送る。攻撃・不適切な内容が見つかった添付と、検査を
完了できなかった添付は使わない。個人情報は伏せない（利用者が渡した資料の値が欠けると答えられない）。
"""

from __future__ import annotations

import hashlib
import threading
from collections import OrderedDict
from collections.abc import Callable, Mapping, Sequence
from concurrent.futures import ThreadPoolExecutor
from contextvars import copy_context
from typing import Any, Final, Protocol

from ..guardrails import GuardrailInspection, OciGuardrailsClient
from .models import NOTICE_SAFETY_BLOCKED, NOTICE_SAFETY_UNAVAILABLE

# 1 回の検査に渡す文字数。長い文は 5 秒の期限を超える（実測: 8,000 字で約 2.5 秒、16,000 字で
# 約 5.5 秒）。前後を重ねて、区切りをまたぐ文も検査する。
CHECK_CHARACTERS: Final = 2_000
CHECK_OVERLAP: Final = 200
CHECK_PARALLEL: Final = 8
# 期限・接続の失敗は 1 回だけ試し直す。
CHECK_ATTEMPTS: Final = 2
# 検査した文（hash）の結果を覚える数。同じ添付を続けて質問するたびに検査し直さない。
_CACHE_SIZE: Final = 4_096


class _Inspector(Protocol):
    def inspect_text(self, text: str) -> GuardrailInspection | None: ...


def check_pieces(text: str) -> list[str]:
    """検査する単位に分ける（空白だけの単位は除く）。"""
    step = CHECK_CHARACTERS - CHECK_OVERLAP
    starts = range(0, max(len(text) - CHECK_OVERLAP, 1), step)
    return [piece for start in starts if (piece := text[start : start + CHECK_CHARACTERS]).strip()]


class AttachmentGuard:
    def __init__(
        self,
        settings: Callable[[], Any],
        *,
        client: Callable[[Any], _Inspector] = OciGuardrailsClient,
    ) -> None:
        self._settings = settings
        self._client = client
        self._results: OrderedDict[str, bool] = OrderedDict()
        self._lock = threading.Lock()

    def check(self, texts: Mapping[str, Sequence[str]]) -> dict[str, str]:
        """添付の ID → モデルに渡す文 を検査し、使えない添付の理由（`NOTICE_SAFETY_*`）を返す。"""
        settings = self._settings()
        if not getattr(settings, "guardrails_input_enabled", False):
            return {}
        jobs = {
            (attachment_id, piece)
            for attachment_id, values in texts.items()
            for text in values
            for piece in check_pieces(text)
        }
        if not jobs:
            return {}
        client = self._client(settings)
        found: dict[str, str] = {}
        with ThreadPoolExecutor(max_workers=min(CHECK_PARALLEL, len(jobs))) as pool:
            futures = [
                (attachment_id, pool.submit(copy_context().run, self._inspect, client, piece))
                for attachment_id, piece in jobs
            ]
            for attachment_id, future in futures:
                reason = future.result()
                # 攻撃・不適切の検出を、検査できなかったことより先に知らせる。
                if reason and found.get(attachment_id) != NOTICE_SAFETY_BLOCKED:
                    found[attachment_id] = reason
        return found

    def _inspect(self, client: _Inspector, text: str) -> str | None:
        key = hashlib.sha256(text.encode()).hexdigest()
        with self._lock:
            flagged = self._results.get(key)
        if flagged is None:
            inspection = self._inspection(client, text)
            if inspection is None:
                return NOTICE_SAFETY_UNAVAILABLE
            flagged = bool(inspection.prompt_injection or inspection.moderation_categories)
            with self._lock:
                self._results[key] = flagged
                if len(self._results) > _CACHE_SIZE:
                    self._results.popitem(last=False)
        return NOTICE_SAFETY_BLOCKED if flagged else None

    @staticmethod
    def _inspection(client: _Inspector, text: str) -> GuardrailInspection | None:
        for _attempt in range(CHECK_ATTEMPTS):
            try:
                inspection = client.inspect_text(text)
            except Exception:  # nosec B112 - 詳細は client がログに残す。添付は使わない
                continue
            if inspection is not None:
                return inspection
        return None
