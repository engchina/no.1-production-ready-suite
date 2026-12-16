"""構築の設定は KB 単位。表示の変更や設定の検査では抽出しない。"""

import json

import pytest
from pydantic import ValidationError

from app.rag.graph_build_config import (
    GraphBuildConfig,
    GraphDisplayConfig,
    next_config_revision,
    parse_graph_config,
)

TYPES = [{"id": "a", "name": "型 A"}, {"id": "b", "name": "型 B"}]
RELATION = {"id": "r", "name": "関係 R", "source_types": ["a"], "target_types": ["b"]}


def settings(**changes: object) -> GraphBuildConfig:
    return GraphBuildConfig.model_validate({"schema_version": 1, "entity_types": TYPES, **changes})


def test_mode_and_oracle_names() -> None:
    auto = settings(entity_types=[])
    assert auto.mode == "automatic"
    assert auto.entity_type_list is None
    assert auto.publication == "automatic"
    assert auto.map_relations and auto.normalize_entities
    assert settings(mode="automatic").entity_type_list is None
    guided = settings(entity_types=[{**TYPES[0], "examples": ["例"], "description": "説明"}])
    assert guided.mode == "guided"
    assert guided.entity_type_list == ("型 A",)
    strict = settings(mode="strict")
    assert strict.entity_type_list == ("型 A", "型 B")
    assert strict.entities_only
    assert not settings(mode="strict", relation_types=[RELATION]).entities_only
    assert not guided.entities_only


@pytest.mark.parametrize(
    "changes",
    [
        {"schema_version": 2},
        {"schema_version": True},
        {"schema_version": 1.0},
        {"entity_types": [{"id": "x", "name": "  "}]},
        {"entity_types": [TYPES[0], {"id": " a ", "name": "型 C"}]},
        {"entity_types": [TYPES[0], {"id": "c", "name": "型 A "}]},
        {"entity_types": [], "mode": "strict"},
        {"entity_types": [], "mode": "guided"},
        {"entity_types": [{**TYPES[0], "secret": "x"}]},
        {"relation_types": [{**RELATION, "id": "a"}]},
        {"relation_types": [{**RELATION, "target_types": ["c"]}]},
        {"relation_types": [{**RELATION, "source_types": ["a", "a"]}]},
        {"relation_types": [{**RELATION, "directed": "false"}]},
        {"relation_mappings": [{"source": "a", "target": "b"}]},
        {"entity_mappings": [{"source": "a", "target": "c"}]},
        {"entity_mappings": [{"source": "a", "target": "a"}]},
        {"entity_mappings": [{"source": "a", "target": "b"}, {"source": "b", "target": "a"}]},
        {"entity_mappings": [{"source": "a", "target": "b"}] * 2},
        {"map_relations": 1},
        {"publication": "other"},
        {"knowledge_base_id": "A"},
        {"document_ids": ["a"]},
        {"credential": "x"},
        {"roles": []},
    ],
)
def test_invalid_config(changes: dict[str, object]) -> None:
    with pytest.raises(ValidationError):
        settings(**changes)


def test_stable_digest_and_immutable_values() -> None:
    data = settings(
        relation_types=[RELATION],
        entity_mappings=[{"source": "a", "target": "b"}],
    )
    decoded = json.loads(data.model_dump_json())
    clone = GraphBuildConfig.model_validate(dict(reversed(decoded.items())))
    assert clone == data
    assert clone.digest == data.digest
    assert len(data.digest) == 64
    assert data.digest != settings().digest
    assert settings(mode="guided").digest == settings().digest
    with pytest.raises(ValidationError):
        data.entity_types[0].__setattr__("name", "変更")


def test_display_is_not_a_build_setting() -> None:
    data = settings()
    digest = data.digest
    assert GraphDisplayConfig().for_types(data) == {"a": "primary", "b": "primary"}
    assert GraphDisplayConfig(roles=(("a", "group"),)).for_types(data)["a"] == "group"
    assert data.digest == digest
    with pytest.raises(ValueError, match="未定義"):
        GraphDisplayConfig(roles=(("x", "detail"),)).for_types(data)
    with pytest.raises(ValueError, match="重複"):
        GraphDisplayConfig(roles=(("a", "detail"), ("a", "technical"))).for_types(data)


def test_revisions_are_local_and_obsolete_edits_fail() -> None:
    data = settings()
    first = next_config_revision("A", data, current=None, expected_revision=0)
    assert first.revision == 1
    assert next_config_revision("A", settings(), current=first, expected_revision=1) is first
    changed = next_config_revision(
        "A", settings(publication="manual"), current=first, expected_revision=1
    )
    assert changed.revision == 2
    assert first.config.publication == "automatic"
    with pytest.raises(ValueError, match="版"):
        next_config_revision("A", data, current=changed, expected_revision=1)
    with pytest.raises(ValueError, match="ナレッジベース"):
        next_config_revision("B", data, current=first, expected_revision=1)
    assert next_config_revision("B", data, current=None, expected_revision=0).revision == 1


def test_import_checks_bytes_and_nested_duplicate_fields() -> None:
    raw = settings().model_dump_json().encode()
    assert parse_graph_config(raw, max_bytes=len(raw)) == settings()
    with pytest.raises(ValueError, match="上限"):
        parse_graph_config(raw, max_bytes=len(raw) - 1)
    with pytest.raises(ValueError, match="重複"):
        parse_graph_config(
            b'{"schema_version":1,"entity_types":[{"id":"a","id":"b","name":"A"}]}',
            max_bytes=256,
        )
    with pytest.raises(ValueError, match="JSON"):
        parse_graph_config(b"{", max_bytes=1)
    with pytest.raises(ValueError, match="版"):
        parse_graph_config(b"{}", max_bytes=2)
