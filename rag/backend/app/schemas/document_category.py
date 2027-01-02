"""文書の分類の一覧（大分類 → 中分類 → 小分類）の API の型（#2131）。"""

from __future__ import annotations

from typing import Literal

from pr_backend_core.input_text import check_name_chars
from pydantic import BaseModel, ConfigDict, Field, field_validator

from app.schemas.search import CategoryFilters


class DocumentCategory(BaseModel):
    """分類の 1 件と、その下の分類（並び順）。"""

    id: str
    name: str
    # 1 = 大分類、2 = 中分類、3 = 小分類。
    level: int
    parent_id: str | None = None
    # この分類（とその下の分類）を使っている文書の数。「文書の分類」の画面の権限が無ければ null。
    document_count: int | None = None
    children: list[DocumentCategory] = Field(default_factory=list)


class DocumentCategoryCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    # 親の分類（大分類を作るときは省略）。
    parent_id: str | None = Field(default=None, max_length=64)
    name: str = Field(min_length=1, max_length=400)

    _name_chars = field_validator("name", mode="before")(check_name_chars)


class DocumentCategoryUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: str = Field(min_length=1, max_length=400)

    _name_chars = field_validator("name", mode="before")(check_name_chars)


class DocumentCategoryMove(BaseModel):
    model_config = ConfigDict(extra="forbid")

    # 同じ親の下で 1 つ前（up）・後（down）へ。
    direction: Literal["up", "down"]


class CategoryOutsideQuery(BaseModel):
    """図に出した文書のうち、選んだ分類に合わないものを尋ねる要求（#7271）。"""

    model_config = ConfigDict(extra="forbid")

    document_ids: list[str] = Field(min_length=1, max_length=5000)
    filters: CategoryFilters


class CategoryOutside(BaseModel):
    document_ids: list[str]


class DocumentCategoryRenamed(BaseModel):
    """名前の変更の結果（分類の値を変えた文書の数）。"""

    updated_document_count: int
