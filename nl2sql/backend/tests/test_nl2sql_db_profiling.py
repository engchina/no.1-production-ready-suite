"""DB から情報を取る共通の取得と、それに乗せたデータ準備の生成（#6355）。

値の採取（`db_profiling`）・SQL の組み立て（`metadata_statements`）・Oracle の adapter・カタログの
保存・service の生成を、合成の表と Enterprise AI の fake（構造化出力の JSON を返す）で確かめる。
"""

from __future__ import annotations

import json
import re
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from types import SimpleNamespace
from typing import Any
from unittest.mock import MagicMock

import pytest
from test_nl2sql_incremental_state import _incremental_service, _RefreshAdapter

from app.features.nl2sql import metadata_statements
from app.features.nl2sql.db_profiling.catalog_profiling import profile_catalog_tables
from app.features.nl2sql.db_profiling.column_descriptions import (
    DescribeColumn,
    DescribeTable,
    TableDescriptions,
    describe_table_columns,
)
from app.features.nl2sql.db_profiling.pii_detector import PiiDetector
from app.features.nl2sql.db_profiling.profiling import (
    MAX_CONSECUTIVE_SAMPLE_FAILURES,
    ProfilingColumn,
    SamplingCircuitBreaker,
    profile_table,
)
from app.features.nl2sql.enterprise_ai_client import EnterpriseAiError
from app.features.nl2sql.incremental_store import (
    MemoryIncrementalNl2SqlRepository,
    _schema_detail_fields,
)
from app.features.nl2sql.models import (
    AllowedObjects,
    DomainDefinition,
    MetadataInputsRequest,
    MetadataSqlGenerateRequest,
    Nl2SqlProfile,
    ProfileSelectAiConfig,
    SchemaAnnotation,
    SchemaCatalog,
    SchemaColumn,
    SchemaColumnProfile,
    SchemaConstraintDetail,
    SchemaRefreshJobStatus,
    SchemaSamplingRuleRequest,
    SchemaTable,
)
from app.features.nl2sql.oracle_adapter import OracleNl2SqlAdapter
from app.features.nl2sql.service import Nl2SqlService
from app.features.nl2sql.store import MemoryNl2SqlStore
from app.settings import get_settings

# --- 合成の表 ---------------------------------------------------------------------------


def _profile(
    sampling: str = "sampled",
    *,
    complete: bool = False,
    unique: bool | None = False,
) -> SchemaColumnProfile:
    return SchemaColumnProfile.model_validate(
        {"sampling": sampling, "complete_values": complete, "is_unique": unique}
    )


def _column(
    name: str,
    data_type: str = "NUMBER",
    *,
    comment: str = "",
    values: list[str] | None = None,
    profile: SchemaColumnProfile | None = None,
    domain: str = "",
    annotations: list[SchemaAnnotation] | None = None,
) -> SchemaColumn:
    return SchemaColumn(
        column_name=name,
        logical_name=comment or name,
        comment=comment,
        data_type=data_type,
        sample_values=values or [],
        profile=profile,
        domain_name=domain,
        annotations=annotations or [],
    )


def _fk(table: str, column: str, ref_table: str, ref_column: str) -> SchemaConstraintDetail:
    return SchemaConstraintDetail(
        constraint_name=f"{table}_{column}_FK",
        constraint_type="R",
        owner="APP",
        table_name=table,
        columns=[column],
        referenced_owner="APP",
        referenced_table=ref_table,
        referenced_columns=[ref_column],
        status="ENABLED",
    )


def _orders() -> SchemaTable:
    """コメントの無い表。コメントのある列・値のそろった列・個人情報・除外・ドメインの列を持つ。"""
    return SchemaTable(
        owner="APP",
        table_name="ORDERS",
        logical_name="ORDERS",
        comment="ORDERS",  # 表の名前だけのコメントは、コメントが無いものとする
        table_type="table",
        annotations=[SchemaAnnotation(name="ALIASES", value="古い別名")],
        columns=[
            _column(
                "ORDER_ID",
                comment="注文ID",
                values=["1", "2"],
                profile=_profile(complete=True, unique=True),
            ),
            _column(
                "STATUS",
                "VARCHAR2(10)",
                values=["NEW", "CLOSED"],
                profile=_profile(complete=True),
            ),
            _column(
                "CUST_EMAIL",
                "VARCHAR2(100)",
                values=["synthetic@example.invalid"],
                profile=_profile("pii", complete=True),
            ),
            _column(
                "MEMO",
                "VARCHAR2(10)",
                comment="メモ",
                values=["x"],
                profile=_profile("excluded", complete=True),
            ),
            _column(
                "CUSTOMER_ID",
                comment="顧客ID",
                annotations=[SchemaAnnotation(name="DESCRIPTION", value="顧客ID")],
            ),
            _column("REGION_CODE", "VARCHAR2(5)", comment="地域", domain="APP.REGION_D"),
        ],
        constraint_details=[
            _fk("ORDERS", "CUSTOMER_ID", "CUSTOMERS", "CUSTOMER_ID"),
            _fk("ORDERS", "REGION_CODE", "REGIONS", "REGION_CODE"),
        ],
    )


class _StructuredAi:
    """構造化出力の名前ごとに JSON の値を返す Enterprise AI の fake。"""

    def __init__(self, answers: dict[str, Any] | None = None, *, configured: bool = True) -> None:
        self.answers = answers or {}
        self.configured = configured
        self.calls: list[dict[str, str]] = []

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
        timeout_seconds: float | None = None,
        max_output_tokens: int | None = None,
        max_retries: int | None = None,
        response_format: dict[str, Any] | None = None,
    ) -> str:
        del timeout_seconds, max_output_tokens, max_retries
        assert response_format is not None and response_format["strict"] is True
        name = str(response_format["name"])
        self.calls.append(
            {"name": name, "prompt": prompt, "context": context, "system_prompt": system_prompt}
        )
        answer = self.answers[name]
        if callable(answer):
            answer = answer(prompt)
        if isinstance(answer, BaseException):
            raise answer
        return json.dumps(answer, ensure_ascii=False)


def _service(*tables: SchemaTable, ai: _StructuredAi | None = None) -> Nl2SqlService:
    service = Nl2SqlService(store=MemoryNl2SqlStore())
    service._catalog = SchemaCatalog(  # noqa: SLF001 - unit boundary
        refreshed_at="2026-12-11T00:00:00+00:00", current_owner="APP", tables=list(tables)
    )
    service._enterprise_ai_client = ai or _StructuredAi(configured=False)  # type: ignore[assignment]  # noqa: SLF001
    return service


def _targets(*names: str, object_type: str = "table") -> list[dict[str, str]]:
    return [{"object_name": name, "object_type": object_type} for name in names]


def _quoted_names(sql: str) -> list[str]:
    select_list = sql.split(" FROM ", 1)[0]
    return re.findall(r'"([^"]+)"', select_list)


# --- profiling.profile_table -----------------------------------------------------------------


def test_profile_table_reads_quoted_capped_sample_and_marks_complete_values() -> None:
    executed: list[str] = []

    def query(sql: str) -> tuple[list[str], list[tuple[Any, ...]]]:
        executed.append(sql)
        if sql.startswith("SELECT COUNT(*)"):
            return ["AO_N_ROWS", "AO_C0"], [(3, 0)]
        return ["ID", "STATUS", "CREATED_AT", "EMPTY_COL"], [
            (1, "NEW", "2026-01-01", None),
            (2, "NEW", "2026-01-02", None),
            (3, "CLOSED", "2026-01-03", None),
        ]

    result = profile_table(
        owner="APP",
        table_name="Orders",
        columns=[
            ProfilingColumn("ID", "NUMBER"),
            ProfilingColumn("STATUS", "VARCHAR2(10)"),
            ProfilingColumn("NOTE", "CLOB"),
            ProfilingColumn("EMAIL", "VARCHAR2(100)"),
            ProfilingColumn("MEMO", "VARCHAR2(10)"),
            ProfilingColumn("CREATED_AT", "DATE"),
            ProfilingColumn("EMPTY_COL", "VARCHAR2(10)"),
        ],
        query=query,
        breaker=SamplingCircuitBreaker(),
        pii_columns={"EMAIL"},
        excluded_columns={"MEMO"},
    )

    # 個人情報・除外・LOB の列は SELECT に入れない（値が DB の外に出ない）。
    assert executed[0] == (
        'SELECT "ID", "STATUS", "CREATED_AT", "EMPTY_COL" FROM "APP"."Orders" '
        "FETCH FIRST 1000 ROWS ONLY"
    )
    # 全部 NULL の列は表の全部で数えてから「空」にする。
    assert executed[1] == (
        'SELECT COUNT(*) AS AO_N_ROWS, COUNT("EMPTY_COL") AS AO_C0 FROM "APP"."Orders"'
    )
    columns = result.columns
    assert [columns[name].status for name in ("EMAIL", "MEMO", "NOTE", "EMPTY_COL")] == [
        "pii",
        "excluded",
        "unsampled_type",
        "empty",
    ]
    assert columns["EMAIL"].sample_values == [] and columns["MEMO"].sample_values == []
    # 表の全部を読んだ（上限より少ない）ので、異なる値の少ない列は全部の値がそろう。
    assert columns["STATUS"].sample_values == ["NEW", "CLOSED"]
    assert columns["STATUS"].complete_values is True
    assert columns["STATUS"].is_unique is False
    # 一意の列は「全部の値」にしない。日付の型は値を残さない。
    assert columns["ID"].is_unique is True and columns["ID"].complete_values is False
    assert columns["CREATED_AT"].status == "sampled"
    assert columns["CREATED_AT"].sample_values == []
    assert result.sampled_rows == 3


