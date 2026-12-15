"""auto-ontology の構築、公開、許可範囲と結合の証拠（D-6347）。"""

from __future__ import annotations

from collections.abc import Iterator
from types import SimpleNamespace
from typing import Any

import pytest
from test_nl2sql_ontology_build import _FakeLegacyNl2SqlService

from app.features.nl2sql.ontology_build import OntologyBuildService
from app.features.nl2sql.ontology_markdown_workspace import (
    MarkdownConfirmRequest,
    MarkdownOntologyWorkspace,
)
from app.features.nl2sql.ontology_published_context import published_context
from app.features.nl2sql.ontology_router import OntologyApiRuntime
from app.features.nl2sql.ontology_semantic_layer import (
    Attribute,
    Concept,
    Query,
    SemanticLayer,
    catalog_fields,
    parse_layer,
    qa_join_pairs,
    render_layer,
    verified_containment,
)
from app.features.nl2sql.ontology_store import InMemoryOntologyStore
from app.settings import get_settings


@pytest.mark.usefixtures("local_ontology_ranking")
def test_build_and_publish_semantic_layer(monkeypatch: pytest.MonkeyPatch) -> None:
    settings = get_settings()
    monkeypatch.setattr(settings, "nl2sql_ontology_worker_mode", "external")
    service: Any = _FakeLegacyNl2SqlService()
    service._use_oracle_runtime = lambda: False
    service._enterprise_ai_client = SimpleNamespace(is_configured=lambda: False)
    from app.clients.oci_genai import OciGenAiClient

    monkeypatch.setattr(settings, "nl2sql_feedback_embedding_enabled", False)
    monkeypatch.setattr(settings, "oci_compartment_id", "synthetic")

    async def embed(
        client: OciGenAiClient, texts: list[str], *, input_type: str
    ) -> list[list[float]]:
        assert input_type in {"SEARCH_DOCUMENT", "SEARCH_QUERY"}
        return [[1.0] for _ in texts]

    monkeypatch.setattr(OciGenAiClient, "embed", embed)
    runtime = OntologyApiRuntime(legacy_service=service, store=InMemoryOntologyStore())
    build = OntologyBuildService(runtime)
    job = build.run_persisted(build.start("sales", business_text="合成の命名指示").id)
    assert job.status == "succeeded", job.error_message_ja
    workspace = MarkdownOntologyWorkspace(runtime)
    prep = workspace.prepare("sales", job.draft_etag, "check", None)
    workspace.run_preparation("sales", prep["id"])
    check = workspace.preparation("sales", prep["id"])
    assert check["status"] == "ready", check
    release = workspace.publish(
        "sales",
        MarkdownConfirmRequest(
            preparation_id=prep["id"], draft_etag=job.draft_etag, confirmed=True
        ),
        "publish",
        None,
    )
    from fastapi import FastAPI
    from fastapi.testclient import TestClient

    from app.features.nl2sql.ontology_markdown_router import create_markdown_router

    app = FastAPI()
    app.include_router(create_markdown_router(lambda: runtime, pytest.fail))
    with TestClient(app) as http:
        receipt = http.get(
            "/profiles/sales/semantic-layer/publication-outcome", params={"key": "publish"}
        )
        assert (
            receipt.status_code == 200
            and receipt.json()["data"]["job"]["revision_id"] == release.revision_id
        )
        other = http.get(
            "/profiles/other/semantic-layer/publication-outcome", params={"key": "publish"}
        )
        assert other.json()["data"]["job"] is None
    saved = workspace.snapshot("sales", release.revision_id)
    assert saved and len(saved["semantic_layer"]["concepts"]) == 2
    assert all(c["embedding"] == [1.0] for c in saved["semantic_layer"]["concepts"])
    assert saved["semantic_layer"]["joins"][0]["evidence"] == ["Oracle の宣言外部キー"]
    assert saved["artifacts"] == {}
    assert "合成の命名指示" in published_context(
        runtime, "sales", release.revision_id, question="件数"
    )
    limited = published_context(
        runtime, "sales", release.revision_id, {"APP.ORDERS": ["ID"]}, question="件数"
    )
    assert "CUSTOMER_ID" not in limited and "合成の命名指示" not in limited


def test_draft_is_plain_json_and_syntax_errors_show_line_and_column() -> None:
    """D-6466: 下書きは殻の無い意味層の JSON。構文の誤りは行と列、項目の誤りは位置で示す。"""

    layer = SemanticLayer(
        concepts=[
            Concept(
                name="受注",
                table="APP.ORDERS",
                attributes=[Attribute(name="受注番号", column="ORDER_ID")],
            )
        ],
        joins=[],
    )
    text = render_layer(layer)
    assert text.startswith("{") and "```" not in text and "#" not in text.splitlines()[0]
    assert parse_layer(text) == layer
    broken = text.replace('"joins"', "joins", 1)
    line = broken.splitlines().index(next(row for row in broken.splitlines() if "joins" in row))
    with pytest.raises(ValueError, match=rf"{line + 1} 行 \d+ 列"):
        parse_layer(broken)
    with pytest.raises(ValueError, match="concepts"):
        parse_layer('{"joins": []}')


