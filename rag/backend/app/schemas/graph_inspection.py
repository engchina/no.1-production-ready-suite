"""公開前の抽出内容。型の判定と原文の抜粋に限定し、公開後の状態と区別する。"""

from typing import Literal

from pydantic import BaseModel


class InspectionItem(BaseModel):
    title: str
    type_name: str | None
    reason: Literal["unknown_type", "missing_endpoint", "endpoint_type", "entities_only"] | None
    excerpt: str
    excerpt_truncated: bool
    source_row: int
    source_count: int


class GraphInspection(BaseModel):
    build_id: str
    entity_count: int
    relation_count: int
    entities: list[InspectionItem | None]
    relations: list[InspectionItem | None]
