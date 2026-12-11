"""質問の検索範囲・結合経路・文字数を合成の公開スナップショットで確かめる。"""

from typing import Any, cast

import pytest

from app.clients.oci_genai import OciGenAiClient
from app.features.nl2sql.ontology_retrieval import RetrievedContext, semantic_context
from app.settings import get_settings


class RecordingClient:
    def __init__(self) -> None:
        self.prompts: list[str] = []

    async def embed(self, texts: list[str], *, input_type: str) -> list[list[float]]:
        assert input_type == "SEARCH_QUERY"
        return [[1.0, 0.0] for _ in texts]

    async def rerank(self, query: str, documents: list[str], top_n: int) -> list[tuple[int, float]]:
        self.prompts.extend(documents)
        return [
            (i, 0.84)
            for i in sorted(range(len(documents)), key=lambda i: "対象" not in documents[i])[:top_n]
        ]


def _layer() -> dict[str, Any]:
    def concept(table: str) -> dict[str, Any]:
        return {
            "table": table,
            "name": "概念",
            "attributes": [
                {
                    "column": "ID",
                    "name": "中間" if table == "S.B" else "対象",
                    "examples": ["合成値"],
                },
                {"column": "PRIVATE", "name": "非公開の列"},
            ],
        }

    def edge(a: str, b: str, verified: bool) -> dict[str, Any]:
        return {"source": [a], "target": [b], "verified": verified, "is_default": verified}

    return {
        "concepts": [concept("S.A"), concept("S.B"), concept("S.C")],
        "joins": [
            edge("S.A.ID", "S.B.ID", True),
            edge("S.B.ID", "S.C.ID", False),
            edge("S.A.PRIVATE", "S.C.ID", True),
        ],
        "business_text": "全範囲の指示",
        "qa_pairs": [
            {"question": "保存した質問", "sql": "SELECT PRIVATE FROM S.A", "embedding": [1, 0]}
        ],
    }


