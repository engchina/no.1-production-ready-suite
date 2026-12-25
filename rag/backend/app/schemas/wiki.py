"""KB の所属文書ごとの、原文保存版に結び付く Wiki の構築状態。"""

from datetime import datetime

from pr_backend_core.schemas import Page
from pydantic import BaseModel, Field


class KnowledgeBaseWikiDocument(BaseModel):
    document_id: str
    file_name: str
    status: str
    # 失敗の理由（`timeout` / `build_failed` / `authorization_changed`）。
    failure_code: str | None = None
    updated_at: datetime | None = None


class KnowledgeBaseWikiData(BaseModel):
    # 状態ごとの件数は KB 全体、documents は名前の順の 1 ページ分（#5466）。
    counts: dict[str, int] = Field(default_factory=dict)
    documents: Page[KnowledgeBaseWikiDocument]
    # この要求で待機に入れた文書の数（構築の開始の応答だけ。#7162）。
    queued_count: int | None = None
