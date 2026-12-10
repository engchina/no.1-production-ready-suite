# SPDX-FileCopyrightText: Copyright (c) 2026, NVIDIA CORPORATION & AFFILIATES.
# All rights reserved.
# SPDX-License-Identifier: Apache-2.0
#
# NVIDIA/auto-ontology（コミット 7070611）の auto_ontology/pii_detection/detector.py を写し、
# 変更した（Production Ready NL2SQL #6355）。変更点:
# - langchain の client をやめ、LLM の呼び出しを呼び出し側が渡す関数（この repo の
#   `call_with_model_purpose` と構造化出力の Enterprise AI の client）に差し替えた。
# - 判定の指示（SYSTEM_PROMPT）を日本語に訳し、この repo の書式（`## Step N:`）にした。
# - 並行の実行（ThreadPoolExecutor と PII_LLM_MAX_WORKERS）を外した（呼び出し側の上限つきの
#   実行器が並行の数を決める）。規則を先に当て、決まらない列だけ LLM に聞く順と、
#   「迷ったら個人情報とする」の扱い（review → pii）は同じ。
# 出典と license は同じディレクトリの NOTICE と LICENSE。

"""Rules-first PII detection with a configured LLM fallback."""

from __future__ import annotations

import json
import logging
from collections.abc import Callable, Iterable

from pydantic import BaseModel, ConfigDict, Field, field_validator

from .pii_rules import ColumnInput, PiiDecision, PiiStatus, evaluate_rules

logger = logging.getLogger(__name__)

SYSTEM_PROMPT = """\
## Step 1: 列が個人情報かを判定する

データベースの列が個人を特定できる情報（個人情報。PII）かを判定する。列名・表名・説明を合わせて読む。

- 個人情報は、それだけで個人を特定できる情報か、ほかのデータと組み合わせると個人を特定できる情報。
- 業務・製品・集計の情報は個人情報としない。
- 文脈が足りない、または個人情報か迷うときは "pii" とする（"review" にしない）。

## Step 2: 判定を返す

status・category・confidence・reason を必ず返す。reason は短い説明 1 文にし、
考えた過程は書かない。"""


class PiiResponse(BaseModel):
    """Strict structured output expected from the configured project LLM."""

    model_config = ConfigDict(extra="forbid")

    status: PiiStatus = Field(description="pii / not_pii / review のどれか")
    category: str = Field(
        default="", description="個人情報の種類（短い snake_case）。個人情報でなければ空"
    )
    confidence: float = Field(default=0.0, ge=0.0, le=1.0, description="確信度（0〜1）")
    reason: str = Field(default="", description="短い説明 1 文")

    @field_validator("reason")
    @classmethod
    def _strip_reason(cls, value: str) -> str:
        return value.strip()


# (system_prompt, prompt) を受け、構造化出力の JSON の文字列を返す関数。
GenerateJson = Callable[[str, str], str]


class LlmPiiClassifier:
    """Classify uncertain columns with the project LLM (metadata only)."""

    def __init__(self, generate: GenerateJson) -> None:
        self._generate = generate

    def classify(self, column: ColumnInput) -> PiiDecision:
        """Classify one column using metadata only, never sampled values."""

        payload = {
            "column_name": column.column_name,
            "table_name": column.table_name,
            "description": column.description,
        }
        raw = self._generate(SYSTEM_PROMPT, json.dumps(payload, ensure_ascii=False))
        response = PiiResponse.model_validate_json(raw)

        category = response.category or None
        status = response.status
        confidence = response.confidence
        if status is PiiStatus.REVIEW:
            status = PiiStatus.PII
            confidence = 1.0
        if status is PiiStatus.PII and not category:
            category = "other"

        return PiiDecision(
            status=status,
            category=category,
            confidence=confidence,
            reason=response.reason or f"LLM classified the column as {status.value}.",
            source="llm",
        )


class PiiDetector:
    """Classify columns deterministically before consulting an LLM backend."""

    def __init__(self, backend: LlmPiiClassifier | None = None) -> None:
        self._backend = backend

    def detect(self, column: ColumnInput) -> PiiDecision:
        """Classify one column without allowing backend failures to escape."""

        rule_decision = evaluate_rules(column)
        if rule_decision is not None:
            return rule_decision

        if self._backend is None:
            return PiiDecision(
                status=PiiStatus.REVIEW,
                category=None,
                confidence=0.0,
                reason="No deterministic rule matched and no classifier is configured.",
                source="fallback",
            )

        try:
            return self._backend.classify(column)
        except Exception as error:
            logger.warning(
                "pii_classifier_failed",
                extra={"error_code": type(error).__name__},
            )
            return PiiDecision(
                status=PiiStatus.REVIEW,
                category=None,
                confidence=0.0,
                reason=f"Classifier failed: {type(error).__name__}.",
                source="fallback",
            )

    def detect_many(self, columns: Iterable[ColumnInput]) -> list[tuple[ColumnInput, PiiDecision]]:
        """Classify columns while deduplicating identical metadata."""

        requested = list(columns)
        unique = list(dict.fromkeys(requested))
        decisions = {column: self.detect(column) for column in unique}
        return [(column, decisions[column]) for column in requested]
