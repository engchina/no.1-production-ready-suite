"""コメント・アノテーション・ドメインの生成の出力の量と fallback の理由（#1719）。"""

from __future__ import annotations

from pr_system_settings.enterprise_ai_errors import EnterpriseAiIncomplete

from app.features.nl2sql.enterprise_ai_client import EnterpriseAiDirectError
from app.features.nl2sql.metadata_sql_batches import (
    metadata_fallback_reason,
    metadata_sql_output_tokens,
)


def test_output_tokens_grow_with_columns() -> None:
    assert metadata_sql_output_tokens(1, 10) < metadata_sql_output_tokens(10, 100)


def test_fallback_reason_names_output_limit() -> None:
    error = EnterpriseAiDirectError(
        "未完了",
        code="incomplete",
        incomplete=EnterpriseAiIncomplete(status="incomplete", reason="max_output_tokens"),
    )
    assert "出力の上限（tokens）" in metadata_fallback_reason(error)
    assert "SQL をそのまま使えません" in metadata_fallback_reason(ValueError("x"))
