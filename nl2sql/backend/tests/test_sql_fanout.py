"""重複計数の検査（#6480・D-6480）。合成の表だけを使う。"""

from __future__ import annotations

from typing import Any

import pytest

from app.features.nl2sql.models import SchemaColumn, SchemaConstraintDetail, SchemaTable
from app.features.nl2sql.sql_fanout import TableKeys, fanout_report


def _table(
    name: str, columns: list[str], keys: list[list[str]], *, enforced: bool = True
) -> SchemaTable:
    return SchemaTable(
        owner="APP",
        table_name=name,
        logical_name=name,
        columns=[SchemaColumn(column_name=c, logical_name=c, data_type="NUMBER") for c in columns],
        constraint_details=[
            SchemaConstraintDetail(
                constraint_name=f"{name}_K{i}",
                constraint_type="P" if i == 0 else "U",
                table_name=name,
                columns=cols,
                status="ENABLED" if enforced else "DISABLED",
                validated="VALIDATED" if enforced else "NOT VALIDATED",
            )
            for i, cols in enumerate(keys)
        ],
    )


# 親 1 件に子が 0〜複数件、子には（親, 種類）の一意制約がある。
PARENTS = _table("XP", ["ID", "REGION_ID", "AMOUNT"], [["ID"]])
CHILDREN = _table("XC", ["ID", "PARENT_ID", "KIND", "QTY"], [["ID"], ["PARENT_ID", "KIND"]])
REGIONS = _table("XR", ["ID", "NAME"], [["ID"]])
TABLES = [PARENTS, CHILDREN, REGIONS]


@pytest.mark.parametrize(
    "sql",
    [
        "SELECT SUM(p.AMOUNT) FROM XP p JOIN XC c ON c.PARENT_ID = p.ID",
        "SELECT AVG(p.AMOUNT) FROM XP p LEFT JOIN XC c ON c.PARENT_ID = p.ID GROUP BY p.REGION_ID",
        "SELECT COUNT(p.ID) FROM XP p JOIN XC c ON c.PARENT_ID = p.ID WHERE c.QTY > 0",
        # 件数だけ重複を除き、合計は重複のまま（配備先で見た形）
        "SELECT COUNT(DISTINCT p.ID), SUM(p.AMOUNT) FROM XP p JOIN XC c ON c.PARENT_ID = p.ID "
        "WHERE c.KIND IN (1, 2)",
        # 子の列を集計しても、別の子（多の側）を結合すれば重なる
        "SELECT SUM(c.QTY) FROM XC c JOIN XP p ON p.ID = c.PARENT_ID "
        "JOIN XC c2 ON c2.PARENT_ID = p.ID",
        "SELECT SUM(p.AMOUNT) FROM XP p, XC c WHERE c.PARENT_ID = p.ID",
    ],
)
def test_one_side_aggregate_after_one_to_many_join_is_violation(sql: str) -> None:
    report = fanout_report(sql, TABLES)
    assert report.violations, sql
    assert report.violations[0].message().startswith("SQL_FANOUT_DUPLICATE_COUNT")


