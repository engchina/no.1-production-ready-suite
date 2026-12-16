"""合成の型と端点で未公開候補を判定する。"""

from dataclasses import replace

import pytest

from app.rag.graph_build_config import GraphBuildConfig
from app.rag.graph_source_evidence import GraphSourceScope
from app.rag.graph_type_policy import Entity, Relation, review_types

SCOPE = GraphSourceScope("tenant", "kb", "b", "owner", "src", 1)
NODES = [
    Entity(SCOPE, 1, "甲"),
    Entity(SCOPE, 2, "乙"),
    Entity(SCOPE, 3, None),
    Entity(SCOPE, 4, "甲"),
]
EDGE = Relation(SCOPE, 1, "関連", 1, 2)


def config(mode: str = "strict", directed: bool = True, empty: bool = False) -> GraphBuildConfig:
    return GraphBuildConfig.model_validate(
        {
            "schema_version": 1,
            "mode": mode,
            "entity_types": [{"id": i, "name": n} for i, n in zip("abcd", "甲乙丙丁", strict=True)],
            "entity_mappings": [{"source": "a", "target": "c"}, {"source": "c", "target": "d"}],
            "relation_types": []
            if empty
            else [
                {"id": "x", "name": "関連"},
                {
                    "id": "y",
                    "name": "関係",
                    "directed": directed,
                    "source_types": ["c"],
                    "target_types": ["b"],
                },
            ],
            "relation_mappings": [] if empty else [{"source": "x", "target": "y"}],
        }
    )


def test_aliases_keep_distinct_entities_and_check_both_ends() -> None:
    result = review_types(SCOPE, config(), NODES, [EDGE, replace(EDGE, key=2, target=4)])
    assert result.entities[1].type_id == result.entities[4].type_id == "d"
    assert len(result.entities) == 4
    assert result.entities[3].reason == "unknown_type"
    assert result.relations[1].type_id == "y" and result.relations[1].allowed
    assert result.relations[2].reason == "endpoint_type"


@pytest.mark.parametrize("directed", [True, False])
def test_direction(directed: bool) -> None:
    edge = replace(EDGE, source=2, target=1)
    result = review_types(SCOPE, config(directed=directed), NODES, [edge])
    assert result.relations[1].allowed is not directed


@pytest.mark.parametrize("mode", ["automatic", "guided", "strict"])
@pytest.mark.parametrize("unknown", [None, "追加"])
def test_unknown(mode: str, unknown: str | None) -> None:
    result = review_types(
        SCOPE,
        config(mode),
        NODES,
        [
            replace(EDGE, type_name=unknown),
            replace(EDGE, key=2, target=3),
            replace(EDGE, key=3, target=99),
        ],
    )
    assert result.relations[1].allowed == (mode != "strict")
    assert result.relations[2].allowed == (mode != "strict")
    assert result.relations[3].reason == "missing_endpoint"


def test_no_relation_types() -> None:
    result = review_types(SCOPE, config(empty=True), NODES, [EDGE])
    assert result.entities[1].allowed
    assert result.relations[1].reason == "entities_only"


@pytest.mark.parametrize(
    "other",
    [
        replace(SCOPE, tenant_id_hash="other"),
        replace(SCOPE, knowledge_base_id="other"),
        replace(SCOPE, build_id="other"),
        replace(SCOPE, source="other"),
        replace(SCOPE, source_id=2),
    ],
)
def test_scope(other: GraphSourceScope) -> None:
    with pytest.raises(ValueError):
        review_types(SCOPE, config(), [replace(NODES[0], scope=other)], [EDGE])
    with pytest.raises(ValueError):
        review_types(SCOPE, config(), NODES, [replace(EDGE, scope=other)])


def test_duplicates() -> None:
    with pytest.raises(ValueError):
        review_types(SCOPE, config(), NODES * 2, [EDGE])
    with pytest.raises(ValueError):
        review_types(SCOPE, config(), NODES, [EDGE, EDGE])
