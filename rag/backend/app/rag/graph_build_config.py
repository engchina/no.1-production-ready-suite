"""KB ごとの Graph の設定。検査と版の比較では保存・抽出・公開を行わない。"""

import hashlib
import json
from dataclasses import dataclass
from typing import Annotated, Literal, Self

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, model_validator

Text = Annotated[str, StringConstraints(strict=True, strip_whitespace=True, min_length=1)]
Mode = Literal["automatic", "guided", "strict"]
ColorRole = Literal["primary", "detail", "group", "technical"]


class _Settings(BaseModel):
    model_config = ConfigDict(frozen=True, extra="forbid", str_strip_whitespace=True)


class _TypeDefinition(_Settings):
    id: Text
    name: Text
    description: Text | None = None
    examples: tuple[Text, ...] = ()


class EntityType(_TypeDefinition):
    """関係の端点になれる型。"""


class RelationType(_TypeDefinition):
    directed: bool = Field(default=True, strict=True)
    source_types: tuple[Text, ...] = ()
    target_types: tuple[Text, ...] = ()


class TypeMapping(_Settings):
    source: Text
    target: Text


def _check_mappings(items: tuple[TypeMapping, ...], ids: set[str]) -> None:
    """型の対応は単一の終点へ辿れるものに限る。関係そのものの閉路は許す。"""
    targets: dict[str, str] = {}
    for item in items:
        if item.source not in ids or item.target not in ids:
            raise ValueError("対応に未定義の型があります。")
        if item.source in targets:
            raise ValueError("対応元の型が重複しています。")
        targets[item.source] = item.target
    checked: set[str] = set()
    for start in targets:
        path: set[str] = set()
        current = start
        while current in targets and current not in checked:
            if current in path:
                raise ValueError("型の対応が循環しています。")
            path.add(current)
            current = targets[current]
        checked.update(path)


class GraphBuildConfig(_Settings):
    """複製できる構築設定。モデルは参照だけを持ち、省略時はシステム設定に従う。"""

    schema_version: Literal[1]
    mode: Mode
    entity_types: tuple[EntityType, ...] = ()
    relation_types: tuple[RelationType, ...] = ()
    entity_mappings: tuple[TypeMapping, ...] = ()
    relation_mappings: tuple[TypeMapping, ...] = ()
    extraction_model_ref: Text | None = None
    embedding_model_ref: Text | None = None
    language: Text | None = None
    map_relations: bool = Field(default=True, strict=True)
    normalize_entities: bool = Field(default=True, strict=True)
    publication: Literal["automatic", "manual"] = "automatic"

    @model_validator(mode="before")
    @classmethod
    def infer_mode(cls, data: object) -> object:
        if not isinstance(data, dict):
            return data
        if type(data.get("schema_version")) is not int:
            raise ValueError("設定形式の版を整数で指定してください。")
        if "mode" not in data:
            return {**data, "mode": "guided" if data.get("entity_types") else "automatic"}
        return data

    @model_validator(mode="after")
    def validate_ontology(self) -> Self:
        entities = {item.id for item in self.entity_types}
        relations = {item.id for item in self.relation_types}
        if len(entities | relations) != len(self.entity_types) + len(self.relation_types):
            raise ValueError("型の識別子が重複しています。")
        for types in (self.entity_types, self.relation_types):
            if len({item.name for item in types}) != len(types):
                raise ValueError("型の名前が重複しています。")
        if self.mode != "automatic" and not entities:
            raise ValueError("型を指定する場合はエンティティ型を定義してください。")
        for relation in self.relation_types:
            for ends in (relation.source_types, relation.target_types):
                if not set(ends) <= entities:
                    raise ValueError("関係の端点に未定義のエンティティ型があります。")
                if len(set(ends)) != len(ends):
                    raise ValueError("関係の端点の型が重複しています。")
        _check_mappings(self.entity_mappings, entities)
        _check_mappings(self.relation_mappings, relations)
        return self

    @property
    def entity_type_list(self) -> tuple[str, ...] | None:
        """自動では Oracle に引数を渡さず、指定時も名前だけを渡す。"""
        if self.mode == "automatic":
            return None
        return tuple(item.name for item in self.entity_types)

    @property
    def entities_only(self) -> bool:
        return self.mode == "strict" and not self.relation_types

    @property
    def digest(self) -> str:
        data = json.dumps(
            self.model_dump(mode="json"), ensure_ascii=False, sort_keys=True, separators=(",", ":")
        )
        return hashlib.sha256(data.encode()).hexdigest()


def _unique_fields(pairs: list[tuple[str, object]]) -> dict[str, object]:
    fields = dict(pairs)
    if len(fields) != len(pairs):
        raise ValueError("設定の項目名が重複しています。")
    return fields


def parse_graph_config(raw: bytes, *, max_bytes: int) -> GraphBuildConfig:
    """設定を取り込む前に、呼び出し元の上限と入れ子を含む項目の重複を検査する。"""
    if len(raw) > max_bytes:
        raise ValueError("設定のファイルが上限を超えています。")
    try:
        data = json.loads(raw.decode("utf-8"), object_pairs_hook=_unique_fields)
    except (UnicodeDecodeError, json.JSONDecodeError, RecursionError) as exc:
        raise ValueError("設定の JSON を読み取れません。") from exc
    return GraphBuildConfig.model_validate(data)


class GraphDisplayConfig(_Settings):
    """色は構築設定の指紋と独立して変更できる。"""

    roles: tuple[tuple[Text, ColorRole], ...] = ()

    def for_types(self, config: GraphBuildConfig) -> dict[str, ColorRole]:
        overrides = dict(self.roles)
        if len(overrides) != len(self.roles):
            raise ValueError("表示する型の識別子が重複しています。")
        if not overrides.keys() <= {item.id for item in config.entity_types}:
            raise ValueError("表示設定に未定義の型があります。")
        return {item.id: overrides.get(item.id, "primary") for item in config.entity_types}


@dataclass(frozen=True, slots=True)
class GraphConfigRevision:
    knowledge_base_id: str
    revision: int
    config: GraphBuildConfig

    def __post_init__(self) -> None:
        if type(self.revision) is not int or not 0 < self.revision < 10**18:
            raise ValueError("設定の版番号が不正です。")


def next_config_revision(
    knowledge_base_id: str,
    config: GraphBuildConfig,
    *,
    expected_revision: int,
    current: GraphConfigRevision | None,
) -> GraphConfigRevision:
    """保存候補を決める。DB 側でも同じ KB の最新版との条件付き書き込みが必要。"""
    if not knowledge_base_id.strip() or (
        current and current.knowledge_base_id != knowledge_base_id
    ):
        raise ValueError("設定のナレッジベースが一致しません。")
    previous = current.revision if current else 0
    if type(expected_revision) is not int or expected_revision != previous:
        raise ValueError("設定の版が変わりました。最新の設定を確認してください。")
    if current and current.config.digest == config.digest:
        return current
    return GraphConfigRevision(knowledge_base_id, previous + 1, config)
