"""Issue #497 / #499: 統合後の Profile 所有境界・利用契約・旧定義保持。"""

import json
from types import SimpleNamespace

import pytest
from ontology_release_support import model
from test_nl2sql_markdown_unification import prepared_workspace
from test_nl2sql_ontology_build import _FakeEnterpriseAiClient
from test_nl2sql_ontology_definitions import runtime

from app.features.nl2sql.models import AllowedObjects
from app.features.nl2sql.ontology_build import OntologyBuildService
from app.features.nl2sql.ontology_catalog import (
    migrate_profile_ontology_view,
    retrieve_ontology_nodes,
)
from app.features.nl2sql.ontology_definitions import (
    DefinitionMapping,
    InterfaceDefinition,
    InterfaceImplementation,
    ObjectTypeDefinition,
)
from app.features.nl2sql.ontology_markdown_workspace import (
    MarkdownConfirmRequest,
)
from app.features.nl2sql.ontology_models import (
    BusinessRuleDefinition,
    BusinessRuleExpression,
    OntologyNode,
    OntologyProvenance,
)
from app.features.nl2sql.ontology_router import (
    OntologyApiRuntime,
    QuerySessionApiCreate,
)
from app.features.nl2sql.ontology_unified_model import (
    legacy_definitions,
    merge_definitions,
    project_graph,
    render_concepts,
)
from app.settings import get_settings


