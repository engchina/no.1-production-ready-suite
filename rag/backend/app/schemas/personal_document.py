"""個人用の資料（#7274）の API スキーマ。"""

from __future__ import annotations

from pydantic import BaseModel, Field

from app.schemas.document import BatchUploadResult, DocumentSummary, DuplicateDocumentRef


class PersonalDocumentItem(DocumentSummary):
    """「個人用の資料」の一覧の 1 件。"""

    # 見ている利用者の資料か。system_admin が他の利用者の資料を見るときは false（表示と削除だけ）。
    owned: bool = True
    # 持ち主の表示名（system_admin だけ。引けない利用者は空）。
    owner_display_name: str = ""
    # 持ち主の利用者が削除済みか（system_admin だけ）。
    owner_deleted: bool = False


class PersonalDocumentDetail(PersonalDocumentItem):
    """「個人用の資料」の 1 件（取り込みに失敗した理由・取り込まない理由の重複元を含む）。"""

    error_message: str | None = None
    # 同じ持ち主の、同じ内容の資料（重複の判定は持ち主をまたがない）。
    duplicate_source: DuplicateDocumentRef | None = None


class PersonalDocumentUsageData(BaseModel):
    """登録済みの件数・合計の大きさと、その上限（本人の分）。"""

    files: int
    total_bytes: int
    searchable_files: int
    max_files: int
    max_bytes: int


class PersonalUploadResult(BatchUploadResult):
    """登録の結果。登録した資料は、すぐに取り込みを始める。"""

    # 登録したが、同じ内容の資料があるため取り込まない件数。
    duplicate_count: int = Field(default=0, ge=0)
    # 登録したが、取り込みを始められなかった件数（一覧の「取り込む」でやり直せる）。
    not_started_count: int = Field(default=0, ge=0)
