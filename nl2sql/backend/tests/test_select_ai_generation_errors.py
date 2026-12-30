"""Select AI の失敗の扱いの回帰テスト。

oracle runtime では、Select AI の失敗を質問を無視したテンプレートの SQL で埋めない。
local / CI の deterministic runtime は、テンプレートの SQL でデモできる。
"""

from __future__ import annotations

from collections.abc import Callable
from typing import Any, cast

import pytest

from app.features.nl2sql.models import (
    AllowedObjects,
    SchemaCatalog,
    SchemaColumn,
    SchemaTable,
)
from app.features.nl2sql.oracle_adapter import OracleAdapterError
from app.features.nl2sql.service import Nl2SqlService
from app.features.nl2sql.store import MemoryNl2SqlStore


def _catalog() -> SchemaCatalog:
    # deterministic runtime のテンプレート SQL / mock 実行は 4 列以上の表を前提にする。
    return SchemaCatalog(
        refreshed_at="2026-09-02T00:00:00+00:00",
        schema_fingerprint="engine-fallback-v1",
        current_owner="APP",
        tables=[
            SchemaTable(
                owner="APP",
                table_name="EMPLOYEE",
                logical_name="社員",
                columns=[
                    SchemaColumn(
                        column_name="EMPLOYEE_ID",
                        logical_name="社員 ID",
                        data_type="NUMBER",
                        nullable=False,
                    ),
                    SchemaColumn(
                        column_name="EMPLOYEE_NAME", logical_name="社員名", data_type="VARCHAR2"
                    ),
                    SchemaColumn(column_name="SALARY", logical_name="給与", data_type="NUMBER"),
                    SchemaColumn(column_name="HIRED_AT", logical_name="入社日", data_type="DATE"),
                ],
            )
        ],
    )


def _oracle_runtime_service(
    monkeypatch: pytest.MonkeyPatch, generate: Callable[..., str]
) -> Nl2SqlService:
    """Select AI の呼び出しを差し替えた oracle runtime 相当の service。"""

    service = Nl2SqlService(store=MemoryNl2SqlStore())
    service._catalog = _catalog()
    # Select AI が失敗しても Enterprise AI へ切り替えない（#1684）。触ると属性エラーになる。
    service._enterprise_ai_client = cast(Any, object())
    monkeypatch.setattr(service, "_use_oracle_runtime", lambda: True)
    monkeypatch.setattr(service, "_assert_select_ai_scope_ready", lambda _profile: None)
    monkeypatch.setattr(service._oracle_adapter, "generate_select_ai_sql", generate)
    return service


def _generate(service: Nl2SqlService) -> Any:
    return service._generate_sql(
        "社員一覧を確認したい", service.get_profile(None), AllowedObjects(), 10
    )


def test_select_ai_failure_is_an_error_in_oracle_runtime(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def down(**_kwargs: Any) -> str:
        raise OracleAdapterError("Select AI: ORA-20000 profile unavailable")

    service = _oracle_runtime_service(monkeypatch, down)

    # テンプレートの SQL を成功の結果として返さない。
    with pytest.raises(RuntimeError, match="ORA-20000"):
        _generate(service)


@pytest.mark.parametrize("evaluation", [False, True])
def test_native_limit_error_guides_manual_sync_without_retry(
    monkeypatch: pytest.MonkeyPatch, evaluation: bool
) -> None:
    # D-6366: 既定値を保ち、未知の上限は管理者が判断する。
    calls = 0

    def rejected(**_kwargs: Any) -> str:
        nonlocal calls
        calls += 1
        raise RuntimeError(
            "ORA-20400: Request failed with status HTTP 400 - Error response - "
            """{"message":"Invalid 'maxTokens': Value is greater than maximum: 4096"}"""
        )

    service = _oracle_runtime_service(monkeypatch, rejected)
    monkeypatch.setattr(service, "quality_evaluation_readiness", lambda *_a, **_k: (True, ""))
    with pytest.raises(RuntimeError, match="4096 トークン.*Max Tokens.*Oracle 反映"):
        if evaluation:
            service.generate_sql_strict_for_quality_evaluation(
                question="合計は何件ですか", profile_id="default"
            )
        else:
            _generate(service)
    assert calls == 1


def test_deterministic_runtime_keeps_template_sql_for_demo() -> None:
    service = Nl2SqlService(store=MemoryNl2SqlStore())
    service._catalog = _catalog()

    # local/CI では Oracle を呼ばずにテンプレート SQL でデモできる。
    assert _generate(service).generated_sql.upper().startswith("SELECT")
