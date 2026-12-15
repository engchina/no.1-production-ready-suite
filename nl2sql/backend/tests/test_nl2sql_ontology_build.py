"""AI オントロジー構築(ontology_build)のテスト。

LLM は fake、store は InMemoryOntologyStore。job → Markdown 下書き → publish と、
既存 proposal endpoint の accept → publish 経路、スコープ外候補の warnings 落ちを検証する。
"""

from __future__ import annotations

import hashlib
import json
import threading
import time
from pathlib import Path
from typing import Any

import pytest

import app.features.nl2sql.ontology_build as ontology_build_module
from app.features.nl2sql.models import (
    Nl2SqlProfile,
    SchemaCatalog,
    SchemaColumn,
    SchemaConstraintDetail,
    SchemaTable,
    SchemaViewDependency,
)
from app.features.nl2sql.ontology_build import (
    OntologyBuildService,
    build_schema_context_from_catalog,
    select_qa_sql_examples_from_markdown,
)
from app.features.nl2sql.ontology_catalog import SchemaOntology, catalog_schema_fingerprint
from app.features.nl2sql.ontology_definitions import DefinitionPhase
from app.features.nl2sql.ontology_models import (
    OntologyBuildJob,
    OntologyBuildStatus,
    OntologyBuildStep,
    OntologyBuildStepName,
    OntologyBuildStepStatus,
    OntologyEdgeKind,
    OntologyNode,
    OntologyNodeKind,
    OntologyProposalKind,
    OntologyProposalStatus,
    OntologyProvenance,
    OntologyReviewStatus,
    OntologyRevisionStatus,
    OntologySourceDocument,
    OntologySourceKind,
    OntologySourceRole,
    PhysicalMapping,
    QaPair,
)
from app.features.nl2sql.ontology_router import (
    OntologyApiRuntime,
    OntologyDraftRequest,
    OntologyPublishRequest,
)
from app.features.nl2sql.ontology_service import (
    OntologyNotFoundError,
    OntologyStateConflictError,
    OntologyVersionConflictError,
)
from app.features.nl2sql.ontology_store import InMemoryOntologyStore, OntologyVersionConflict
from app.settings import get_settings


class _FakeLegacyNl2SqlService:
    def __init__(self) -> None:
        self._enterprise_ai_client: Any = None
        self.profile = Nl2SqlProfile(
            id="sales",
            name="販売分析",
            allowed_tables=["APP.ORDERS", "APP.CUSTOMERS"],
            default_row_limit=100,
        )
        self.catalog = SchemaCatalog(
            refreshed_at="2026-07-11T00:00:00Z",
            tables=[
                SchemaTable(
                    table_name="ORDERS",
                    logical_name="受注",
                    owner="APP",
                    columns=[
                        SchemaColumn(column_name="ID", logical_name="受注 ID", data_type="NUMBER"),
                        SchemaColumn(
                            column_name="CUSTOMER_ID", logical_name="顧客 ID", data_type="NUMBER"
                        ),
                        SchemaColumn(
                            column_name="AMOUNT", logical_name="受注金額", data_type="NUMBER"
                        ),
                    ],
                    constraint_details=[
                        SchemaConstraintDetail(
                            constraint_name="FK_ORDERS_CUSTOMER",
                            constraint_type="R",
                            owner="APP",
                            table_name="ORDERS",
                            columns=["CUSTOMER_ID"],
                            referenced_owner="APP",
                            referenced_table="CUSTOMERS",
                            referenced_columns=["ID"],
                        )
                    ],
                ),
                SchemaTable(
                    table_name="CUSTOMERS",
                    logical_name="顧客",
                    owner="APP",
                    columns=[
                        SchemaColumn(column_name="ID", logical_name="顧客 ID", data_type="NUMBER"),
                        SchemaColumn(
                            column_name="NAME", logical_name="顧客名", data_type="VARCHAR2"
                        ),
                    ],
                    constraint_details=[
                        SchemaConstraintDetail(
                            constraint_name="PK_CUSTOMERS",
                            constraint_type="P",
                            owner="APP",
                            table_name="CUSTOMERS",
                            columns=["ID"],
                        )
                    ],
                ),
            ],
        )

    def _schema_sampling_rules(self) -> dict[tuple[str, str, str], str]:
        return {}

    def _schema_pii_detector(self) -> Any:
        from app.features.nl2sql.db_profiling.pii_detector import PiiDetector

        return PiiDetector()

    def management_sampling_columns(self, tables: list[SchemaTable]) -> set[tuple[str, str, str]]:
        from app.features.nl2sql.service import Nl2SqlService

        service: Any = self
        return Nl2SqlService.management_sampling_columns(service, tables)

    def _use_oracle_runtime(self) -> bool:
        return False

    def management_profile_tables(self, tables: list[SchemaTable]) -> list[SchemaTable]:
        return tables

    def get_catalog(self) -> SchemaCatalog:
        return self.catalog

    def get_profile(self, profile_id: str) -> Nl2SqlProfile:
        if profile_id != self.profile.id:
            raise ValueError("profile not found")
        return self.profile


class _FakeEnterpriseAiClient:
    def __init__(self, payload: str, *, configured: bool = True) -> None:
        self.payload = payload
        self.configured = configured
        self.calls: list[str] = []
        self.contexts: list[str] = []

    def is_configured(self) -> bool:
        return self.configured

    def model_id(self) -> str:
        return "fake-enterprise-ai"

    def generate(
        self,
        *,
        prompt: str,
        context: str,
        system_prompt: str,
        response_format: object | None = None,
    ) -> str:
        self.calls.append(prompt)
        self.contexts.append(context)
        return self.payload


class _FakeOntologySourceStorage:
    def __init__(self, contents: dict[str, bytes]) -> None:
        self.contents = contents
        self.deleted: list[str] = []

    def load(self, document: OntologySourceDocument) -> bytes:
        return self.contents[document.id]

    def delete(self, document: OntologySourceDocument) -> None:
        self.deleted.append(document.id)
        self.contents.pop(document.id, None)


_EXTRACTION = {
    "entities": [
        {
            "object_name": "APP.ORDERS",
            "business_name_ja": "受注",
            "description_ja": "受注トランザクション",
            "aliases": ["注文"],
            "confidence": 0.9,
        },
        {
            "object_name": "APP.SECRET",
            "business_name_ja": "秘密",
            "description_ja": "profile 範囲外",
            "aliases": [],
            "confidence": 0.9,
        },
    ],
    "relationships": [
        {
            "source_object": "APP.ORDERS",
            "target_object": "APP.CUSTOMERS",
            "relationship_name_ja": "顧客を参照",
            "cardinality": "many_to_one",
            "join_conditions": [
                {"left": "APP.ORDERS.CUSTOMER_ID", "right": "APP.CUSTOMERS.ID", "operator": "="}
            ],
            "evidence_ja": "Q/A の JOIN 句",
            "confidence": 0.8,
        }
    ],
    "metrics": [
        {
            "metric_name_ja": "受注金額合計",
            "expression_sql": "SUM(AMOUNT)",
            "aggregation": "sum",
            "base_columns": ["APP.ORDERS.AMOUNT"],
            "unit": "円",
            "description_ja": "受注金額の合計",
            "evidence_ja": "",
            "confidence": 0.7,
        }
    ],
    "synonyms": [{"target": "APP.ORDERS", "aliases": ["オーダー"], "evidence_ja": ""}],
    "warnings_ja": [],
}
_STRUCTURED_PAYLOAD = json.dumps(_EXTRACTION, ensure_ascii=False)

_QA_SQL = (
    "SELECT C.NAME, SUM(O.AMOUNT) FROM APP.ORDERS O "
    "JOIN APP.CUSTOMERS C ON O.CUSTOMER_ID = C.ID GROUP BY C.NAME"
)


def _source_document(
    source_id: str,
    filename: str,
    content: bytes,
    *,
    media_type: str = "text/markdown",
) -> OntologySourceDocument:
    return OntologySourceDocument(
        id=source_id,
        profile_id="sales",
        filename=filename,
        media_type=media_type,
        size_bytes=len(content),
        sha256=hashlib.sha256(content).hexdigest(),
        storage_uri=f"/tmp/{filename}",
    )


# 実行 thread の終了を待つ上限。通常は 1 秒もかからないが、coverage と pytest-xdist で
# CPU を取り合う CI では数倍遅くなる（#1914）。待つのは終了の合図までで、上限は詰まったときの保険。
_JOB_WAIT_TIMEOUT_SECONDS = 120.0

_FINISHED_STATUSES = {
    OntologyBuildStatus.SUCCEEDED,
    OntologyBuildStatus.SUCCEEDED_WITH_WARNINGS,
    OntologyBuildStatus.FAILED,
}


def _wait_for_job(service: OntologyBuildService, job_id: str) -> Any:
    """inprocess の実行 thread の終了（完了の合図）を待ってから結果を読む。

    以前は 10ms × 500 回（約 5 秒）の固定の回数で状態を見ていたため、coverage の下で
    処理が 5 秒を超えると完了前に失敗していた（#1914）。
    """
    deadline = time.monotonic() + _JOB_WAIT_TIMEOUT_SECONDS
    worker_name = ontology_build_module.inprocess_worker_thread_name(job_id)
    for thread in threading.enumerate():
        if thread.name == worker_name:
            thread.join(timeout=max(0.0, deadline - time.monotonic()))
    # thread が無い（既に終わった・external の worker）ときも、上限までは状態を見る。
    while True:
        job = service.get(job_id)
        if job is not None and job.status in _FINISHED_STATUSES:
            return job
        if time.monotonic() >= deadline:
            raise AssertionError("ontology build job did not finish")
        time.sleep(0.01)


def _seed_build_proposals(runtime: OntologyApiRuntime) -> list[Any]:
    from pathlib import Path

    from app.features.nl2sql.ontology_models import OntologyProposalKind, OntologyProposalPayload

    _, ontology = runtime.management_profile_view("sales")
    archived = Path(__file__).parent / "fixtures" / "archived_ontology_proposals.json"
    return [
        runtime.create_build_proposal(
            profile_id="sales",
            job_id="seed-job",
            title_ja=item["title_ja"],
            description_ja=item["description_ja"],
            kind=OntologyProposalKind(item["kind"]),
            proposal_payload=OntologyProposalPayload.model_validate(item["proposal_payload"]),
            base_revision_id=ontology.revision.id,
        )
        for item in json.loads(archived.read_text())
    ]


