"""Run の回答の根拠を読む関数（MCP の応答と、会話の書き出しで共通）。"""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any

from app.features.agent.answer_evidence import ANSWER_EVIDENCE_KIND, answer_evidence
from app.features.agent.runtime import RunState, run_answer_text


def saved_answer_evidence(run: RunState) -> Mapping[str, Any] | None:
    """Run の回答の根拠の成果物（`answer_evidence`。#2328）。停止・失敗した Run などは無い。"""
    for artifact in reversed(run.artifacts):
        if artifact.kind == ANSWER_EVIDENCE_KIND and isinstance(artifact.content, dict):
            return artifact.content
    return None


def run_evidence(run: RunState) -> Mapping[str, Any]:
    """Run の回答の根拠。成果物が無ければ同じ判定で作る（MCP の応答）。"""
    saved = saved_answer_evidence(run)
    if saved is not None:
        return saved
    return answer_evidence(run.steps, run_answer_text(run) or "")


def source_items(evidence: Mapping[str, Any]) -> list[Mapping[str, Any]]:
    """回答で引用した根拠（画面のチャットの「回答で引用」と同じ判定。#2328）。1 件も無ければ AI に
    渡した根拠の全件。同じ資料の根拠を続けて並べる（資料は初めて現れた順、資料の中は元の順）。
    """
    items = [item for item in evidence.get("items") or [] if isinstance(item, Mapping)]
    chosen = [item for item in items if item.get("cited") is True] or items
    order: dict[str, int] = {}
    for item in chosen:
        order.setdefault(_document_key(item), len(order))
    return sorted(chosen, key=lambda item: order[_document_key(item)])


def _document_key(item: Mapping[str, Any]) -> str:
    return str(item.get("document_id") or item.get("file_name") or "")


def evidence_location(locator: object) -> str:
    """シート・頁・章。"""
    if not isinstance(locator, Mapping):
        return ""
    parts: list[str] = []
    sheet = locator.get("sheet_name")
    if isinstance(sheet, str) and sheet.strip():
        parts.append(sheet.strip())
    start, end = locator.get("page_start"), locator.get("page_end")
    if isinstance(start, int) and start > 0:
        parts.append(
            f"p.{start}" if not isinstance(end, int) or end == start else f"p.{start}-{end}"
        )
    sections = locator.get("section_path")
    if isinstance(sections, list):
        names = [item for item in sections if isinstance(item, str) and item.strip()]
        if names:
            parts.append(" > ".join(names))
    return " · ".join(parts)