@pytest.mark.parametrize(
    "sql",
    [
        "SELECT SUM(p.AMOUNT) FROM XP p WHERE EXISTS (SELECT 1 FROM XC c WHERE c.PARENT_ID = p.ID)",
        "SELECT SUM(p.AMOUNT) FROM XP p WHERE p.ID IN (SELECT DISTINCT c.PARENT_ID FROM XC c)",
        "SELECT SUM(p.AMOUNT) FROM XP p JOIN (SELECT PARENT_ID, SUM(QTY) AS Q FROM XC "
        "GROUP BY PARENT_ID) s ON s.PARENT_ID = p.ID",
        # 多対一（子から親・地域へ）
        "SELECT r.NAME, SUM(c.QTY) FROM XC c JOIN XP p ON p.ID = c.PARENT_ID "
        "JOIN XR r ON r.ID = p.REGION_ID GROUP BY r.NAME",
        "SELECT r.NAME, SUM(p.AMOUNT) FROM XP p JOIN XR r ON r.ID = p.REGION_ID GROUP BY r.NAME",
        # 多の側の行を数える
        "SELECT COUNT(*) FROM XP p JOIN XC c ON c.PARENT_ID = p.ID",
        "SELECT COUNT(DISTINCT p.ID) FROM XP p JOIN XC c ON c.PARENT_ID = p.ID",
        # 子の一意制約（親, 種類）を、結合の列と 1 つの値で満たす
        "SELECT SUM(p.AMOUNT) FROM XP p JOIN XC c ON c.PARENT_ID = p.ID WHERE c.KIND = 3",
        "SELECT SUM(p.AMOUNT) FROM XP p JOIN XC c ON c.PARENT_ID = p.ID "
        "AND c.KIND = (SELECT MAX(KIND) FROM XC)",
        "SELECT SUM(p.AMOUNT) FROM XP p",
        "SELECT p.REGION_ID, MAX(p.AMOUNT) FROM XP p JOIN XC c ON c.PARENT_ID = p.ID "
        "GROUP BY p.REGION_ID",
    ],
)
def test_forms_that_do_not_double_count_pass(sql: str) -> None:
    report = fanout_report(sql, TABLES)
    assert report.violations == [], sql
    assert report.unchecked == [], sql


def test_unenforced_key_is_only_a_warning() -> None:
    children = _table("XC", ["ID", "PARENT_ID", "KIND", "QTY"], [["ID"]])
    children.constraint_details.append(
        _table("XC", [], [[], ["PARENT_ID", "KIND"]], enforced=False).constraint_details[1]
    )
    report = fanout_report(
        "SELECT SUM(p.AMOUNT) FROM XP p JOIN XC c ON c.PARENT_ID = p.ID WHERE c.KIND = 3",
        [PARENTS, children],
    )
    assert report.violations == []
    assert report.warnings


def test_table_without_known_keys_is_unchecked_not_blocked() -> None:
    children = _table("XC", ["ID", "PARENT_ID", "QTY"], [])
    report = fanout_report(
        "SELECT SUM(p.AMOUNT) FROM XP p JOIN XC c ON c.PARENT_ID = p.ID", [PARENTS, children]
    )
    assert report.violations == []
    assert report.unchecked


def test_semantic_layer_keys_decide_otherwise_unknown_table() -> None:
    children = _table("XC", ["ID", "PARENT_ID", "QTY"], [])
    sql = "SELECT SUM(p.AMOUNT) FROM XP p JOIN XC c ON c.PARENT_ID = p.ID"
    extra = {"APP.XC": TableKeys(confirmed=[frozenset({"ID"})])}
    assert fanout_report(sql, [PARENTS, children], extra).violations


def test_unresolvable_sql_is_unchecked() -> None:
    report = fanout_report("SELECT SUM(x.A) FROM NOT_IN_PROFILE x JOIN XP p ON 1 = 1", TABLES)
    assert report.violations == []
    assert report.unchecked


def test_data_measured_unique_column_counts_as_key() -> None:
    from app.features.nl2sql.models import SchemaColumnProfile

    children = _table("XC", ["ID", "PARENT_ID", "QTY"], [])
    children.columns[1].profile = SchemaColumnProfile(is_unique=True)
    report = fanout_report(
        "SELECT SUM(p.AMOUNT) FROM XP p JOIN XC c ON c.PARENT_ID = p.ID", [PARENTS, children]
    )
    assert report.violations == [] and report.unchecked == []


# --- 生成と実行の前の検査（3 エンジンとも 1 回の差し戻し、2 回目は SQL を見せて止める） ---

BAD = "SELECT SUM(p.AMOUNT) FROM XP p JOIN XC c ON c.PARENT_ID = p.ID"
GOOD = "SELECT SUM(p.AMOUNT) FROM XP p WHERE EXISTS (SELECT 1 FROM XC c WHERE c.PARENT_ID = p.ID)"


