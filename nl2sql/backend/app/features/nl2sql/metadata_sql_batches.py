"""コメント・アノテーション・ドメインの生成の出力の量と、fallback の理由（#1719）。

表・列が多いと 1 回の Structured Outputs の応答が大きくなり、推論のあるモデルは推論の token も
出力の上限に数えるため未完了（`incomplete` / `max_output_tokens`）になりやすい。生成は表ごと・
15 列ずつ呼ぶ（#6355。`db_profiling.column_descriptions`）。
"""

from __future__ import annotations

from .enterprise_ai_client import (
    EnterpriseAiDirectError,
    enterprise_ai_configuration_failure_message,
)

# 同時に呼ぶ組の数は設定 `NL2SQL_METADATA_SQL_CONCURRENCY`（既定 4。#2004）。
# 機能が要る出力の量の見積もり（推論の余地 + 列ごとの本文）。送る上限は共通の
# `enterprise_ai_output_token_budget` で既定（32768）を下回らず、モデルの上限で抑える。
METADATA_SQL_OUTPUT_TOKENS_BASE = 8192
METADATA_SQL_OUTPUT_TOKENS_PER_COLUMN = 200
METADATA_SQL_OUTPUT_TOKENS_PER_OBJECT = 400


def metadata_sql_output_tokens(object_count: int, column_count: int) -> int:
    """組の出力の量の見積もり（`max_output_tokens` の要る量。共通の既定を下回らない）。"""
    return (
        METADATA_SQL_OUTPUT_TOKENS_BASE
        + METADATA_SQL_OUTPUT_TOKENS_PER_OBJECT * max(0, object_count)
        + METADATA_SQL_OUTPUT_TOKENS_PER_COLUMN * max(0, column_count)
    )


def metadata_fallback_reason(exc: BaseException) -> str:
    """AI で作れずに規則ベースの SQL にしたときの、利用者向けの理由（1 文。詳細は別に出す）。"""
    if isinstance(exc, EnterpriseAiDirectError):
        if exc.incomplete is not None and exc.incomplete.output_limit_reached:
            return (
                "OCI Enterprise AI の応答が出力の上限に達して未完了でした。"
                "システム設定 › モデル で既定のテキストモデルの「出力の上限（tokens）」を"
                "大きくするか、対象の表を減らしてやり直してください。"
            )
        if exc.code == "incomplete":
            return "OCI Enterprise AI の応答が未完了でした。時間をおいてやり直してください。"
        if exc.configuration_error:
            return (
                "OCI Enterprise AI の呼び出しが設定の誤りで失敗しました"
                "（時間をおいても直りません）。"
            )
        if exc.code == "timeout":
            return (
                "OCI Enterprise AI の応答が時間内に返りませんでした。"
                "時間をおいてやり直してください。"
            )
        return "OCI Enterprise AI の呼び出しに失敗しました。時間をおいてやり直してください。"
    return "OCI Enterprise AI が返した SQL をそのまま使えませんでした。"


def metadata_fallback_detail(exc: BaseException) -> str:
    """「詳細」に出す文（失敗の元の文。設定の誤りは確かめる所も。secret は含まない）。"""
    if isinstance(exc, EnterpriseAiDirectError) and exc.configuration_error:
        return enterprise_ai_configuration_failure_message(exc, "")
    return str(exc) or type(exc).__name__
