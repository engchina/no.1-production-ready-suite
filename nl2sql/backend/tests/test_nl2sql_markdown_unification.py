"""13分類、自由編集の確認、原子的公開と同版 graph/context の回帰。"""

import json
from collections.abc import Awaitable, Callable
from typing import Any, NoReturn

import pytest
from fastapi import Request
from ontology_release_support import model
from starlette.responses import Response
from test_nl2sql_ontology_definitions import runtime

from app.features.nl2sql.ontology_definitions import BusinessDefinition
from app.features.nl2sql.ontology_markdown_workspace import (
    MarkdownConfirmRequest,
    MarkdownOntologyWorkspace,
)
from app.features.nl2sql.ontology_published_context import published_context
from app.features.nl2sql.ontology_router import OntologyApiRuntime, OntologyMarkdownDraftPatch
from app.features.nl2sql.ontology_service import (
    OntologyGateBlockedError,
    OntologyNotFoundError,
    OntologyVersionConflictError,
)
from app.features.nl2sql.ontology_unified_model import (
    CONCEPT_ORDER,
    DEFINITIONS,
    merge_definitions,
    project_graph,
    render_concepts,
)
from app.settings import get_settings


@pytest.fixture(autouse=True)
def settings(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(get_settings(), "auth_mode", "local")
    monkeypatch.setattr(get_settings(), "nl2sql_ontology_worker_mode", "external")


def all_concepts() -> list[BusinessDefinition]:
    base = [d.model_dump(mode="json") for d in model()]
    extra: list[dict[str, Any]] = [
        dict(
            kind="link_type",
            api_name="Related",
            source="Order",
            target="Order",
            cardinality="one_to_many",
        ),
        dict(kind="interface", api_name="Identified"),
        dict(
            kind="function", api_name="Calculate", return_type="number", dependencies=["Order.id"]
        ),
        dict(
            kind="action_type",
            api_name="Approve",
            object_type="Order",
            affected_properties=["Order.id"],
        ),
        # どのプロパティからも使われない AI の共有プロパティは下書きから外すため（#1734）、
        # 列の対応を持たせる。
        dict(
            kind="shared_property",
            api_name="SharedId",
            data_type="integer",
            mappings=[{"owner": "APP", "object_name": "ORDERS", "column_name": "ID"}],
        ),
        dict(kind="value_type", api_name="IdType", data_type="integer"),
        dict(
            kind="enumeration",
            api_name="Codes",
            property="Order.id",
            values=[{"code": "1", "label_ja": "有効"}],
        ),
        dict(
            kind="metric",
            api_name="Total",
            dependencies=["Order.id"],
            expression_sql="COUNT(APP.ORDERS.ID)",
            aggregation="count",
            grain=["Order.id"],
            unit="件",
            null_policy_ja="NULL を除外",
            time_policy_ja="全期間",
        ),
        dict(kind="business_rule", api_name="Valid", applies_to=["Order"]),
        dict(
            kind="business_event",
            api_name="Created",
            object_type="Order",
            timestamp_property="Order.id",
        ),
        dict(kind="object_set", api_name="Orders", object_type="Order"),
    ]
    return DEFINITIONS.validate_python(
        base + [dict(name_ja=e["api_name"], description_ja="業務定義", **e) for e in extra]
    )


def test_all_thirteen_types_share_identity_in_markdown_and_graph() -> None:
    rt, _ = runtime()
    definitions, conflicts = merge_definitions("sales", all_concepts())
    assert not conflicts
    assert tuple(d.kind for d in definitions) == CONCEPT_ORDER
    markdown = render_concepts(definitions)
    graph = project_graph(rt.management_profile_view("sales")[1], definitions)
    for d in definitions:
        assert d.api_name in markdown
        if d.kind == "link_type":
            assert (
                next(e for e in graph.edges if e.id == d.id).metadata["definition"]["kind"]
                == d.kind
            )
        else:
            node = next(n for n in graph.nodes if n.id == d.id)
            assert node.kind.value == d.kind
            assert node.metadata["definition"]["api_name"] == d.api_name
    assert not any(n.kind.value == "business_entity" for n in graph.nodes)


def test_identity_dedup_and_conflicts_do_not_merge_same_physical_object() -> None:
    first, prop = model()
    duplicate = first.model_copy(update={"aliases": ["注文"]})
    other = first.model_copy(update={"api_name": "Another", "name_ja": "別の業務概念"})
    values, conflicts = merge_definitions("sales", [first, prop, duplicate, other])
    assert len(values) == 3 and not conflicts
    assert next(v for v in values if v.api_name == "Order").aliases == ["注文"]
    changed = prop.model_copy(update={"data_type": "string"})
    _, conflicts = merge_definitions("sales", [prop, changed])
    # 競合は業務の名前で「何が問題か」と「どうすればよいか」を書く（#1729）。
    assert conflicts == [
        "『受注番号』の業務の型が 2 通り（整数（integer） と 文字列（string））作られました。"
        "整数（integer） を使います。違う場合は Markdown の『受注番号』の「業務の型」の行を"
        "直してください。"
    ]


def test_legacy_names_sharing_a_physical_table_remain_distinct_and_order_independent() -> None:
    from app.features.nl2sql.ontology_models import OntologyNodeKind
    from app.features.nl2sql.ontology_unified_model import legacy_definitions

    rt, _ = runtime()
    base = rt.management_profile_view("sales")[1]
    definitions, _ = merge_definitions("sales", model())
    graph = project_graph(base, definitions)
    obj = next(n for n in graph.nodes if n.kind.value == "object_type")
    legacy = obj.model_copy(
        update={
            "kind": OntologyNodeKind.BUSINESS_ENTITY,
            "metadata": {},
            "technical_name": "APP.ORDERS",
        }
    )
    other = legacy.model_copy(update={"id": "different-business-identity"})
    graphs = [
        graph.model_copy(update={"nodes": nodes, "edges": []})
        for nodes in ([legacy, other], [other, legacy])
    ]
    converted = [merge_definitions("sales", legacy_definitions(g))[0] for g in graphs]
    assert len(converted[0]) == 2
    assert {d.id: d.api_name for d in converted[0]} == {d.id: d.api_name for d in converted[1]}


class Parser:
    def __init__(self, definitions: list[BusinessDefinition]) -> None:
        self.definitions = definitions
        self.calls = 0
        self.lines: list[dict[str, Any]] = [
            {
                "start_line": 1,
                "end_line": 1,
                "disposition": "definition",
                "definition_api_names": [d.api_name for d in definitions],
            }
        ]

    def is_configured(self) -> bool:
        return True

    def generate(self, **kwargs: Any) -> str:
        self.calls += 1
        return json.dumps(
            {
                "definitions": [d.model_dump(mode="json") for d in self.definitions],
                "coverage": [],
                "lines": self.lines,
            }
        )


def prepared_workspace(
    *, with_example: bool = False
) -> tuple[OntologyApiRuntime, MarkdownOntologyWorkspace, Parser, dict[str, Any]]:
    from test_nl2sql_ontology_build import _FakeEnterpriseAiClient

    from app.features.nl2sql.ontology_models import QaPair
    from app.features.nl2sql.ontology_semantic_build import build_layer
    from app.features.nl2sql.ontology_semantic_layer import render_layer

    rt, service = runtime()
    service._enterprise_ai_client = _FakeEnterpriseAiClient("", configured=False)
    pairs = [QaPair(question="受注番号", sql="SELECT ID FROM APP.ORDERS")] if with_example else []
    layer, fingerprints = build_layer(rt, "sales", "受注番号を表示する。", pairs, lambda: None)
    base = rt.management_profile_view("sales")[1]
    rt.create_build_markdown_draft(
        profile_id="sales",
        base_revision_id=base.revision.id,
        payloads=[],
        titles=[],
        markdown=render_layer(layer),
        note="確認",
        semantic_table_fingerprints=fingerprints,
    )
    parser = Parser(model())
    rt.legacy_service._enterprise_ai_client = parser
    svc = MarkdownOntologyWorkspace(rt)
    state = rt.ontology_markdown_state("sales")
    preparation = svc.prepare("sales", state.draft_etag, "prepare-one", None)
    svc.run_preparation("sales", preparation["id"])
    result = svc.preparation("sales", preparation["id"])
    return rt, svc, parser, result


@pytest.mark.usefixtures("local_ontology_ranking")
def test_publish_uses_confirmed_snapshot_without_second_llm_and_keeps_history() -> None:
    rt, svc, parser, preparation = prepared_workspace()
    assert preparation["status"] == "ready", preparation
    req = MarkdownConfirmRequest(
        preparation_id=preparation["id"], draft_etag=preparation["draft_etag"], confirmed=True
    )
    job = svc.publish("sales", req, "publish-one", None)
    assert parser.calls == 0
    assert svc.publish("sales", req, "publish-one", None).id == job.id
    state = rt.ontology_markdown_state("sales")
    assert state.published_layer_json == preparation["layer_json"]
    view, graph = rt.management_profile_view("sales")
    assert graph.revision.id == job.revision_id
    assert any(n.kind.value == "business_entity" for n in graph.nodes)
    # LLM には下書きの本文ではなく、公開した定義から作る業務の知識だけを渡す（#1720）。
    context = published_context(rt, "sales", job.revision_id, question="受注")
    assert "APP.ORDERS" in context and "受注番号を表示する。" in context
    assert preparation["layer_json"] not in context
    for internal in ("source_id", "未設定", "下書き"):
        assert internal not in context
    assert rt.management_profile_view("sales")[1].revision.id == job.revision_id  # repeated read
    assert rt.ontology_revision(job.revision_id).revision.id == job.revision_id
    with pytest.raises(OntologyNotFoundError):
        svc.snapshot("support", job.id)


def test_warning_only_publication_keeps_complete_diagnostics_without_revalidation() -> None:
    from app.features.nl2sql.ontology_markdown_workspace import PREPARATION

    rt, svc, parser, preparation = prepared_workspace()
    assert preparation["status"] == "ready"
    # 保存された確認結果の warning は、公開後にも再現できる。
    preparation["findings"] = [{"severity": "warning", "message_ja": "合成の確認結果"}]
    # 読取り専用の標本検証レポートも公開版に固定する。
    preparation["data_report"] = {"errors": 0, "instance_count": 1, "sample_limit": 50}
    svc._write("sales", preparation["id"], PREPARATION, preparation)
    job = svc.publish(
        "sales",
        MarkdownConfirmRequest(
            preparation_id=preparation["id"], draft_etag=preparation["draft_etag"], confirmed=True
        ),
        "with-warnings",
        None,
    )
    expected = MarkdownOntologyWorkspace(rt).publication_diagnostics("sales", job.id)
    assert expected["available"] is True
    assert expected["findings"] == preparation["findings"]
    assert expected["data_report"] == preparation["data_report"]
    state = rt.ontology_markdown_state("sales")
    assert state.published_findings == preparation["findings"]
    assert state.published_data_report == preparation["data_report"]
    assert state.published_diagnostics_available
    assert parser.calls == 0
    with pytest.raises(OntologyNotFoundError):
        svc.publication_diagnostics("support", job.id)


def test_legacy_snapshot_recovers_saved_warning_diagnostics() -> None:
    from app.features.nl2sql.ontology_markdown_workspace import SNAPSHOT

    rt, svc, parser, preparation = prepared_workspace()
    job = svc.publish(
        "sales",
        MarkdownConfirmRequest(
            preparation_id=preparation["id"], draft_etag=preparation["draft_etag"], confirmed=True
        ),
        "legacy-diagnostics",
        None,
    )
    snapshot = svc.management_snapshot("sales", job.id)
    assert snapshot is not None
    snapshot.pop("findings")
    snapshot.pop("data_report")
    svc._write("sales", job.id, SNAPSHOT, snapshot)
    assert rt.ontology_markdown_state("sales").published_findings == preparation["findings"]
    assert parser.calls == 0
    snapshot.pop("preparation_id")
    svc._write("sales", job.id, SNAPSHOT, snapshot)
    assert not rt.ontology_markdown_state("sales").published_diagnostics_available


def test_unbound_physical_column_blocks_publication() -> None:
    from app.features.nl2sql.ontology_semantic_layer import parse_layer, render_layer

    rt, svc, _, original = prepared_workspace()
    layer = parse_layer(original["layer_json"])
    layer.concepts[0].attributes[0].column = "MISSING_COLUMN"
    changed = rt.save_ontology_markdown_draft(
        "sales",
        OntologyMarkdownDraftPatch(
            layer_json=render_layer(layer), base_etag=original["draft_etag"]
        ),
    )
    prep = svc.prepare("sales", changed.draft_etag, "invalid-column", None)
    svc.run_preparation("sales", prep["id"])
    assert svc.preparation("sales", prep["id"])["status"] == "failed"
    with pytest.raises(OntologyVersionConflictError):
        svc.publish(
            "sales",
            MarkdownConfirmRequest(
                preparation_id=prep["id"], draft_etag=changed.draft_etag, confirmed=True
            ),
            "invalid-publication",
            None,
        )
    assert svc.snapshot("sales") is None


async def test_historical_diagnostics_api_enforces_profile_access(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from fastapi import FastAPI
    from httpx import ASGITransport, AsyncClient
    from test_nl2sql_ontology_access import _principal

    from app.features.nl2sql.ontology_markdown_router import create_markdown_router
    from app.features.nl2sql.ontology_router import _raise_domain_error

    rt, svc, _, preparation = prepared_workspace()
    job = svc.publish(
        "sales",
        MarkdownConfirmRequest(
            preparation_id=preparation["id"], draft_etag=preparation["draft_etag"], confirmed=True
        ),
        "diagnostics-api",
        None,
    )
    monkeypatch.setattr(get_settings(), "auth_mode", "authenticated")
    app = FastAPI()

    @app.middleware("http")
    async def principal(
        request: Request, call_next: Callable[[Request], Awaitable[Response]]
    ) -> Response:
        request.state.principal = _principal({"sales"}, profile_manager=False)
        return await call_next(request)

    app.include_router(create_markdown_router(lambda: rt, _raise_domain_error))
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        response = await client.get(
            f"/profiles/sales/semantic-layer/publications/{job.id}/diagnostics"
        )
        assert response.status_code == 200
        assert response.json()["data"]["findings"] == preparation["findings"]
        forbidden = await client.get(
            f"/profiles/support/semantic-layer/publications/{job.id}/diagnostics"
        )
        assert forbidden.status_code == 403


@pytest.mark.usefixtures("local_ontology_ranking")
def test_historical_sql_context_keeps_original_markdown_after_new_publication(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from app.features.nl2sql import ontology_router
    from app.features.nl2sql.models import JobCreateRequest
    from app.features.nl2sql.service import Nl2SqlService
    from app.features.nl2sql.store import MemoryNl2SqlStore

    rt, svc, _, first = prepared_workspace()
    old = svc.publish(
        "sales",
        MarkdownConfirmRequest(
            preparation_id=first["id"], draft_etag=first["draft_etag"], confirmed=True
        ),
        "original-context",
        None,
    )
    edited = rt.save_ontology_markdown_draft(
        "sales",
        OntologyMarkdownDraftPatch(
            layer_json=first["layer_json"].replace("受注番号を表示する。", "受注番号で整列する。"),
            base_etag=rt.ontology_markdown_state("sales").draft_etag,
        ),
    )
    next_check = svc.prepare("sales", edited.draft_etag, "next-context", None)
    svc.run_preparation("sales", next_check["id"])
    latest = svc.publish(
        "sales",
        MarkdownConfirmRequest(
            preparation_id=next_check["id"],
            draft_etag=edited.draft_etag,
            expected_head=old.id,
            confirmed=True,
        ),
        "next-publication",
        None,
    )
    assert svc.publication_diagnostics("sales", old.id)["findings"] == first["findings"]
    assert svc.publication_diagnostics("sales", latest.id)["snapshot_id"] == latest.id
    monkeypatch.setattr(ontology_router, "ontology_runtime", rt)
    service = Nl2SqlService(store=MemoryNl2SqlStore())
    request = JobCreateRequest(profile_id="sales", question="受注", use_ontology_context=True)
    profile = rt._strict_profile("sales")
    for revision, instruction, excluded in (
        (old.id, "受注番号を表示する。", "受注番号で整列する。"),
        (latest.id, "受注番号で整列する。", "受注番号を表示する。"),
    ):
        context = service._job_published_ontology_markdown(
            request=request, profile=profile, business_release_id=revision
        )
        assert context == published_context(rt, "sales", revision, question="受注")
        assert context and instruction in context and excluded not in context
    assert (
        service._job_published_ontology_markdown(
            request=request, profile=profile, business_release_id=""
        )
        is None
    )


def test_edit_invalidates_confirmation_and_invalid_json_is_rejected_with_position() -> None:
    rt, svc, _parser, preparation = prepared_workspace()
    edited = json.loads(preparation["layer_json"])
    edited["business_text"] = "編集した業務説明"
    rt.save_ontology_markdown_draft(
        "sales",
        OntologyMarkdownDraftPatch(
            layer_json=json.dumps(edited, ensure_ascii=False, indent=2),
            base_etag=preparation["draft_etag"],
        ),
    )
    with pytest.raises(OntologyVersionConflictError):
        svc.publish(
            "sales",
            MarkdownConfirmRequest(
                preparation_id=preparation["id"],
                draft_etag=preparation["draft_etag"],
                confirmed=True,
            ),
            "key",
            None,
        )
    assert svc.head("sales")["snapshot_id"] == ""
    # D-6466: 下書きの JSON の構文の誤りは、保存の時点で行と列を示して止める。
    state = rt.ontology_markdown_state("sales")
    broken = state.draft_layer_json.replace('"business_text"', "business_text", 1)
    with pytest.raises(OntologyGateBlockedError) as error:
        rt.save_ontology_markdown_draft(
            "sales", OntologyMarkdownDraftPatch(layer_json=broken, base_etag=state.draft_etag)
        )
    assert error.value.code == "SEMANTIC_LAYER_INVALID"
    assert "行" in error.value.message_ja and "列" in error.value.message_ja
    missing = json.dumps({"joins": []})
    with pytest.raises(OntologyGateBlockedError, match="concepts"):
        rt.save_ontology_markdown_draft(
            "sales", OntologyMarkdownDraftPatch(layer_json=missing, base_etag=state.draft_etag)
        )
    assert rt.ontology_markdown_state("sales").draft_layer_json == state.draft_layer_json


def test_atomic_failure_leaves_previous_publication(monkeypatch: pytest.MonkeyPatch) -> None:
    rt, svc, _, preparation = prepared_workspace()
    req = MarkdownConfirmRequest(
        preparation_id=preparation["id"], draft_etag=preparation["draft_etag"], confirmed=True
    )

    def fail(*args: Any, **kwargs: Any) -> NoReturn:
        raise RuntimeError("storage failure")

    monkeypatch.setattr(svc.store, "save_documents_atomic", fail)
    with pytest.raises(RuntimeError, match="storage failure"):
        svc.publish("sales", req, "failed", None)
    assert svc.head("sales")["snapshot_id"] == ""
    assert rt.ontology_markdown_state("sales").published_layer_json == ""


def test_publication_rechecks_head_after_expensive_validation(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _, svc, _, prepared = prepared_workspace()
    original = svc._validate_confirmation
    calls = 0

    def validate_then_change(*args: Any) -> None:
        nonlocal calls
        original(*args)
        calls += 1
        if calls == 2:
            monkeypatch.setattr(svc, "head", lambda _: {"snapshot_id": "concurrent", "etag": "new"})

    monkeypatch.setattr(svc, "_validate_confirmation", validate_then_change)
    with pytest.raises(OntologyVersionConflictError):
        svc.publish(
            "sales",
            MarkdownConfirmRequest(
                preparation_id=prepared["id"], draft_etag=prepared["draft_etag"], confirmed=True
            ),
            "race",
            None,
        )
    assert not any(
        d["artifact_type"] == "ontology_markdown_snapshot"
        for d in svc.store.list_artifacts("profile-ontology:sales")
    )


@pytest.mark.usefixtures("local_ontology_ranking")
def test_published_question_finds_semantic_concepts_with_physical_bindings() -> None:
    from app.features.nl2sql.ontology_router import OntologyContextSearchRequest

    rt, svc, _, ready = prepared_workspace()
    release = svc.publish(
        "sales",
        MarkdownConfirmRequest(
            preparation_id=ready["id"], draft_etag=ready["draft_etag"], confirmed=True
        ),
        "references-publish",
        None,
    )
    found = rt.search_ontology_context(
        "sales", OntologyContextSearchRequest(question="受注番号", ontology_revision_id=release.id)
    )
    assert "APP.ORDERS" in found.llm_context
    assert any(n.kind.value == "business_entity" and n.physical_mappings for n in found.nodes)
    assert all(n.revision_id == release.id for n in found.nodes)


def test_data_checks_keep_sql_permission_and_failed_checks_block_publication() -> None:
    from fastapi import HTTPException
    from test_nl2sql_ontology_access import _principal

    from app.features.nl2sql.ontology_definitions import DefinitionDataValidationRequest
    from app.features.nl2sql.ontology_markdown_workspace import PREPARATION
    from app.features.nl2sql.ontology_service import OntologyGateBlockedError

    _, svc, _, prepared = prepared_workspace()
    with pytest.raises(HTTPException) as denied:
        svc.validate_data(
            "sales",
            prepared["id"],
            DefinitionDataValidationRequest(confirmed=True),
            _principal({"sales"}, profile_manager=True),
        )
    assert denied.value.status_code == 403
    prepared["data_report"] = {"errors": 1, "acceptance_cases": [{"passed": False}]}
    svc._write("sales", prepared["id"], PREPARATION, prepared)
    with pytest.raises(OntologyGateBlockedError) as blocked:
        svc.publish(
            "sales",
            MarkdownConfirmRequest(
                preparation_id=prepared["id"], draft_etag=prepared["draft_etag"], confirmed=True
            ),
            "failed-data",
            None,
        )
    assert blocked.value.code == "SEMANTIC_LAYER_DATA_VALIDATION_FAILED"
    assert svc.head("sales")["snapshot_id"] == ""


@pytest.mark.usefixtures("local_ontology_ranking")
def test_semantic_publication_edit_keeps_the_original_snapshot() -> None:
    from app.features.nl2sql.ontology_semantic_layer import parse_layer, render_layer

    rt, svc, _, original = prepared_workspace()
    prepared = svc.prepare("sales", original["draft_etag"], "all-types", None)
    svc.run_preparation("sales", prepared["id"])
    ready = svc.preparation("sales", prepared["id"])
    assert ready["status"] == "ready", ready["findings"]
    layer = parse_layer(ready["layer_json"])
    assert len(layer.concepts) == 2
    request = MarkdownConfirmRequest(
        preparation_id=ready["id"], draft_etag=ready["draft_etag"], confirmed=True
    )
    first = svc.publish("sales", request, "all-publish", None)
    old = svc.snapshot("sales", first.id)
    graph = rt.management_profile_view("sales")[1]
    assert len([n for n in graph.nodes if n.kind.value == "business_entity"]) == 2
    assert len([e for e in graph.edges if e.kind.value == "joins"]) == 1
    layer.business_text = "受注の定義を更新する。"
    changed = rt.save_ontology_markdown_draft(
        "sales",
        OntologyMarkdownDraftPatch(
            layer_json=render_layer(layer),
            base_etag=rt.ontology_markdown_state("sales").draft_etag,
        ),
    )
    assert changed.draft_revision is not None
    assert changed.draft_version is not None and changed.published_version is not None
    assert changed.draft_revision.id != ready["source_revision_id"]
    assert changed.draft_version > changed.published_version
    assert svc.snapshot("sales", first.id) == old
    context = published_context(rt, "sales", first.id, question="受注")
    assert "APP.ORDERS" in context
    assert original["layer_json"] not in context
    assert "APP." not in published_context(rt, "sales", first.id, {}, question="受注")


async def test_removed_definition_import_api_is_not_exposed() -> None:
    from httpx import ASGITransport, AsyncClient

    from app.main import app

    paths = app.openapi()["paths"]
    prefix = "/api/nl2sql/profiles/{profile_id}/semantic-layer"
    assert f"{prefix}/prepare" in paths
    assert f"{prefix}/publish" in paths
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        for suffix in ("migration-preview", "migrate"):
            assert f"{prefix}/{suffix}" not in paths
            response = await client.post(
                f"/api/nl2sql/profiles/sales/semantic-layer/{suffix}", json={}
            )
            assert response.status_code == 404


def test_edited_semantic_instructions_and_questions_survive_publication() -> None:
    from app.features.nl2sql.ontology_semantic_layer import parse_layer, render_layer

    rt, svc, parser, original = prepared_workspace(with_example=True)
    layer = parse_layer(original["layer_json"])
    layer.business_text = "受注番号を一覧に含める。"
    markdown = render_layer(layer)
    state = rt.save_ontology_markdown_draft(
        "sales", OntologyMarkdownDraftPatch(layer_json=markdown, base_etag=original["draft_etag"])
    )
    prep = svc.prepare("sales", state.draft_etag, "edited", None)
    svc.run_preparation("sales", prep["id"])
    svc.publish(
        "sales",
        MarkdownConfirmRequest(
            preparation_id=prep["id"], draft_etag=state.draft_etag, confirmed=True
        ),
        "edited-publish",
        None,
    )
    assert rt.ontology_markdown_state("sales").published_layer_json == markdown
    public = svc.snapshot("sales")
    assert public and public["semantic_layer"]["business_text"] == layer.business_text
    assert [q["question"] for q in public["semantic_layer"]["qa_pairs"]] == ["受注番号"]
    assert parser.calls == 0


@pytest.mark.usefixtures("local_ontology_ranking")
def test_guided_session_uses_the_profile_markdown_publication(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """回答前の確認の session は、Markdown 公開版の revision で始まる(422 にしない)。"""
    from app.features.nl2sql.models import AllowedObjects
    from app.features.nl2sql.ontology_router import (
        QuerySessionApiCreate,
    )

    rt, svc, _parser, preparation = prepared_workspace()
    job = svc.publish(
        "sales",
        MarkdownConfirmRequest(
            preparation_id=preparation["id"], draft_etag=preparation["draft_etag"], confirmed=True
        ),
        "publish-guided",
        None,
    )
    monkeypatch.setattr(rt.legacy_service, "_enterprise_ai_client", _RequirementLlmStub())
    monkeypatch.setattr(
        rt.legacy_service,
        "resolve_allowed_objects",
        lambda *_: AllowedObjects(table_names=["APP.ORDERS"], enforce_table_scope=True),
        raising=False,
    )
    question = "APP.ORDERS の一覧"
    created = rt.create_session(
        QuerySessionApiCreate(
            profile_id="sales",
            question=question,
        )
    )
    assert created.session.ontology_revision_id == job.revision_id


@pytest.mark.usefixtures("local_ontology_ranking")
def test_context_search_excludes_management_inference_from_markdown_snapshot() -> None:
    from app.features.nl2sql.ontology_markdown_workspace import SNAPSHOT
    from app.features.nl2sql.ontology_router import OntologyContextSearchRequest

    rt, svc, _, ready = prepared_workspace()
    release = svc.publish(
        "sales",
        MarkdownConfirmRequest(
            preparation_id=ready["id"], draft_etag=ready["draft_etag"], confirmed=True
        ),
        "publish-inferred",
        None,
    )
    record = rt.store.get_artifact(release.id)
    assert record
    value = svc._value(record)
    marker = "管理側だけの推論"
    value["management"]["artifacts"] = {"inferred_turtle": marker}
    svc._write("sales", release.id, SNAPSHOT, value)
    assert marker in str(svc.management_snapshot("sales", release.id))
    found = rt.search_ontology_context(
        "sales", OntologyContextSearchRequest(question="受注番号", ontology_revision_id=release.id)
    )
    assert found.nodes and "APP.ORDERS" in found.llm_context
    assert marker not in found.model_dump_json()


@pytest.mark.usefixtures("local_ontology_ranking")
def test_column_scope_on_one_table_keeps_published_definitions_of_other_tables(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """列を絞っていない許可表は全列扱い。他表だけ列を絞っても公開定義を prompt から落とさない。"""
    from app.features.nl2sql import ontology_router
    from app.features.nl2sql.models import AllowedObjects, JobCreateRequest
    from app.features.nl2sql.service import Nl2SqlService
    from app.features.nl2sql.store import MemoryNl2SqlStore

    rt, svc, _parser, preparation = prepared_workspace()
    job = svc.publish(
        "sales",
        MarkdownConfirmRequest(
            preparation_id=preparation["id"], draft_etag=preparation["draft_etag"], confirmed=True
        ),
        "publish-scope",
        None,
    )
    monkeypatch.setattr(ontology_router, "ontology_runtime", rt)
    service = Nl2SqlService(store=MemoryNl2SqlStore())
    request = JobCreateRequest(profile_id="sales", question="q", use_ontology_context=True)
    profile = rt._strict_profile("sales")

    def render(allowed: AllowedObjects) -> str | None:
        return service._job_published_ontology_markdown(
            request=request, profile=profile, business_release_id=job.id, allowed=allowed
        )

    tables = ["APP.ORDERS", "APP.CUSTOMERS"]
    partial = render(AllowedObjects(table_names=tables, columns={"APP.CUSTOMERS": ["ID"]}))
    assert partial and "APP.ORDERS" in partial and "CUSTOMER_ID" in partial


@pytest.mark.parametrize("change", ["row_count", "comment", "glossary", "allowed_tables"])
@pytest.mark.usefixtures("local_ontology_ranking")
def test_published_context_survives_statistics_and_profile_edits_outside_scope(
    monkeypatch: pytest.MonkeyPatch, change: str
) -> None:
    """統計・コメント・用語集の更新では公開版を止めず、対象 object の変更だけ再公開を求める。"""
    from app.features.nl2sql import ontology_router
    from app.features.nl2sql.models import AllowedObjects, JobCreateRequest
    from app.features.nl2sql.ontology_service import OntologyGateBlockedError
    from app.features.nl2sql.service import Nl2SqlService
    from app.features.nl2sql.store import MemoryNl2SqlStore

    rt, svc, _parser, preparation = prepared_workspace()
    job = svc.publish(
        "sales",
        MarkdownConfirmRequest(
            preparation_id=preparation["id"], draft_etag=preparation["draft_etag"], confirmed=True
        ),
        "publish-stats",
        None,
    )
    monkeypatch.setattr(ontology_router, "ontology_runtime", rt)
    service = Nl2SqlService(store=MemoryNl2SqlStore())
    request = JobCreateRequest(profile_id="sales", question="q", use_ontology_context=True)
    allowed = AllowedObjects(table_names=["APP.ORDERS", "APP.CUSTOMERS"])
    legacy = rt.legacy_service
    if change == "row_count":
        legacy.catalog.tables[0].row_count = 12345
    elif change == "comment":
        legacy.catalog.tables[0].comment = "統計更新後のコメント"
    elif change == "glossary":
        legacy.profile = legacy.profile.model_copy(
            update={"glossary": {"売上": "受注金額"}, "etag": "changed"}
        )
    else:
        legacy.profile = legacy.profile.model_copy(
            update={"allowed_tables": [*legacy.profile.allowed_tables, "APP.EXTRA"]}
        )

    def render() -> str | None:
        return service._job_published_ontology_markdown(
            request=request,
            profile=rt._strict_profile("sales"),
            business_release_id=job.id,
            allowed=allowed,
        )

    if change == "allowed_tables":
        with pytest.raises(OntologyGateBlockedError):
            render()
    else:
        assert render()


def _set_constraints(rt: OntologyApiRuntime, names: dict[str, str]) -> None:
    """受注と顧客の表に、制約の中身は同じで名前だけを変えられる制約を置く。

    一覧の並びは名前の順（Oracle の採取と同じ）なので、名前が変わると並びも変わる。
    """
    from app.features.nl2sql.models import SchemaConstraintDetail

    orders, customers = rt.legacy_service.catalog.tables
    rows: dict[str, dict[str, Any]] = {
        "orders_pk": {"constraint_type": "P", "columns": ["ID"]},
        "orders_not_null": {"constraint_type": "C", "columns": ["AMOUNT"]},
        "orders_unique": {"constraint_type": "U", "columns": ["CUSTOMER_ID", "AMOUNT"]},
        "orders_fk": {
            "constraint_type": "R",
            "columns": ["CUSTOMER_ID"],
            "referenced_owner": "APP",
            "referenced_table": "CUSTOMERS",
            "referenced_columns": ["ID"],
        },
    }
    orders.constraint_details = sorted(
        (
            SchemaConstraintDetail(constraint_name=names[key], table_name="ORDERS", **row)
            for key, row in rows.items()
        ),
        key=lambda detail: detail.constraint_name,
    )
    customers.constraint_details = [
        SchemaConstraintDetail(
            constraint_name=names["customers_pk"],
            constraint_type="P",
            table_name="CUSTOMERS",
            columns=["ID"],
        )
    ]


_CONSTRAINT_NAMES = {
    "orders_pk": "SYS_C0011",
    "orders_not_null": "SYS_C0012",
    "orders_unique": "SYS_C0013",
    "orders_fk": "SYS_C0014",
    "customers_pk": "SYS_C0015",
}


def _published_with_constraints() -> tuple[
    OntologyApiRuntime, MarkdownOntologyWorkspace, dict[str, Any], str
]:
    rt, svc, _parser, _ = prepared_workspace()
    _set_constraints(rt, _CONSTRAINT_NAMES)
    etag = rt.ontology_markdown_state("sales").draft_etag
    preparation = svc.prepare("sales", etag, "named-constraints", None)
    svc.run_preparation("sales", preparation["id"])
    preparation = svc.preparation("sales", preparation["id"])
    assert preparation["status"] == "ready", preparation["error_message_ja"]
    return rt, svc, preparation, _publish(svc, preparation, "named-constraints")


def _publish(svc: MarkdownOntologyWorkspace, preparation: dict[str, Any], key: str) -> str:
    return svc.publish(
        "sales",
        MarkdownConfirmRequest(
            preparation_id=preparation["id"],
            draft_etag=preparation["draft_etag"],
            expected_head=preparation["expected_head"],
            confirmed=True,
        ),
        key,
        None,
    ).id


@pytest.mark.usefixtures("local_ontology_ranking")
@pytest.mark.parametrize("change", ["constraint_names", "profile_name"])
def test_renames_keep_the_publication_usable(change: str) -> None:
    """名前だけの変更では公開版を止めない（#7703）。

    表を同じ形で作り直すと Oracle が付ける制約名が変わり、一覧の並びも変わる。
    """
    rt, _svc, _preparation, release = _published_with_constraints()
    if change == "constraint_names":
        _set_constraints(
            rt,
            {
                "orders_pk": "SYS_C0094",
                "orders_not_null": "SYS_C0093",
                "orders_unique": "SYS_C0092",
                "orders_fk": "SYS_C0091",
                "customers_pk": "SYS_C0090",
            },
        )
    else:
        rt.legacy_service.profile = rt.legacy_service.profile.model_copy(
            update={"name": "変更後の名前"}
        )
    assert "APP.ORDERS" in published_context(rt, "sales", release, question="受注")


@pytest.mark.usefixtures("local_ontology_ranking")
@pytest.mark.parametrize(
    "change",
    [
        "column_added",
        "column_order",
        "data_type",
        "nullable",
        "primary_key_columns",
        "unique_column_order",
        "constraint_removed",
        "foreign_key_columns",
        "foreign_key_target",
        "foreign_key_disabled",
        "target_table",
    ],
)
def test_structure_changes_still_stop_the_publication(change: str) -> None:
    """列・型・キー・対象の表が変わったら、今までどおり止める（#1827・#7703）。"""
    from app.features.nl2sql.models import SchemaColumn

    rt, _svc, _preparation, release = _published_with_constraints()
    orders = rt.legacy_service.catalog.tables[0]
    by_type = {detail.constraint_type: detail for detail in orders.constraint_details}
    if change == "column_added":
        orders.columns.append(
            SchemaColumn(column_name="NOTE", logical_name="備考", data_type="VARCHAR2")
        )
    elif change == "column_order":
        orders.columns.reverse()
    elif change == "data_type":
        orders.columns[2].data_type = "VARCHAR2"
    elif change == "nullable":
        orders.columns[2].nullable = not orders.columns[2].nullable
    elif change == "primary_key_columns":
        by_type["P"].columns = ["ID", "CUSTOMER_ID"]
    elif change == "unique_column_order":
        by_type["U"].columns = ["AMOUNT", "CUSTOMER_ID"]
    elif change == "constraint_removed":
        orders.constraint_details.remove(by_type["U"])
    elif change == "foreign_key_columns":
        by_type["R"].referenced_columns = ["NAME"]
    elif change == "foreign_key_target":
        by_type["R"].referenced_table = "ORDERS"
    elif change == "foreign_key_disabled":
        by_type["R"].status = "DISABLED"
    else:
        rt.legacy_service.profile = rt.legacy_service.profile.model_copy(
            update={"allowed_tables": ["APP.ORDERS"]}
        )
    with pytest.raises(OntologyGateBlockedError) as blocked:
        published_context(rt, "sales", release, question="受注")
    assert blocked.value.code == "BUSINESS_SCOPE_CHANGED"


@pytest.mark.usefixtures("local_ontology_ranking")
def test_republishing_the_same_draft_replaces_an_old_fingerprint() -> None:
    """前の計算の指紋の公開版は止まり、同じ下書きを 1 回公開し直すと使える（#7703）。"""
    from app.features.nl2sql.ontology_definition_service import definition_fingerprint
    from app.features.nl2sql.ontology_markdown_workspace import SNAPSHOT

    rt, svc, _preparation, release = _published_with_constraints()
    snapshot = svc._read("sales", release, SNAPSHOT)
    # 制約名と業務プロファイルの名前を含めて計算した値（更新の前の公開版）。
    snapshot["schema_hash"] = definition_fingerprint(
        str(rt.prepare_build_schema_context("sales").schema_context)
    )
    svc._write("sales", release, SNAPSHOT, snapshot)
    with pytest.raises(OntologyGateBlockedError) as blocked:
        published_context(rt, "sales", release, question="受注")
    assert blocked.value.code == "BUSINESS_SCOPE_CHANGED"

    etag = rt.ontology_markdown_state("sales").draft_etag
    preparation = svc.prepare("sales", etag, "again", None)
    svc.run_preparation("sales", preparation["id"])
    preparation = svc.preparation("sales", preparation["id"])
    assert preparation["status"] == "ready" and preparation["differences"] == []
    republished = _publish(svc, preparation, "again")
    assert republished != release
    assert "APP.ORDERS" in published_context(rt, "sales", republished, question="受注")


@pytest.mark.parametrize(
    ("allowed", "expected"),
    [
        ({"table_names": ["APP.ORDERS", "APP.CUSTOMERS"]}, None),
        ({"table_names": ["APP.ORDERS"]}, None),
        ({"table_names": ["APP.ORDERS", "APP.CUSTOMERS"], "columns": {"APP.ORDERS": ["ID"]}}, None),
    ],
)
def test_job_omits_legacy_markdown_in_every_profile_scope(
    monkeypatch: pytest.MonkeyPatch, allowed: dict[str, Any], expected: str | None
) -> None:
    """旧形式の公開版は範囲にかかわらず生成の資料から除く。"""
    from types import SimpleNamespace

    from app.features.nl2sql import ontology_router
    from app.features.nl2sql.models import AllowedObjects, JobCreateRequest, Nl2SqlProfile
    from app.features.nl2sql.service import Nl2SqlService
    from app.features.nl2sql.store import MemoryNl2SqlStore

    monkeypatch.setattr(
        ontology_router,
        "ontology_runtime",
        SimpleNamespace(published_markdown_for_revision=lambda *_a, **_k: "旧形式の業務記述"),
    )
    service = Nl2SqlService(store=MemoryNl2SqlStore())
    profile = Nl2SqlProfile(id="sales", name="販売", allowed_tables=["APP.ORDERS", "APP.CUSTOMERS"])
    monkeypatch.setattr(
        service, "profile_allowed_object_names", lambda _p: ["APP.ORDERS", "APP.CUSTOMERS"]
    )

    assert (
        service._job_published_ontology_markdown(
            request=JobCreateRequest(profile_id="sales", question="q", use_ontology_context=True),
            profile=profile,
            business_release_id="ontology_revision_legacy",
            allowed=AllowedObjects(**allowed),
        )
        == expected
    )


def test_create_session_rejects_publication_between_graph_and_head_reads(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """グラフ取得と公開 head の読み取りの間に公開が入ったら、版の混ざった session を作らない。"""
    from app.features.nl2sql.ontology_markdown_workspace import MarkdownOntologyWorkspace
    from app.features.nl2sql.ontology_router import QuerySessionApiCreate

    rt, svc, _parser, preparation = prepared_workspace()
    svc.publish(
        "sales",
        MarkdownConfirmRequest(
            preparation_id=preparation["id"], draft_etag=preparation["draft_etag"], confirmed=True
        ),
        "publish-race",
        None,
    )
    original_query = rt._query_ontology
    original_id = MarkdownOntologyWorkspace.published_snapshot_id
    graph_read = {"done": False}

    def query_ontology(profile_id: str = "") -> Any:
        graph = original_query(profile_id)
        graph_read["done"] = True
        return graph

    def published_id(self: MarkdownOntologyWorkspace, profile_id: str) -> str:
        # グラフを読んだ直後に別の版が公開された状態
        return (
            "ontology_markdown_snapshot_newer"
            if graph_read["done"]
            else original_id(self, profile_id)
        )

    monkeypatch.setattr(rt, "_query_ontology", query_ontology)
    monkeypatch.setattr(MarkdownOntologyWorkspace, "published_snapshot_id", published_id)

    with pytest.raises(OntologyVersionConflictError):
        rt.create_session(QuerySessionApiCreate(profile_id="sales", question="受注の一覧"))


@pytest.mark.usefixtures("local_ontology_ranking")
def test_job_reads_published_snapshot_once_without_runtime_lock(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """公開の snapshot の文脈は、snapshot を 1 回だけ読み、runtime の lock を待たずに作る。

    #1155。
    """
    import threading

    from app.features.nl2sql import ontology_router
    from app.features.nl2sql.models import AllowedObjects, JobCreateRequest
    from app.features.nl2sql.service import Nl2SqlService
    from app.features.nl2sql.store import MemoryNl2SqlStore

    rt, svc, _parser, preparation = prepared_workspace()
    job = svc.publish(
        "sales",
        MarkdownConfirmRequest(
            preparation_id=preparation["id"], draft_etag=preparation["draft_etag"], confirmed=True
        ),
        "publish-once",
        None,
    )
    monkeypatch.setattr(ontology_router, "ontology_runtime", rt)
    service = Nl2SqlService(store=MemoryNl2SqlStore())
    request = JobCreateRequest(profile_id="sales", question="q", use_ontology_context=True)
    profile = rt._strict_profile("sales")
    assert rt.published_release_id("sales") == job.id

    reads: list[str] = []
    original_get_artifact = rt.store.get_artifact

    def get_artifact(artifact_id: str) -> Any:
        reads.append(artifact_id)
        return original_get_artifact(artifact_id)

    monkeypatch.setattr(rt.store, "get_artifact", get_artifact)
    outcome: dict[str, Any] = {}
    done = threading.Event()

    def render() -> None:
        outcome["markdown"] = service._job_published_ontology_markdown(
            request=request,
            profile=profile,
            business_release_id=job.id,
            allowed=AllowedObjects(table_names=["APP.ORDERS", "APP.CUSTOMERS"]),
        )
        done.set()

    held = threading.Event()
    release = threading.Event()

    def hold() -> None:
        with rt._lock:  # lock を持ったまま DB を読む別の処理の代わり
            held.set()
            release.wait(30)

    holder = threading.Thread(target=hold, daemon=True)
    holder.start()
    assert held.wait(5)
    try:
        threading.Thread(target=render, daemon=True).start()
        finished = done.wait(5)
    finally:
        release.set()
        holder.join(5)
    assert finished, "公開の snapshot の文脈がオントロジーの lock を待った"
    assert outcome["markdown"]
    assert reads.count(job.id) == 1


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