def _service(
    monkeypatch: pytest.MonkeyPatch, outputs: list[str], engine: Any
) -> tuple[Any, list[dict[str, Any]]]:
    from app.features.nl2sql.models import SchemaCatalog
    from app.features.nl2sql.service import GeneratedSql, Nl2SqlService
    from app.features.nl2sql.store import MemoryNl2SqlStore

    service = Nl2SqlService(store=MemoryNl2SqlStore())
    catalog = SchemaCatalog(refreshed_at="2026-01-01", tables=TABLES)
    monkeypatch.setattr(service, "_current_schema_owner", lambda: "APP")
    monkeypatch.setattr(service, "_generation_schema_catalog", lambda *a, **k: catalog)
    calls: list[dict[str, Any]] = []

    def generate(*args: Any, **kwargs: Any) -> Any:
        calls.append(kwargs)
        return GeneratedSql(
            engine=engine,
            generated_sql=outputs[min(len(calls), len(outputs)) - 1],
            explanation="",
            engine_meta={},
            schema_catalog=catalog,
        )

    monkeypatch.setattr(service, "_generate_sql_with_engine", generate)
    return service, calls


ENGINES = ["select_ai", "select_ai_agent", "enterprise_ai_direct"]


@pytest.mark.parametrize("engine_name", ENGINES)
def test_each_engine_regenerates_once_with_reasons(
    monkeypatch: pytest.MonkeyPatch, engine_name: str
) -> None:
    from app.features.nl2sql.models import AllowedObjects, Nl2SqlEngine, Nl2SqlProfile

    engine = Nl2SqlEngine(engine_name)
    service, calls = _service(monkeypatch, [BAD, GOOD], engine)
    result = service._generate_sql(
        engine, "合成の質問", Nl2SqlProfile(id="p", name="p"), AllowedObjects(), 10, []
    )
    assert result.generated_sql == GOOD
    assert len(calls) == 2
    feedback = calls[1]["generation_feedback"]
    assert feedback["fanout"] is True and feedback["rejected_sql"] == BAD
    assert feedback["violations"][0].startswith("SQL_FANOUT_DUPLICATE_COUNT")
    assert result.engine_meta["fanout_regenerated"] is True


@pytest.mark.parametrize("engine_name", ENGINES)
def test_second_violation_is_shown_but_not_executed(
    monkeypatch: pytest.MonkeyPatch, engine_name: str
) -> None:
    from app.features.nl2sql.models import AllowedObjects, Nl2SqlEngine, Nl2SqlProfile

    engine = Nl2SqlEngine(engine_name)
    service, calls = _service(monkeypatch, [BAD, BAD], engine)
    profile = Nl2SqlProfile(id="p", name="p")
    result = service._generate_sql(engine, "合成の質問", profile, AllowedObjects(), 10, [])
    assert len(calls) == 2 and result.generated_sql == BAD
    assert result.engine_meta["fanout_violations"]
    analysis = service.analyze_sql(BAD, AllowedObjects(), 10, engine=engine)
    guarded = service._apply_fanout_guard(analysis, result.engine_meta)
    assert guarded.safety.is_safe is False
    assert guarded.executable_sql == ""
    assert "重複して数える" in (guarded.safety.blocked_reason or "")