@pytest.fixture(autouse=True)
def settings(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(get_settings(), "auth_mode", "local")
    monkeypatch.setattr(get_settings(), "nl2sql_ontology_worker_mode", "external")


@pytest.mark.parametrize("restart", [False, True])
def test_builds_do_not_copy_another_profiles_concepts(
    monkeypatch: pytest.MonkeyPatch,
    restart: bool,
) -> None:
    rt, legacy = runtime()
    profiles = {
        name: legacy.profile.model_copy(update={"id": name}) for name in ["sales", "support"]
    }
    monkeypatch.setattr(legacy, "get_profile", lambda profile_id: profiles[profile_id])
    service = OntologyBuildService(rt)
    for profile_id, concept in [
        ("sales", "SalesPrivate"),
        ("support", "SupportPrivate"),
        ("sales", "SalesNew"),
    ]:
        legacy._enterprise_ai_client = _FakeEnterpriseAiClient("{}", configured=False)
        queued = service.start(profile_id, business_text=concept)
        service.run_persisted(queued.id)
        job = service.get(queued.id)
        assert job is not None and job.status == "succeeded", job
        other = "SupportPrivate" if profile_id == "sales" else "SalesPrivate"
        assert other not in job.layer_json_output
        assert concept in job.layer_json_output
        if concept == "SalesNew":
            assert "SalesPrivate" not in job.layer_json_output
        if restart:
            rt = OntologyApiRuntime(legacy_service=legacy, store=rt.store)
            service = OntologyBuildService(rt)


@pytest.mark.usefixtures("local_ontology_ranking")
def test_published_snapshot_session_loads_without_global_revision_cache(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    rt, workspace, _, preparation = prepared_workspace()
    job = workspace.publish(
        "sales",
        MarkdownConfirmRequest(
            preparation_id=preparation["id"],
            draft_etag=preparation["draft_etag"],
            confirmed=True,
        ),
        "publish-session",
        None,
    )
    monkeypatch.setattr(rt.legacy_service, "_enterprise_ai_client", _RequirementLlmStub())
    monkeypatch.setattr(
        rt.legacy_service,
        "resolve_allowed_objects",
        lambda *_: AllowedObjects(table_names=["APP.ORDERS"], enforce_table_scope=True),
        raising=False,
    )
    created = rt.create_session(QuerySessionApiCreate(profile_id="sales", question="受注の一覧"))
    assert created.session.ontology_revision_id == job.revision_id
    assert created.requirement_state is not None
    assert any(n.kind.value == "business_entity" for n in rt._query_ontology("sales").nodes)
    restored = OntologyApiRuntime(legacy_service=rt.legacy_service, store=rt.store)
    loaded = restored.get_session(created.session.id)
    assert loaded.requirement_state == created.requirement_state
    assert loaded.session.business_release_id == job.revision_id
    assert (
        job.revision_id not in restored._ontologies
    )  # Profile snapshot を global 公開候補にしない。
    global_id = restored._sync_ontology().revision.id
    global_nodes_before = restored.store.list_documents("nodes", {"revision_id": global_id})
    snapshot_before = restored.store.get_artifact(job.revision_id)
    monkeypatch.setattr(
        rt.legacy_service,
        "_embedding_client",
        SimpleNamespace(
            is_configured=lambda: True, embed_texts=lambda texts: [[1.0, 0.0] for _ in texts]
        ),
        raising=False,
    )
    concept = next(
        n for n in restored._query_ontology("sales").nodes if n.kind.value == "business_entity"
    )
    assert restored._embedding_hits(job.revision_id, "受注", [concept], 5)
    assert restored.store.list_documents("nodes", {"revision_id": global_id}) == global_nodes_before
    assert not restored.store.get_document(
        "nodes", {"revision_id": job.revision_id, "node_id": concept.id}
    )
    assert restored.store.get_artifact(job.revision_id) == snapshot_before


@pytest.mark.parametrize("unresolved", [False, True])
def test_legacy_rule_keeps_statement_expression_and_conversion_diagnostics(
    unresolved: bool,
) -> None:
    rt, _ = runtime()
    definitions, _ = merge_definitions("sales", model())
    graph = project_graph(rt.profile_view("sales")[1], definitions)
    obj = next(n for n in graph.nodes if n.kind.value == "object_type")
    prop = next(n for n in graph.nodes if n.kind.value == "property")
    rule = OntologyNode(
        id="legacy-rule",
        revision_id=graph.revision.id,
        kind="business_rule",
        technical_name="PositiveId",
        business_name_ja="識別子制約",
        provenance=OntologyProvenance(source_kind="manual"),
        business_rule_definition=BusinessRuleDefinition(
            rule_kind="constraint",
            statement_ja="識別子は100以上",
            applies_to_node_ids=[obj.id],
            expression=BusinessRuleExpression(
                operator="gte", property_node_id="missing" if unresolved else prop.id, value=100
            ),
            execution_mode="shacl",
        ),
    )
    graph.nodes.append(rule)
    values = legacy_definitions(graph)
    converted = next(d for d in values if d.id == rule.id)
    assert converted.kind == "business_rule"
    markdown = render_concepts(values)
    assert "識別子は100以上" in markdown and '"value":100' in markdown
    if unresolved:
        assert not converted.predicate_sql
        assert converted.missing_information_ja
    else:
        assert converted.predicate_sql == '"APP"."ORDERS"."ID" >= 100'
        assert not converted.missing_information_ja


def test_interface_grounding_follows_inheritance_to_only_visible_implementers() -> None:
    rt, legacy = runtime()
    obj, prop = model()
    obj.implements = [InterfaceImplementation(interface="Child")]
    definitions, _ = merge_definitions(
        "sales",
        [
            obj,
            prop,
            InterfaceDefinition(api_name="Identified", name_ja="識別可能"),
            InterfaceDefinition(api_name="Child", name_ja="継承先", extends=["Identified"]),
        ],
    )
    graph = project_graph(
        rt.profile_view("sales")[1], definitions, "ontology_markdown_snapshot_test"
    )
    view = migrate_profile_ontology_view(legacy.profile, graph, strict=False)
    object_id = next(d.id for d in definitions if d.kind == "object_type")
    assert object_id in {h.node_id for h in retrieve_ontology_nodes("識別可能", graph, view)}
    restricted = view.model_copy(update={"node_ids": [n for n in view.node_ids if n != object_id]})
    assert object_id not in {
        h.node_id for h in retrieve_ontology_nodes("識別可能", graph, restricted)
    }


def test_child_interface_does_not_ground_parent_only_or_sibling_implementers() -> None:
    rt, legacy = runtime()
    obj, prop = model()
    obj.implements = [InterfaceImplementation(interface="PremiumChild")]
    definitions, _ = merge_definitions(
        "sales",
        [
            obj,
            prop,
            ObjectTypeDefinition(
                api_name="Customer",
                name_ja="顧客",
                mappings=[DefinitionMapping(owner="APP", object_name="CUSTOMERS")],
                implements=[InterfaceImplementation(interface="Identified")],
            ),
            ObjectTypeDefinition(
                api_name="StandardCustomer",
                name_ja="一般顧客",
                mappings=[DefinitionMapping(owner="APP", object_name="CUSTOMERS")],
                implements=[InterfaceImplementation(interface="Standard")],
            ),
            InterfaceDefinition(api_name="Identified", name_ja="識別可能"),
            InterfaceDefinition(api_name="Premium", name_ja="特別会員", extends=["Identified"]),
            InterfaceDefinition(api_name="PremiumChild", name_ja="特別区分", extends=["Premium"]),
            InterfaceDefinition(api_name="Standard", name_ja="一般区分", extends=["Identified"]),
        ],
    )
    graph = project_graph(
        rt.profile_view("sales")[1], definitions, "ontology_markdown_snapshot_child"
    )
    view = migrate_profile_ontology_view(legacy.profile, graph, strict=False)
    names = {n.id: n.technical_name for n in graph.nodes}
    child_hits = {names[h.node_id] for h in retrieve_ontology_nodes("特別会員", graph, view)}
    assert child_hits == {"Premium", "PremiumChild", "Order"}
    parent_hits = {names[h.node_id] for h in retrieve_ontology_nodes("識別可能", graph, view)}
    assert {"Order", "Customer", "StandardCustomer"} <= parent_hits


class _RequirementLlmStub:
    """回答前の確認の LLM のスタブ（APP.ORDERS の一覧の要件を返す。#1439）。"""

    def is_configured(self) -> bool:
        return True

    def model_id(self) -> str:
        return "stub"

    def generate(self, **_kwargs: object) -> str:
        item: dict[str, object] = {
            "reason_ja": "",
            "question_ja": "",
            "answer_kind": "free_text",
            "source": "question",
            "columns": [],
            "relationship_ids": [],
            "sql_hint": "",
            "period": None,
            "candidates": [],
        }
        return json.dumps(
            {
                "clarified_question_ja": "APP.ORDERS の一覧",
                "answerable": True,
                "unanswerable_reason_ja": "",
                "items": [
                    {
                        **item,
                        "key": "from_orders",
                        "section": "from",
                        "label_ja": "使う表",
                        "value_ja": "APP.ORDERS",
                        "status": "confirmed",
                        "tables": ["APP.ORDERS"],
                    },
                    {
                        **item,
                        "key": "select_all",
                        "section": "select",
                        "label_ja": "表示する列",
                        "value_ja": "すべての列",
                        "status": "confirmed",
                        "tables": [],
                    },
                ],
            },
            ensure_ascii=False,
        )
