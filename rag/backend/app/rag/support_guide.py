"""業務ガイド（SupportGuide。#1237・#7229）の公開の前の検証と内容の指紋。

形は ``SupportGuideContent`` が確かめる。ここでは、公開に要る項目・id の重複・「この場合だけ」の
参照先と、参照する文書が検索・回答プロファイルのナレッジベースにあり索引済みかを確かめる。
問題は利用者に見せる文で返す。
"""

from __future__ import annotations

import hashlib
import json
from collections.abc import Awaitable, Callable

from app.schemas.support_guide import SupportGuideContent


def content_sha256(content: SupportGuideContent) -> str:
    """内容の指紋（キーの順を固定した JSON の sha256）。"""
    payload = json.dumps(
        content.model_dump(mode="json"), ensure_ascii=False, sort_keys=True, separators=(",", ":")
    )
    return hashlib.sha256(payload.encode("utf-8")).hexdigest()


def validate_content(content: SupportGuideContent) -> list[str]:
    """公開できない理由（文書の参照は確かめない）。無ければ空。"""
    issues: list[str] = []
    if not content.when_to_use:
        issues.append("「どんなときに使うか」を入れてください。")
    if not content.steps:
        issues.append("手順を 1 つ以上入れてください。")
    options = {
        question.id: {option.id for option in question.options} for question in content.questions
    }
    if len(options) != len(content.questions) or any(
        len(options[question.id]) != len(question.options) for question in content.questions
    ):
        issues.append("利用者への確認の id が重複しています。")
    if len({step.id for step in content.steps}) != len(content.steps):
        issues.append("手順の id が重複しています。")
    issues.extend(
        f"手順 {number} の「この場合だけ」が、利用者への確認の選択肢にありません。"
        for number, step in enumerate(content.steps, start=1)
        if any(case.option_id not in options.get(case.question_id, set()) for case in step.cases)
    )
    return issues


DocumentLookup = Callable[[str], Awaitable[str | None]]


async def reference_issues(content: SupportGuideContent, lookup: DocumentLookup) -> list[str]:
    """手順の資料のうち使えないもの（公開の前だけ）。

    ``lookup`` は文書 ID から問題（見つからない・プロファイルの対象外・索引前など）の説明を返し、
    使えれば None を返す。
    """
    problems: dict[str, str | None] = {}
    issues: list[str] = []
    for number, step in enumerate(content.steps, start=1):
        for reference in step.references:
            if reference.document_id not in problems:
                problems[reference.document_id] = await lookup(reference.document_id)
            if problem := problems[reference.document_id]:
                name = reference.title or reference.document_id
                issues.append(f"手順 {number} の資料「{name}」: {problem}")
    return issues