def test_profile_delete_cancels_queued_build_and_worker_cannot_restart_it(
    harness: tuple[OntologyApiRuntime, InMemoryOntologyStore, _FakeLegacyNl2SqlService],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    runtime, store, legacy = harness
    legacy._enterprise_ai_client = _FakeEnterpriseAiClient(_STRUCTURED_PAYLOAD)
    monkeypatch.setattr(get_settings(), "nl2sql_ontology_worker_mode", "external")
    service = OntologyBuildService(runtime)
    started = service.start("sales", business_text="販売業務")

    assert service.cancel_profile_jobs("sales") == 1
    cancelled = service.run_persisted(started.id)

    assert cancelled.status == OntologyBuildStatus.CANCELLED
    assert all(step.status == OntologyBuildStepStatus.SKIPPED for step in cancelled.steps)
    assert store.list_documents("proposals", {"profile_id": "sales"}) == []


def test_unreadable_old_job_is_treated_as_missing_and_does_not_stop_profile_cancel(
    harness: tuple[OntologyApiRuntime, InMemoryOntologyStore, _FakeLegacyNl2SqlService],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """#6466 より前の形式（markdown_output）で保存された job は読めない。

    500 にせず見つからない扱いにし、Profile の削除では後ろの job の取消を止めない。
    """

    runtime, store, legacy = harness
    legacy._enterprise_ai_client = _FakeEnterpriseAiClient(_STRUCTURED_PAYLOAD)
    monkeypatch.setattr(get_settings(), "nl2sql_ontology_worker_mode", "external")
    service = OntologyBuildService(runtime)
    started = service.start("sales", business_text="販売業務")
    current = store.get_document("jobs", {"job_id": started.id})
    assert current is not None
    old = {key: value for key, value in current.items() if key not in {"etag", "version"}}
    old_payload = dict(old["payload"])
    old_payload["markdown_output"] = old_payload.pop("layer_json_output")
    old_payload["id"] = "old-job"
    store.save_document(
        "jobs",
        {**old, "job_id": "old-job", "created_at": "2000-01-01T00:00:00Z", "payload": old_payload},
    )
    assert store.list_documents("jobs", {"profile_id": "sales"})[0]["job_id"] == "old-job"

    assert service.get("old-job") is None
    with pytest.raises(OntologyNotFoundError):
        service.cancel("old-job")
    with pytest.raises(OntologyNotFoundError):
        service.retry("old-job")
    assert service.cancel_profile_jobs("sales") == 1
    assert service.run_persisted(started.id).status == OntologyBuildStatus.CANCELLED


@pytest.fixture
def harness() -> tuple[OntologyApiRuntime, InMemoryOntologyStore, _FakeLegacyNl2SqlService]:
    store = InMemoryOntologyStore()
    legacy = _FakeLegacyNl2SqlService()
    return OntologyApiRuntime(legacy_service=legacy, store=store), store, legacy


def test_markdown_state_does_not_show_global_published_revision_before_profile_work(
    harness: tuple[OntologyApiRuntime, InMemoryOntologyStore, _FakeLegacyNl2SqlService],
) -> None:
    runtime, _store, _legacy = harness

    _view, ontology = runtime.management_profile_view("sales")
    state = runtime.ontology_markdown_state("sales")

    assert ontology.revision.status == OntologyRevisionStatus.PUBLISHED
    assert state.draft_revision is None
    assert state.draft_version is None
    assert state.published_revision is None
    assert state.published_version is None
    assert state.published_layer_json == ""


@pytest.mark.parametrize("deepsec", [False, True])
def test_markdown_state_uses_profile_local_versions_for_draft_and_publish(
    harness: tuple[OntologyApiRuntime, InMemoryOntologyStore, _FakeLegacyNl2SqlService],
    monkeypatch: pytest.MonkeyPatch,
    deepsec: bool,
) -> None:
    runtime, _store, legacy = harness
    legacy._enterprise_ai_client = _FakeEnterpriseAiClient(_STRUCTURED_PAYLOAD, configured=False)
    service = OntologyBuildService(runtime)

    first = _wait_for_job(service, service.start("sales", business_text="受注は顧客に紐づく。").id)
    first_state = runtime.ontology_markdown_state("sales")
    assert first_state.draft_revision is not None
    assert first_state.draft_revision.id == first.draft_revision_id
    assert first_state.draft_version == 1

    from app.features.nl2sql.ontology_markdown_workspace import (
        MarkdownConfirmRequest,
        MarkdownOntologyWorkspace,
    )
    from app.settings import get_settings

    monkeypatch.setattr(get_settings(), "oracle_deepsec_enabled", deepsec)
    monkeypatch.setattr(get_settings(), "nl2sql_ontology_worker_mode", "external")
    workspace = MarkdownOntologyWorkspace(runtime)
    prepared = workspace.prepare("sales", first_state.draft_etag, "version-check", None)
    workspace.run_preparation("sales", prepared["id"])
    published = workspace.publish(
        "sales",
        MarkdownConfirmRequest(
            preparation_id=prepared["id"], draft_etag=first_state.draft_etag, confirmed=True
        ),
        "publish-version",
        None,
    )
    published_state = runtime.ontology_markdown_state("sales")
    if deepsec:
        assert runtime.published_release_id("sales") == published.revision_id
        projected = workspace.snapshot("sales", published.revision_id)
        assert projected and "APP.ORDERS" in str(projected["semantic_layer"])
        assert (
            not {"management", "unit_review_records", "data_report", "findings"} & projected.keys()
        )
        again = workspace.prepare("sales", published_state.draft_etag, "same-draft", None)
        workspace.run_preparation("sales", again["id"])
        checked = workspace.preparation("sales", again["id"])
        assert checked["status"] == "ready" and checked["differences"] == []
    assert published_state.draft_revision is not None
    assert first_state.draft_revision is not None
    assert published_state.draft_revision.id == first_state.draft_revision.id
    assert published_state.draft_revision.status == OntologyRevisionStatus.DRAFT
    assert published_state.draft_version == 1
    assert published_state.draft_layer_json == first_state.draft_layer_json
    assert published_state.published_revision is not None
    assert published_state.published_revision.id == published.revision_id
    assert published_state.published_version == 1

    monkeypatch.setattr(get_settings(), "nl2sql_ontology_worker_mode", "inprocess")
    legacy._enterprise_ai_client = _FakeEnterpriseAiClient(_STRUCTURED_PAYLOAD, configured=False)
    second = _wait_for_job(
        service,
        service.start("sales", business_text="受注は顧客に紐づく。").id,
    )
    second_state = runtime.ontology_markdown_state("sales")

    assert second_state.draft_revision is not None
    assert second_state.draft_revision.id == second.draft_revision_id
    assert second_state.draft_version == 2
    assert second_state.published_version == 1


# --- DB catalog schema context ---------------------------------------------------------------


def test_build_schema_context_from_profile_and_db_catalog_includes_fk_and_views() -> None:
    catalog = SchemaCatalog(
        refreshed_at="2026-07-12T00:00:00Z",
        tables=[
            SchemaTable(
                owner="APP",
                table_name="CUSTOMERS",
                logical_name="顧客",
                columns=[
                    SchemaColumn(column_name="ID", logical_name="顧客 ID", data_type="NUMBER")
                ],
                constraint_details=[
                    SchemaConstraintDetail(
                        constraint_name="PK_CUSTOMERS",
                        constraint_type="P",
                        owner="APP",
                        table_name="CUSTOMERS",
                        columns=["ID"],
                    )
                ],
            ),
            SchemaTable(
                owner="APP",
                table_name="ORDERS",
                logical_name="受注",
                columns=[
                    SchemaColumn(column_name="ID", logical_name="受注 ID", data_type="NUMBER"),
                    SchemaColumn(
                        column_name="CUSTOMER_ID", logical_name="顧客 ID", data_type="NUMBER"
                    ),
                ],
                constraint_details=[
                    SchemaConstraintDetail(
                        constraint_name="FK_ORDERS_CUSTOMER",
                        constraint_type="R",
                        owner="APP",
                        table_name="ORDERS",
                        columns=["CUSTOMER_ID"],
                        referenced_owner="APP",
                        referenced_table="CUSTOMERS",
                        referenced_columns=["ID"],
                    )
                ],
            ),
            SchemaTable(
                owner="APP",
                table_name="V_ORDER_CUSTOMER",
                table_type="view",
                logical_name="受注顧客ビュー",
                columns=[
                    SchemaColumn(column_name="ORDER_ID", logical_name="受注 ID", data_type="NUMBER")
                ],
            ),
        ],
        view_dependencies=[
            SchemaViewDependency(
                owner="APP",
                view_name="V_ORDER_CUSTOMER",
                referenced_owner="APP",
                referenced_name="ORDERS",
                referenced_type="TABLE",
            )
        ],
    )
    profile = Nl2SqlProfile(
        id="sales",
        name="販売分析",
        allowed_tables=["APP.ORDERS", "APP.CUSTOMERS"],
        allowed_views=["APP.V_ORDER_CUSTOMER"],
    )

    prepared = build_schema_context_from_catalog(profile, catalog)
    context = json.loads(prepared.schema_context)

    assert prepared.errors == []
    assert {item["object"] for item in context["objects"]} == {
        "APP.CUSTOMERS",
        "APP.ORDERS",
        "APP.V_ORDER_CUSTOMER",
    }
    assert any(
        relationship["kind"] == "foreign_key"
        and relationship["join_conditions"][0]["expression"]
        == "APP.ORDERS.CUSTOMER_ID = APP.CUSTOMERS.ID"
        for relationship in context["relationships"]
    )
    assert any(
        relationship["kind"] == "view_dependency"
        and relationship["source_object"] == "APP.V_ORDER_CUSTOMER"
        and relationship["target_object"] == "APP.ORDERS"
        for relationship in context["relationships"]
    )


def test_build_schema_context_fails_ambiguous_unqualified_profile_object() -> None:
    catalog = SchemaCatalog(
        refreshed_at="2026-07-12T00:00:00Z",
        tables=[
            SchemaTable(owner="APP", table_name="ORDERS", logical_name="受注"),
            SchemaTable(owner="CRM", table_name="ORDERS", logical_name="CRM 受注"),
        ],
    )
    profile = Nl2SqlProfile(id="sales", name="販売分析", allowed_tables=["ORDERS"])

    prepared = build_schema_context_from_catalog(profile, catalog)

    assert prepared.object_count == 0
    assert any("複数 object" in error for error in prepared.errors)


# --- job → Markdown 下書き ---------------------------------------------------------------------


def test_legacy_markdown_qa_sql_examples_remain_readable() -> None:
    primary_sql = (
        "WITH CURRENT_FACTS AS ("
        "SELECT A.RESOURCE_ID, SUM(A.AMOUNT) AS TOTAL_AMOUNT "
        "FROM APP.FACT_VALUES A WHERE A.STATUS_CODE = 'ACTIVE' GROUP BY A.RESOURCE_ID"
        ") SELECT A.RESOURCE_ID, B.RESOURCE_NAME, A.TOTAL_AMOUNT "
        "FROM CURRENT_FACTS A, APP.RESOURCES B "
        "WHERE B.RESOURCE_ID = A.RESOURCE_ID ORDER BY A.RESOURCE_ID"
    )
    markdown = "\n".join(
        [
            "# Confirmed Markdown",
            "",
            "## Q/A SQL 例",
            "```jsonl",
            json.dumps(
                {
                    "question": "有効な金額集計を確認したい",
                    "sql": primary_sql,
                    "note_ja": "旧 Markdown 互換",
                },
                ensure_ascii=False,
                separators=(",", ":"),
            ),
            json.dumps(
                {
                    "question": "リソース一覧",
                    "sql": "SELECT RESOURCE_ID FROM APP.RESOURCES",
                },
                ensure_ascii=False,
                separators=(",", ":"),
            ),
            "```",
            "",
        ]
    )

    selected = select_qa_sql_examples_from_markdown(markdown, "有効金額の集計を見たい")

    assert selected[0].question == "有効な金額集計を確認したい"
    assert "APP.FACT_VALUES" in selected[0].sql
    assert "ACTIVE" in selected[0].sql
    assert select_qa_sql_examples_from_markdown(markdown, "別件", min_score=0.9) == []


@pytest.mark.parametrize(
    ("phases", "expected"),
    [
        ([("prepare", "succeeded"), ("concepts", "running")], "concepts"),
        ([("concepts", "running"), ("save", "running")], "save"),
        ([("prepare", "succeeded")], None),
        ([], None),
    ],
    ids=["event-phase", "last-running", "none-running", "empty"],
)
def test_running_event_phase_maps_only_event_phases(
    phases: list[tuple[Any, Any]], expected: str | None
) -> None:
    """phase の無いイベントには、実行中の定義のフェーズのうち付けられるものだけを付ける(#1661)。"""

    definition_phases = [DefinitionPhase(name=name, status=status) for name, status in phases]
    assert ontology_build_module._running_event_phase(definition_phases) == expected


def test_build_job_creates_markdown_draft_and_drops_outside_candidates(
    harness: tuple[OntologyApiRuntime, InMemoryOntologyStore, _FakeLegacyNl2SqlService],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    runtime, _store, legacy = harness
    from app.features.nl2sql.ontology_semantic_layer import parse_layer

    legacy._enterprise_ai_client = _FakeEnterpriseAiClient("{}", configured=False)
    service = OntologyBuildService(runtime)
    transitions: list[tuple[str, str, str]] = []
    original_set_phase = service._set_definition_phase

    def record_phase(job_id: str, name: str, status: str, detail: str = "") -> None:
        transitions.append((name, status, detail))
        original_set_phase(job_id, name, status, detail)

    monkeypatch.setattr(service, "_set_definition_phase", record_phase)
    job = service.start(
        "sales",
        business_text="合成の全体指示",
        qa_pairs=[QaPair(question="合成の質問", sql="SELECT ID FROM APP.ORDERS")],
    )
    finished = _wait_for_job(service, job.id)
    assert finished.status == OntologyBuildStatus.SUCCEEDED
    assert all(step.status == OntologyBuildStepStatus.SUCCEEDED for step in finished.steps)
    assert finished.draft_revision_id and finished.draft_etag
    assert not finished.proposal_ids
    # auto の 4 段が順に実行中になり、表の数と結合の数を進み具合として報告する（#6457）。
    started = [name for name, status, _ in transitions if status == "running"]
    assert list(dict.fromkeys(started)) == ["prepare", "concepts", "joins", "save"]
    assert ("concepts", "running", "表 1/2") in transitions
    assert ("concepts", "succeeded", "表 2/2") in transitions
    assert ("joins", "succeeded", "候補 0 件・確認 0 件") in transitions
    phases = {phase.name: (phase.status, phase.detail_ja) for phase in finished.definition_phases}
    assert phases == {
        "prepare": ("succeeded", ""),
        "concepts": ("succeeded", "表 2/2"),
        "joins": ("succeeded", "候補 0 件・確認 0 件"),
        "save": ("succeeded", ""),
    }
    layer = parse_layer(finished.layer_json_output)
    assert {c.table for c in layer.concepts} == {"APP.ORDERS", "APP.CUSTOMERS"}
    assert layer.business_text == "合成の全体指示"
    assert [q.question for q in layer.qa_pairs] == ["合成の質問"]


def test_build_job_reuses_prepared_scope_revision_when_saving_markdown_draft(
    harness: tuple[OntologyApiRuntime, InMemoryOntologyStore, _FakeLegacyNl2SqlService],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    runtime, _store, legacy = harness
    legacy._enterprise_ai_client = _FakeEnterpriseAiClient(_STRUCTURED_PAYLOAD, configured=False)
    original_create_build_markdown_draft = runtime.create_build_markdown_draft
    prepared_bases: list[SchemaOntology | None] = []

    def capture_create_build_markdown_draft(**kwargs: Any) -> Any:
        prepared_base = kwargs.get("prepared_base")
        prepared_bases.append(prepared_base)
        if prepared_base is None:
            raise TimeoutError("unexpected baseline revision reload")
        assert prepared_base.revision.id == kwargs["base_revision_id"]
        return original_create_build_markdown_draft(**kwargs)

    monkeypatch.setattr(
        runtime,
        "create_build_markdown_draft",
        capture_create_build_markdown_draft,
    )
    service = OntologyBuildService(runtime)
    job = service.start("sales", business_text="受注は顧客に紐づく。", run_schema_naming=False)
    finished = _wait_for_job(service, job.id)

    assert finished.status == OntologyBuildStatus.SUCCEEDED
    assert prepared_bases and prepared_bases[0] is not None


def test_build_job_uses_ontology_schema_fingerprint_for_registration_conflict(
    harness: tuple[OntologyApiRuntime, InMemoryOntologyStore, _FakeLegacyNl2SqlService],
) -> None:
    """catalog head の fingerprint 口径差だけでは schema drift 扱いにしない。"""

    runtime, _store, legacy = harness
    legacy._enterprise_ai_client = _FakeEnterpriseAiClient(_STRUCTURED_PAYLOAD, configured=False)
    legacy.catalog = legacy.catalog.model_copy(
        update={"schema_fingerprint": "oracle-style-different-hash"},
        deep=True,
    )
    assert legacy.catalog.schema_fingerprint != catalog_schema_fingerprint(legacy.catalog)
    service = OntologyBuildService(runtime)

    job = service.start("sales", business_text="受注は顧客に紐づく。")
    finished = _wait_for_job(service, job.id)

    assert finished.status == OntologyBuildStatus.SUCCEEDED
    assert finished.proposal_ids == []
    assert finished.draft_revision_id
    assert not (
        finished.error_message_ja
        and "AI 構築中に DB schema catalog が更新されました" in finished.error_message_ja
    )
    assert runtime.ontology_markdown_state("sales").draft_revision is not None
    assert runtime.list_profile_proposals("sales") == []


def test_build_preserves_schema_without_configured_model(
    harness: tuple[OntologyApiRuntime, InMemoryOntologyStore, _FakeLegacyNl2SqlService],
) -> None:
    runtime, _store, legacy = harness
    legacy._enterprise_ai_client = _FakeEnterpriseAiClient("{}", configured=False)
    service = OntologyBuildService(runtime)
    job = _wait_for_job(service, service.start("sales").id)
    assert job.status == OntologyBuildStatus.SUCCEEDED
    assert job.draft_revision_id


def test_build_job_fails_gracefully_when_markdown_draft_save_times_out(
    harness: tuple[OntologyApiRuntime, InMemoryOntologyStore, _FakeLegacyNl2SqlService],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    runtime, _store, legacy = harness
    legacy._enterprise_ai_client = _FakeEnterpriseAiClient(_STRUCTURED_PAYLOAD, configured=False)

    def fail_create_build_markdown_draft(**kwargs: Any) -> Any:
        on_progress = kwargs.get("on_progress")
        if callable(on_progress):
            on_progress("下書き revision を保存しています…")
        raise TimeoutError("Oracle round-trip timeout")

    monkeypatch.setattr(
        runtime,
        "create_build_markdown_draft",
        fail_create_build_markdown_draft,
    )
    service = OntologyBuildService(runtime)
    job = service.start("sales", business_text="受注は顧客に紐づく。", run_schema_naming=False)
    finished = _wait_for_job(service, job.id)

    assert finished.status == OntologyBuildStatus.FAILED
    registration = next(
        step for step in finished.steps if step.name == OntologyBuildStepName.PROPOSAL_REGISTRATION
    )
    assert registration.status == OntologyBuildStepStatus.FAILED
    assert registration.detail_ja == "意味層の下書きの保存に失敗しました。"
    assert "Oracle round-trip timeout" in finished.error_message_ja
    # 失敗は実際に失敗した段（保存）に付き、前の段は完了のまま（#6457）。
    assert {phase.name: phase.status for phase in finished.definition_phases} == {
        "prepare": "succeeded",
        "concepts": "succeeded",
        "joins": "succeeded",
        "save": "failed",
    }
    assert any("下書き revision を保存しています" in event.message_ja for event in finished.events)


def test_build_job_fails_gracefully_when_final_status_save_times_out(
    harness: tuple[OntologyApiRuntime, InMemoryOntologyStore, _FakeLegacyNl2SqlService],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    runtime, store, legacy = harness
    legacy._enterprise_ai_client = _FakeEnterpriseAiClient(_STRUCTURED_PAYLOAD, configured=False)
    original_save_document = store.save_document

    def fail_final_status_save(
        collection: str,
        document: Any,
        *,
        expected_etag: str | None = None,
    ) -> dict[str, Any]:
        if collection == "jobs" and document.get("status") == OntologyBuildStatus.SUCCEEDED.value:
            raise TimeoutError("Oracle final job timeout")
        return original_save_document(collection, document, expected_etag=expected_etag)  # type: ignore[arg-type]

    monkeypatch.setattr(store, "save_document", fail_final_status_save)
    service = OntologyBuildService(runtime)
    job = service.start("sales", business_text="受注は顧客に紐づく。", run_schema_naming=False)
    finished = _wait_for_job(service, job.id)

    assert finished.status == OntologyBuildStatus.FAILED
    registration = next(
        step for step in finished.steps if step.name == OntologyBuildStepName.PROPOSAL_REGISTRATION
    )
    assert registration.status == OntologyBuildStepStatus.FAILED
    assert registration.detail_ja == "構築 job の完了状態の保存に失敗しました。"
    assert "Oracle final job timeout" in finished.error_message_ja
    assert runtime.ontology_markdown_state("sales").draft_revision is not None


def test_get_build_job_normalizes_succeeded_markdown_job_with_running_final_step(
    harness: tuple[OntologyApiRuntime, InMemoryOntologyStore, _FakeLegacyNl2SqlService],
) -> None:
    runtime, store, _legacy = harness
    stuck = OntologyBuildJob(
        id="ontology_build_stuck_final_step",
        profile_id="sales",
        status=OntologyBuildStatus.SUCCEEDED,
        steps=[
            OntologyBuildStep(
                name=OntologyBuildStepName.SCHEMA_CONTEXT,
                status=OntologyBuildStepStatus.SUCCEEDED,
            ),
            OntologyBuildStep(
                name=OntologyBuildStepName.PROPOSAL_REGISTRATION,
                status=OntologyBuildStepStatus.RUNNING,
                detail_ja="構築 job の完了状態を保存しています…",
            ),
        ],
        draft_revision_id="ontology_revision_draft_stuck",
        draft_etag="markdown-etag-stuck",
        layer_json_output="# オントロジー下書き\n",
    )
    stuck.started_at = stuck.created_at
    stuck.finished_at = stuck.created_at
    for step in stuck.steps:
        step.started_at = stuck.created_at
    store.save_document(
        "jobs",
        {
            "job_id": stuck.id,
            "job_type": "build",
            "profile_id": stuck.profile_id,
            "status": stuck.status.value,
            "payload": stuck.model_dump(mode="json"),
            "input_payload": {},
        },
    )
    service = OntologyBuildService(runtime)

    normalized = service.get(stuck.id)

    assert normalized is not None
    assert normalized.status == OntologyBuildStatus.SUCCEEDED
    registration = next(
        step
        for step in normalized.steps
        if step.name == OntologyBuildStepName.PROPOSAL_REGISTRATION
    )
    assert registration.status == OntologyBuildStepStatus.SUCCEEDED
    assert registration.detail_ja == "下書きを生成しました。"
    assert registration.finished_at == normalized.finished_at
    raw_document = store.get_document("jobs", {"job_id": stuck.id})
    assert raw_document is not None
    raw_job = OntologyBuildJob.model_validate(raw_document["payload"])
    raw_registration = next(
        step for step in raw_job.steps if step.name == OntologyBuildStepName.PROPOSAL_REGISTRATION
    )
    assert raw_registration.status == OntologyBuildStepStatus.RUNNING


def test_list_profile_jobs_returns_newest_first_with_limit(
    harness: tuple[OntologyApiRuntime, InMemoryOntologyStore, _FakeLegacyNl2SqlService],
) -> None:
    from datetime import timedelta

    from app.features.nl2sql.ontology_models import utc_now

    runtime, store, _legacy = harness
    service = OntologyBuildService(runtime)
    base = utc_now()
    first = OntologyBuildJob(
        id="ontology_build_list_first",
        profile_id="sales",
        status=OntologyBuildStatus.SUCCEEDED,
        created_at=base,
        finished_at=base,
    )
    second = OntologyBuildJob(
        id="ontology_build_list_second",
        profile_id="sales",
        status=OntologyBuildStatus.SUCCEEDED,
        created_at=base + timedelta(seconds=1),
        finished_at=base + timedelta(seconds=1),
    )
    third = OntologyBuildJob(
        id="ontology_build_list_third",
        profile_id="sales",
        status=OntologyBuildStatus.SUCCEEDED,
        created_at=base + timedelta(seconds=2),
        finished_at=base + timedelta(seconds=2),
    )
    for job in [first, second, third]:
        store.save_document(
            "jobs",
            {
                "job_id": job.id,
                "job_type": "build",
                "profile_id": job.profile_id,
                "status": job.status.value,
                "payload": job.model_dump(mode="json"),
                "input_payload": {},
            },
        )

    jobs = service.list_profile_jobs("sales", limit=2)
    assert [job.id for job in jobs] == [third.id, second.id]
    all_jobs = service.list_profile_jobs("sales", limit=10)
    assert [job.id for job in all_jobs] == [third.id, second.id, first.id]


def test_list_profile_source_documents_returns_newest_first_with_legacy_role(
    harness: tuple[OntologyApiRuntime, InMemoryOntologyStore, _FakeLegacyNl2SqlService],
) -> None:
    runtime, store, _legacy = harness
    service = OntologyBuildService(runtime)
    old_source = OntologySourceDocument(
        id="ontology_source_old",
        profile_id="sales",
        filename="old-rules.md",
        media_type="text/markdown",
        size_bytes=12,
        sha256="0" * 64,
        storage_uri="/tmp/old-rules.md",
    )
    qa_source = OntologySourceDocument(
        id="ontology_source_qa",
        profile_id="sales",
        filename="qa-cases.csv",
        source_role=OntologySourceRole.QA,
        media_type="text/csv",
        size_bytes=48,
        sha256="1" * 64,
        storage_uri="/tmp/qa-cases.csv",
    )
    legacy_payload = old_source.model_dump(mode="json")
    legacy_payload.pop("source_role")
    store.save_document(
        "source_documents",
        {
            "source_document_id": old_source.id,
            "profile_id": old_source.profile_id,
            "status": old_source.status.value,
            "sha256": old_source.sha256,
            "payload": legacy_payload,
        },
    )
    service._save_source_document(qa_source)  # noqa: SLF001 - persisted source fixture

    listed = service.list_profile_source_documents("sales", limit=1)

    assert [(source.filename, source.source_role) for source in listed] == [
        ("qa-cases.csv", OntologySourceRole.QA)
    ]
    all_listed = service.list_profile_source_documents("sales", limit=10)
    assert {source.filename: source.source_role for source in all_listed} == {
        "old-rules.md": OntologySourceRole.SOURCE,
        "qa-cases.csv": OntologySourceRole.QA,
    }


def test_list_profile_source_documents_skips_mismatched_payload_profile(
    harness: tuple[OntologyApiRuntime, InMemoryOntologyStore, _FakeLegacyNl2SqlService],
) -> None:
    runtime, store, _legacy = harness
    service = OntologyBuildService(runtime)
    valid_source = OntologySourceDocument(
        id="ontology_source_valid_sales",
        profile_id="sales",
        filename="sales-rules.md",
        media_type="text/markdown",
        size_bytes=12,
        sha256="2" * 64,
        storage_uri="/tmp/sales-rules.md",
    )
    mismatched_source = OntologySourceDocument(
        id="ontology_source_mismatched",
        profile_id="finance",
        filename="finance-rules.md",
        media_type="text/markdown",
        size_bytes=12,
        sha256="3" * 64,
        storage_uri="/tmp/finance-rules.md",
    )
    service._save_source_document(valid_source)  # noqa: SLF001 - persisted source fixture
    store.save_document(
        "source_documents",
        {
            "source_document_id": mismatched_source.id,
            "profile_id": "sales",
            "status": mismatched_source.status.value,
            "sha256": mismatched_source.sha256,
            "payload": mismatched_source.model_dump(mode="json"),
        },
    )

    listed = service.list_profile_source_documents("sales", limit=10)

    assert [source.filename for source in listed] == ["sales-rules.md"]
    with pytest.raises(RuntimeError, match="業務プロファイル"):
        service._get_source_document(mismatched_source.id, profile_id="sales")  # noqa: SLF001


def test_cancel_single_job_is_idempotent_and_blocks_worker(
    harness: tuple[OntologyApiRuntime, InMemoryOntologyStore, _FakeLegacyNl2SqlService],
    monkeypatch: pytest.MonkeyPatch,
) -> None:

    runtime, store, legacy = harness
    legacy._enterprise_ai_client = _FakeEnterpriseAiClient(_STRUCTURED_PAYLOAD)
    monkeypatch.setattr(get_settings(), "nl2sql_ontology_worker_mode", "external")
    service = OntologyBuildService(runtime)
    job = service.start("sales", business_text="販売業務")

    cancelled = service.cancel(job.id)
    assert cancelled.status == OntologyBuildStatus.CANCELLED
    assert any("利用者の操作" in event.message_ja for event in cancelled.events)
    # CANCELLED への再キャンセルは no-op 成功
    assert service.cancel(job.id).status == OntologyBuildStatus.CANCELLED
    # worker が後から実行しても cancelled のまま(proposal 生成なし)
    result = service.run_persisted(job.id)
    assert result.status == OntologyBuildStatus.CANCELLED
    assert store.list_documents("proposals", {"profile_id": "sales"}) == []


def test_cancel_finished_or_missing_job_raises(
    harness: tuple[OntologyApiRuntime, InMemoryOntologyStore, _FakeLegacyNl2SqlService],
) -> None:
    from app.features.nl2sql.ontology_service import (
        OntologyNotFoundError,
        OntologyStateConflictError,
    )

    runtime, _store, legacy = harness
    legacy._enterprise_ai_client = _FakeEnterpriseAiClient(_STRUCTURED_PAYLOAD)
    service = OntologyBuildService(runtime)
    job = service.start("sales", business_text="販売業務")
    _wait_for_job(service, job.id)

    with pytest.raises(OntologyStateConflictError):
        service.cancel(job.id)
    with pytest.raises(OntologyNotFoundError):
        service.cancel("ontology_build_missing")


def test_retry_reuses_persisted_inputs_and_toggles(
    harness: tuple[OntologyApiRuntime, InMemoryOntologyStore, _FakeLegacyNl2SqlService],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    runtime, _store, legacy = harness
    # 1 回目は Enterprise AI 未設定で失敗させる
    service = OntologyBuildService(runtime)
    failed = service.start(
        "sales",
        business_text="受注は顧客に紐づく。",
        run_schema_naming=False,
    )
    finished = _wait_for_job(service, failed.id)
    assert finished.status == OntologyBuildStatus.FAILED

    # 設定を直して retry → 保存済み入力(業務テキスト・トグル)で新規 job が成功する
    legacy._enterprise_ai_client = _FakeEnterpriseAiClient(_STRUCTURED_PAYLOAD, configured=False)
    retried = service.retry(failed.id)
    assert retried.id != failed.id
    result = _wait_for_job(service, retried.id)
    assert result.status == OntologyBuildStatus.SUCCEEDED
    step_names = {step.name for step in result.steps}
    assert OntologyBuildStepName.SCHEMA_NAMING not in step_names
    assert OntologyBuildStepName.TEXT_EXTRACTION in step_names


@pytest.mark.parametrize("marker", [None, "legacy"])
def test_retired_job_stays_readable_and_requires_new_build(
    harness: tuple[OntologyApiRuntime, InMemoryOntologyStore, _FakeLegacyNl2SqlService],
    monkeypatch: pytest.MonkeyPatch,
    marker: str | None,
) -> None:
    runtime, store, _legacy = harness
    monkeypatch.setattr(get_settings(), "nl2sql_ontology_worker_mode", "external")
    service = OntologyBuildService(runtime)
    original = service.start("sales")
    record = store.get_job(original.id)
    assert record is not None
    if marker is None:
        record["input_payload"].pop("build_mode")
    else:
        record["input_payload"]["build_mode"] = marker
    store.save_job(record, expected_etag=record["etag"])
    worker = OntologyBuildService(runtime)
    result = worker.run_persisted(original.id)
    assert result.error_code == "ONTOLOGY_BUILD_MODE_RETIRED"
    assert worker.get(original.id) == result
    with pytest.raises(OntologyStateConflictError, match="構築を新しく"):
        worker.retry(original.id)
    assert runtime.ontology_markdown_state("sales").draft_revision is None


def test_failed_retry_job_can_be_retried_again_as_new_job(
    harness: tuple[OntologyApiRuntime, InMemoryOntologyStore, _FakeLegacyNl2SqlService],
) -> None:
    runtime, _store, _legacy = harness
    service = OntologyBuildService(runtime)
    failed = _wait_for_job(service, service.start("sales", business_text="販売業務").id)
    assert failed.status == OntologyBuildStatus.FAILED

    retry_failed = _wait_for_job(service, service.retry(failed.id).id)
    assert retry_failed.status == OntologyBuildStatus.FAILED

    reretry = service.retry(retry_failed.id)

    assert reretry.id not in {failed.id, retry_failed.id}
    assert _wait_for_job(service, reretry.id).status == OntologyBuildStatus.FAILED


def test_retry_rejects_non_terminal_and_missing_jobs(
    harness: tuple[OntologyApiRuntime, InMemoryOntologyStore, _FakeLegacyNl2SqlService],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from app.features.nl2sql.ontology_service import (
        OntologyNotFoundError,
        OntologyStateConflictError,
    )

    runtime, _store, legacy = harness
    legacy._enterprise_ai_client = _FakeEnterpriseAiClient(_STRUCTURED_PAYLOAD)
    monkeypatch.setattr(get_settings(), "nl2sql_ontology_worker_mode", "external")
    service = OntologyBuildService(runtime)
    queued = service.start("sales", business_text="販売業務")

    with pytest.raises(OntologyStateConflictError):
        service.retry(queued.id)
    with pytest.raises(OntologyNotFoundError):
        service.retry("ontology_build_missing")


def test_get_prefers_store_in_external_worker_mode(
    harness: tuple[OntologyApiRuntime, InMemoryOntologyStore, _FakeLegacyNl2SqlService],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """API プロセスの古い in-memory コピーではなく worker が書いた store 進捗を返す。"""

    runtime, store, _legacy = harness
    monkeypatch.setattr(get_settings(), "nl2sql_ontology_worker_mode", "external")
    service = OntologyBuildService(runtime)
    job = service.start("sales", business_text="販売業務")

    # worker 側の進捗書込を模擬(store の status を running へ)
    document = store.get_document("jobs", {"job_id": job.id})
    assert document is not None
    payload = dict(document["payload"])
    payload["status"] = OntologyBuildStatus.RUNNING.value
    store.save_document(
        "jobs",
        {
            **{k: v for k, v in document.items() if k not in {"etag", "created_at", "updated_at"}},
            "status": OntologyBuildStatus.RUNNING.value,
            "payload": payload,
        },
        expected_etag=str(document["etag"]),
    )

    refreshed = service.get(job.id)
    assert refreshed is not None
    assert refreshed.status == OntologyBuildStatus.RUNNING


def test_start_rejects_unknown_profile(
    harness: tuple[OntologyApiRuntime, InMemoryOntologyStore, _FakeLegacyNl2SqlService],
) -> None:
    runtime, _store, _legacy = harness
    service = OntologyBuildService(runtime)
    with pytest.raises(OntologyNotFoundError):
        service.start("unknown-profile")


def test_start_rejects_second_active_profile_job_across_workers(
    harness: tuple[OntologyApiRuntime, InMemoryOntologyStore, _FakeLegacyNl2SqlService],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    runtime, store, legacy = harness
    monkeypatch.setattr(get_settings(), "nl2sql_ontology_worker_mode", "external")
    service_a = OntologyBuildService(runtime)
    started = service_a.start("sales", business_text="販売業務")
    runtime_b = OntologyApiRuntime(legacy_service=legacy, store=store)
    service_b = OntologyBuildService(runtime_b)

    with pytest.raises(OntologyStateConflictError) as exc_info:
        service_b.start("sales", business_text="別タブからの二重実行")

    assert exc_info.value.code == "ONTOLOGY_BUILD_JOB_ALREADY_RUNNING"
    assert started.id in exc_info.value.message_ja

    assert service_a.cancel(started.id).status == OntologyBuildStatus.CANCELLED
    restarted = service_b.start("sales", business_text="取消後の再実行")
    assert restarted.id != started.id


def test_start_rejects_starting_profile_lock_before_job_is_visible(
    harness: tuple[OntologyApiRuntime, InMemoryOntologyStore, _FakeLegacyNl2SqlService],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from app.features.nl2sql.ontology_build import _PROFILE_ACTIVE_LOCK_OPERATION

    runtime, store, legacy = harness
    monkeypatch.setattr(get_settings(), "nl2sql_ontology_worker_mode", "external")
    store.save_idempotency(
        {
            "operation": _PROFILE_ACTIVE_LOCK_OPERATION,
            "idempotency_key": "sales",
            "request_hash": hashlib.sha256(b"sales").hexdigest(),
            "resource_id": "ontology_build_starting",
            "status": "active",
            "payload": {
                "operation": _PROFILE_ACTIVE_LOCK_OPERATION,
                "profile_id": "sales",
                "job_id": "ontology_build_starting",
                "created_at_epoch": time.time(),
            },
        }
    )
    runtime_b = OntologyApiRuntime(legacy_service=legacy, store=store)
    service_b = OntologyBuildService(runtime_b)

    with pytest.raises(OntologyStateConflictError) as exc_info:
        service_b.start("sales", business_text="別 worker の開始直後")

    assert exc_info.value.code == "ONTOLOGY_BUILD_JOB_ALREADY_RUNNING"
    assert "ontology_build_starting" in exc_info.value.message_ja


# --- accept → draft → publish → 再起動復元 -----------------------------------------------------


def test_accept_applies_upserts_accumulates_and_publishes(
    harness: tuple[OntologyApiRuntime, InMemoryOntologyStore, _FakeLegacyNl2SqlService],
) -> None:
    runtime, store, legacy = harness
    proposals = _seed_build_proposals(runtime)
    relationship = next(
        proposal for proposal in proposals if proposal.kind == OntologyProposalKind.RELATIONSHIP
    )
    mapping = next(
        proposal for proposal in proposals if proposal.kind == OntologyProposalKind.MAPPING
    )
    metric = next(
        proposal
        for proposal in proposals
        if proposal.kind == OntologyProposalKind.METRIC_DEFINITION
    )

    # 関係提案の accept → 業務ノード + 承認済み関係が draft に入る
    review = runtime.accept_proposal(relationship.id)
    assert review.draft is not None
    draft = review.draft
    business_edges = [
        edge for edge in draft.edges if edge.kind == OntologyEdgeKind.BUSINESS_RELATIONSHIP
    ]
    assert len(business_edges) == 1
    assert business_edges[0].review_status == OntologyReviewStatus.APPROVED
    assert business_edges[0].join_conditions[0].left.column_name == "CUSTOMER_ID"

    # 続けて命名提案を accept → 直前の draft に積み上がり、合成 endpoint が上書きされる
    review2 = runtime.accept_proposal(mapping.id)
    assert review2.draft is not None
    draft2 = review2.draft
    entity_nodes = [node for node in draft2.nodes if node.kind == OntologyNodeKind.BUSINESS_ENTITY]
    orders_entity = next(node for node in entity_nodes if node.technical_name == "APP.ORDERS")
    assert orders_entity.business_name_ja == "受注"
    assert "オーダー" in orders_entity.aliases
    assert not orders_entity.metadata.get("synthetic_endpoint")
    # 関係提案の内容も残っている(最新 revision へ積み上げ)
    assert any(edge.kind == OntologyEdgeKind.BUSINESS_RELATIONSHIP for edge in draft2.edges)

    # 指標提案も accept → metric_definition が node metadata に入る
    review3 = runtime.accept_proposal(metric.id)
    assert review3.draft is not None
    metric_nodes = [node for node in review3.draft.nodes if node.kind == OntologyNodeKind.METRIC]
    assert len(metric_nodes) == 1
    assert metric_nodes[0].metadata["metric_definition"]["expression_sql"] == "SUM(AMOUNT)"

    # publish は全業務要素 APPROVED のため成功する
    published = runtime.publish_ontology_revision(
        review3.draft.revision.id,
        OntologyPublishRequest(etag=review3.draft.revision.etag),
    )
    assert published.revision.status.value == "published"

    # 再起動(同じ store)でも ontology_build 由来 proposal の復元が落ちない
    restarted = OntologyApiRuntime(legacy_service=legacy, store=store)
    restored = restarted.list_profile_proposals("sales")
    assert {proposal.id for proposal in restored} >= {relationship.id, mapping.id, metric.id}


def test_stale_proposal_cache_reloads_store_state_before_review(
    harness: tuple[OntologyApiRuntime, InMemoryOntologyStore, _FakeLegacyNl2SqlService],
) -> None:
    runtime_a, store, legacy = harness
    proposal = _seed_build_proposals(runtime_a)[0]
    runtime_b = OntologyApiRuntime(legacy_service=legacy, store=store)
    cached = runtime_b.get_proposal(proposal.id)
    assert cached.status == OntologyProposalStatus.SUBMITTED

    accepted = runtime_a.accept_proposal(proposal.id)
    assert accepted.proposal.status == OntologyProposalStatus.ACCEPTED

    with pytest.raises(OntologyStateConflictError) as exc_info:
        runtime_b.reject_proposal(proposal.id)

    assert exc_info.value.code == "ONTOLOGY_PROPOSAL_ALREADY_REVIEWED"


def test_batch_accept_skips_already_accepted_proposals_after_partial_retry(
    harness: tuple[OntologyApiRuntime, InMemoryOntologyStore, _FakeLegacyNl2SqlService],
) -> None:
    runtime, store, _legacy = harness
    proposals = _seed_build_proposals(runtime)[:2]
    first = runtime.accept_proposal(proposals[0].id).proposal
    assert first.status == OntologyProposalStatus.ACCEPTED

    accepted, draft = runtime.accept_proposals([proposal.id for proposal in proposals])

    assert draft.revision.status == OntologyRevisionStatus.DRAFT
    assert [proposal.status for proposal in accepted] == [
        OntologyProposalStatus.ACCEPTED,
        OntologyProposalStatus.ACCEPTED,
    ]
    persisted = [
        store.get_document("proposals", {"proposal_id": proposal.id}) for proposal in proposals
    ]
    assert all(document is not None for document in persisted)
    assert [document["status"] for document in persisted if document is not None] == [
        OntologyProposalStatus.ACCEPTED.value,
        OntologyProposalStatus.ACCEPTED.value,
    ]


def test_build_job_fails_fast_when_db_profile_scope_is_empty(
    harness: tuple[OntologyApiRuntime, InMemoryOntologyStore, _FakeLegacyNl2SqlService],
) -> None:
    """DB catalog で profile scope が空のときは LLM を呼ばずに明確なエラーで失敗する。"""

    runtime, _store, legacy = harness
    client = _FakeEnterpriseAiClient(_STRUCTURED_PAYLOAD)
    legacy._enterprise_ai_client = client
    # 空カタログ → profile の対象オブジェクトが DB schema catalog に解決できない状態
    legacy.catalog = SchemaCatalog(refreshed_at="2026-07-12T00:00:00Z", tables=[])

    service = OntologyBuildService(runtime)
    from app.features.nl2sql.ontology_service import OntologyGateBlockedError

    with pytest.raises(OntologyGateBlockedError) as failure:
        service.start("sales", business_text="合成の指示")
    assert failure.value.code == "ONTOLOGY_PROFILE_SCOPE_UNREADABLE"
    assert all(table in failure.value.message_ja for table in legacy.profile.allowed_tables)
    assert client.calls == []
    assert not service.list_profile_jobs("sales")


def test_build_job_uses_latest_schema_when_published_profile_scope_is_stale(
    harness: tuple[OntologyApiRuntime, InMemoryOntologyStore, _FakeLegacyNl2SqlService],
) -> None:
    """published Ontology が古くても AI input は DB catalog から作る。"""

    runtime, _store, legacy = harness
    _view, published_base = runtime.management_profile_view("sales")
    table_node = next(
        node
        for node in published_base.nodes
        if node.kind == OntologyNodeKind.TABLE and node.technical_name == "APP.ORDERS"
    )
    business_node = OntologyNode(
        id="business_orders_pinned_for_build",
        revision_id=published_base.revision.id,
        kind=OntologyNodeKind.BUSINESS_ENTITY,
        technical_name="APP.ORDERS",
        business_name_ja="受注",
        physical_mappings=[PhysicalMapping(object_ref=table_node.physical_mappings[0].object_ref)],
        provenance=OntologyProvenance(source_kind=OntologySourceKind.MANUAL),
        review_status=OntologyReviewStatus.APPROVED,
    )
    draft = runtime.create_ontology_draft(
        published_base.revision.id,
        OntologyDraftRequest(
            base_etag=published_base.revision.etag,
            node_upserts=[business_node],
        ),
    )
    published_with_business = runtime.publish_ontology_revision(
        draft.revision.id,
        OntologyPublishRequest(etag=draft.revision.etag),
    )

    invoice_table = SchemaTable(
        table_name="INVOICES",
        logical_name="請求",
        owner="APP",
        columns=[
            SchemaColumn(column_name="ID", logical_name="請求 ID", data_type="NUMBER"),
            SchemaColumn(column_name="AMOUNT", logical_name="請求金額", data_type="NUMBER"),
        ],
    )
    legacy.catalog = legacy.catalog.model_copy(
        update={"tables": [*legacy.catalog.tables, invoice_table]}
    )
    legacy.profile = legacy.profile.model_copy(update={"allowed_tables": ["APP.INVOICES"]})

    pinned_view, pinned_ontology = runtime.management_profile_view("sales")
    assert pinned_ontology.revision.id == published_with_business.revision.id
    pinned_node_ids = set(pinned_view.node_ids)
    assert not any(
        node.kind in {OntologyNodeKind.TABLE, OntologyNodeKind.VIEW} and node.id in pinned_node_ids
        for node in pinned_ontology.nodes
    )

    client = _FakeEnterpriseAiClient("{}", configured=False)
    legacy._enterprise_ai_client = client
    service = OntologyBuildService(runtime)
    job = service.start("sales", business_text="請求は顧客への請求金額を管理する。")
    finished = _wait_for_job(service, job.id)

    assert finished.status == OntologyBuildStatus.SUCCEEDED
    assert not any("公開オントロジー" in warning for warning in finished.warnings_ja)
    assert not any("公開オントロジー" in event.message_ja for event in finished.events)
    from app.features.nl2sql.ontology_semantic_layer import parse_layer

    assert {c.table for c in parse_layer(finished.layer_json_output).concepts} == {"APP.INVOICES"}
    assert runtime.list_profile_proposals("sales") == []
    state = runtime.ontology_markdown_state("sales")
    assert state.draft_revision is not None
    assert state.draft_revision.id == finished.draft_revision_id
    assert state.draft_revision.schema_fingerprint != (
        published_with_business.revision.schema_fingerprint
    )

    query_view_after, query_ontology_after = runtime.management_profile_view("sales")
    assert query_ontology_after.revision.id == published_with_business.revision.id
    assert query_view_after.ontology_revision_id == published_with_business.revision.id


def test_build_job_does_not_read_profile_view_for_ai_schema_input(
    harness: tuple[OntologyApiRuntime, InMemoryOntologyStore, _FakeLegacyNl2SqlService],
) -> None:
    """AI input の schema は DB catalog 直読みにし、profile view API へ依存しない。"""

    runtime, _store, legacy = harness
    legacy._enterprise_ai_client = _FakeEnterpriseAiClient(_STRUCTURED_PAYLOAD, configured=False)

    class _NoProfileViewRuntime:
        def __getattr__(self, name: str) -> Any:
            return getattr(runtime, name)

        def profile_view(self, profile_id: str) -> Any:
            raise AssertionError(f"profile_view must not be used for AI build: {profile_id}")

        def profile_view_for_build(self, profile_id: str) -> Any:
            raise AssertionError(
                f"profile_view_for_build must not be used for AI build: {profile_id}"
            )

    service = OntologyBuildService(_NoProfileViewRuntime())
    job = service.start("sales", business_text="受注は顧客に紐づく。")
    finished = _wait_for_job(service, job.id)

    assert finished.status == OntologyBuildStatus.SUCCEEDED


def test_start_returns_immediately_even_if_build_schema_context_is_slow(
    harness: tuple[OntologyApiRuntime, InMemoryOntologyStore, _FakeLegacyNl2SqlService],
) -> None:
    """start() は重い DB schema context 準備を待たずに job を返す。"""

    import threading as _threading

    runtime, _store, legacy = harness
    legacy._enterprise_ai_client = _FakeEnterpriseAiClient(_STRUCTURED_PAYLOAD, configured=False)
    release = _threading.Event()
    original_prepare_build_schema_context = runtime.prepare_build_schema_context

    class _SlowRuntime:
        def __getattr__(self, name: str) -> Any:
            return getattr(runtime, name)

        def prepare_build_schema_context(self, profile_id: str) -> Any:
            release.wait(timeout=5)
            return original_prepare_build_schema_context(profile_id)

    service = OntologyBuildService(_SlowRuntime())
    started = time.monotonic()
    job = service.start("sales", business_text="受注は顧客に紐づく。")
    elapsed = time.monotonic() - started

    try:
        # prepare_build_schema_context がブロックしていても POST(start)は即時に返る
        assert elapsed < 1.0
        assert job.status in {OntologyBuildStatus.QUEUED, OntologyBuildStatus.RUNNING}
        assert job.steps[0].name == OntologyBuildStepName.SCHEMA_CONTEXT
        # ポーリングで「スキーマ情報の準備」が実行中と観測できる
        for _ in range(100):
            snapshot = service.get(job.id)
            assert snapshot is not None
            schema_step = snapshot.steps[0]
            if schema_step.status == OntologyBuildStepStatus.RUNNING:
                break
            time.sleep(0.01)
        assert schema_step.status == OntologyBuildStepStatus.RUNNING
    finally:
        release.set()
    finished = _wait_for_job(service, job.id)
    assert finished.status == OntologyBuildStatus.SUCCEEDED


def test_accept_ignores_stale_drafts_from_previous_schema_generations(
    harness: tuple[OntologyApiRuntime, InMemoryOntologyStore, _FakeLegacyNl2SqlService],
) -> None:
    """過去スキーマ世代の draft が store に残っていても accept が 409 にならない。"""

    runtime, _store, legacy = harness
    legacy._enterprise_ai_client = _FakeEnterpriseAiClient(_STRUCTURED_PAYLOAD)
    # 旧スキーマ世代で提案を承認して draft を作る(store に残留する)
    old_proposal = _seed_build_proposals(runtime)[0]
    runtime.accept_proposal(old_proposal.id)

    # スキーマ drift(列追加で fingerprint が変わる)→ 公開世代が変わる
    legacy.catalog = legacy.catalog.model_copy(
        update={
            "tables": [
                legacy.catalog.tables[0].model_copy(
                    update={
                        "columns": [
                            *legacy.catalog.tables[0].columns,
                            SchemaColumn(
                                column_name="CREATED_AT",
                                logical_name="作成日時",
                                data_type="TIMESTAMP",
                            ),
                        ]
                    }
                ),
                *legacy.catalog.tables[1:],
            ]
        },
        deep=True,
    )
    # 新世代で提案を作る
    new_proposals = _seed_build_proposals(runtime)
    assert new_proposals

    # 旧世代 draft(business 定義持ち)が store に残っていても、新提案の accept は成功する
    review = runtime.accept_proposal(new_proposals[0].id)
    assert review.draft is not None
    _view, published_graph = runtime.management_profile_view("sales")
    assert published_graph is not None
    published_fp = published_graph.revision.schema_fingerprint
    assert review.draft.revision.schema_fingerprint == published_fp


def test_batch_accept_creates_single_draft_for_all_proposals(
    harness: tuple[OntologyApiRuntime, InMemoryOntologyStore, _FakeLegacyNl2SqlService],
) -> None:
    runtime, _store, _legacy = harness
    proposals = _seed_build_proposals(runtime)
    assert len(proposals) >= 3

    accepted, draft = runtime.accept_proposals([proposal.id for proposal in proposals])

    # すべて同じ draft revision に反映され、全提案が accepted になる
    assert {proposal.status.value for proposal in accepted} == {"accepted"}
    assert {proposal.proposal_payload.values["draft_revision_id"] for proposal in accepted} == {
        draft.revision.id
    }
    # 命名提案の業務名が合成 endpoint に上書きされない
    entity_nodes = [node for node in draft.nodes if node.kind == OntologyNodeKind.BUSINESS_ENTITY]
    orders_entity = next(node for node in entity_nodes if node.technical_name == "APP.ORDERS")
    assert orders_entity.business_name_ja == "受注"
    assert any(edge.kind == OntologyEdgeKind.BUSINESS_RELATIONSHIP for edge in draft.edges)
    # publish まで通る
    published = runtime.publish_ontology_revision(
        draft.revision.id, OntologyPublishRequest(etag=draft.revision.etag)
    )
    assert published.revision.status.value == "published"


def test_reviewed_proposal_cannot_be_accepted_or_rejected_again(
    harness: tuple[OntologyApiRuntime, InMemoryOntologyStore, _FakeLegacyNl2SqlService],
) -> None:
    runtime, _store, _legacy = harness
    proposal = _seed_build_proposals(runtime)[0]

    review = runtime.accept_proposal(proposal.id)

    assert review.proposal.status == OntologyProposalStatus.ACCEPTED
    with pytest.raises(OntologyStateConflictError) as accept_conflict:
        runtime.accept_proposal(proposal.id)
    assert accept_conflict.value.code == "ONTOLOGY_PROPOSAL_ALREADY_REVIEWED"
    with pytest.raises(OntologyStateConflictError) as reject_conflict:
        runtime.reject_proposal(proposal.id)
    assert reject_conflict.value.code == "ONTOLOGY_PROPOSAL_ALREADY_REVIEWED"


def test_batch_accept_dedupes_proposal_ids(
    harness: tuple[OntologyApiRuntime, InMemoryOntologyStore, _FakeLegacyNl2SqlService],
) -> None:
    runtime, _store, _legacy = harness
    proposal = _seed_build_proposals(runtime)[0]

    accepted, draft = runtime.accept_proposals([proposal.id, proposal.id])

    assert len(accepted) == 1
    assert accepted[0].id == proposal.id
    assert accepted[0].proposal_payload.values["draft_revision_id"] == draft.revision.id


def test_rerun_replaces_markdown_draft_without_creating_proposals(
    harness: tuple[OntologyApiRuntime, InMemoryOntologyStore, _FakeLegacyNl2SqlService],
) -> None:
    """AI 構築を再実行すると proposal は作らず、最新 Markdown 下書きが差し替わる。"""

    runtime, store, legacy = harness
    legacy._enterprise_ai_client = _FakeEnterpriseAiClient(_STRUCTURED_PAYLOAD, configured=False)
    service = OntologyBuildService(runtime)

    first = _wait_for_job(service, service.start("sales", business_text="受注は顧客に紐づく。").id)
    assert first.proposal_ids == []
    first_state = runtime.ontology_markdown_state("sales")
    assert first_state.draft_revision is not None
    assert first_state.draft_revision.id == first.draft_revision_id

    second = _wait_for_job(service, service.start("sales", business_text="受注は顧客に紐づく。").id)
    assert second.status == OntologyBuildStatus.SUCCEEDED
    assert second.proposal_ids == []
    second_state = runtime.ontology_markdown_state("sales")
    assert second_state.draft_revision is not None
    assert second_state.draft_revision.id == second.draft_revision_id
    assert second_state.draft_revision.id != first_state.draft_revision.id
    assert second_state.draft_layer_json == second.layer_json_output
    assert runtime.list_profile_proposals("sales") == []

    # 再起動(同じ store)でも proposal は復活せず、最新 Draft を読める。
    restarted = OntologyApiRuntime(legacy_service=legacy, store=store)
    assert restarted.list_profile_proposals("sales") == []
    assert restarted.ontology_markdown_state("sales").draft_revision is not None


def test_start_prunes_oldest_finished_jobs(
    harness: tuple[OntologyApiRuntime, InMemoryOntologyStore, _FakeLegacyNl2SqlService],
) -> None:
    from datetime import timedelta

    from app.features.nl2sql.ontology_build import _MAX_FINISHED_JOBS
    from app.features.nl2sql.ontology_models import OntologyBuildJob, utc_now

    runtime, _store, legacy = harness
    legacy._enterprise_ai_client = _FakeEnterpriseAiClient(_STRUCTURED_PAYLOAD)
    service = OntologyBuildService(runtime)

    # 完了 job を上限 +2 件、実行中 job を 1 件直接注入する(実 job を回すと遅いため)。
    base = utc_now()
    for index in range(_MAX_FINISHED_JOBS + 2):
        job = OntologyBuildJob(
            id=f"ontology_build_old_{index:03d}",
            profile_id="sales",
            status=OntologyBuildStatus.SUCCEEDED,
            finished_at=base + timedelta(seconds=index),
        )
        service._jobs[job.id] = job
    running = OntologyBuildJob(
        id="ontology_build_running",
        profile_id="support",
        status=OntologyBuildStatus.RUNNING,
    )
    service._jobs[running.id] = running

    started = service.start("sales", business_text="受注は顧客に紐づく。")

    # 最古の完了 2 件だけが prune され、実行中・新規 job は保護される。
    assert service.get("ontology_build_old_000") is None
    assert service.get("ontology_build_old_001") is None
    assert service.get(f"ontology_build_old_{_MAX_FINISHED_JOBS + 1:03d}") is not None
    assert service.get(running.id) is not None
    assert service.get(started.id) is not None
    # worker thread の終了を待って teardown を安定させる。
    _wait_for_job(service, started.id)


def test_external_worker_rehydrates_persisted_build_input(
    harness: tuple[OntologyApiRuntime, InMemoryOntologyStore, _FakeLegacyNl2SqlService],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    runtime, store, legacy = harness
    legacy._enterprise_ai_client = _FakeEnterpriseAiClient(_STRUCTURED_PAYLOAD, configured=False)
    monkeypatch.setattr(get_settings(), "nl2sql_ontology_worker_mode", "external")
    api_service = OntologyBuildService(runtime)
    queued = api_service.start(
        "sales",
        business_text="受注は顧客に紐づく。",
        qa_pairs=[QaPair(question="顧客別売上", sql=_QA_SQL)],
        idempotency_key="external-build-1",
    )
    assert queued.status == OntologyBuildStatus.QUEUED
    persisted = store.get_job(queued.id)
    assert persisted is not None
    assert persisted["input_payload"]["business_text"] == "受注は顧客に紐づく。"

    assert persisted["input_payload"]["build_mode"] == "auto"
    worker_service = OntologyBuildService(runtime)
    finished = worker_service.run_persisted(queued.id)
    assert finished.status == OntologyBuildStatus.SUCCEEDED
    assert finished.proposal_ids == []
    assert finished.draft_revision_id
    assert runtime.ontology_markdown_state("sales").draft_revision is not None


def test_start_persists_business_text_and_source_document_refs(
    harness: tuple[OntologyApiRuntime, InMemoryOntologyStore, _FakeLegacyNl2SqlService],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    runtime, store, _legacy = harness
    monkeypatch.setattr(get_settings(), "nl2sql_ontology_worker_mode", "external")
    service = OntologyBuildService(runtime)
    source_documents = [
        OntologySourceDocument(
            id="ontology_source_qa",
            source_role=OntologySourceRole.QA,
            profile_id="sales",
            filename="qa_cases.csv",
            media_type="text/csv",
            size_bytes=48,
            sha256="1" * 64,
            storage_uri="/tmp/qa_cases.csv",
        ),
    ]

    queued = service.start(
        "sales",
        business_text="受注は顧客に紐づく。",
        run_qa_extraction=True,
        run_text_extraction=True,
        source_documents=source_documents,
        idempotency_key="persist-build-inputs-1",
    )

    assert queued.source_document_ids == ["ontology_source_qa"]
    assert [source.filename for source in queued.sources] == ["qa_cases.csv"]
    persisted = store.get_job(queued.id)
    assert persisted is not None
    assert persisted["input_payload"]["business_text"] == "受注は顧客に紐づく。"
    assert persisted["payload"]["source_document_ids"] == [
        "ontology_source_qa",
    ]
    stored_sources = store.list_documents("source_documents", {"profile_id": "sales"})
    assert {document["payload"]["filename"] for document in stored_sources} == {
        "qa_cases.csv",
    }


def test_start_idempotency_mismatch_raises_domain_conflict(
    harness: tuple[OntologyApiRuntime, InMemoryOntologyStore, _FakeLegacyNl2SqlService],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    runtime, _store, _legacy = harness
    monkeypatch.setattr(get_settings(), "nl2sql_ontology_worker_mode", "external")
    service = OntologyBuildService(runtime)
    service.start(
        "sales",
        business_text="受注は顧客に紐づく。",
        idempotency_key="build-idempotency-conflict",
    )

    with pytest.raises(OntologyVersionConflictError) as exc_info:
        service.start(
            "sales",
            business_text="顧客は受注に紐づく。",
            idempotency_key="build-idempotency-conflict",
        )

    assert exc_info.value.code == "IDEMPOTENCY_KEY_REUSED"


def test_discard_source_documents_removes_only_requested_sources(
    harness: tuple[OntologyApiRuntime, InMemoryOntologyStore, _FakeLegacyNl2SqlService],
) -> None:
    runtime, store, _legacy = harness
    content_a = b"# rules"
    content_b = b"# keep"
    source_a = _source_document("ontology_source_discard", "discard.md", content_a)
    source_b = _source_document("ontology_source_keep", "keep.md", content_b)
    storage = _FakeOntologySourceStorage(
        {
            source_a.id: content_a,
            source_b.id: content_b,
        }
    )
    service = OntologyBuildService(runtime, source_storage=storage)  # type: ignore[arg-type]
    service._save_source_document(source_a)  # noqa: SLF001 - cleanup contract setup
    service._save_source_document(source_b)  # noqa: SLF001 - cleanup contract setup

    deleted = service.discard_source_documents([source_a])

    assert deleted == 1
    assert storage.deleted == [source_a.id]
    assert store.get_document("source_documents", {"source_document_id": source_a.id}) is None
    assert store.get_document("source_documents", {"source_document_id": source_b.id}) is not None
    assert source_b.id in storage.contents


# --- Phase 3: 部分成功・再試行・構造化コード・出力予算・provenance ---------------------------


def test_schema_scope_failure_sets_error_codes(
    harness: tuple[OntologyApiRuntime, InMemoryOntologyStore, _FakeLegacyNl2SqlService],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    runtime, _store, legacy = harness
    legacy._enterprise_ai_client = _FakeEnterpriseAiClient(_STRUCTURED_PAYLOAD)
    from app.features.nl2sql.ontology_build import OntologyBuildSchemaContext

    monkeypatch.setattr(
        runtime,
        "prepare_build_schema_context",
        lambda _profile_id: OntologyBuildSchemaContext(
            schema_context="",
            object_count=0,
            column_count=0,
            schema_fingerprint="fp",
        ),
    )
    service = OntologyBuildService(runtime)
    job = service.start("sales", business_text="テスト", run_schema_naming=False)
    finished = _wait_for_job(service, job.id)

    assert finished.status == OntologyBuildStatus.FAILED
    assert finished.error_code == "SCHEMA_SCOPE_UNRESOLVED"
    schema_step = next(
        step for step in finished.steps if step.name == OntologyBuildStepName.SCHEMA_CONTEXT
    )
    assert schema_step.code == "SCHEMA_SCOPE_UNRESOLVED"


def test_purge_profile_source_documents_removes_rows_and_blobs(
    harness: tuple[OntologyApiRuntime, InMemoryOntologyStore, _FakeLegacyNl2SqlService],
    tmp_path: Path,
) -> None:
    """Profile 削除時の cleanup で source_documents 行とローカル実体を残さない。"""

    runtime, store, _legacy = harness
    blob = tmp_path / "sources" / "doc" / "rules.md"
    blob.parent.mkdir(parents=True)
    blob.write_text("# 業務ルール", encoding="utf-8")
    document = OntologySourceDocument(
        id="ontology_source_purge",
        profile_id="sales",
        filename="rules.md",
        media_type="text/markdown",
        size_bytes=blob.stat().st_size,
        sha256="0" * 64,
        storage_uri=str(blob),
    )
    store.save_document(
        "source_documents",
        {
            "source_document_id": document.id,
            "profile_id": document.profile_id,
            "status": document.status.value,
            "sha256": document.sha256,
            "payload": document.model_dump(mode="json"),
        },
    )
    service = OntologyBuildService(runtime)

    removed = service.purge_profile_source_documents("sales")

    assert removed == 1
    assert not blob.exists()
    assert store.list_documents("source_documents", {"profile_id": "sales"}) == []


# --- Best-practice 適用: gleaning・部分成功(資料)・バッチ本文上限 ---------------------------


_GLEANING_ADDITION = json.dumps(
    {
        "entities": [],
        "relationships": [],
        "metrics": [
            {
                "metric_name_ja": "受注件数",
                "expression_sql": "COUNT(APP.ORDERS.ID)",
                "aggregation": "count",
                "base_columns": ["APP.ORDERS.ID"],
                "unit": "件",
                "description_ja": "受注の件数",
                "evidence_ja": "追加パスで回収",
                "confidence": 0.7,
            }
        ],
        "synonyms": [],
        "warnings_ja": [],
    },
    ensure_ascii=False,
)


def test_shutdown_interrupts_owned_job_and_late_worker_cannot_revive_it(
    harness: tuple[OntologyApiRuntime, InMemoryOntologyStore, _FakeLegacyNl2SqlService],
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    import threading

    runtime, store, _legacy = harness
    service = OntologyBuildService(runtime)
    entered, release, finished = threading.Event(), threading.Event(), threading.Event()

    def blocked_run(job_id: str, _text: str, _pairs: list[QaPair]) -> None:
        service._update(job_id, lambda job: setattr(job, "status", OntologyBuildStatus.RUNNING))
        service._set_definition_phase(job_id, "save", "running")
        entered.set()
        try:
            assert release.wait(5)
            service._update(
                job_id, lambda job: setattr(job, "status", OntologyBuildStatus.SUCCEEDED)
            )
        finally:
            finished.set()

    monkeypatch.setattr(service, "_run_safely", blocked_run)
    job = service.start("sales")
    try:
        assert entered.wait(5)
        reader = OntologyBuildService(runtime)
        assert reader.get(job.id) is not None
        reader.shutdown()
        record = store.get_document("jobs", {"job_id": job.id})
        assert record is not None
        assert record["status"] == "running"
        service.shutdown()
        record = store.get_document("jobs", {"job_id": job.id})
        assert record is not None
        assert record["status"] == "cancelled"
        assert record["payload"]["error_code"] == "ONTOLOGY_BUILD_PROCESS_STOPPED"
        assert record["payload"]["finished_at"]
        assert all(p["status"] == "skipped" for p in record["payload"]["definition_phases"])
        assert "再実行してください" in record["payload"]["error_message_ja"]
        assert any(
            getattr(r, "event", "") == "ontology_build_process_stopped" for r in caplog.records
        )
    finally:
        release.set()
        assert finished.wait(5)
    record = store.get_document("jobs", {"job_id": job.id})
    assert record is not None
    assert record["status"] == "cancelled"


def test_shutdown_keeps_external_job_and_finished_job(
    harness: tuple[OntologyApiRuntime, InMemoryOntologyStore, _FakeLegacyNl2SqlService],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    runtime, store, _legacy = harness
    monkeypatch.setattr(get_settings(), "nl2sql_ontology_worker_mode", "external")
    service = OntologyBuildService(runtime)
    job = service.start("sales")
    service.shutdown()
    record = store.get_document("jobs", {"job_id": job.id})
    assert record is not None
    assert record["status"] == "queued"
    service._update(job.id, lambda item: setattr(item, "status", OntologyBuildStatus.SUCCEEDED))
    service._inprocess_jobs.add(job.id)
    service.shutdown()
    record = store.get_document("jobs", {"job_id": job.id})
    assert record is not None
    assert record["status"] == "succeeded"


def test_shutdown_retries_concurrent_progress_write(
    harness: tuple[OntologyApiRuntime, InMemoryOntologyStore, _FakeLegacyNl2SqlService],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    runtime, store, _legacy = harness
    monkeypatch.setattr(get_settings(), "nl2sql_ontology_worker_mode", "external")
    service = OntologyBuildService(runtime)
    job = service.start("sales")
    service._inprocess_jobs.add(job.id)
    original = service._save_cancelled
    calls = 0

    def conflict_once(*args: Any, **kwargs: Any) -> None:
        nonlocal calls
        calls += 1
        if calls == 1:
            raise OntologyVersionConflict("concurrent progress")
        original(*args, **kwargs)

    monkeypatch.setattr(service, "_save_cancelled", conflict_once)
    service.shutdown()
    assert calls == 2
    record = store.get_document("jobs", {"job_id": job.id})
    assert record is not None
    assert record["status"] == "cancelled"


def test_restored_inprocess_job_refreshes_after_independent_worker_completes(
    harness: tuple[OntologyApiRuntime, InMemoryOntologyStore, _FakeLegacyNl2SqlService],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    runtime, store, _legacy = harness
    monkeypatch.setattr(get_settings(), "nl2sql_ontology_worker_mode", "external")
    writer = OntologyBuildService(runtime)
    job = writer.start("sales")
    monkeypatch.setattr(get_settings(), "nl2sql_ontology_worker_mode", "inprocess")
    reader = OntologyBuildService(runtime)
    snapshot = reader.get(job.id)
    assert snapshot is not None
    assert snapshot.status == OntologyBuildStatus.QUEUED
    record = store.get_document("jobs", {"job_id": job.id})
    assert record is not None
    record["status"] = "succeeded"
    record["payload"]["status"] = "succeeded"
    store.save_document("jobs", record, expected_etag=record["etag"])
    snapshot = reader.get(job.id)
    assert snapshot is not None
    assert snapshot.status == OntologyBuildStatus.SUCCEEDED


def test_unexpected_failure_terminalizes_running_steps_and_phases(
    harness: tuple[OntologyApiRuntime, InMemoryOntologyStore, _FakeLegacyNl2SqlService],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """予期しない例外で FAILED にするとき、running/pending の step・phase も終端化する。"""

    runtime, _store, _legacy = harness
    monkeypatch.setattr(get_settings(), "nl2sql_ontology_worker_mode", "external")
    service = OntologyBuildService(runtime)
    job = service.start("sales", business_text="販売業務")
    first_step = job.steps[0].name

    def exploding_run(job_id: str, _text: str, _pairs: list[QaPair]) -> None:
        service._update(job_id, lambda item: setattr(item, "status", OntologyBuildStatus.RUNNING))
        service._set_definition_phase(job_id, "prepare", "running")
        service._set_step(job_id, first_step, OntologyBuildStepStatus.RUNNING, "処理中")
        raise ValueError("boom")

    monkeypatch.setattr(service, "_run", exploding_run)
    failed = service.run_persisted(job.id)

    assert failed.status == OntologyBuildStatus.FAILED
    assert failed.finished_at is not None
    assert "boom" in failed.error_message_ja
    assert not [
        step
        for step in failed.steps
        if step.status in {OntologyBuildStepStatus.PENDING, OntologyBuildStepStatus.RUNNING}
    ]
    assert all(step.finished_at is not None for step in failed.steps)
    assert not [
        phase for phase in failed.definition_phases if phase.status in {"pending", "running"}
    ]
    prepare = next(phase for phase in failed.definition_phases if phase.name == "prepare")
    assert prepare.status == "failed"


def test_cancel_profile_jobs_retries_concurrent_progress_write(
    harness: tuple[OntologyApiRuntime, InMemoryOntologyStore, _FakeLegacyNl2SqlService],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Profile 削除の一括中止は、実行中 job の進捗書込と ETag 競合しても再読して中止する。"""

    runtime, store, _legacy = harness
    monkeypatch.setattr(get_settings(), "nl2sql_ontology_worker_mode", "external")
    service = OntologyBuildService(runtime)
    job = service.start("sales", business_text="販売業務")
    original = service._save_cancelled
    calls = 0

    def conflict_once(document: dict[str, Any], *args: Any, **kwargs: Any) -> None:
        nonlocal calls
        calls += 1
        if calls == 1:
            # 一覧取得後に worker が進捗を書いた状態を再現する(ETag が進む)
            store.save_document(
                "jobs",
                {
                    key: value
                    for key, value in document.items()
                    if key not in {"etag", "created_at", "updated_at"}
                },
                expected_etag=str(document["etag"]),
            )
            raise OntologyVersionConflict("concurrent progress")
        original(document, *args, **kwargs)

    monkeypatch.setattr(service, "_save_cancelled", conflict_once)

    assert service.cancel_profile_jobs("sales") == 1
    assert calls == 2
    record = store.get_document("jobs", {"job_id": job.id})
    assert record is not None
    assert record["status"] == "cancelled"


# ---- 上限つきの並行（#2004） --------------------------------------------------------------