def test_profile_table_probes_distinct_values_when_the_sample_is_capped() -> None:
    executed: list[str] = []
    distinct: list[tuple[Any, ...]] = [("A",), ("B",)]

    def query(sql: str) -> tuple[list[str], list[tuple[Any, ...]]]:
        executed.append(sql)
        if sql.startswith("SELECT DISTINCT"):
            return ["STATUS"], distinct
        return ["STATUS"], [("A",)] * 1000

    def run() -> Any:
        return profile_table(
            owner="APP",
            table_name="T",
            columns=[ProfilingColumn("STATUS", "VARCHAR2(10)")],
            query=query,
            breaker=SamplingCircuitBreaker(),
        ).columns["STATUS"]

    capped = run()
    assert executed[1] == (
        'SELECT DISTINCT "STATUS" FROM "APP"."T" WHERE "STATUS" IS NOT NULL '
        "FETCH FIRST 26 ROWS ONLY"
    )
    assert capped.sample_values == ["A", "B"] and capped.complete_values is True

    # 異なる値が多い列は、頻度の上位だけで「全部の値」にしない。
    distinct = [(f"V{index}",) for index in range(26)]
    many = run()
    assert many.sample_values == ["A"] and many.complete_values is False


def test_profile_table_circuit_breaker_counts_only_infrastructure_failures() -> None:
    calls: list[str] = []

    def failing(error: BaseException) -> Callable[[str], Any]:
        def query(sql: str) -> Any:
            calls.append(sql)
            raise error

        return query

    breaker = SamplingCircuitBreaker()
    columns = [ProfilingColumn("ID", "NUMBER")]
    # 権限の失敗は DB の不調ではないので数えない。
    denied = profile_table(
        owner="APP",
        table_name="T0",
        columns=columns,
        query=failing(RuntimeError("ORA-01031: insufficient privileges")),
        breaker=breaker,
    )
    assert denied.columns["ID"].status == "failed"
    assert not breaker.is_open
    for index in range(MAX_CONSECUTIVE_SAMPLE_FAILURES):
        profile_table(
            owner="APP",
            table_name=f"T{index + 1}",
            columns=columns,
            query=failing(TimeoutError("DPY-4024: call timeout")),
            breaker=breaker,
        )
    assert breaker.is_open
    calls.clear()

    skipped = profile_table(
        owner="APP",
        table_name="T9",
        columns=columns,
        query=failing(TimeoutError()),
        breaker=breaker,
    )
    assert calls == []
    assert skipped.warnings and "打ち切った" in skipped.warnings[0]


# --- catalog_profiling.profile_catalog_tables ------------------------------------------------


def test_catalog_profiling_skips_pii_and_applies_user_overrides() -> None:
    executed: list[str] = []
    finished: list[str] = []

    @contextmanager
    def query_context() -> Iterator[Callable[[str], Any]]:
        def query(sql: str) -> tuple[list[str], list[tuple[Any, ...]]]:
            executed.append(sql)
            labels = _quoted_names(sql)
            return labels, [tuple(f"{label}-{row}" for label in labels) for row in (1, 2, 1)]

        yield query

    table = SchemaTable(
        owner="APP",
        table_name="CUSTOMERS",
        logical_name="CUSTOMERS",
        columns=[
            _column("STATUS", "VARCHAR2(10)"),
            _column("EMAIL_ADDRESS", "VARCHAR2(100)"),
            _column("PHONE_NUMBER", "VARCHAR2(20)"),
            _column("MEMO", "VARCHAR2(20)"),
        ],
    )

    [profiled], warnings = profile_catalog_tables(
        [table],
        query_context=query_context,
        rules={
            ("APP", "CUSTOMERS", "PHONE_NUMBER"): "include",
            ("APP", "CUSTOMERS", "MEMO"): "exclude",
        },
        detector=PiiDetector(),
        on_table=lambda: finished.append("done"),
    )

    assert warnings == []
    assert finished == ["done"]
    assert profiled.profiled_at
    assert _quoted_names(executed[0]) == ["STATUS", "PHONE_NUMBER"]
    by_name = {column.column_name: column for column in profiled.columns}
    email = by_name["EMAIL_ADDRESS"]
    assert email.profile is not None
    assert (email.profile.sampling, email.profile.pii_category, email.profile.pii_source) == (
        "pii",
        "email_address",
        "rules",
    )
    assert email.sample_values == []
    phone = by_name["PHONE_NUMBER"]
    assert phone.profile is not None
    # 利用者の include は個人情報の判定より優先する（判定の結果は残す）。
    assert phone.profile.sampling == "sampled"
    assert phone.profile.sampling_override == "include"
    assert phone.profile.pii_category == "phone_number"
    assert phone.sample_values == ["PHONE_NUMBER-1", "PHONE_NUMBER-2"]
    memo = by_name["MEMO"]
    assert memo.profile is not None
    assert (memo.profile.sampling, memo.profile.sampling_override) == ("excluded", "exclude")
    status = by_name["STATUS"]
    assert status.profile is not None
    assert status.profile.sampling == "sampled" and status.profile.complete_values is True


def test_catalog_profiling_keeps_structure_when_the_connection_fails() -> None:
    @contextmanager
    def broken() -> Iterator[Callable[[str], Any]]:
        raise ConnectionError("synthetic connection failure")
        yield  # pragma: no cover

    table = SchemaTable(
        owner="APP", table_name="T1", logical_name="T1", columns=[_column("ID", values=["9"])]
    )
    [profiled], warnings = profile_catalog_tables(
        [table], query_context=broken, rules={}, detector=PiiDetector()
    )

    assert warnings == ["APP.T1: 値の採取に失敗しました: ConnectionError"]
    assert profiled.columns[0].profile is not None
    assert profiled.columns[0].profile.sampling == "failed"
    assert profiled.columns[0].sample_values == []


# --- column_descriptions.describe_table_columns ----------------------------------------------


def test_describe_table_columns_sends_only_undocumented_columns_in_batches() -> None:
    prompts: list[str] = []

    def generate(system_prompt: str, prompt: str) -> str:
        assert "セマンティックレイヤー" in system_prompt
        prompts.append(prompt)
        names = re.findall(r"^  - (\S+) \(", prompt, flags=re.M)
        return json.dumps(
            {
                "table_description": "行の説明",
                # 型の写しを名前に付けて返しても、要求した名前に戻す。
                "descriptions": [
                    {"column_name": f"{name} (NUMBER)", "description": f"{name} の説明"}
                    for name in names
                ],
            },
            ensure_ascii=False,
        )

    columns = [DescribeColumn(name=f"C{index:02d}", data_type="NUMBER") for index in range(1, 21)]
    columns.append(DescribeColumn(name="KEPT", data_type="NUMBER", comment="既存の説明"))
    result = describe_table_columns(
        DescribeTable(owner_name="APP", table_name="WIDE", comment="", columns=columns), generate
    )

    assert [len(re.findall(r"^  - ", prompt, flags=re.M)) for prompt in prompts] == [15, 5]
    assert all("KEPT" not in prompt for prompt in prompts)
    # 表の説明は、表にコメントが無いときの最初の呼び出しでだけ求める。
    assert "表: APP.WIDE（コメント: なし）" in prompts[0]
    assert "コメント" not in prompts[1].splitlines()[0]
    assert result.table_description == "行の説明"
    assert result.columns["C01"] == "C01 の説明"
    assert len(result.columns) == 20


