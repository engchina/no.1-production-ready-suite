"""個人用の資料（#7274）の上限と、名前を残さないための決まり（D-7274）。

利用者が自分だけの資料を登録する機能。見え方の範囲は ``request_context.PersonalScope`` と
``clients.oracle._with_personal_scope`` が 1 か所で決める。
"""

from __future__ import annotations

from collections.abc import Iterable, Mapping
from dataclasses import dataclass
from pathlib import PurePath
from typing import TYPE_CHECKING
from uuid import uuid4

from app.config import Settings

if TYPE_CHECKING:
    from app.clients.oracle import StoredMessage

# 監査ログ・通常のログ・後始末の記録で、個人用の資料のファイル名の代わりに残す名前。
PERSONAL_DOCUMENT_LABEL = "個人用の資料"
PERSONAL_KNOWLEDGE_BASE_DESCRIPTION = "利用者が登録した個人用の資料が入るナレッジベースです。"
PERSONAL_STORAGE_PREFIX = "personal"
# 個人用の資料も検索したことを残す、質問・回答・実行の記録の項目。
PERSONAL_DOCUMENTS_KEY = "personal_documents"


class PersonalDocumentLimitError(ValueError):
    """個人用の資料の件数か合計の大きさの上限を超える登録。"""


@dataclass(frozen=True, slots=True)
class PersonalDocumentUsage:
    """登録済みの個人用の資料の件数と合計の大きさ。"""

    files: int = 0
    total_bytes: int = 0
    # 取り込みが済んで検索できる件数。
    searchable_files: int = 0

    @classmethod
    def from_row(cls, row: Mapping[str, object] | None) -> PersonalDocumentUsage:
        values = row or {}
        return cls(
            files=int(str(values.get("file_count") or 0)),
            total_bytes=int(str(values.get("total_bytes") or 0)),
            searchable_files=int(str(values.get("searchable_count") or 0)),
        )


@dataclass(frozen=True, slots=True)
class PersonalDocumentLimits:
    """1 人が登録できる個人用の資料の上限（``.env``）。"""

    max_files: int
    max_bytes: int

    @classmethod
    def from_settings(cls, settings: Settings) -> PersonalDocumentLimits:
        return cls(
            max_files=settings.personal_documents_max_files,
            max_bytes=settings.personal_documents_max_bytes,
        )

    def check(self, usage: PersonalDocumentUsage, *, added_files: int, added_bytes: int) -> None:
        """登録した後の件数・大きさが上限を超えるなら、理由を示して止める。"""
        if usage.files + added_files > self.max_files:
            raise PersonalDocumentLimitError(
                f"個人用の資料は {self.max_files} 件まで登録できます"
                f"（登録済み {usage.files} 件、追加 {added_files} 件）。"
                "使わない資料を削除してください。"
            )
        if usage.total_bytes + added_bytes > self.max_bytes:
            raise PersonalDocumentLimitError(
                f"個人用の資料は合計 {_size(self.max_bytes)} まで登録できます"
                f"（登録済み {_size(usage.total_bytes)}、追加 {_size(added_bytes)}）。"
                "使わない資料を削除してください。"
            )


def _size(value: int) -> str:
    gib = 1024**3
    if value >= gib:
        return f"{value / gib:.1f}".removesuffix(".0") + " GiB"
    return f"{value / 1024**2:.1f}".removesuffix(".0") + " MiB"


def personal_storage_key(file_name: str) -> str:
    """原本の保存先。ログや後始末の記録に残るので、ファイル名を入れず拡張子だけを残す。"""
    return f"{PERSONAL_STORAGE_PREFIX}/{uuid4().hex}/source{PurePath(file_name).suffix.lower()}"


def used_personal_documents(messages: Iterable[StoredMessage]) -> bool:
    """会話の中（いまの分岐の外も含む。#7236）に、個人用の資料も検索した質問があるか（#7274）。

    前の回答の内容は、履歴・質問の補完・確認の回答・資料を選んだ再検索を通して、後の回答へ何度でも
    渡る。経路ごとに追わず、会話で一度使ったら、その後の回答をすべて同じに扱う。
    """
    return any((item.file_scope or {}).get(PERSONAL_DOCUMENTS_KEY) is True for item in messages)