def test_qa_composite_join_and_containment() -> None:
    fields = catalog_fields(_FakeLegacyNl2SqlService().catalog.tables)
    pairs = qa_join_pairs(
        "select c.id from app.orders o join app.customers c on c.id=o.customer_id", fields
    )
    assert pairs == [(["APP.CUSTOMERS.ID"], ["APP.ORDERS.CUSTOMER_ID"])]

    def query(sql: str) -> tuple[list[str], list[tuple[int, int]]]:
        assert '"APP"."CUSTOMERS"' in sql and "EXISTS" in sql
        return [], [(10, 9)]

    assert verified_containment(*pairs[0], fields, query)
    assert not verified_containment(*pairs[0], fields, lambda sql: ([], [(10, 8)]))
    assert not verified_containment(*pairs[0], fields, lambda sql: ([], [(2, 2)]))


def test_incompatible_or_excluded_candidate_never_executes_sql() -> None:
    service = _FakeLegacyNl2SqlService()
    fields = catalog_fields(service.catalog.tables)
    key = "APP.ORDERS.CUSTOMER_ID"
    target = "APP.CUSTOMERS.ID"
    col = next(c for c in fields[key][0].columns if c.column_name == "CUSTOMER_ID")
    for data_type in ("VARCHAR2(100)", "CLOB", "XMLTYPE"):
        col.data_type = data_type
        assert verified_containment([key], [target], fields, lambda sql: pytest.fail(sql)) is None
    from app.features.nl2sql.models import SchemaColumnProfile

    col.data_type = "NUMBER"
    col.profile = SchemaColumnProfile(sampling="excluded")
    assert verified_containment([key], [target], fields, lambda sql: pytest.fail(sql)) is None


def test_incremental_join_requires_current_qa_and_sampling_permission() -> None:
    from app.features.nl2sql.ontology_models import QaPair
    from app.features.nl2sql.ontology_semantic_build import build_layer
    from app.features.nl2sql.ontology_semantic_layer import SemanticJoin

    service: Any = _FakeLegacyNl2SqlService()
    service._use_oracle_runtime = lambda: False
    service._enterprise_ai_client = SimpleNamespace(is_configured=lambda: False)
    runtime = OntologyApiRuntime(legacy_service=service, store=InMemoryOntologyStore())
    qa = QaPair(
        question="合成の照合", sql="select * from app.orders a join app.customers b on a.id=b.id"
    )
    layer, fingerprints = build_layer(runtime, "sales", "", [qa], lambda: None)
    old_join = SemanticJoin(
        source=["APP.ORDERS.ID"], target=["APP.CUSTOMERS.ID"], evidence=["Q/A の SQL の JOIN"]
    )
    layer.joins.append(old_join)
    previous = {
        "semantic_layer": layer.model_dump(mode="json"),
        "semantic_table_fingerprints": fingerprints,
    }
    rules = {("APP", "CUSTOMERS", "ID"): "include"}
    service._schema_sampling_rules = lambda: rules
    reused, _ = build_layer(runtime, "sales", "", [qa], lambda: None, previous)
    assert old_join.source in [j.source for j in reused.joins]
    rules[("APP", "ORDERS", "ID")] = "exclude"
    restricted, _ = build_layer(runtime, "sales", "", [qa], lambda: None, previous)
    assert [j.source for j in restricted.joins] == [["APP.ORDERS.CUSTOMER_ID"]]
    del rules[("APP", "ORDERS", "ID")]
    updated, _ = build_layer(runtime, "sales", "", [], lambda: None, previous)
    assert [j.source for j in updated.joins] == [["APP.ORDERS.CUSTOMER_ID"]]