def test_describe_table_columns_keeps_table_comment_and_skips_documented_tables() -> None:
    prompts: list[str] = []

    def generate(_system_prompt: str, prompt: str) -> str:
        prompts.append(prompt)
        return json.dumps(
            {
                "table_description": "求めていない説明",
                "descriptions": [{"column_name": "ID", "description": "識別子"}],
            },
            ensure_ascii=False,
        )

    result = describe_table_columns(
        DescribeTable(
            owner_name="APP",
            table_name="T1",
            comment="既存の表の説明",
            columns=[DescribeColumn(name="ID", data_type="NUMBER", sample_values=["1"])],
        ),
        generate,
    )
    assert prompts[0].splitlines()[0] == "表: APP.T1（コメント: 既存の表の説明）"
    assert "値の例: 1" in prompts[0]
    assert result.table_description == ""
    assert result.columns == {"ID": "識別子"}

    prompts.clear()
    documented = describe_table_columns(
        DescribeTable(
            owner_name="APP",
            table_name="T1",
            comment="既存の表の説明",
            columns=[DescribeColumn(name="ID", data_type="NUMBER", comment="識別子")],
        ),
        generate,
    )
    assert prompts == []
    assert documented == TableDescriptions()


# --- metadata_statements ----------------------------------------------------------------------


def test_comment_statements_cover_only_objects_without_comment() -> None:
    table = _orders()
    generated = TableDescriptions(table_description="注文の行", columns={"STATUS": "注文の状態"})

    statements, warnings = metadata_statements.comment_statements(table, "table", generated)

    assert statements == [
        'COMMENT ON TABLE "APP"."ORDERS" IS \'注文の行\';',
        'COMMENT ON COLUMN "APP"."ORDERS"."STATUS" IS \'注文の状態\';',
        # 説明が返らなかった列は、名前をそのまま入れる。
        'COMMENT ON COLUMN "APP"."ORDERS"."CUST_EMAIL" IS \'CUST_EMAIL\';',
    ]
    assert warnings == [
        "APP.ORDERS: コメントがある列は残しました（4 列）。"
        "変えるときは SQL を直してから実行してください。"
    ]
    mv, _ = metadata_statements.comment_statements(table, "materialized_view", None)
    assert mv[0] == 'COMMENT ON MATERIALIZED VIEW "APP"."ORDERS" IS \'ORDERS\';'
    view, _ = metadata_statements.comment_statements(table, "view", None)
    assert view[0].startswith('COMMENT ON TABLE "APP"."ORDERS"')
    escaped, _ = metadata_statements.comment_statements(
        table, "table", TableDescriptions(table_description="O'Brien の行")
    )
    assert escaped[0] == "COMMENT ON TABLE \"APP\".\"ORDERS\" IS 'O''Brien の行';"


def test_annotation_plan_uses_complete_values_foreign_keys_and_existing_annotations() -> None:
    table = _orders()
    generated = TableDescriptions(
        table_description="注文の行", columns={"STATUS": "注文の状態", "CUST_EMAIL": "連絡先"}
    )
    terms = metadata_statements.AnnotationTerms(
        table_aliases=["受注"],
        columns={
            "STATUS": metadata_statements.AnnotationTermsColumn(
                column_name="STATUS", aliases=["状態", "ステータス"], units=""
            )
        },
    )

    plan = metadata_statements.annotation_plan(table, "table", generated, terms)

    target = 'ALTER TABLE "APP"."ORDERS"'
    assert plan.statements == [
        f"{target} ANNOTATIONS (ADD OR REPLACE \"DESCRIPTION\" '注文の行', "
        "ADD OR REPLACE \"ALIASES\" '受注');",
        # 一意の列は値がそろっていても "VALUES" にしない。
        f'{target} MODIFY ("ORDER_ID" ANNOTATIONS (ADD OR REPLACE "DESCRIPTION" \'注文ID\'));',
        f'{target} MODIFY ("STATUS" ANNOTATIONS (ADD OR REPLACE "DESCRIPTION" \'注文の状態\', '
        "ADD OR REPLACE \"ALIASES\" '状態, ステータス', ADD OR REPLACE \"VALUES\" 'NEW, CLOSED'));",
        # 個人情報・除外の列は値を書かない。
        f'{target} MODIFY ("CUST_EMAIL" ANNOTATIONS (ADD OR REPLACE "DESCRIPTION" \'連絡先\'));',
        f'{target} MODIFY ("MEMO" ANNOTATIONS (ADD OR REPLACE "DESCRIPTION" \'メモ\'));',
        # 同じ値の "DESCRIPTION" は作らず、外部キーから "JOIN COLUMN" を作る。
        f'{target} MODIFY ("CUSTOMER_ID" ANNOTATIONS '
        "(ADD OR REPLACE \"JOIN COLUMN\" 'Join with CUSTOMERS.CUSTOMER_ID.'));",
        # ドメインの列は "JOIN COLUMN" だけ（説明はドメインから継承する）。
        f'{target} MODIFY ("REGION_CODE" ANNOTATIONS '
        "(ADD OR REPLACE \"JOIN COLUMN\" 'Join with REGIONS.REGION_CODE.'));",
    ]
    assert [
        (item.column_name, item.annotation_name, item.current_value, item.proposed_value)
        for item in plan.overwrites
    ] == [("", "ALIASES", "古い別名", "受注")]
    assert plan.warnings == [
        'APP.ORDERS: ドメインが付いた列は "JOIN COLUMN" だけを付けます'
        "（ドメインから継承するため）: REGION_CODE"
    ]


def test_annotation_plan_uses_view_syntax_and_skips_materialized_view_columns() -> None:
    table = _orders()

    view = metadata_statements.annotation_plan(table, "view", None, None)
    assert view.statements[0].startswith('ALTER VIEW "APP"."ORDERS" MODIFY ("ORDER_ID"')

    mv = metadata_statements.annotation_plan(
        table, "materialized_view", TableDescriptions(table_description="集計"), None
    )
    assert mv.statements == [
        'ALTER MATERIALIZED VIEW "APP"."ORDERS" ANNOTATIONS '
        "(ADD OR REPLACE \"DESCRIPTION\" '集計');"
    ]


def test_validate_domain_proposals_checks_columns_types_and_value_sets() -> None:
    sales = SchemaTable(
        owner="APP",
        table_name="SALES",
        logical_name="SALES",
        columns=[
            _column(
                "STATUS", "VARCHAR2(10)", values=["NEW", "CLOSED"], profile=_profile(complete=True)
            ),
            _column("REGION", "VARCHAR2(20)", values=["EAST"], profile=_profile()),
            _column("CUSTOMER_ID", domain="APP.CUSTOMER_ID_D"),
            _column("AMOUNT"),
        ],
    )
    customers = SchemaTable(
        owner="APP",
        table_name="CUSTOMERS",
        logical_name="CUSTOMERS",
        columns=[
            _column(
                "STATUS", "VARCHAR2(20)", values=["NEW", "HOLD"], profile=_profile(complete=True)
            ),
            _column("REGION", "VARCHAR2(20)", values=["WEST"], profile=_profile(complete=True)),
            _column("NAME", "VARCHAR2(10)"),
        ],
    )

    def proposal(name: str, *refs: tuple[str, str], restrict: bool = True) -> Any:
        return metadata_statements.DomainProposal(
            name=name,
            description=f"{name} の説明",
            aliases=["別名"],
            columns=[
                metadata_statements.DomainProposalColumn(table_name=table, column_name=column)
                for table, column in refs
            ],
            restrict_to_observed_values=restrict,
        )

    domains, warnings = metadata_statements.validate_domain_proposals(
        [
            proposal("status_d", ("APP.SALES", "STATUS"), ("APP.CUSTOMERS", "STATUS")),
            proposal("REGION_D", ("APP.SALES", "REGION"), ("APP.CUSTOMERS", "REGION")),
            proposal("CUSTOMER_D", ("APP.SALES", "CUSTOMER_ID"), ("APP.OTHER", "ID")),
            proposal("MIXED_D", ("APP.SALES", "AMOUNT"), ("APP.CUSTOMERS", "NAME")),
            proposal("bad-name", ("APP.SALES", "AMOUNT")),
        ],
        {"APP.SALES": sales, "APP.CUSTOMERS": customers},
        data_type_for=lambda data_type: data_type,
    )

    assert [(domain.name, domain.data_type, domain.constraints) for domain in domains] == [
        # 文字型は最も短い列の長さ。CHECK は全部の列の値がそろったときだけ。
        ("STATUS_D", "VARCHAR2(10)", ["VALUE IN ('NEW', 'CLOSED', 'HOLD')"]),
        ("REGION_D", "VARCHAR2(20)", []),
    ]
    assert ("VALUES", "NEW, CLOSED, HOLD") in domains[0].annotations
    assert all(name != "VALUES" for name, _value in domains[1].annotations)
    assert [(identity.object_name, column) for identity, column in domains[0].columns] == [
        ("SALES", "STATUS"),
        ("CUSTOMERS", "STATUS"),
    ]
    # 既にドメインのある列・選んでいない表の列・型の合わない列・使えない名前は外す。
    assert warnings == [
        "CUSTOMER_D: 選んだ表の列に当たらないため外しました。",
        "MIXED_D: 列の型がそろわないため外しました。",
        "ドメインの名前が使えないため外しました: bad-name",
    ]
    assert metadata_statements.domain_check_condition("NUMBER", ["1", "x"]) == ""
    assert metadata_statements.domain_check_condition("NUMBER", ["1", "2"]) == "VALUE IN (1, 2)"
    assert metadata_statements.shared_domain_type(["VARCHAR2(5 CHAR)", "VARCHAR2(5)"]) == ""


