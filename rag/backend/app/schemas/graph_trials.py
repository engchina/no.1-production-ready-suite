"""少量の原文による試行。費用の確認は操作と原文の版に結び付ける。"""

from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator

Operation = Literal["suggestions", "previews"]
_Document = Annotated[str, Field(min_length=1, max_length=64)]


class TrialDocument(BaseModel):
    document_id: str
    title: str


class Sample(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    document_ids: list[_Document] = Field(min_length=1, max_length=3)

    @field_validator("document_ids")
    @classmethod
    def unique(cls, ids: list[str]) -> list[str]:
        if len(set(ids)) != len(ids) or any(not i.strip() for i in ids):
            raise ValueError("異なる文書を選択してください。")
        return sorted(ids)


class EstimateRequest(Sample):
    operation: Operation


class TrialConfirmation(Sample):
    digest: str = Field(pattern="^[0-9a-f]{64}$")
    request_key: str = Field(pattern="^[a-zA-Z0-9_-]{16,128}$")
    accept_unknown_cost: bool


class TrialEstimate(EstimateRequest):
    chunk_count: int
    characters: int
    sampled: bool
    config_revision: int
    extraction_model: str
    embedding_model: str | None
    digest: str


class Source(BaseModel):
    id: int
    document_id: str
    chunk_id: str
    text: str


class Item(BaseModel):
    id: int
    type_name: str | None
    allowed: bool
    refs: list[int]


class EntityPreview(Item):
    title: str


class RelationPreview(Item):
    source: int
    target: int


class TrialResult(BaseModel):
    trial_id: str
    estimate: TrialEstimate
    entities: list[EntityPreview]
    relations: list[RelationPreview]
    sources: list[Source]
    truncated: bool
    cleanup_pending: bool = False