@pytest.mark.asyncio
async def test_rank_only_permitted_columns_and_resolve_join_bridge(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(get_settings(), "oracle_deepsec_enabled", False)
    client = RecordingClient()
    scope = {table: {"ID"} for table in ["S.A", "S.B", "S.C"]}
    text = await semantic_context(
        _layer(),
        scope,
        full_scope=False,
        question="合成の対象",
        client=cast(OciGenAiClient, client),
        max_chars=500,
        top_k=2,
    )
    assert "S.A.ID = S.B.ID" in text and "S.B.ID = S.C.ID（未確認）" in text
    assert "合成値" not in text and "全範囲" not in text
    assert all(
        "PRIVATE" not in document and "保存した質問" not in document for document in client.prompts
    )
    assert isinstance(text, RetrievedContext)
    assert "S.B.ID" in text.references and "S.A.PRIVATE" not in text.references


@pytest.mark.asyncio
async def test_deepsec_hides_older_samples_before_rerank_and_applies_budget(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(get_settings(), "oracle_deepsec_enabled", True)
    client = RecordingClient()
    text = await semantic_context(
        _layer(),
        {"S.A": {"ID", "PRIVATE"}},
        full_scope=True,
        question="対象",
        client=cast(OciGenAiClient, client),
        max_chars=70,
        top_k=3,
    )
    assert "全範囲の指示" in text
    assert "保存した質問" in client.prompts
    assert all("合成値" not in document for document in client.prompts)


@pytest.mark.asyncio
async def test_long_instructions_leave_room_for_retrieved_columns(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(get_settings(), "oracle_deepsec_enabled", False)
    layer = _layer()
    layer["business_text"] = "合成の長い指示" * 500
    selected = await semantic_context(
        layer,
        {"S.A": {"ID"}},
        full_scope=True,
        question="対象",
        client=cast(OciGenAiClient, RecordingClient()),
        max_chars=80,
        top_k=2,
    )
    assert "S.A.ID" in selected and layer["business_text"] in selected


@pytest.mark.asyncio
@pytest.mark.parametrize("deepsec", [False, True])
async def test_instructions_and_only_relevant_examples_in_profile_scope(
    monkeypatch: pytest.MonkeyPatch, deepsec: bool
) -> None:
    monkeypatch.setattr(get_settings(), "oracle_deepsec_enabled", deepsec)
    layer = _layer()
    layer["qa_pairs"].append({"question": "別の質問", "sql": "SELECT '無関係' FROM DUAL"})
    layer["qa_pairs"][0]["source_file"] = "資料の識別子"
    layer["concepts"][0]["attributes"][0]["qa_synonyms"] = ["合成の同義語"]

    class Scores(RecordingClient):
        async def rerank(
            self, query: str, documents: list[str], top_n: int
        ) -> list[tuple[int, float]]:
            self.prompts.extend(documents)
            return [
                (i, 0.01 if doc == "別の質問" else 0.87) for i, doc in enumerate(documents[:top_n])
            ]

    for complete in [True, False]:
        client = Scores()
        text = await semantic_context(
            layer,
            {"S.A": {"ID", "PRIVATE"}},
            full_scope=complete,
            question="今回の質問",
            client=cast(OciGenAiClient, client),
            max_chars=1200,
            top_k=3,
        )
        assert ("全範囲の指示" in text) == complete
        assert ("SELECT PRIVATE FROM S.A" in text) == complete
        assert "無関係" not in text and "資料の識別子" not in text
        assert ("保存した質問" in client.prompts) == complete
        assert all("SELECT " not in doc for doc in client.prompts)
        if complete:
            assert "例の WHERE 条件" in text
        assert any("合成の同義語" in doc for doc in client.prompts) == complete


def test_playground_uses_published_profile_before_rerank_and_in_response(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from types import SimpleNamespace

    from test_nl2sql_ontology_build import _FakeLegacyNl2SqlService

    from app.features.nl2sql import ontology_retrieval
    from app.features.nl2sql.ontology_build import OntologyBuildService
    from app.features.nl2sql.ontology_markdown_workspace import (
        MarkdownConfirmRequest,
        MarkdownOntologyWorkspace,
    )
    from app.features.nl2sql.ontology_router import OntologyApiRuntime, OntologyContextSearchRequest
    from app.features.nl2sql.ontology_store import InMemoryOntologyStore
    from app.security import service as security
    from app.security.domain import DataEntitlementRecord
    from app.security.request_actor import actor_scope

    settings = get_settings()
    monkeypatch.setattr(settings, "nl2sql_ontology_worker_mode", "external")
    monkeypatch.setattr(settings, "oracle_deepsec_enabled", True)
    legacy: Any = _FakeLegacyNl2SqlService()
    legacy._use_oracle_runtime = lambda: False
    legacy._enterprise_ai_client = SimpleNamespace(is_configured=lambda: False)
    legacy._embedding_client = SimpleNamespace(is_configured=lambda: False)
    runtime = OntologyApiRuntime(legacy_service=legacy, store=InMemoryOntologyStore())
    builder = OntologyBuildService(runtime)
    job = builder.run_persisted(builder.start("sales", business_text="全範囲の指示").id)
    workspace = MarkdownOntologyWorkspace(runtime)
    prep = workspace.prepare("sales", job.draft_etag, "synthetic", None)
    workspace.run_preparation("sales", prep["id"])
    release = workspace.publish(
        "sales",
        MarkdownConfirmRequest(
            preparation_id=prep["id"], draft_etag=job.draft_etag, confirmed=True
        ),
        "synthetic",
        None,
    )
    record = DataEntitlementRecord(
        "grant",
        "role",
        "APP.ORDERS",
        "*",
        "SELECT",
        target_owner="APP",
        target_object="ORDERS",
        column_names=["ID"],
        apply_status="APPLIED",
    )
    principal = SimpleNamespace(is_system_admin=False, data_entitlements=[record])
    monkeypatch.setattr(
        security,
        "get_security_service",
        lambda: SimpleNamespace(principal_for_worker=lambda user: principal),
    )
    client = RecordingClient()
    monkeypatch.setattr(ontology_retrieval, "OciGenAiClient", lambda **kwargs: client)
    with actor_scope("limited"):
        result = runtime.search_ontology_context(
            "sales",
            OntologyContextSearchRequest(question="番号", ontology_revision_id=release.revision_id),
        )
    assert result.hits and all(
        hit.sources == ["rerank"] and hit.score == 0.84 for hit in result.hits
    )
    assert "APP.ORDERS.ID" in result.llm_markdown
    assert "CUSTOMER_ID" in result.model_dump_json()
    assert "全範囲の指示" in result.llm_markdown
    assert any("CUSTOMER_ID" in prompt for prompt in client.prompts)


def test_deepsec_legacy_graph_rebuilt_from_structure_and_scoped_before_search(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from types import SimpleNamespace

    from test_nl2sql_ontology_build import _FakeLegacyNl2SqlService

    from app.features.nl2sql.ontology_router import OntologyApiRuntime, OntologyContextSearchRequest
    from app.features.nl2sql.ontology_store import InMemoryOntologyStore
    from app.security import service as security
    from app.security.domain import DataEntitlementRecord
    from app.security.request_actor import actor_scope

    settings = get_settings()
    monkeypatch.setattr(settings, "oracle_deepsec_enabled", False)
    legacy = _FakeLegacyNl2SqlService()
    table = legacy.catalog.tables[0]
    table.logical_name = "管理の名前"
    table.columns[0].comment = "管理の列説明"
    runtime = OntologyApiRuntime(legacy_service=legacy, store=InMemoryOntologyStore())
    old = runtime._query_ontology("sales")
    assert "管理の列説明" not in old.model_dump_json()
    monkeypatch.setattr(settings, "oracle_deepsec_enabled", True)
    grant = DataEntitlementRecord(
        "grant",
        "role",
        "APP.ORDERS",
        "*",
        "SELECT",
        target_owner="APP",
        target_object="ORDERS",
        column_names=["ID"],
        apply_status="APPLIED",
    )
    principal = SimpleNamespace(is_system_admin=False, data_entitlements=[grant])
    monkeypatch.setattr(
        security,
        "get_security_service",
        lambda: SimpleNamespace(principal_for_worker=lambda _: principal),
    )
    with actor_scope("restricted"):
        graph = runtime._query_ontology("sales")
        assert graph.revision.id == old.revision.id
        assert "管理の列説明" not in graph.model_dump_json()
        assert "管理の名前" not in graph.model_dump_json()
        request = OntologyContextSearchRequest(
            question="ID", ontology_revision_id=graph.revision.id
        )
        response = runtime.search_ontology_context("sales", request)
        body = response.model_dump_json()
        assert "ORDERS" in body
        for value in ("管理の列説明", "管理の名前"):
            assert value not in body
        assert runtime._published_release_graph(old.revision.id, profile_id="sales") == graph


def test_deepsec_embeddings_are_built_from_query_projection_and_never_persisted(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from types import SimpleNamespace

    from test_nl2sql_ontology_build import _FakeLegacyNl2SqlService

    from app.features.nl2sql.ontology_router import OntologyApiRuntime
    from app.features.nl2sql.ontology_store import InMemoryOntologyStore

    monkeypatch.setattr(get_settings(), "oracle_deepsec_enabled", True)
    legacy = _FakeLegacyNl2SqlService()
    runtime = OntologyApiRuntime(legacy_service=legacy, store=InMemoryOntologyStore())
    graph = runtime._runtime_structure_graph()
    node = graph.nodes[0]
    runtime._embeddings[graph.revision.id] = {node.id: [0.0, 1.0]}
    sent = []

    def embed(inputs: list[str]) -> list[list[float]]:
        sent.extend(inputs)
        return [[1.0, 0.0] for _ in inputs]

    monkeypatch.setattr(
        legacy,
        "_embedding_client",
        SimpleNamespace(is_configured=lambda: True, embed_texts=embed),
        raising=False,
    )
    calls = []
    monkeypatch.setattr(runtime.store, "search_node_embeddings", lambda **kw: calls.append(kw))
    assert runtime._embedding_hits(graph.revision.id, "確認", [node], 1) == [(node.id, 1.0)]
    assert len(sent) == 2 and not calls
    assert runtime._embedding_hits(graph.revision.id, "再確認", [node], 1) == [(node.id, 1.0)]
    assert sent[2:] == ["再確認"]
    assert runtime._embeddings[graph.revision.id][node.id] == [0.0, 1.0]


def test_runtime_query_scope_respects_requested_table_subset() -> None:
    from app.features.nl2sql.models import AllowedObjects
    from app.features.nl2sql.ontology_router import OntologyApiRuntime

    scope = {"APP.A": ["ID"], "APP.B": ["ID"]}
    requested = AllowedObjects(table_names=["APP.A"], enforce_table_scope=True)
    result = OntologyApiRuntime._permitted_query_objects(requested, scope)
    assert result.table_names == ["APP.A"] and result.columns == {"APP.A": ["ID"]}


def test_session_restores_profile_scope_independently_of_execution_grants(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from types import SimpleNamespace

    from test_nl2sql_ontology_router import _FakeLegacyNl2SqlService, _generate_request

    from app.features.nl2sql.ontology_router import OntologyApiRuntime, QuerySessionApiCreate
    from app.features.nl2sql.ontology_store import InMemoryOntologyStore
    from app.security import service as security
    from app.security.domain import DataEntitlementRecord
    from app.security.request_actor import actor_scope

    monkeypatch.setattr(get_settings(), "oracle_deepsec_enabled", True)
    grant = DataEntitlementRecord(
        "g",
        "r",
        "APP.ORDERS",
        "*",
        "SELECT",
        target_owner="APP",
        target_object="ORDERS",
        column_names=["ID"],
        apply_status="APPLIED",
    )
    principal = SimpleNamespace(is_system_admin=False, data_entitlements=[grant])
    monkeypatch.setattr(
        security,
        "get_security_service",
        lambda: SimpleNamespace(principal_for_worker=lambda _: principal),
    )
    legacy = _FakeLegacyNl2SqlService()
    store = InMemoryOntologyStore()
    api = OntologyApiRuntime(legacy_service=legacy, store=store)
    request = QuerySessionApiCreate(question="ORDERS の件数", profile_id="sales")
    with actor_scope("restricted"):
        created = api.create_session(request, profile_confirmed=True)
        sid = created.session.id
        expected = {"APP.ORDERS": ["AMOUNT", "CUSTOMER_ID", "ID"]}
        assert api._require_context(sid).allowed_objects.columns == expected
        cold = OntologyApiRuntime(legacy_service=legacy, store=store)
        recovered = cold.get_session(sid)
        assert recovered.session.ontology_revision_id == created.session.ontology_revision_id
        cold.generate_sql(sid, _generate_request(recovered))
        ctx = legacy.preview_requests[-1].ontology_context
        assert ctx and ctx.allowed_column_names == expected
        assert not ctx.mermaid_er
        principal.data_entitlements.clear()
        second = cold.create_session(request, profile_confirmed=True)
        assert cold._require_context(second.session.id).allowed_objects.columns == expected


def test_guided_answer_uses_profile_columns_independently_of_execution_grants(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from types import SimpleNamespace

    from test_nl2sql_guided_clarification import (
        _ambiguous_status_output,
        _answer,
        _create,
        _from_orders,
        _output,
        _runtime,
        _ScriptedLlm,
    )

    from app.security import service as security
    from app.security.domain import DataEntitlementRecord
    from app.security.request_actor import actor_scope

    monkeypatch.setattr(get_settings(), "oracle_deepsec_enabled", True)
    monkeypatch.setattr(get_settings(), "nl2sql_ontology_profile_confirmation_required", False)
    grant = DataEntitlementRecord(
        "g",
        "r",
        "APP.ORDERS",
        "*",
        "SELECT",
        target_owner="APP",
        target_object="ORDERS",
        column_names=["AMOUNT", "STATUS"],
        apply_status="APPLIED",
    )
    principal = SimpleNamespace(is_system_admin=False, data_entitlements=[grant])
    monkeypatch.setattr(
        security,
        "get_security_service",
        lambda: SimpleNamespace(principal_for_worker=lambda _: principal),
    )
    llm = _ScriptedLlm(_ambiguous_status_output(), _output(_from_orders()))
    runtime = _runtime(llm)
    status = next(
        col
        for col in runtime.legacy_service.catalog.tables[0].columns
        if col.column_name == "STATUS"
    )
    status.comment = "合成の管理辞書"
    monkeypatch.setattr(
        runtime.legacy_service,
        "_generation_schema_catalog",
        lambda profile, allowed, **kwargs: runtime.legacy_service.catalog,
        raising=False,
    )
    with actor_scope("restricted"):
        created = _create(runtime, actor_user_uuid="restricted")
        grant.column_names = ["STATUS"]
        seen = []
        original = runtime._requirement_context

        def observe(**kwargs: Any) -> Any:
            seen.append(kwargs)
            return original(**kwargs)

        monkeypatch.setattr(runtime, "_requirement_context", observe)
        _answer(runtime, created)
        assert {"STATUS", "AMOUNT"} <= set(seen[-1]["allowed"].columns["APP.ORDERS"])
        assert any("AMOUNT" in n.technical_name for n in seen[-1]["ontology"].nodes)
        assert "AMOUNT" in llm.calls[-1]["raw_context"]
        principal.data_entitlements.clear()
        assert (
            runtime._require_context(created.session.id).allowed_objects.columns
            == seen[-1]["allowed"].columns
        )


def test_unverified_legacy_session_requires_a_new_question() -> None:
    from test_nl2sql_ontology_router import _FakeLegacyNl2SqlService

    from app.features.nl2sql.ontology_router import OntologyApiRuntime, QuerySessionApiCreate
    from app.features.nl2sql.ontology_service import OntologyGateBlockedError
    from app.features.nl2sql.ontology_store import InMemoryOntologyStore

    legacy = _FakeLegacyNl2SqlService()
    store = InMemoryOntologyStore()
    rt = OntologyApiRuntime(legacy_service=legacy, store=store)
    created = rt.create_session(
        QuerySessionApiCreate(profile_id="sales", question="ORDERS"), profile_confirmed=True
    )
    doc = store.get_query_session(created.session.id)
    assert doc
    doc["payload"]["ontology_revision_id"] = "ontology_markdown_snapshot_shared_synthetic"
    doc["runtime_context"].pop("generation_projection")
    store.save_query_session(doc, expected_etag=doc["etag"])
    cold = OntologyApiRuntime(legacy_service=legacy, store=store)
    with pytest.raises(OntologyGateBlockedError, match="最初の質問から"):
        cold.get_session(created.session.id)
    assert not cold._contexts and not legacy.preview_requests


@pytest.mark.asyncio
@pytest.mark.parametrize(("previous_model", "capacity"), [("", 512), ("another-model", 4)])
async def test_old_release_vectors_rank_late_visible_column_without_feedback(
    monkeypatch: pytest.MonkeyPatch, previous_model: str, capacity: int
) -> None:
    """D-6347: 文書ベクトルがない旧版でも後方の許可列を近傍の候補にする。"""
    monkeypatch.setattr(get_settings(), "nl2sql_feedback_embedding_enabled", False)
    monkeypatch.setattr(get_settings(), "oci_genai_embedding_model", f"synthetic-{previous_model}")
    monkeypatch.setattr(
        get_settings(), "nl2sql_ontology_document_vector_cache_max_entries", capacity
    )
    columns = [{"column": f"C{i}", "name": str(i), "embedding": [1.0, 0.0]} for i in range(40)]
    columns.append({"column": "HIDDEN", "name": "非公開の列"})
    layer = {
        "embedding_model": previous_model,
        "concepts": [{"table": "S.T", "name": "表", "attributes": columns}],
        "joins": [],
        "qa_pairs": [{"question": "非公開の質問"}],
    }
    batches: list[list[str]] = []

    class Client(RecordingClient):
        async def embed(self, texts: list[str], *, input_type: str) -> list[list[float]]:
            if input_type == "SEARCH_QUERY":
                return [[0.0, 1.0]]
            assert input_type == "SEARCH_DOCUMENT"
            batches.append(texts)
            return [[0.0, 1.0] if "S.T.C39 " in text else [1.0, 0.0] for text in texts]

    client = Client()
    context = await semantic_context(
        layer,
        {"S.T": {f"C{i}" for i in range(40)}},
        full_scope=False,
        question="関連する項目",
        client=cast(OciGenAiClient, client),
        top_k=1,
        max_chars=1000,
    )
    assert "S.T.C39" in context
    assert [len(batch) for batch in batches] == [32, 9]
    assert all("非公開" not in text for batch in batches for text in batch)
    assert all("非公開" not in text for text in client.prompts)
    again = await semantic_context(
        layer,
        {"S.T": {f"C{i}" for i in range(40)}},
        full_scope=False,
        question="別の質問",
        client=cast(OciGenAiClient, client),
        top_k=1,
        max_chars=1000,
    )
    assert "S.T.C39" in again
    assert sum(len(batch) for batch in batches[2:]) == max(0, 41 - capacity)
    assert columns[-2]["embedding"] == [1.0, 0.0]


@pytest.mark.asyncio
async def test_blank_question_omits_all_context_without_searching() -> None:
    client = RecordingClient()
    result = await semantic_context(
        _layer(),
        {"S.A": {"ID"}},
        full_scope=True,
        question="  ",
        client=cast(OciGenAiClient, client),
        max_chars=100,
        top_k=3,
    )
    assert isinstance(result, RetrievedContext)
    assert not result and not result.references and not client.prompts
