"""型付き graph の投影・範囲の絞り込み・列挙値の検索の回帰。"""

from test_nl2sql_markdown_unification import all_concepts
from test_nl2sql_ontology_definitions import runtime

from app.features.nl2sql.ontology_catalog import SchemaOntology
from app.features.nl2sql.ontology_definitions import BusinessDefinition
from app.features.nl2sql.ontology_unified_model import (
    DEFINITIONS,
    legacy_definitions,
    merge_definitions,
    project_graph,
)


def fixture_graph() -> tuple[SchemaOntology, list[BusinessDefinition]]:
    raw = [d.model_dump(mode="json") for d in all_concepts()]
    by = {d["api_name"]: d for d in raw}
    by["Order.id"].update(
        value_type="IdType",
        shared_property="SharedId",
        evidence=[
            {
                "source_id": "schema",
                "locator": "APP.ORDERS.ID",
                "source_kind": "database",
                "verified": True,
            }
        ],
    )
    by["Order"].update(implements=[{"interface": "Identified", "property_mapping": []}])
    by["Identified"].update(required_links=["Related"])
    definitions, _ = merge_definitions("sales", DEFINITIONS.validate_python(raw))
    rt, _ = runtime()
    return (
        project_graph(
            rt.profile_view("sales")[1], definitions, "ontology_markdown_snapshot_semantics"
        ),
        definitions,
    )


def test_projection_keeps_enum_identity_and_round_trip_without_extra_definitions() -> None:
    graph, definitions = fixture_graph()
    member = next(n for n in graph.nodes if n.kind == "enum_value")
    assert member.enum_value_definition is not None
    assert member.enum_value_definition.physical_literal == 1
    assert len(legacy_definitions(graph)) == 13
    again = project_graph(graph, legacy_definitions(graph))
    assert {n.id for n in again.nodes} == {n.id for n in graph.nodes}
    assert {e.id for e in again.edges} == {e.id for e in graph.edges}
    by = {d.api_name: d.id for d in definitions}
    assert any(
        e.kind == "domain"
        and e.source_node_id == by["Order.id"]
        and e.target_node_id == by["Order"]
        for e in graph.edges
    )
    assert any(
        e.kind == "range"
        and e.source_node_id == by["Order.id"]
        and e.target_node_id == by["IdType"]
        for e in graph.edges
    )


def test_narrow_scope_prunes_domain_governance_and_derived_enum_members() -> None:
    from app.features.nl2sql.models import AllowedObjects
    from app.features.nl2sql.ontology_catalog import migrate_profile_ontology_view

    graph, definitions = fixture_graph()
    raw = [d.model_dump(mode="json") for d in definitions] + [
        dict(
            kind="object_type",
            api_name="Customer",
            name_ja="顧客",
            mappings=[dict(owner="APP", object_name="CUSTOMERS")],
        ),
        dict(
            kind="property",
            api_name="Customer.code",
            name_ja="顧客コード",
            data_type="integer",
            object_type="Customer",
        ),
        dict(
            kind="business_rule",
            api_name="CustomerRule",
            name_ja="顧客条件",
            applies_to=["Customer.code"],
        ),
        dict(
            kind="enumeration",
            api_name="CustomerCodes",
            name_ja="顧客分類",
            property="Customer.code",
            values=[dict(code="1", label_ja="通常")],
        ),
    ]
    definitions, _ = merge_definitions("sales", DEFINITIONS.validate_python(raw))
    graph = project_graph(graph, definitions)
    rt, legacy = runtime()
    view = migrate_profile_ontology_view(legacy.profile, graph, strict=False)
    narrow = rt._narrow_profile_view(view, graph, AllowedObjects(table_names=["APP.ORDERS"]))
    kept = {n.technical_name for n in graph.nodes if n.id in narrow.node_ids}
    assert {"Order", "Order.id", "Codes", "Codes:1"} <= kept
    assert not any(name.startswith("Customer") for name in kept)


def test_member_search_grounds_its_enumeration_property_and_object() -> None:
    from app.features.nl2sql.ontology_catalog import (
        migrate_profile_ontology_view,
        retrieve_ontology_nodes,
    )

    graph, definitions = fixture_graph()
    _, legacy = runtime()
    view = migrate_profile_ontology_view(legacy.profile, graph, strict=False)
    hits = {hit.node_id for hit in retrieve_ontology_nodes("有効", graph, view)}
    assert next(d.id for d in definitions if d.api_name == "Order") in hits