# --- oracle_adapter ---------------------------------------------------------------------------


class _DictionaryCursor:
    """辞書ビューの問い合わせごとに行を返す cursor。"""

    def __init__(self, responses: dict[str, Any]) -> None:
        self.responses = responses
        self.executed: list[str] = []
        self.description: list[tuple[str]] = []
        self._rows: list[tuple[Any, ...]] = []

    def execute(self, sql: str, _binds: dict[str, Any] | None = None) -> None:
        self.executed.append(sql)
        for marker, response in self.responses.items():
            if marker in sql:
                if isinstance(response, BaseException):
                    raise response
                if marker.endswith("WHERE 1 = 0"):
                    self.description = [(name,) for name in response]
                    self._rows = []
                else:
                    self._rows = list(response)
                return
        self._rows = []

    def fetchall(self) -> list[tuple[Any, ...]]:
        return list(self._rows)


def _adapter_tables() -> dict[str, SchemaTable]:
    return {
        "APP.T1": SchemaTable(
            owner="APP",
            table_name="T1",
            logical_name="T1",
            columns=[_column("ID"), _column("CODE", "VARCHAR2(5)")],
        ),
        "APP.V1": SchemaTable(
            owner="APP", table_name="V1", logical_name="V1", table_type="view", columns=[]
        ),
        "APP.MV1": SchemaTable(
            owner="APP",
            table_name="MV1",
            logical_name="MV1",
            table_type="materialized view",
            columns=[],
        ),
    }


def test_oracle_adapter_loads_column_domains_and_view_definitions() -> None:
    adapter = OracleNl2SqlAdapter(get_settings())
    tables = _adapter_tables()
    cursor = _DictionaryCursor(
        {
            "FROM all_tab_cols c": [("APP", "T1", "CODE", "APP", "CODE_D")],
            "FROM all_views v": [("APP", "V1", " SELECT 1 FROM DUAL ")],
            "FROM all_mviews m": [("APP", "MV1", "SELECT 2 FROM DUAL")],
        }
    )

    adapter._load_column_domains(cursor, tables)  # noqa: SLF001
    adapter._load_view_definitions(cursor, tables)  # noqa: SLF001

    assert [column.domain_name for column in tables["APP.T1"].columns] == ["", "APP.CODE_D"]
    assert tables["APP.V1"].view_definition == "SELECT 1 FROM DUAL"
    assert tables["APP.MV1"].view_definition == "SELECT 2 FROM DUAL"
    assert "c.domain_name IS NOT NULL" in cursor.executed[0]

    # SQL ドメインの無い版（ORA-00904）と、表だけのときは何もしない。
    only_tables = {"APP.T1": _adapter_tables()["APP.T1"]}
    failing = _DictionaryCursor({"FROM all_tab_cols c": RuntimeError(SimpleNamespace(code=904))})
    adapter._load_column_domains(failing, only_tables)  # noqa: SLF001
    adapter._load_view_definitions(failing, only_tables)  # noqa: SLF001
    assert len(failing.executed) == 1
    assert all(not column.domain_name for column in only_tables["APP.T1"].columns)


@pytest.mark.parametrize(
    ("loader", "marker"),
    [
        ("_load_column_domains", "FROM all_tab_cols c"),
        ("_load_annotations", "SELECT * FROM all_annotations_usage WHERE 1 = 0"),
        ("_load_annotations", "FROM all_annotations_usage a"),
        ("_load_view_definitions", "FROM all_views v"),
    ],
)
def test_catalog_dictionary_query_failure_aborts_refresh(loader: str, marker: str) -> None:
    probe = "SELECT * FROM all_annotations_usage WHERE 1 = 0"
    cursor = _DictionaryCursor({probe: ["OWNER"], marker: TimeoutError("合成の時間切れ")})
    adapter = OracleNl2SqlAdapter(get_settings())
    with pytest.raises(TimeoutError):
        getattr(adapter, loader)(cursor, _adapter_tables())


def test_oracle_adapter_loads_annotations_with_the_available_owner_column() -> None:
    adapter = OracleNl2SqlAdapter(get_settings())
    tables = _adapter_tables()
    cursor = _DictionaryCursor(
        {
            "SELECT * FROM all_annotations_usage WHERE 1 = 0": [
                "OBJECT_NAME",
                "COLUMN_NAME",
                "DOMAIN_NAME",
                "OWNER",
                "ANNOTATION_NAME",
                "ANNOTATION_VALUE",
            ],
            "FROM all_annotations_usage a": [
                ("APP", "T1", None, "DESCRIPTION", "表の説明"),
                ("APP", "T1", "CODE", "VALUES", "A, B"),
                ("APP", "OTHER", None, "DESCRIPTION", "選んでいない表"),
            ],
        }
    )

    adapter._load_annotations(cursor, tables)  # noqa: SLF001

    assert "SELECT a.owner, a.object_name" in cursor.executed[1]
    assert "a.domain_name IS NULL" in cursor.executed[1]
    assert tables["APP.T1"].annotations == [SchemaAnnotation(name="DESCRIPTION", value="表の説明")]
    assert tables["APP.T1"].columns[1].annotations == [
        SchemaAnnotation(name="VALUES", value="A, B")
    ]

    # 所有者の列が無い版は読まない。
    no_owner = _DictionaryCursor(
        {"SELECT * FROM all_annotations_usage WHERE 1 = 0": ["OBJECT_NAME", "ANNOTATION_NAME"]}
    )
    adapter._load_annotations(no_owner, _adapter_tables())  # noqa: SLF001
    assert len(no_owner.executed) == 1


# --- incremental_store -----------------------------------------------------------------------


def test_memory_repository_round_trips_detail_fields() -> None:
    repository = MemoryIncrementalNl2SqlRepository(seed_default=False)
    table = _orders().model_copy(
        update={"view_definition": "", "profiled_at": "2026-12-11T00:00:00+00:00"}
    )
    repository.apply_schema_refresh(
        catalog=SchemaCatalog(refreshed_at="now", tables=[table]),
        manifest={("APP", "ORDERS"): "v1"},
        changed_keys={("APP", "ORDERS")},
        deleted_keys=set(),
    )

    detail = repository.get_schema_object("APP", "ORDERS")
    [loaded] = repository.load_catalog().tables

    for saved in (detail.table if detail else None, loaded):
        assert saved is not None
        assert saved.annotations == table.annotations
        assert saved.profiled_at == table.profiled_at
        by_name = {column.column_name: column for column in saved.columns}
        assert by_name["STATUS"].profile == table.columns[1].profile
        assert by_name["REGION_CODE"].domain_name == "APP.REGION_D"
        assert by_name["CUSTOMER_ID"].annotations == table.columns[4].annotations


def test_schema_detail_fields_ignore_missing_broken_and_unknown_values() -> None:
    assert _schema_detail_fields(None) == {}
    assert _schema_detail_fields("{broken") == {}
    assert _schema_detail_fields("[1]") == {}
    assert _schema_detail_fields(
        json.dumps({"annotations": [], "profile": {"sampling": "pii"}, "comment": "x"})
    ) == {"annotations": [], "profile": {"sampling": "pii"}}


# --- service ---------------------------------------------------------------------------------