def test_guard_keeps_correct_sql_and_reports_unchecked_as_warning(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from app.features.nl2sql.models import AllowedObjects, Nl2SqlEngine, Nl2SqlProfile

    unknown = "SELECT SUM(x.A) FROM NOT_IN_PROFILE x JOIN XP p ON 1 = 1"
    service, _ = _service(monkeypatch, [GOOD], Nl2SqlEngine.SELECT_AI)
    profile = Nl2SqlProfile(id="p", name="p")
    good = service._generate_sql(
        Nl2SqlEngine.SELECT_AI, "合成の質問", profile, AllowedObjects(), 10, []
    )
    analysis = service.analyze_sql(GOOD, AllowedObjects(), 10, engine=Nl2SqlEngine.SELECT_AI)
    assert service._apply_fanout_guard(analysis, good.engine_meta) == analysis
    service, _ = _service(monkeypatch, [unknown], Nl2SqlEngine.SELECT_AI)
    result = service._generate_sql(
        Nl2SqlEngine.SELECT_AI, "合成の質問", profile, AllowedObjects(), 10, []
    )
    analysis = service.analyze_sql(unknown, AllowedObjects(), 10, engine=Nl2SqlEngine.SELECT_AI)
    guarded = service._apply_fanout_guard(analysis, result.engine_meta)
    assert guarded.safety.is_safe == analysis.safety.is_safe
    assert any("未検査" in w for w in guarded.safety.warnings)


def test_select_ai_receives_repair_block_after_question() -> None:
    from app.features.nl2sql.service import _fanout_repair_block

    block = _fanout_repair_block(
        {"rejected_sql": BAD, "violations": ["SQL_FANOUT_DUPLICATE_COUNT: 理由"], "fanout": True}
    )
    assert block.startswith("## 前回の SQL を直す")
    assert f"<rejected_sql>\n{BAD}\n</rejected_sql>" in block
    assert "- SQL_FANOUT_DUPLICATE_COUNT: 理由" in block


# --- 意味層の結合の基数 ---


def test_build_stamps_cardinality_from_enforced_keys_and_keeps_manual() -> None:
    from app.features.nl2sql.ontology_semantic_layer import (
        SemanticJoin,
        layer_table_keys,
        stamp_cardinality,
    )

    to_parent = SemanticJoin(source=["APP.XC.PARENT_ID"], target=["APP.XP.ID"], evidence=["e"])
    unknown = SemanticJoin(source=["APP.XC.QTY"], target=["APP.XP.AMOUNT"], evidence=["e"])
    manual = SemanticJoin(
        source=["APP.XC.QTY"],
        target=["APP.XP.REGION_ID"],
        evidence=["e"],
        cardinality="one_to_one",
        cardinality_evidence="manual",
    )
    stamp_cardinality([to_parent, unknown, manual], TABLES)
    assert (to_parent.cardinality, to_parent.cardinality_evidence) == (
        "many_to_one",
        "declared_constraint",
    )
    assert (unknown.cardinality, unknown.cardinality_evidence) == ("unknown", None)
    assert manual.cardinality == "one_to_one"
    from app.features.nl2sql.ontology_semantic_layer import Concept, SemanticLayer

    layer = SemanticLayer(
        concepts=[Concept(name="n", table="APP.XP", attributes=[])],
        joins=[to_parent, manual],
    )
    keys = layer_table_keys(layer)
    assert frozenset({"ID"}) in keys["APP.XP"].confirmed
    assert frozenset({"QTY"}) in keys["APP.XC"].confirmed


def test_cardinality_needs_evidence() -> None:
    from pydantic import ValidationError

    from app.features.nl2sql.ontology_semantic_layer import SemanticJoin

    with pytest.raises(ValidationError):
        SemanticJoin(source=["A.B.C"], target=["A.D.E"], evidence=["e"], cardinality="one_to_many")


def test_tables_are_read_only_for_join_with_aggregate() -> None:
    from app.features.nl2sql.sql_fanout import may_fan_out

    assert may_fan_out(BAD)
    assert not may_fan_out("SELECT SUM(AMOUNT) FROM XP")
    assert not may_fan_out("SELECT p.ID FROM XP p JOIN XC c ON c.PARENT_ID = p.ID")
    assert may_fan_out("SELECT SUM(p.AMOUNT) FROM XP p, XC c WHERE c.PARENT_ID = p.ID")


def test_build_marks_measured_uniqueness_as_data_check() -> None:
    from app.features.nl2sql.models import SchemaColumnProfile
    from app.features.nl2sql.ontology_semantic_layer import SemanticJoin, stamp_cardinality

    tables = [t.model_copy(deep=True) for t in TABLES]
    parent = next(t for t in tables if t.table_name == "XP")
    region = next(c for c in parent.columns if c.column_name == "REGION_ID")
    region.profile = SchemaColumnProfile(is_unique=True)
    join = SemanticJoin(source=["APP.XC.QTY"], target=["APP.XP.REGION_ID"], evidence=["e"])
    stamp_cardinality([join], tables)
    assert (join.cardinality, join.cardinality_evidence) == ("many_to_one", "data_check")


def test_draft_rejects_unknown_cardinality_with_position() -> None:
    import json

    from app.features.nl2sql.ontology_semantic_layer import parse_layer

    layer = {
        "concepts": [{"name": "n", "table": "APP.XP", "attributes": []}],
        "joins": [
            {
                "source": ["APP.XC.PARENT_ID"],
                "target": ["APP.XP.ID"],
                "evidence": ["e"],
                "cardinality": "many_to_many",
                "cardinality_evidence": "manual",
            }
        ],
    }
    with pytest.raises(ValueError, match="joins.0.cardinality"):
        parse_layer(json.dumps(layer))


# --- review の指摘で足した形（式で包んだ結合の列・反結合・採取の一意・公開版のキー） ---


@pytest.mark.parametrize(
    "sql",
    [
        "SELECT SUM(p.AMOUNT) FROM XP p JOIN XR r ON r.ID = NVL(p.REGION_ID, 0)",
        "SELECT SUM(p.AMOUNT) FROM XP p JOIN XR r ON r.ID = CAST(p.REGION_ID AS NUMBER)",
        "SELECT SUM(p.AMOUNT) FROM XP p JOIN XR r ON r.ID = TRUNC(p.REGION_ID)",
        "SELECT SUM(p.AMOUNT) FROM XP p JOIN XR r ON r.ID = ABS(-1)",
        (
            "SELECT SUM(p.AMOUNT) FROM XP p LEFT JOIN XC c ON c.PARENT_ID = p.ID "
            "WHERE c.PARENT_ID IS NULL"
        ),
    ],
)
def test_wrapped_join_columns_and_anti_join_pass(sql: str) -> None:
    report = fanout_report(sql, TABLES)
    assert report.violations == [], report.violations


def test_left_join_without_null_filter_still_violates() -> None:
    sql = "SELECT SUM(p.AMOUNT) FROM XP p LEFT JOIN XC c ON c.PARENT_ID = p.ID WHERE c.QTY IS NULL"
    assert fanout_report(sql, TABLES).violations


def test_keys_come_from_profile_catalog_not_model_catalog(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Direct のモデル用の辞書は列の採取を外すので、業務プロファイルの辞書のキーを使う。"""
    from app.features.nl2sql.models import (
        AllowedObjects,
        Nl2SqlEngine,
        Nl2SqlProfile,
        SchemaCatalog,
        SchemaColumnProfile,
    )

    children = _table("XC", ["ID", "PARENT_ID", "QTY"], [["ID"]])
    children.columns[1].profile = SchemaColumnProfile(is_unique=True)
    sql = "SELECT SUM(p.AMOUNT) FROM XP p JOIN XC c ON c.PARENT_ID = p.ID"
    service, _ = _service(monkeypatch, [sql], Nl2SqlEngine.ENTERPRISE_AI_DIRECT)
    full = SchemaCatalog(refreshed_at="2026-01-01", tables=[PARENTS, children])
    monkeypatch.setattr(service, "_generation_schema_catalog", lambda *a, **k: full)
    result = service._generate_sql(
        Nl2SqlEngine.ENTERPRISE_AI_DIRECT,
        "合成の質問",
        Nl2SqlProfile(id="p", name="p"),
        AllowedObjects(),
        10,
        [],
    )
    assert "fanout_violations" not in result.engine_meta


@pytest.mark.usefixtures("local_ontology_ranking")
def test_published_snapshot_carries_layer_keys_to_generation_context(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """生成用の表現は宣言した結合だけを持つ。確認した結合の基数のキーは公開版に別に載る。"""
    from types import SimpleNamespace

    from test_nl2sql_ontology_build import _FakeLegacyNl2SqlService

    from app.clients.oci_genai import OciGenAiClient
    from app.features.nl2sql.ontology_build import OntologyBuildService
    from app.features.nl2sql.ontology_markdown_workspace import (
        MarkdownConfirmRequest,
        MarkdownOntologyWorkspace,
    )
    from app.features.nl2sql.ontology_published_context import published_context
    from app.features.nl2sql.ontology_router import OntologyApiRuntime
    from app.features.nl2sql.ontology_semantic_layer import parse_layer
    from app.features.nl2sql.ontology_store import InMemoryOntologyStore
    from app.settings import get_settings

    settings = get_settings()
    monkeypatch.setattr(settings, "nl2sql_ontology_worker_mode", "external")
    monkeypatch.setattr(settings, "nl2sql_feedback_embedding_enabled", False)
    monkeypatch.setattr(settings, "oci_compartment_id", "synthetic")

    async def embed(client: Any, texts: list[str], *, input_type: str) -> list[list[float]]:
        return [[1.0] for _ in texts]

    monkeypatch.setattr(OciGenAiClient, "embed", embed)
    service: Any = _FakeLegacyNl2SqlService()
    service._use_oracle_runtime = lambda: False
    service._enterprise_ai_client = SimpleNamespace(is_configured=lambda: False)
    runtime = OntologyApiRuntime(legacy_service=service, store=InMemoryOntologyStore())
    build = OntologyBuildService(runtime)
    job = build.run_persisted(build.start("sales").id)
    assert job.status == "succeeded", job.error_message_ja
    workspace = MarkdownOntologyWorkspace(runtime)
    layer = parse_layer(workspace._draft("sales", job.draft_etag).draft_layer_json)
    assert layer.joins, "合成の辞書に宣言した外部キーがありません"
    join = layer.joins[0]
    prep = workspace.prepare("sales", job.draft_etag, "check", None)
    workspace.run_preparation("sales", prep["id"])
    release = workspace.publish(
        "sales",
        MarkdownConfirmRequest(
            preparation_id=prep["id"], draft_etag=job.draft_etag, confirmed=True
        ),
        "publish",
        None,
    )
    saved = workspace.snapshot("sales", release.revision_id)
    assert saved is not None
    from app.features.nl2sql.ontology_retrieval import RetrievedContext

    context = published_context(runtime, "sales", release.revision_id, question="件数")
    assert isinstance(context, RetrievedContext)
    expected = saved["table_keys"]
    assert expected, (join.cardinality, join.cardinality_evidence)
    assert {
        name: [sorted(k) for k in keys.confirmed] for name, keys in context.table_keys.items()
    } == {name: keys for name, keys in expected.items()}


@pytest.mark.parametrize(
    "sql",
    [
        (
            "SELECT SUM(p.AMOUNT) FROM XP p JOIN XC c ON c.PARENT_ID = p.ID "
            "WHERE c.ID = (SELECT MAX(c2.ID) FROM XC c2 WHERE c2.PARENT_ID = c.PARENT_ID)"
        ),
        (
            "SELECT SUM(XP.AMOUNT) FROM XP JOIN XC ON XC.PARENT_ID = XP.ID "
            "WHERE XC.ID = (SELECT MAX(ID) FROM XC)"
        ),
        (
            "SELECT SUM(p.AMOUNT) FROM XP p JOIN XC c "
            "ON c.PARENT_ID = p.ID AND c.ID = (SELECT 1 FROM DUAL)"
        ),
    ],
)
def test_scalar_subquery_correlated_to_bound_columns_passes(sql: str) -> None:
    assert fanout_report(sql, TABLES).violations == []


def test_binding_does_not_depend_on_condition_order() -> None:
    # 一意のキーが ID だけの表で、ID → KIND → PARENT_ID の順に定まる条件を逆の順に書く
    # （3 回読み直して初めて ID が定まる）。
    lines = _table("XQ", ["ID", "PARENT_ID", "KIND"], [["ID"]])
    sql = (
        "SELECT SUM(p.AMOUNT) FROM XP p JOIN XQ c "
        "ON c.ID = (SELECT MAX(c2.ID) FROM XQ c2 WHERE c2.KIND = c.KIND) "
        "AND c.KIND = (SELECT MAX(c3.KIND) FROM XQ c3 WHERE c3.PARENT_ID = c.PARENT_ID) "
        "AND c.PARENT_ID = p.ID"
    )
    assert fanout_report(sql, [PARENTS, lines]).violations == []


def test_subquery_correlated_to_unbound_column_still_violates() -> None:
    sql = (
        "SELECT SUM(p.AMOUNT) FROM XP p JOIN XC c ON c.PARENT_ID = p.ID "
        "WHERE c.ID = (SELECT MAX(c2.ID) FROM XC c2 WHERE c2.KIND = c.KIND)"
    )
    assert fanout_report(sql, TABLES).violations