@pytest.mark.usefixtures("local_ontology_ranking")
def test_management_sample_never_enters_runtime_even_after_deepsec_toggle(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from app.features.nl2sql.models import SchemaColumnProfile
    from app.features.nl2sql.ontology_router import OntologyMarkdownDraftPatch
    from app.features.nl2sql.ontology_service import OntologyNotFoundError

    marker = "合成サンプルの印"
    settings = get_settings()
    monkeypatch.setattr(settings, "oracle_deepsec_enabled", False)
    monkeypatch.setattr(settings, "nl2sql_ontology_worker_mode", "external")
    service: Any = _FakeLegacyNl2SqlService()
    service._use_oracle_runtime = lambda: False
    service._enterprise_ai_client = SimpleNamespace(is_configured=lambda: False)
    service._embedding_client = SimpleNamespace(is_configured=lambda: False)
    col = service.catalog.tables[0].columns[0]
    col.profile = SchemaColumnProfile(sampling="sampled")
    col.sample_values = [marker]
    col.comment = marker + "を含む説明"
    col.logical_name = marker + "を含む別名"
    runtime = OntologyApiRuntime(legacy_service=service, store=InMemoryOntologyStore())
    build = OntologyBuildService(runtime)
    job = build.run_persisted(build.start("sales").id)
    assert marker in job.layer_json_output
    workspace = MarkdownOntologyWorkspace(runtime)
    prep = workspace.prepare("sales", job.draft_etag, "test-prep", None)
    workspace.run_preparation("sales", prep["id"])
    confirm = MarkdownConfirmRequest(
        preparation_id=prep["id"], draft_etag=job.draft_etag, confirmed=True
    )
    rid = workspace.publish("sales", confirm, "test-publish", None).revision_id
    state = runtime.save_ontology_markdown_draft(
        "sales",
        OntologyMarkdownDraftPatch(
            base_etag=runtime.ontology_markdown_state("sales").draft_etag,
            layer_json=job.layer_json_output + "\n",
        ),
    )
    assert marker in state.draft_layer_json
    for deepsec in (False, True):
        monkeypatch.setattr(settings, "oracle_deepsec_enabled", deepsec)
        assert workspace.published_snapshot_id("sales") == rid
        assert marker in runtime.ontology_markdown_state("sales").model_dump_json()
        assert marker in runtime.management_profile_view("sales")[1].model_dump_json()
        assert marker in build.list_profile_jobs("sales")[0].model_dump_json()
        assert marker in workspace.preparation("sales", prep["id"])["layer_json"]
        assert marker in (workspace.management_snapshot("sales") or {})["layer_json"]
        assert marker not in str(workspace.snapshot("sales", rid))
        assert marker not in runtime.published_markdown_for_revision(rid, profile_id="sales")
        assert (
            marker
            not in runtime._published_release_graph(rid, profile_id="sales").model_dump_json()
        )
        assert marker not in published_context(runtime, "sales", rid, question="件数")
    from app.features.nl2sql.ontology_sample_scope import require_visible_output

    for legacy in ("ontology_markdown_snapshot_shared_old", "ontology_markdown_snapshot_old"):
        with pytest.raises(OntologyNotFoundError):
            require_visible_output(legacy)


def test_empty_profile_is_rejected_before_sampling_or_job_creation() -> None:
    from app.features.nl2sql.ontology_service import OntologyGateBlockedError

    service: Any = _FakeLegacyNl2SqlService()
    service.profile.allowed_tables = []
    service.profile.allowed_views = []
    service.get_catalog = lambda: pytest.fail("範囲を選ぶ前にカタログを読みました")
    runtime = OntologyApiRuntime(legacy_service=service, store=InMemoryOntologyStore())
    jobs = OntologyBuildService(runtime)
    with pytest.raises(
        OntologyGateBlockedError,
        match="選択中の業務プロファイルには、対象の表もビューも設定されていません。",
    ):
        jobs.start("sales")
    assert not jobs.list_profile_jobs("sales")


def test_containment_quotes_identifiers_from_the_catalog() -> None:
    from app.features.nl2sql.models import SchemaColumn, SchemaTable
    from app.features.nl2sql.object_identity import catalog_match_key

    name = 'A"B'
    table = SchemaTable(
        owner="space owner",
        table_name="table.A",
        logical_name="合成",
        columns=[SchemaColumn(column_name=name, logical_name="合成", data_type="NUMBER")],
    )
    fields = catalog_fields([table])
    key = catalog_match_key(table.owner, table.table_name, name)

    def query(sql: str) -> tuple[list[str], list[tuple[int, int]]]:
        assert '"space owner"."table.A"' in sql and '"A""B"' in sql
        return [], [(4, 4)]

    assert verified_containment([key], [key], fields, query) == 1
    assert verified_containment(["表に無い列"], [key], fields, lambda sql: pytest.fail(sql)) is None


def test_qa_projection_join_and_safe_row_diagnostics() -> None:
    from app.features.nl2sql.ontology_semantic_layer import bind_qa_sql

    physical = {"S.A": {"K", "L"}, "S.B": {"K", "L"}}
    sql = (
        "WITH x AS (SELECT k AS xid, l FROM s.a) SELECT b.l FROM s.b b "
        "JOIN x ON x.xid=b.k AND b.l=x.l"
    )
    bound = bind_qa_sql(sql, physical)
    assert bound.tables == {"S.A", "S.B"}
    assert bound.columns == {"S.A.K", "S.A.L", "S.B.K", "S.B.L"}
    assert bound.joins == [(["S.A.K", "S.A.L"], ["S.B.K", "S.B.L"])]
    for bad_sql, reason in (
        ("SELECT ( FROM s.a", "構文"),
        ("UPDATE s.a SET k=1", "読み取り専用"),
        ("SELECT k FROM s.outside", "対象外"),
        ("SELECT a.k FROM s.a a JOIN s.b a ON a.k=a.k", "別名"),
        (sql.replace("b.l=x.l", "b.missing=x.l"), "列の参照元"),
    ):
        with pytest.raises(ValueError, match=reason) as error:
            bind_qa_sql(bad_sql, physical)
        assert "outside" not in str(error.value) and "missing" not in str(error.value)
    partial = bind_qa_sql(sql.replace("b.l=x.l", "b.l>x.l"), physical)
    assert partial.skipped_join and partial.joins == []


@pytest.mark.parametrize("suffix", ["xlsx", "xlsm"])
def test_qa_workbook_all_sheets_with_coordinates(suffix: str) -> None:
    from test_nl2sql_ontology_sources import _multi_sheet_qa_workbook_bytes

    from app.features.nl2sql.ontology_sources import read_semantic_qa

    pairs, warnings = read_semantic_qa(f"test.{suffix}", _multi_sheet_qa_workbook_bytes())
    assert not warnings
    assert [(p.source_file, p.sheet, p.row) for p in pairs] == [
        (f"test.{suffix}", "Q&A-1", 2),
        (f"test.{suffix}", "Q&A-2", 2),
    ]


def test_qa_csv_worker_keeps_original_and_skips_only_invalid_rows(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from test_nl2sql_ontology_build import _FakeOntologySourceStorage, _source_document

    from app.features.nl2sql.ontology_models import OntologySourceRole
    from app.features.nl2sql.ontology_semantic_layer import parse_layer

    monkeypatch.setattr(get_settings(), "nl2sql_ontology_worker_mode", "external")
    service: Any = _FakeLegacyNl2SqlService()
    service._use_oracle_runtime = lambda: False
    service._enterprise_ai_client = SimpleNamespace(is_configured=lambda: False)
    runtime = OntologyApiRuntime(legacy_service=service, store=InMemoryOntologyStore())
    question = " 合成  質問"
    sql = "SELECT id FROM app.orders WHERE 'A  B'='A  B'"
    content = (
        f"QUESTION,SQL\n{question},{sql}\n空欄,\n"
        "他,SELECT id FROM app.outside\n不正,SELECT ( FROM\n"
    ).encode()
    doc = _source_document("ontology_source_qa", "example.csv", content, media_type="text/csv")
    doc.source_role = OntologySourceRole.QA
    build = OntologyBuildService(
        runtime,
        source_storage=_FakeOntologySourceStorage({doc.id: content}),  # type: ignore[arg-type]
    )
    job = build.run_persisted(build.start("sales", source_documents=[doc]).id)
    assert job.status == "succeeded_with_warnings", job.error_message_ja
    (pair,) = parse_layer(job.layer_json_output).qa_pairs
    assert (pair.question, pair.sql, pair.source_file, pair.row) == (
        question,
        sql,
        "example.csv",
        2,
    )
    for row, reason in [(3, "空"), (4, "対象外"), (5, "構文")]:
        assert any(f"example.csv / {row} 行目" in w and reason in w for w in job.warnings_ja)
    assert all("outside" not in w for w in job.warnings_ja)


@pytest.mark.parametrize("equality", ["a.ID=b.ID", "b.ID=a.ID"])
def test_qa_real_containment_uses_the_referencing_side(equality: str) -> None:
    import sqlite3
    from contextlib import closing, contextmanager

    from app.features.nl2sql.ontology_models import QaPair
    from app.features.nl2sql.ontology_semantic_build import build_layer

    service: Any = _FakeLegacyNl2SqlService()
    service._schema_sampling_rules = lambda: {("APP", "CUSTOMERS", "ID"): "include"}
    service._use_oracle_runtime = lambda: True
    service._enterprise_ai_client = SimpleNamespace(is_configured=lambda: False)
    runtime = OntologyApiRuntime(legacy_service=service, store=InMemoryOntologyStore())
    qa = QaPair(
        question="合成", sql=f"SELECT b.AMOUNT FROM APP.CUSTOMERS a JOIN APP.ORDERS b ON {equality}"
    )
    with closing(sqlite3.connect(":memory:")) as db:
        db.execute("ATTACH ':memory:' AS APP")
        db.execute("CREATE TABLE APP.CUSTOMERS (ID INTEGER PRIMARY KEY)")
        db.execute("CREATE TABLE APP.ORDERS (ID INTEGER, AMOUNT INTEGER)")
        db.executemany("INSERT INTO APP.CUSTOMERS VALUES (?)", [(i,) for i in range(100)])
        db.executemany("INSERT INTO APP.ORDERS VALUES (?,?)", [(i, 1) for i in range(5)])

        @contextmanager
        def connection() -> Iterator[Query]:
            yield lambda sql: ([], db.execute(sql).fetchall())

        service._oracle_adapter = SimpleNamespace(management_profiling_query=connection)
        layer, _ = build_layer(runtime, "sales", "", [qa], lambda: None)
    measured = next(j for j in layer.joins if "Q/A の SQL の JOIN" in j.evidence)
    assert (measured.source, measured.target) == (["APP.ORDERS.ID"], ["APP.CUSTOMERS.ID"])


@pytest.mark.usefixtures("local_ontology_ranking")
def test_qa_aliases_respect_sql_binding_and_permission_scope(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from app.features.nl2sql import ontology_semantic_build as semantic
    from app.features.nl2sql.ontology_semantic_layer import (
        Attribute,
        Concept,
        ExampleQuestion,
        SemanticLayer,
        embed_layer,
    )

    attrs = [Attribute(column=c, name=c) for c in ("VISIBLE", "HIDDEN")]
    concept = Concept(table="S.A", name="DBの名称", description="DBコメント", attributes=attrs)
    row = {"question": "合成用語の件数", "targets": ["S.A", "S.A.VISIBLE"]}
    answers = semantic.QaAliases(
        candidates=[
            semantic.QaAlias(question_index=0, target=t, synonym=term)
            for t, term in [
                ("S.A", "合成用語"),
                ("S.A.VISIBLE", "合成用語"),
                ("S.A.HIDDEN", "合成用語"),
                ("S.A", "未記載語"),
            ]
        ]
    )
    monkeypatch.setattr(semantic, "_ask", lambda *args: answers)
    semantic._qa_names(
        concept, [row], SimpleNamespace(is_configured=lambda: True), lambda: None, []
    )
    assert concept.name == "DBの名称" and concept.description == "DBコメント"
    assert concept.qa_synonyms == attrs[0].qa_synonyms == ["合成用語"]
    assert not attrs[1].qa_synonyms
    layer = SemanticLayer(
        concepts=[concept],
        joins=[],
        qa_pairs=[
            ExampleQuestion(
                question="合成用語の件数",
                sql="SELECT VISIBLE FROM S.A WHERE HIDDEN=1",
                source_file="監査用.csv",
                row=2,
            )
        ],
        business_text="全体の指示",
    )
    from app.features.nl2sql.ontology_retrieval import published_semantic_context

    concept.attributes[0].examples = ["合成サンプル値"]
    for deepsec in (False, True):
        monkeypatch.setattr(get_settings(), "oracle_deepsec_enabled", deepsec)
        for complete in (True, False):
            columns = {"VISIBLE", "HIDDEN"} if complete else {"VISIBLE"}
            result = published_semantic_context(
                layer.model_dump(), {"S.A": columns}, full_scope=complete, question="合成用語の件数"
            )
            assert ("全体の指示" in result) is complete
            assert ("合成用語" in result) is complete
            assert ("HIDDEN" in result) is complete
            assert "合成サンプル値" not in result and "監査用.csv" not in result
    batches = []

    def embed(texts: list[str]) -> list[list[float]]:
        batches.extend(texts)
        return [[1.0] for _ in texts]

    embed_layer(layer, embed)
    assert all("合成用語" not in v for v in batches[:-1])


def test_qa_xls_uses_legacy_workbook_reader() -> None:
    from test_nl2sql_tabular_formats import _xls_fixture

    from app.features.nl2sql.ontology_sources import read_semantic_qa

    pairs, warnings = read_semantic_qa("fixture.xls", _xls_fixture())
    assert {"ImportData", "Secondary"} == {pair.sheet for pair in pairs}
    pair = next(p for p in pairs if p.sheet == "Secondary")
    assert (pair.row, pair.sql) == (2, "SELECT * FROM PRODUCTS")
    assert all("fixture.xls" in warning for warning in warnings)


def test_qa_naming_batches_and_warns_for_a_single_oversized_row(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from app.features.nl2sql import ontology_semantic_build as semantic
    from app.features.nl2sql.ontology_semantic_layer import Concept

    monkeypatch.setattr(get_settings(), "nl2sql_ontology_extraction_batch_max_chars", 1000)
    rows = [
        {"question": "合" * 650, "targets": ["S.A"], "location": f"{n} 行目"} for n in range(2, 5)
    ]
    rows.insert(1, {"question": "秘" * 110000, "targets": ["S.A"], "location": "5 行目"})
    calls = []
    checkpoints = []

    def ask(client: Any, model: Any, instruction: str, facts: dict[str, Any]) -> semantic.QaAliases:
        assert instruction.startswith("## Step 1:") and "## Step 2:" in instruction
        calls.append(facts["questions"])
        return semantic.QaAliases()

    monkeypatch.setattr(semantic, "_ask", ask)
    warnings: list[str] = []
    semantic._qa_names(
        Concept(table="S.A", name="合成", attributes=[]),
        rows,
        SimpleNamespace(is_configured=lambda: True),
        lambda: checkpoints.append(1),
        warnings,
    )
    assert len(calls) == len(checkpoints) == 3
    assert all(len(chunk) == 1 and chunk[0]["question_index"] == 0 for chunk in calls)
    assert len(warnings) == 1 and "5 行目" in warnings[0] and "秘" not in warnings[0]


def test_manually_edited_qa_alias_requires_its_original_question_and_target() -> None:
    from app.features.nl2sql.ontology_semantic_layer import (
        Attribute,
        Concept,
        ExampleQuestion,
        SemanticLayer,
        validate_layer,
    )

    service = _FakeLegacyNl2SqlService()
    concept = Concept(
        table="APP.ORDERS",
        name="表",
        attributes=[
            Attribute(column="ID", name="ID", qa_synonyms=["合成用語"]),
            Attribute(column="AMOUNT", name="数量"),
        ],
    )
    layer = SemanticLayer(
        concepts=[concept],
        joins=[],
        qa_pairs=[ExampleQuestion(question="合成用語の一覧", sql="SELECT AMOUNT FROM APP.ORDERS")],
    )
    with pytest.raises(ValueError, match="原文"):
        validate_layer(layer, service.catalog.tables)
    layer.qa_pairs[0].sql = "SELECT ID FROM APP.ORDERS"
    validate_layer(layer, service.catalog.tables)


@pytest.mark.usefixtures("local_ontology_ranking")
def test_management_build_keeps_previous_release_if_catalog_objects_disappear(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    import sqlite3
    from contextlib import closing, contextmanager

    from app.features.nl2sql.models import SchemaTable
    from app.features.nl2sql.ontology_service import OntologyGateBlockedError

    settings = get_settings()
    monkeypatch.setattr(settings, "nl2sql_ontology_worker_mode", "external")
    service: Any = _FakeLegacyNl2SqlService()
    service._use_oracle_runtime = lambda: True
    service._enterprise_ai_client = SimpleNamespace(is_configured=lambda: False)
    service._embedding_client = SimpleNamespace(is_configured=lambda: False)
    service.catalog.tables[1].table_type = "VIEW"
    service.profile.allowed_tables = ["APP.ORDERS"]
    service.profile.allowed_views = ["APP.CUSTOMERS"]
    samples: list[str] = []

    def load_samples(tables: list[SchemaTable]) -> list[SchemaTable]:
        samples.extend(t.table_name for t in tables)
        return tables

    service.management_profile_tables = load_samples
    runtime = OntologyApiRuntime(legacy_service=service, store=InMemoryOntologyStore())
    build = OntologyBuildService(runtime)
    workspace = MarkdownOntologyWorkspace(runtime)
    with closing(sqlite3.connect(":memory:")) as db:
        db.execute("ATTACH ':memory:' AS APP")

        def create_objects() -> None:
            db.execute("CREATE TABLE APP.ORDERS(ID INTEGER, CUSTOMER_ID INTEGER, AMOUNT INTEGER)")
            db.execute("CREATE VIEW APP.CUSTOMERS AS SELECT ID, 'A' AS NAME FROM ORDERS")

        @contextmanager
        def connection() -> Iterator[Query]:
            def query(sql: str) -> tuple[list[str], list[tuple[Any, ...]]]:
                try:
                    return [], db.execute(sql).fetchall()
                except sqlite3.OperationalError as exc:
                    if "no such table" in str(exc):
                        raise RuntimeError("ORA-00942") from exc
                    raise

            yield query

        create_objects()
        service._oracle_adapter = SimpleNamespace(management_profiling_query=connection)
        first = build.run_persisted(build.start("sales").id)
        assert first.status == "succeeded", first.error_message_ja
        prep = workspace.prepare("sales", first.draft_etag, "complete", None)
        workspace.run_preparation("sales", prep["id"])
        release = workspace.publish(
            "sales",
            MarkdownConfirmRequest(
                preparation_id=prep["id"], draft_etag=first.draft_etag, confirmed=True
            ),
            "complete",
            None,
        ).revision_id
        pending = build.start("sales", idempotency_key="second")
        samples.clear()
        db.execute("DROP VIEW APP.CUSTOMERS")
        db.execute("DROP TABLE APP.ORDERS")
        with pytest.raises(OntologyGateBlockedError) as missing:
            build.start("sales", idempotency_key="third")
        failed = build.run_persisted(pending.id)
        assert (
            failed.status == "failed" and failed.error_code == "ONTOLOGY_PROFILE_SCOPE_UNREADABLE"
        )
        for name in ["APP.CUSTOMERS", "APP.ORDERS"]:
            assert name in str(missing.value) and name in failed.error_message_ja
        assert not samples
        assert workspace.published_snapshot_id("sales") == release
        assert "APP.ORDERS" in published_context(runtime, "sales", release, question="件数")
        create_objects()
        retried = build.run_persisted(build.start("sales", idempotency_key="retry").id)
        assert retried.status == "succeeded", retried.error_message_ja
        assert set(samples) == {"CUSTOMERS", "ORDERS"}


def test_same_size_profile_change_stops_before_loading_management_samples() -> None:
    import json

    from app.features.nl2sql.ontology_semantic_build import scoped_tables

    service: Any = _FakeLegacyNl2SqlService()
    service.profile.allowed_tables = ["APP.ORDERS"]
    runtime: Any = OntologyApiRuntime(legacy_service=service, store=InMemoryOntologyStore())
    runtime.prepare_build_schema_context = lambda _: SimpleNamespace(
        errors=[], schema_context=json.dumps({"objects": [{"object": "APP.CUSTOMERS"}]})
    )
    service.management_profile_tables = lambda _: pytest.fail("異なる範囲の列を読みました")
    with pytest.raises(ValueError, match="変わりました"):
        scoped_tables(runtime, "sales")


def test_split_snapshot_allows_only_explicit_runtime_fields() -> None:
    from app.features.nl2sql.ontology_definition_service import definition_fingerprint
    from app.features.nl2sql.ontology_markdown_workspace import SNAPSHOT

    service: Any = _FakeLegacyNl2SqlService()
    runtime = OntologyApiRuntime(legacy_service=service, store=InMemoryOntologyStore())
    ws = MarkdownOntologyWorkspace(runtime)
    marker = "管理専用の合成標識"
    identity = SNAPSHOT + "_split_synthetic"
    raw = dict(
        id=identity,
        profile_id="sales",
        profile_hash="",
        schema_hash="",
        display_version=1,
        published_at="",
        source_revision_id="",
        graph={},
        markdown="安全",
        semantic_layer={},
    )
    for k in [
        "management",
        "findings",
        "artifacts",
        "unit_review_records",
        "data_report",
        "definitions",
        "unclassified",
    ]:
        raw[k] = marker
    record = ws.artifact("sales", identity, SNAPSHOT, raw)
    assert record["content_hash"] == definition_fingerprint(raw)
    assert marker not in str(ws.snapshot_from_record("sales", record))


def test_old_snapshot_uses_scoped_structure_and_preserves_original(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from app.features.nl2sql.ontology_markdown_workspace import HEAD, SNAPSHOT
    from app.features.nl2sql.ontology_service import OntologyGateBlockedError
    from app.features.nl2sql.ontology_store import stable_ontology_id

    service: Any = _FakeLegacyNl2SqlService()
    runtime = OntologyApiRuntime(legacy_service=service, store=InMemoryOntologyStore())
    workspace = MarkdownOntologyWorkspace(runtime)
    profile_hash, schema_hash, _ = workspace._scope("sales")
    marker = "管理専用の合成値"
    rid = SNAPSHOT + "_shared_fixture"
    value = dict(
        id=rid,
        profile_id="sales",
        profile_hash=profile_hash,
        schema_hash=schema_hash,
        source_revision_id="old",
        display_version=1,
        published_at="2020-01-01T00:00:00Z",
        markdown=marker,
        graph={"private": marker},
        definitions=[marker],
        artifacts={"inferred_turtle": marker},
    )
    workspace._write("sales", rid, SNAPSHOT, value)
    workspace._write("sales", stable_ontology_id(HEAD, "sales"), HEAD, {"snapshot_id": rid})
    assert workspace.published_snapshot_id("sales") == rid
    contents = []
    for enabled in (False, True):
        monkeypatch.setattr(get_settings(), "oracle_deepsec_enabled", enabled)
        result = workspace.snapshot("sales", rid)
        assert result and result["id"] == rid and marker not in str(result)
        assert "再公開" in result["republish_notice"] and "APP.ORDERS" in str(
            result["semantic_layer"]
        )
        assert result["semantic_layer"]["joins"] and result["artifacts"] == {}
        assert workspace.management_snapshot("sales", rid) == value
        assert published_context(runtime, "sales", rid, question="受注番号") == ""
        contents.append(result)
    assert contents[0] == contents[1]
    service.profile.allowed_tables = ["APP.CUSTOMERS"]
    assert workspace.published_snapshot_id("sales") == rid
    with pytest.raises(OntologyGateBlockedError, match="再公開"):
        workspace.snapshot("sales")
    with pytest.raises(OntologyGateBlockedError, match="再公開"):
        workspace.snapshot("sales", rid)


def test_public_projection_binds_human_terms_to_the_original_sql() -> None:
    import json

    from app.features.nl2sql.ontology_semantic_build import legacy_public_layer, runtime_projection
    from app.features.nl2sql.ontology_semantic_layer import ExampleQuestion

    service: Any = _FakeLegacyNl2SqlService()
    runtime = OntologyApiRuntime(legacy_service=service, store=InMemoryOntologyStore())
    schema = json.loads(runtime.prepare_build_schema_context("sales").schema_context)
    layer = legacy_public_layer(
        schema,
        [],
        "このプロファイルの公開指示",
        [
            ExampleQuestion(
                question="合成の注文番号",
                sql="SELECT ID FROM APP.ORDERS",
                source_file="管理用のファイル",
            ),
            ExampleQuestion(question="範囲外の行", sql="SELECT ID FROM OTHER.T"),
        ],
    )
    for concept in layer.concepts:
        concept.name = "注文番号"
        concept.synonyms = ["管理専用の別名"]
        for attr in concept.attributes:
            attr.name = "注文番号"
            attr.examples = ["管理専用の値"]
            attr.description = "管理専用の説明"
    safe = runtime_projection(layer, schema)
    assert [q.question for q in safe.qa_pairs] == ["合成の注文番号"]
    assert safe.business_text == layer.business_text
    assert "管理" not in safe.model_dump_json()
    for c in safe.concepts:
        for a in c.attributes:
            assert ("注文番号" in a.qa_synonyms) == (c.table == "APP.ORDERS" and a.column == "ID")


def test_worker_inputs_follow_profile_for_different_execution_grants(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """D-6347。構築の受付と worker が実行時の列権限に左右されないことを確かめる。"""
    import json
    from dataclasses import replace

    from test_nl2sql_ontology_access import _principal
    from test_nl2sql_ontology_build import _STRUCTURED_PAYLOAD, _FakeEnterpriseAiClient

    from app.features.nl2sql.models import SchemaColumnProfile
    from app.security import service as security
    from app.security.domain import DataEntitlementRecord
    from app.security.request_actor import actor_scope

    settings = get_settings()
    monkeypatch.setattr(settings, "nl2sql_ontology_worker_mode", "external")
    actors = {}
    for n, tab in enumerate(["ORDERS", "CUSTOMERS"]):
        actor = replace(
            _principal({"sales"}),
            user_uuid=f"synthetic-manager-{n}",
            permissions={"menu.ontology_build"},
            data_entitlements=[
                DataEntitlementRecord(
                    entitlement_id=str(n),
                    role_id="reader",
                    resource_code="data",
                    scope_code="column",
                    capability="SELECT",
                    target_owner="APP",
                    target_object=tab,
                    column_names=["ID"],
                    apply_status="APPLIED",
                )
            ],
        )
        actors[actor.user_uuid] = actor
    monkeypatch.setattr(
        security,
        "get_security_service",
        lambda: SimpleNamespace(principal_for_worker=actors.__getitem__),
    )
    marker = "管理採取専用の合成標識"
    seen = []
    for enabled in (False, True):
        monkeypatch.setattr(settings, "oracle_deepsec_enabled", enabled)
        for actor_id in actors:
            service: Any = _FakeLegacyNl2SqlService()
            client = _FakeEnterpriseAiClient(_STRUCTURED_PAYLOAD, configured=False)
            service._enterprise_ai_client = client
            service._embedding_client = SimpleNamespace(is_configured=lambda: False)
            raw = service.catalog.tables[0].columns[0]
            raw.profile = SchemaColumnProfile(sampling="sampled")
            raw.sample_values = [marker]
            sampled_tables: list[list[tuple[str, dict[str, Any]]]] = []

            def management_tables(
                tables: list[Any], captured: list[list[tuple[str, dict[str, Any]]]] = sampled_tables
            ) -> list[Any]:
                captured.append([(t.qualified_name, t.model_dump(mode="json")) for t in tables])
                return tables

            service.management_profile_tables = management_tables
            runtime = OntologyApiRuntime(legacy_service=service, store=InMemoryOntologyStore())
            build = OntologyBuildService(runtime)
            with actor_scope(actor_id):
                job = build.run_persisted(build.start("sales", business_text="合成の指示").id)
            assert job.status == "succeeded", job.error_message_ja
            assert sampled_tables
            assert {t for t, _ in sampled_tables[0]} == {"APP.ORDERS", "APP.CUSTOMERS"}
            assert marker in job.layer_json_output
            inputs = json.dumps(sampled_tables, ensure_ascii=False)
            seen.append((inputs, job.layer_json_output))
    assert len(set(seen)) == 1


def test_inferred_joins_follow_current_sampling_policy_before_reading_rows(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    import sqlite3
    from contextlib import contextmanager

    from app.features.nl2sql.models import SchemaColumn, SchemaColumnProfile
    from app.features.nl2sql.ontology_semantic_build import check_confirmed_joins
    from app.features.nl2sql.ontology_semantic_layer import (
        Attribute,
        Concept,
        SemanticJoin,
        SemanticLayer,
    )

    service: Any = _FakeLegacyNl2SqlService()
    tables = service.catalog.tables
    tables[0].columns.append(
        SchemaColumn(column_name="EMAIL", logical_name="合成", data_type="NUMBER")
    )
    settings = get_settings()
    monkeypatch.setattr(settings, "nl2sql_schema_profiling_enabled", True)
    service._use_oracle_runtime = lambda: True
    rules = {("APP", "CUSTOMERS", "ID"): "include"}
    service._schema_sampling_rules = lambda: rules
    statements: list[str] = []
    db = sqlite3.connect(":memory:")
    try:
        db.executescript("""
            ATTACH ':memory:' AS APP;
            CREATE TABLE APP.ORDERS(ID INTEGER, CUSTOMER_ID INTEGER, AMOUNT INTEGER, EMAIL INTEGER);
            CREATE TABLE APP.CUSTOMERS(ID INTEGER, NAME TEXT);
            INSERT INTO APP.ORDERS(ID,CUSTOMER_ID,AMOUNT)
            VALUES (1,1,1),(2,2,2),(3,3,3),(4,4,4),(5,5,5);
            INSERT INTO APP.CUSTOMERS(ID) SELECT ID FROM APP.ORDERS;
        """)

        @contextmanager
        def connection() -> Iterator[Query]:
            def query(sql: str) -> tuple[list[str], list[tuple[Any, ...]]]:
                statements.append(sql)
                return [], db.execute(sql).fetchall()

            yield query

        service._oracle_adapter = SimpleNamespace(management_profiling_query=connection)

        def check(column: str, *, declared: bool = False) -> None:
            left, right = f"APP.ORDERS.{column}", "APP.CUSTOMERS.ID"
            layer = SemanticLayer(
                concepts=[
                    Concept(
                        table="APP.ORDERS",
                        name="合成 A",
                        attributes=[Attribute(column=column, name=column)],
                    ),
                    Concept(
                        table="APP.CUSTOMERS",
                        name="合成 B",
                        attributes=[Attribute(column="ID", name="ID")],
                    ),
                ],
                joins=[SemanticJoin(source=[left], target=[right], evidence=["合成"])],
            )
            schema = {
                "relationships": [
                    {"kind": "foreign_key", "join_conditions": [{"left": left, "right": right}]}
                ]
                if declared
                else []
            }
            check_confirmed_joins(layer, tables, schema, service)

        check("AMOUNT")
        assert len(statements) == 1
        statements.clear()
        # 保存直後は既存の採取結果が無効化され、列の profile は None に戻る。
        rules[("APP", "ORDERS", "AMOUNT")] = "exclude"
        with pytest.raises(ValueError, match="対応を確認"):
            check("AMOUNT")
        with pytest.raises(ValueError, match="対応を確認"):
            check("EMAIL")
        check("EMAIL", declared=True)
        del rules[("APP", "ORDERS", "AMOUNT")]
        tables[0].columns[2].profile = SchemaColumnProfile(sampling="pii")
        with pytest.raises(ValueError, match="対応を確認"):
            check("AMOUNT")
        monkeypatch.setattr(settings, "nl2sql_schema_profiling_enabled", False)
        with pytest.raises(ValueError, match="対応を確認"):
            check("ID")
        assert statements == []
    finally:
        db.close()
