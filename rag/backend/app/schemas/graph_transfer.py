"""KB ごとの原文、モデル、認証情報を移さずに Graph の設定を比較する。"""

from collections.abc import Sequence
from typing import Self

from pydantic import BaseModel, ConfigDict, Field, model_validator

from app.rag.graph_build_config import EntityType, GraphBuildConfig, RelationType
from app.schemas.graph_config import GraphConfigData, GraphConfigUpdate, GraphSettings


class GraphTransferRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    settings: GraphSettings | None = None
    source_knowledge_base_id: str | None = Field(default=None, min_length=1, max_length=64)

    @model_validator(mode="after")
    def validate_source(self) -> Self:
        if (self.settings is None) == (self.source_knowledge_base_id is None):
            raise ValueError("取り込む設定とコピー元のいずれか一方を指定してください。")
        return self


class GraphTypeChanges(BaseModel):
    added: list[str]
    removed: list[str]
    changed: list[str]


class GraphTransferPreview(BaseModel):
    update: GraphConfigUpdate
    changed_fields: list[str]
    entity_types: GraphTypeChanges
    relation_types: GraphTypeChanges


def export_settings(source: GraphSettings) -> GraphSettings:
    config = source.config.model_copy(
        update={"extraction_model_ref": None, "embedding_model_ref": None}
    )
    return GraphSettings(config=config, display=source.display)


def _changes(
    before: Sequence[EntityType | RelationType], after: Sequence[EntityType | RelationType]
) -> GraphTypeChanges:
    current = {item.id: item for item in before}
    incoming = {item.id: item for item in after}
    return GraphTypeChanges(
        added=[item.name for item in after if item.id not in current],
        removed=[item.name for item in before if item.id not in incoming],
        changed=[item.name for item in after if item.id in current and current[item.id] != item],
    )


def compare_settings(current: GraphConfigData, source: GraphSettings) -> GraphTransferPreview:
    config = source.config.model_copy(
        update={
            "extraction_model_ref": current.config.extraction_model_ref,
            "embedding_model_ref": current.config.embedding_model_ref,
        }
    )
    update = GraphConfigUpdate(
        config=config,
        display=source.display,
        expected_revision=current.revision,
        expected_display_revision=current.display_revision,
    )
    fields = [
        key
        for key in GraphBuildConfig.model_fields
        if getattr(config, key) != getattr(current.config, key)
    ]
    if source.display != current.display:
        fields.append("display")
    return GraphTransferPreview(
        update=update,
        changed_fields=fields,
        entity_types=_changes(current.config.entity_types, config.entity_types),
        relation_types=_changes(current.config.relation_types, config.relation_types),
    )
