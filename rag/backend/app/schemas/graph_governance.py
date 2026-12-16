"""原文を変更しない Graph の訂正と公開の契約。"""

from typing import Annotated, Literal

from pr_backend_core.timezones import UtcDatetime
from pydantic import BaseModel, ConfigDict, Field, StringConstraints

ItemKey = Annotated[str, StringConstraints(pattern=r"^[ne]_[0-9a-f]{64}$")]
Label = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=256)]


class GraphEdit(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    name: Label | None = None
    type_id: Label | None = None
    description: str | None = Field(default=None, min_length=1, max_length=2000)
    aliases: list[Label] = Field(default_factory=list, max_length=32)
    hidden: bool = Field(default=False, strict=True)
    merge_into: ItemKey | None = None


class PublishEdit(BaseModel):
    model_config = ConfigDict(extra="forbid")
    build_id: str = Field(min_length=1, max_length=64)
    item_id: ItemKey
    expected_revision: int = Field(ge=0, lt=10**15, strict=True)


class SaveEdit(PublishEdit):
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
    id: str
    name: str


class Governance(BaseModel):
    build_id: str
    revision: int
    publication: Literal["manual", "automatic"]
    item_id: str
    kind: Literal["node", "edge"]
    types: list[EditType]
    published: GraphEdit | None
    draft: GraphEdit | None
    history: list[EditRevision]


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