class _ProfilingRefreshAdapter(_RefreshAdapter):
    """値の採取に、SELECT の列ごとに合成の値を返す。"""

    @contextmanager
    def profiling_query(self) -> Iterator[Any]:
        def query(sql: str) -> tuple[list[str], list[tuple[Any, ...]]]:
            self.profiled_sql.append(sql)
            labels = _quoted_names(sql)
            return labels, [tuple(f"{label}-{row}" for label in labels) for row in (1, 2, 1)]

        yield query

    management_profiling_query = profiling_query


def _profiling_table(name: str) -> SchemaTable:
    return SchemaTable(
        owner="APP",
        table_name=name,
        logical_name=name,
        columns=[_column("STATUS", "VARCHAR2(10)"), _column("EMAIL_ADDRESS", "VARCHAR2(100)")],
    )


def _profiling_service(
    adapter: _ProfilingRefreshAdapter,
) -> tuple[Nl2SqlService, MemoryIncrementalNl2SqlRepository]:
    repository = MemoryIncrementalNl2SqlRepository(seed_default=False)
    repository.apply_schema_refresh(
        catalog=SchemaCatalog(
            refreshed_at="before", tables=[_profiling_table("A"), _profiling_table("B")]
        ),
        manifest={("APP", "A"): "v1", ("APP", "B"): "v1"},
        changed_keys={("APP", "A"), ("APP", "B")},
        deleted_keys=set(),
    )
    service = _incremental_service(repository)
    service._oracle_adapter = adapter  # type: ignore[assignment]  # noqa: SLF001
    service._use_oracle_runtime = lambda: True  # type: ignore[method-assign]  # noqa: SLF001
    service._enterprise_ai_client = _StructuredAi(configured=False)  # type: ignore[assignment]  # noqa: SLF001
    return service, repository


def test_schema_refresh_profiles_only_changed_tables() -> None:
    adapter = _ProfilingRefreshAdapter(
        {("APP", "A"): "v2", ("APP", "B"): "v1"},
        SchemaCatalog(refreshed_at="next", tables=[_profiling_table("A")]),
    )
    service, repository = _profiling_service(adapter)

    job = service.start_schema_refresh_job(dispatch=False)
    service._run_schema_refresh_job(job.job_id)  # noqa: SLF001

    completed = service.get_schema_refresh_job(job.job_id)
    assert completed is not None and completed.status == SchemaRefreshJobStatus.DONE
    assert adapter.profiled_sql == ['SELECT "STATUS" FROM "APP"."A" FETCH FIRST 1000 ROWS ONLY']
    changed = repository.get_schema_object("APP", "A")
    unchanged = repository.get_schema_object("APP", "B")
    assert changed is not None and unchanged is not None
    assert changed.table.profiled_at
    assert changed.table.columns[0].sample_values == ["STATUS-1", "STATUS-2"]
    assert changed.table.columns[1].profile is not None
    assert changed.table.columns[1].profile.sampling == "pii"
    assert unchanged.table.profiled_at == ""
    assert unchanged.table.columns[0].profile is None


def test_metadata_inputs_refresh_only_selected_tables_and_return_profiles() -> None:
    adapter = _ProfilingRefreshAdapter(
        {("APP", "A"): "v1", ("APP", "B"): "v1"},
        SchemaCatalog(refreshed_at="next", tables=[_profiling_table("A")]),
    )
    service, _repository = _profiling_service(adapter)

    data = service.load_metadata_inputs(MetadataInputsRequest(targets=_targets("A")))

    assert data.runtime == "oracle"
    assert data.warnings == []
    assert adapter.manifest_requested_keys == {("APP", "A")}
    assert adapter.requested_keys == {("APP", "A")}
    [item] = data.objects
    assert (item.qualified_name, item.object_type) == ("APP.A", "table")
    assert item.profiled_at
    status, email = item.columns
    assert status.profile is not None and status.profile.complete_values is True
    assert email.profile is not None and email.profile.sampling == "pii"
    assert email.sample_values == []


def test_sampling_rule_is_saved_used_by_profiling_and_reset() -> None:
    adapter = _ProfilingRefreshAdapter(
        {("APP", "A"): "v1"},
        SchemaCatalog(refreshed_at="next", tables=[_profiling_table("A")]),
    )
    service, _repository = _profiling_service(adapter)

    saved = service.save_schema_sampling_rule(
        SchemaSamplingRuleRequest(
            owner="APP", object_name="A", column_name="EMAIL_ADDRESS", sampling="include"
        )
    )
    assert saved.rule is not None and saved.rule.sampling == "include"
    assert service._schema_sampling_rules() == {("APP", "A", "EMAIL_ADDRESS"): "include"}  # noqa: SLF001

    data = service.load_metadata_inputs(MetadataInputsRequest(targets=_targets("A")))
    assert _quoted_names(adapter.profiled_sql[-1]) == ["STATUS", "EMAIL_ADDRESS"]
    email = data.objects[0].columns[1]
    assert email.profile is not None
    assert (email.profile.sampling, email.profile.sampling_override) == ("sampled", "include")

    reset = service.save_schema_sampling_rule(
        SchemaSamplingRuleRequest(owner="APP", object_name="A", column_name="EMAIL_ADDRESS")
    )
    assert reset.rule is None
    assert service._schema_sampling_rules() == {}  # noqa: SLF001
    with pytest.raises(ValueError, match="列 MISSING"):
        service.save_schema_sampling_rule(
            SchemaSamplingRuleRequest(
                owner="APP", object_name="A", column_name="MISSING", sampling="exclude"
            )
        )


def test_rule_change_clears_samples_and_invalidates_in_flight_refresh() -> None:
    adapter = _ProfilingRefreshAdapter(
        {("APP", "A"): "v1", ("APP", "B"): "v1"},
        SchemaCatalog(refreshed_at="next", tables=[_profiling_table("A")]),
    )
    service, repository = _profiling_service(adapter)
    data = service.load_metadata_inputs(MetadataInputsRequest(targets=_targets("A")))
    assert data.objects[0].columns[0].sample_values
    stale_catalog = repository.load_catalog()
    stale_manifest = repository.schema_manifest()
    version = repository.get_catalog_head().catalog_version
    service.save_schema_sampling_rule(
        SchemaSamplingRuleRequest(
            owner="APP", object_name="A", column_name="STATUS", sampling="exclude"
        )
    )
    detail = service.get_schema_object("APP", "A")
    assert detail and not detail.table.columns[0].sample_values
    with pytest.raises(RuntimeError, match="採取中"):
        repository.apply_schema_refresh(
            catalog=stale_catalog,
            manifest=stale_manifest,
            changed_keys={("APP", "A")},
            deleted_keys=set(),
            expected_version=version,
        )
    job = service.start_schema_refresh_job(dispatch=False)
    service._run_schema_refresh_job(job.job_id)  # noqa: SLF001
    detail = service.get_schema_object("APP", "A")
    assert detail and detail.table.columns[0].profile
    assert detail.table.columns[0].profile.sampling == "excluded"


def test_snapshot_rule_change_preserves_catalog_and_survives_reload() -> None:
    service = _service(_orders(), _profiling_table("B"))
    before = service.get_catalog()
    service.save_schema_sampling_rule(
        SchemaSamplingRuleRequest(
            owner="APP", object_name="ORDERS", column_name="STATUS", sampling="exclude"
        )
    )
    restored = Nl2SqlService(store=service._store)  # noqa: SLF001
    assert [t.table_name for t in restored.get_catalog().tables] == [
        t.table_name for t in before.tables
    ]
    detail = restored.get_schema_object("APP", "ORDERS")
    assert (
        detail
        and not next(c for c in detail.table.columns if c.column_name == "STATUS").sample_values
    )
    assert restored._schema_sampling_rules()[("APP", "ORDERS", "STATUS")] == "exclude"  # noqa: SLF001


def test_sampling_rules_handle_long_keys_and_multiple_pages() -> None:
    name = "A" * 125
    table = _profiling_table(name)
    catalog = SchemaCatalog(refreshed_at="next", tables=[table])
    adapter = _ProfilingRefreshAdapter({("APP", name): "v1"}, catalog)
    service, repo = _profiling_service(adapter)
    repo.apply_schema_refresh(
        catalog=catalog,
        manifest={("APP", name): "v1"},
        changed_keys={("APP", name)},
        deleted_keys=set(),
    )
    request = SchemaSamplingRuleRequest(
        owner="APP", object_name=name, column_name="STATUS", sampling="exclude"
    )
    service.save_schema_sampling_rule(request)
    for index in range(500):
        repo.put_document(
            "schema_sampling_rules",
            str(index),
            {
                "owner": "APP",
                "object_name": "B",
                "column_name": f"C{index}",
                "sampling": "exclude",
            },
        )
    assert service._schema_sampling_rules()[("APP", name, "STATUS")] == "exclude"  # noqa: SLF001
    assert all(
        len(key.encode()) <= 128
        for collection, key in repo._documents
        if collection == "schema_sampling_rules"
    )  # noqa: SLF001
    service.save_schema_sampling_rule(request.model_copy(update={"sampling": None}))
    assert ("APP", name, "STATUS") not in service._schema_sampling_rules()  # noqa: SLF001


