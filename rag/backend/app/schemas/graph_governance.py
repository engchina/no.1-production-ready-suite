"""原文を変更しない Graph の訂正と公開の契約。"""

from typing import Annotated, Literal

from pr_backend_core.timezones import UtcDatetime
from pydantic import BaseModel, ConfigDict, Field, StringConstraints, model_validator

MAPPING_ACTOR = "graph-relation-map"
ItemKey = Annotated[str, StringConstraints(pattern=r"^[ne]_[0-9a-f]{64}$")]
Label = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=256)]


class VerifiedIdentifier(BaseModel):
    """管理者が原文の該当箇所と名前空間を指定して確認した番号。"""

    model_config = ConfigDict(extra="forbid")
    namespace: str = Field(strict=True, pattern=r"^[a-z][a-z0-9._-]{0,63}$")
    value: Label
    source_id: str = Field(strict=True, pattern=r"^s_[0-9a-f]{64}$")
    start: int = Field(strict=True, ge=0, lt=10**9)
    confirmed: bool = Field(strict=True)


class AliasProof(BaseModel):
    model_config = ConfigDict(extra="forbid")
    value: Label
    scope: Literal["kb", "document"]
    source_id: str = Field(strict=True, pattern=r"^s_[0-9a-f]{64}$")
    start: int = Field(strict=True, ge=0, lt=10**9)


class ConditionQuote(BaseModel):
    model_config = ConfigDict(extra="forbid")
    source_id: str = Field(strict=True, pattern=r"^s_[0-9a-f]{64}$")
    start: int = Field(strict=True, ge=0, lt=10**9)
    value: str = Field(strict=True, min_length=1, max_length=2000)


class Assessment(BaseModel):
    model_config = ConfigDict(extra="forbid")
    status: Literal["verified", "unverified"]
    condition: ConditionQuote | None = None


class GraphEdit(BaseModel):
    assessment: Assessment | None = None
    assessment_stamp: str | None = Field(default=None, exclude=True)
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    name: Label | None = None
    type_id: Label | None = None
    description: str | None = Field(default=None, min_length=1, max_length=2000)
    alias_proofs: list[AliasProof] = Field(default_factory=list, max_length=32)
    aliases: list[Label] = Field(default_factory=list, max_length=32)
    hidden: bool = Field(default=False, strict=True)
    merge_into: ItemKey | None = None
    identifier: VerifiedIdentifier | None = None


class CreateEdge(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    build_id: str = Field(min_length=1, max_length=64)
    source: str = Field(strict=True, pattern=r"^n_[0-9a-f]{64}$")
    target: str = Field(strict=True, pattern=r"^n_[0-9a-f]{64}$")
    source_id: str | None = Field(strict=True, pattern=r"^s_[0-9a-f]{64}$")
    defer_proof: bool = Field(default=False, strict=True)

    @model_validator(mode="after")
    def proof_choice(self) -> "CreateEdge":
        if self.defer_proof != (self.source_id is None):
            raise ValueError("原文を指定するか、確認待ちを選んでください。")
        return self

    type_id: Label | None = None
    label: Label | None = None
    expected_publication: Literal["automatic", "manual"]
    confirmed: bool = Field(strict=True)


class PublishEdit(BaseModel):
    model_config = ConfigDict(extra="forbid")
    build_id: str = Field(min_length=1, max_length=64)
    item_id: ItemKey
    expected_revision: int = Field(ge=0, lt=10**15, strict=True)


class SaveEdit(PublishEdit):
    proof_source_id: str | None = Field(default=None, strict=True, pattern=r"^s_[0-9a-f]{64}$")
    assessment_context: str | None = Field(default=None, strict=True, pattern=r"^[a-f0-9]{64}$")
    assess: bool = Field(default=False, strict=True)
    expected_publication: Literal["automatic", "manual"]
    edit: GraphEdit


class EditRevision(BaseModel):
    revision: int
    state: Literal["REVIEW", "PUBLISHED"]
    actor_uuid: str = Field(exclude=True)
    actor_display_name: str | None = None
    created_at: UtcDatetime
    edit: GraphEdit


class EditType(BaseModel):
    directed: bool = True
    id: str
    name: str


class MergeChoice(BaseModel):
    item_id: ItemKey
    label: str
    excerpt: str


class RelationChoice(MergeChoice):
    allowed_type_ids: list[str] | None = None


class IdentifierSource(BaseModel):
    document_id: str | None = None
    source_id: str
    text: str


class Governance(BaseModel):
    requires_proof: bool = False
    proof_sources: list[IdentifierSource] = Field(default_factory=list)
    assessment_context: str | None = None
    build_id: str
    revision: int
    publication: Literal["manual", "automatic"]
    item_id: str
    kind: Literal["node", "edge"]
    manual: bool = False
    directed: bool = True
    reference_suggestions: bool = False
    ai_suggested: bool = False
    relation_label: str | None = None
    source_label: str | None = None
    target_label: str | None = None
    relation_choices: list[RelationChoice] = Field(default_factory=list)
    relation_types: list[EditType] = Field(default_factory=list)
    entities_only: bool = False
    merge_choices: list[MergeChoice] = Field(default_factory=list)
    identifier_sources: list[IdentifierSource] = Field(default_factory=list)
    choices_partial: bool = False
    types: list[EditType]
    published: GraphEdit | None
    draft: GraphEdit | None
    history: list[EditRevision]
    history_total: int


class ChangedItem(BaseModel):
    item_id: ItemKey
    kind: Literal["node", "edge"]
    label: str
    hidden: bool
    has_draft: bool
    revision: int


class Changes(BaseModel):
    items: list[ChangedItem]
    partial: bool