def test_deepsec_hides_persisted_and_cached_samples_before_refresh(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    table = _profiling_table("A")
    table.columns[0].sample_values = ["synthetic"]
    table.columns[0].profile = _profile("sampled", complete=True)
    catalog = SchemaCatalog(refreshed_at="previous", tables=[table])
    adapter = _ProfilingRefreshAdapter({("APP", "A"): "v1"}, catalog)
    service, repo = _profiling_service(adapter)
    repo.apply_schema_refresh(
        catalog=catalog,
        manifest={("APP", "A"): "v1"},
        changed_keys={("APP", "A")},
        deleted_keys=set(),
    )
    old = service.get_schema_object("APP", "A")
    assert old and old.table.columns[0].sample_values
    assert service.get_catalog().tables[0].columns[0].sample_values
    monkeypatch.setattr(get_settings(), "oracle_deepsec_enabled", True)
    detail = service.get_schema_object("APP", "A")
    assert detail and not detail.table.columns[0].sample_values
    assert service.get_catalog().tables[0].columns[0].profile is None
    generated = service._generation_schema_catalog(  # noqa: SLF001
        Nl2SqlProfile(id="a", name="A", allowed_tables=["APP.A"]), AllowedObjects()
    )
    assert not generated.tables[0].columns[0].sample_values
    assert not service._profile_schema_catalog(catalog).tables[0].columns[0].sample_values  # noqa: SLF001
    assert not adapter.profiled_sql


def test_deepsec_management_samples_are_saved_separately_and_invalidated(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    class ManagementAdapter(_ProfilingRefreshAdapter):
        def profiling_query(self) -> Any:
            pytest.fail("管理の採取が actor の接続を使っています")

    catalog = SchemaCatalog(refreshed_at="next", tables=[_profiling_table("A")])
    adapter = ManagementAdapter({("APP", "A"): "v1"}, catalog)
    service, repo = _profiling_service(adapter)
    monkeypatch.setattr(get_settings(), "oracle_deepsec_enabled", True)
    [item] = service.load_metadata_inputs(MetadataInputsRequest(targets=_targets("A"))).objects
    status, email = item.columns
    assert status.sample_values
    assert not email.sample_values
    assert email.profile and email.profile.sampling == "pii"
    detail = repo.get_schema_object("APP", "A")
    assert detail is not None and not detail.table.profiled_at
    assert not service.get_catalog().tables[0].columns[0].sample_values
    [managed] = service.management_profile_tables([detail.table])
    assert managed.columns[0].sample_values == status.sample_values
    assert len(adapter.profiled_sql) == 1
    before = repo.get_catalog_head().catalog_version
    service.save_schema_sampling_rule(
        SchemaSamplingRuleRequest(
            owner="APP", object_name="A", column_name="STATUS", sampling="exclude"
        )
    )
    assert not service.management_profile_tables([detail.table])[0].columns[0].sample_values
    assert not repo.save_management_samples({"stale": {}}, expected_version=before)


def test_normal_refresh_and_management_sampling_do_not_share_values(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    class SeparateAdapter(_ProfilingRefreshAdapter):
        @contextmanager
        def management_profiling_query(self) -> Iterator[Any]:
            yield lambda sql: (_quoted_names(sql), [("management-only",)])

    monkeypatch.setattr(get_settings(), "oracle_deepsec_enabled", False)
    adapter = SeparateAdapter(
        {("APP", "A"): "v1"}, SchemaCatalog(refreshed_at="next", tables=[_profiling_table("A")])
    )
    service, repository = _profiling_service(adapter)
    [item] = service.load_metadata_inputs(MetadataInputsRequest(targets=_targets("A"))).objects
    assert item.columns[0].sample_values == ["management-only"]
    detail = repository.get_schema_object("APP", "A")
    assert detail and detail.table.columns[0].sample_values == ["STATUS-1", "STATUS-2"]
    [managed] = service.management_profile_tables([detail.table])
    assert managed.columns[0].sample_values == ["management-only"]


def test_management_cursor_uses_only_dedicated_connection(monkeypatch: pytest.MonkeyPatch) -> None:
    from unittest.mock import MagicMock

    adapter = OracleNl2SqlAdapter(get_settings())
    connection = MagicMock()
    connection.call_timeout = 100
    manager = MagicMock()
    manager.__enter__.return_value = connection
    monkeypatch.setattr(adapter, "connection", lambda: manager)
    monkeypatch.setattr(adapter, "user_data_connection", lambda **kwargs: pytest.fail("利用者接続"))
    with adapter.management_profiling_query() as query:
        query("SELECT 1 FROM DUAL")
        assert (
            connection.call_timeout
            == get_settings().nl2sql_schema_profiling_query_timeout_seconds * 1000
        )
    connection.cursor.return_value.__enter__.return_value.execute.assert_called_once_with(
        "SELECT 1 FROM DUAL"
    )
    assert connection.call_timeout == 100


def test_rule_read_failure_prevents_sampling(monkeypatch: pytest.MonkeyPatch) -> None:
    table = _profiling_table("A")
    catalog = SchemaCatalog(refreshed_at="next", tables=[table])
    adapter = _ProfilingRefreshAdapter({("APP", "A"): "v1"}, catalog)
    service, repo = _profiling_service(adapter)

    def fail(*args: Any, **kwargs: Any) -> None:
        raise RuntimeError("読み込み失敗")

    monkeypatch.setattr(repo, "list_documents_page", fail)
    with pytest.raises(RuntimeError, match="読み込み失敗"):
        service._profile_schema_catalog(catalog)  # noqa: SLF001
    assert not adapter.profiled_sql


def test_select_ai_profile_passes_comments_annotations_and_constraints_by_default() -> None:
    config = ProfileSelectAiConfig()
    assert (config.comments, config.annotations, config.constraints) == (True, True, True)


def test_comment_generation_describes_only_undocumented_columns_from_catalog() -> None:
    ai = _StructuredAi(
        {
            "ColumnDescriptionResult": {
                "table_description": "注文の行",
                "descriptions": [
                    {"column_name": "STATUS", "description": "注文の状態"},
                    {"column_name": "CUST_EMAIL", "description": "連絡先"},
                ],
            }
        }
    )
    service = _service(_orders(), ai=ai)

    result = service.generate_comment_sql(
        MetadataSqlGenerateRequest(targets=_targets("ORDERS"), extra_text="英語の略語を開く")
    )

    assert result.source == "oci_enterprise_ai" and result.fallback is False
    assert result.sql.splitlines() == [
        'COMMENT ON TABLE "APP"."ORDERS" IS \'注文の行\';',
        'COMMENT ON COLUMN "APP"."ORDERS"."STATUS" IS \'注文の状態\';',
        'COMMENT ON COLUMN "APP"."ORDERS"."CUST_EMAIL" IS \'連絡先\';',
    ]
    [call] = ai.calls
    assert "値の例: NEW, CLOSED" in call["prompt"]
    # コメントのある列は送らず、個人情報の列の値は送らない。
    assert "ORDER_ID" not in call["prompt"]
    assert "example.invalid" not in call["prompt"]
    assert "英語の略語を開く" in call["context"]


def test_metadata_sql_uses_oracle_view_and_materialized_view_syntax() -> None:
    def objects(comment: str) -> list[SchemaTable]:
        return [
            SchemaTable(
                owner="APP",
                table_name=name,
                logical_name=name,
                table_type=table_type,
                comment=comment,
                columns=[_column("SALES_ID", comment=comment and "売上ID")],
            )
            for name, table_type in (("SALES_V", "view"), ("SALES_MV", "materialized view"))
        ]

    targets = _targets("SALES_V", "SALES_MV", object_type="view")
    comments = _service(*objects("")).generate_comment_sql(
        MetadataSqlGenerateRequest(targets=targets)
    )
    annotations = _service(*objects("売上")).generate_annotation_sql(
        MetadataSqlGenerateRequest(targets=targets)
    )

    assert comments.source == "deterministic"
    assert any("OCI Enterprise AI が未設定" in warning for warning in comments.warnings)
    assert 'COMMENT ON TABLE "APP"."SALES_V"' in comments.sql
    assert 'COMMENT ON MATERIALIZED VIEW "APP"."SALES_MV"' in comments.sql
    assert "COMMENT ON VIEW" not in comments.sql
    assert annotations.sql.splitlines() == [
        'ALTER MATERIALIZED VIEW "APP"."SALES_MV" ANNOTATIONS '
        "(ADD OR REPLACE \"DESCRIPTION\" '売上');",
        'ALTER VIEW "APP"."SALES_V" ANNOTATIONS (ADD OR REPLACE "DESCRIPTION" \'売上\');',
        'ALTER VIEW "APP"."SALES_V" MODIFY ("SALES_ID" ANNOTATIONS '
        "(ADD OR REPLACE \"DESCRIPTION\" '売上ID'));",
    ]


def test_annotation_generation_builds_owner_qualified_sql_and_reports_overwrites() -> None:
    ai = _StructuredAi(
        {
            "ColumnDescriptionResult": {
                "table_description": "注文の行",
                "descriptions": [{"column_name": "STATUS", "description": "注文の状態"}],
            },
            "AnnotationTermsResult": {
                "table_aliases": ["受注"],
                "columns": [{"column_name": "STATUS", "aliases": ["状態"], "units": ""}],
            },
        }
    )
    service = _service(_orders(), ai=ai)

    result = service.generate_annotation_sql(
        MetadataSqlGenerateRequest(targets=[{"owner": "APP", "object_name": "ORDERS"}])
    )

    assert result.source == "oci_enterprise_ai" and result.fallback is False
    assert result.sql.splitlines()[0] == (
        'ALTER TABLE "APP"."ORDERS" ANNOTATIONS (ADD OR REPLACE "DESCRIPTION" \'注文の行\', '
        "ADD OR REPLACE \"ALIASES\" '受注');"
    )
    assert "ADD OR REPLACE \"VALUES\" 'NEW, CLOSED'" in result.sql
    assert "Join with CUSTOMERS.CUSTOMER_ID." in result.sql
    assert [item.proposed_value for item in result.annotation_overwrites] == ["受注"]
    assert any("1 件上書き" in warning for warning in result.warnings)
    # 同義語・単位の段には、ドメインの列を入れない。
    terms_call = next(call for call in ai.calls if call["name"] == "AnnotationTermsResult")
    assert "STATUS" in terms_call["prompt"] and "REGION_CODE" not in terms_call["prompt"]


def test_metadata_generation_falls_back_per_table_with_reason_and_detail() -> None:
    def describe(prompt: str) -> Any:
        if "表: APP.B_TABLE" in prompt:
            return EnterpriseAiError("synthetic incomplete", code="incomplete")
        return {"table_description": "AI の表", "descriptions": []}

    tables = [
        SchemaTable(
            owner="APP",
            table_name=name,
            logical_name=name,
            columns=[_column("ID", comment="ID の説明")],
        )
        for name in ("A_TABLE", "B_TABLE")
    ]
    service = _service(*tables, ai=_StructuredAi({"ColumnDescriptionResult": describe}))

    partial = service.generate_comment_sql(
        MetadataSqlGenerateRequest(targets=_targets("B_TABLE", "A_TABLE"))
    )
    assert partial.source == "oci_enterprise_ai"
    assert partial.sql.splitlines() == [
        'COMMENT ON TABLE "APP"."A_TABLE" IS \'AI の表\';',
        'COMMENT ON TABLE "APP"."B_TABLE" IS \'B_TABLE\';',
    ]
    assert partial.fallback is True
    assert partial.fallback_objects == ["APP.B_TABLE"]
    assert partial.fallback_reason
    assert partial.fallback_detail.startswith("APP.B_TABLE: ")

    service._enterprise_ai_client = _StructuredAi(  # type: ignore[assignment]  # noqa: SLF001
        {"ColumnDescriptionResult": EnterpriseAiError("x", code="incomplete")}
    )
    failed = service.generate_annotation_sql(
        MetadataSqlGenerateRequest(targets=_targets("A_TABLE"))
    )
    assert failed.source == "deterministic"
    assert failed.fallback is True and failed.fallback_objects == []
    assert "ADD OR REPLACE \"DESCRIPTION\" 'ID の説明'" in failed.sql


def test_generated_metadata_sql_keeps_the_ora_11548_guard() -> None:
    service = _service()
    with pytest.raises(ValueError, match="ORA-11548"):
        service._checked_metadata_sql(  # noqa: SLF001
            ['ALTER TABLE "APP"."T1" ANNOTATIONS (ADD COMMENT \'説明\');'], "annotation_sql"
        )
    assert (
        service._checked_metadata_sql(  # noqa: SLF001
            ['ALTER TABLE "APP"."T1" ANNOTATIONS (ADD "COMMENT" \'説明\');'], "annotation_sql"
        )
        == 'ALTER TABLE "APP"."T1" ANNOTATIONS (ADD "COMMENT" \'説明\');'
    )


# --- ドメイン --------------------------------------------------------------------------------


def _domain_tables(*, customer_domain: str = "") -> list[SchemaTable]:
    return [
        SchemaTable(
            owner="APP",
            table_name="SALES",
            logical_name="SALES",
            comment="売上",
            columns=[
                _column("SALES_ID", comment="売上ID"),
                _column("CUSTOMER_ID", comment="顧客ID", domain=customer_domain),
                _column(
                    "STATUS",
                    "VARCHAR2(10)",
                    comment="売上状態",
                    values=["NEW", "CLOSED"],
                    profile=_profile(complete=True),
                ),
                _column("REGION", "VARCHAR2(20 CHAR)", comment="O'Brien 地域"),
            ],
        ),
        SchemaTable(
            owner="APP",
            table_name="CUSTOMERS",
            logical_name="CUSTOMERS",
            comment="顧客",
            columns=[
                _column("CUSTOMER_ID", comment="顧客ID", domain=customer_domain),
                _column(
                    "STATUS",
                    "VARCHAR2(20)",
                    comment="顧客状態",
                    values=["NEW", "HOLD"],
                    profile=_profile(complete=True),
                ),
                _column("REGION", "VARCHAR2(20 CHAR)", comment="地域"),
            ],
        ),
        SchemaTable(
            owner="APP",
            table_name="SALES_V",
            logical_name="SALES_V",
            table_type="view",
            columns=[_column("CUSTOMER_ID", comment="顧客ID")],
        ),
    ]


_DOMAIN_TARGETS = [
    {"object_name": "SALES", "object_type": "table"},
    {"object_name": "CUSTOMERS", "object_type": "table"},
    {"object_name": "SALES_V", "object_type": "view"},
]

_INVENTORY = DomainDefinition.model_validate(
    {
        "owner": "APP",
        "name": "CUSTOMER_ID_D",
        "domain_type": "single",
        "data_type": "NUMBER(10)",
        "strict": True,
        "nullable": False,
        "constraints": ["VALUE > 0"],
        "annotations": [{"name": "DESCRIPTION", "value": "顧客の番号"}],
        "columns": [
            {"owner": "APP", "table_name": "CUSTOMERS", "column_name": "CUSTOMER_ID"},
            {"owner": "APP", "table_name": "ORDERS", "column_name": "CUSTOMER_ID"},
            {"owner": "APP", "table_name": "SALES", "column_name": "CUSTOMER_ID"},
        ],
    }
)


def test_deterministic_domain_create_groups_shared_columns_and_skips_existing_domains() -> None:
    service = _service(*_domain_tables())

    result = service.generate_domain_sql(MetadataSqlGenerateRequest(targets=_DOMAIN_TARGETS))

    assert result.source == "deterministic"
    assert result.sql.splitlines() == [
        'CREATE DOMAIN IF NOT EXISTS "APP"."CUSTOMER_ID_D" AS NUMBER '
        "ANNOTATIONS (\"DESCRIPTION\" '顧客ID');",
        'ALTER TABLE "APP"."CUSTOMERS" MODIFY ("CUSTOMER_ID") ADD DOMAIN "APP"."CUSTOMER_ID_D";',
        'ALTER TABLE "APP"."SALES" MODIFY ("CUSTOMER_ID") ADD DOMAIN "APP"."CUSTOMER_ID_D";',
        'CREATE DOMAIN IF NOT EXISTS "APP"."REGION_D" AS VARCHAR2(20 CHAR) '
        "ANNOTATIONS (\"DESCRIPTION\" '地域');",
        'ALTER TABLE "APP"."CUSTOMERS" MODIFY ("REGION") ADD DOMAIN "APP"."REGION_D";',
        'ALTER TABLE "APP"."SALES" MODIFY ("REGION") ADD DOMAIN "APP"."REGION_D";',
    ]
    # 型の違う同名列・1 つの表だけの列・ビューの列は候補にしない。
    assert "STATUS" not in result.sql and "SALES_ID" not in result.sql
    assert "SALES_V" not in result.sql
    assert any("Enterprise AI が未設定" in warning for warning in result.warnings)

    with_domain = _service(*_domain_tables(customer_domain="APP.CUSTOMER_ID_D"))
    skipped = with_domain.generate_domain_sql(MetadataSqlGenerateRequest(targets=_DOMAIN_TARGETS))
    assert "CUSTOMER_ID_D" not in skipped.sql
    assert 'CREATE DOMAIN IF NOT EXISTS "APP"."REGION_D"' in skipped.sql
    assert any(
        "既にドメインが付いた列" in warning and "APP.SALES.CUSTOMER_ID" in warning
        for warning in skipped.warnings
    )


def test_domain_generation_builds_ai_proposals_and_falls_back_on_failure() -> None:
    ai = _StructuredAi(
        {
            "DomainProposalResult": {
                "domains": [
                    {
                        "name": "STATUS_D",
                        "description": "注文と顧客の状態",
                        "aliases": ["状態"],
                        "units": "",
                        "columns": [
                            {"table_name": "APP.SALES", "column_name": "STATUS"},
                            {"table_name": "APP.CUSTOMERS", "column_name": "STATUS"},
                            {"table_name": "APP.SALES_V", "column_name": "CUSTOMER_ID"},
                        ],
                        "restrict_to_observed_values": True,
                    }
                ]
            }
        }
    )
    service = _service(*_domain_tables(), ai=ai)

    result = service.generate_domain_sql(MetadataSqlGenerateRequest(targets=_DOMAIN_TARGETS))

    assert result.source == "oci_enterprise_ai"
    assert result.sql.splitlines() == [
        'CREATE DOMAIN IF NOT EXISTS "APP"."STATUS_D" AS VARCHAR2(10) '
        "CONSTRAINT CHECK (VALUE IN ('NEW', 'CLOSED', 'HOLD')) "
        "ANNOTATIONS (\"DESCRIPTION\" '注文と顧客の状態', \"ALIASES\" '状態', "
        "\"VALUES\" 'NEW, CLOSED, HOLD');",
        'ALTER TABLE "APP"."CUSTOMERS" MODIFY ("STATUS") ADD DOMAIN "APP"."STATUS_D";',
        'ALTER TABLE "APP"."SALES" MODIFY ("STATUS") ADD DOMAIN "APP"."STATUS_D";',
    ]
    # ビューは案の入力に入れない。
    assert "表: APP.SALES_V" not in ai.calls[0]["prompt"]

    service._enterprise_ai_client = _StructuredAi(  # type: ignore[assignment]  # noqa: SLF001
        {"DomainProposalResult": EnterpriseAiError("x", code="incomplete")}
    )
    fallback = service.generate_domain_sql(MetadataSqlGenerateRequest(targets=_DOMAIN_TARGETS))
    assert fallback.source == "deterministic"
    assert fallback.fallback is True and fallback.fallback_reason
    assert 'CREATE DOMAIN IF NOT EXISTS "APP"."CUSTOMER_ID_D"' in fallback.sql


def test_domain_update_rebuild_and_delete_use_the_inventory() -> None:
    tables = _domain_tables(customer_domain="APP.CUSTOMER_ID_D")
    service = _service(*tables)

    def generate(operation: str, inventory: DomainDefinition | None = _INVENTORY) -> Any:
        return service.generate_domain_sql(
            MetadataSqlGenerateRequest(
                targets=_DOMAIN_TARGETS,
                operation=operation,
                domains=[inventory] if inventory else [],
            )
        )

    update = generate("update")
    assert update.sql == (
        'ALTER DOMAIN "APP"."CUSTOMER_ID_D" ANNOTATIONS (ADD OR REPLACE "DESCRIPTION" \'顧客ID\');'
    )
    assert any("再作成を使ってください" in warning for warning in update.warnings)

    # 再作成と削除は AI を設定していても使わない。
    ai = _StructuredAi({})
    service._enterprise_ai_client = ai  # type: ignore[assignment]  # noqa: SLF001
    rebuild = generate("rebuild")
    assert rebuild.sql.splitlines() == [
        'DROP DOMAIN "APP"."CUSTOMER_ID_D" FORCE;',
        'CREATE DOMAIN "APP"."CUSTOMER_ID_D" AS NUMBER(10) STRICT NOT NULL '
        "CONSTRAINT CHECK (VALUE > 0) ANNOTATIONS (\"DESCRIPTION\" '顧客の番号');",
        'ALTER TABLE "APP"."CUSTOMERS" MODIFY ("CUSTOMER_ID") ADD DOMAIN "APP"."CUSTOMER_ID_D";',
        'ALTER TABLE "APP"."ORDERS" MODIFY ("CUSTOMER_ID") ADD DOMAIN "APP"."CUSTOMER_ID_D";',
        'ALTER TABLE "APP"."SALES" MODIFY ("CUSTOMER_ID") ADD DOMAIN "APP"."CUSTOMER_ID_D";',
    ]
    assert any("選択外の列 APP.ORDERS.CUSTOMER_ID" in warning for warning in rebuild.warnings)

    delete = generate("delete")
    assert delete.sql.splitlines() == [
        'ALTER TABLE "APP"."CUSTOMERS" MODIFY ("CUSTOMER_ID") DROP DOMAIN;',
        'ALTER TABLE "APP"."SALES" MODIFY ("CUSTOMER_ID") DROP DOMAIN;',
    ]
    assert any("他の列(APP.ORDERS.CUSTOMER_ID)で使用中" in warning for warning in delete.warnings)
    assert ai.calls == []

    only_selected = _INVENTORY.model_copy(update={"columns": _INVENTORY.columns[::2]})
    assert generate("delete", only_selected).sql.splitlines()[-1] == (
        'DROP DOMAIN "APP"."CUSTOMER_ID_D";'
    )
    blind = generate("delete", None)
    assert "DROP DOMAIN;" in blind.sql and 'DROP DOMAIN "APP"' not in blind.sql
    assert any("関連付け先を取得できない" in warning for warning in blind.warnings)


def test_domain_update_with_ai_builds_alter_domain_from_terms() -> None:
    ai = _StructuredAi(
        {
            "DomainTermsResult": {
                "domains": [
                    {
                        "domain_name": "APP.CUSTOMER_ID_D",
                        "description": "顧客を表す番号",
                        "aliases": ["顧客番号", "customer id"],
                        "units": "",
                    },
                    {"domain_name": "APP.UNKNOWN_D", "description": "選んでいない"},
                ]
            }
        }
    )
    service = _service(*_domain_tables(customer_domain="APP.CUSTOMER_ID_D"), ai=ai)

    result = service.generate_domain_sql(
        MetadataSqlGenerateRequest(
            targets=_DOMAIN_TARGETS, operation="update", domains=[_INVENTORY]
        )
    )

    assert result.source == "oci_enterprise_ai"
    assert result.sql == (
        'ALTER DOMAIN "APP"."CUSTOMER_ID_D" ANNOTATIONS '
        "(ADD OR REPLACE \"DESCRIPTION\" '顧客を表す番号', "
        "ADD OR REPLACE \"ALIASES\" '顧客番号, customer id');"
    )
    assert "ドメイン: APP.CUSTOMER_ID_D" in ai.calls[0]["prompt"]


def test_profiling_error_is_kept_when_the_connection_is_lost() -> None:
    """採取の途中で接続が切れたら、時間の上限を戻さず、元の失敗を返す（#7649）。"""

    class Lost:
        thin = True
        call_timeout = 7
        alive = True

        def is_healthy(self) -> bool:
            return self.alive

        def cursor(self) -> Any:
            cursor = MagicMock()
            cursor.__enter__.return_value.execute.side_effect = self.lose
            cursor.__exit__.return_value = False
            return cursor

        def lose(self, _sql: str) -> None:
            self.alive = False
            raise RuntimeError("DPY-4011")

    connection = Lost()
    adapter = OracleNl2SqlAdapter(get_settings())
    with (
        pytest.raises(RuntimeError, match="DPY-4011"),
        adapter._profiling_cursor(connection) as query,
    ):
        query("SELECT 1 FROM DUAL")
    assert connection.call_timeout != 7
