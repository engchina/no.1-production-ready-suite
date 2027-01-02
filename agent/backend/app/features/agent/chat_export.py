"""Agent の会話を、Word・Excel の出力の中身にする（#7302）。

書式は `pr_system_settings.chat_export`。渡す Run は、見る人の今の権限で見られない根拠を除いた
後の `RunView`（画面に返すものと同じ）。ツールの結果の行・図・作ったファイルの中身は入れない。
"""

from __future__ import annotations

import re
from collections.abc import Mapping, Sequence
from typing import Any

from pr_system_settings.chat_attachments import attachment_notices_text
from pr_system_settings.chat_export import ChatExport, ExportAnswer, ExportSource, ExportTurn

from app.features.agent.answer_passages import KIND_CITATION, non_claim_passages
from app.features.agent.artifact_file_store import FILE_ARTIFACT_KIND
from app.features.agent.confirmation import record_entries
from app.features.agent.output_fields import output_recorded, output_retried
from app.features.agent.run_evidence import evidence_location, saved_answer_evidence, source_items
from app.features.agent.run_facts import run_finished_at
from app.features.agent.runtime import (
    RunEventType,
    RunState,
    RunStatus,
    RunView,
    delivered_artifacts,
    run_answer_notice,
    run_answer_text,
)

IN_PROGRESS_NOTE = "回答を作成しています。"
CANCELLED_NOTE = "回答の作成を停止しました。"
FAILED_NOTE = "業務 Agent の実行に失敗しました。"
CONFIRMATION_NOTE = "回答の前に確認が必要です。"
CONFIRMATION_SKIPPED = "確認せずに回答"
OUTPUT_MISSING_WARNING = (
    "この回答では出力の項目が記録されませんでした。質問を具体的にして、もう一度試してください。"
)
# 本文の先頭の見出し「回答」（画面の `withoutFrameHeading` と同じ形。#4061）。
_FRAME_HEADING = re.compile(
    r"#{1,6}\s+回答(?:\s*#+)?|\*\*\s*回答\s*\*\*\s*[:：]?|【\s*回答\s*】\s*[:：]?"
)


def thread_export(title: str, runs: Sequence[RunView], *, single: bool) -> ChatExport:
    return ChatExport(
        title,
        [
            ExportTurn(
                # 確認の答えで作った Run の目標は、確認事項と答えの文（`response_goal`）。
                run.goal,
                asked_at=run.created_at,
                attachments=[item.file_name for item in run.attachments],
                confirmations=_confirmations(run),
                answers=[_answer(run)],
            )
            for run in runs
        ],
        single_answer=single,
    )


def _confirmations(run: RunState) -> list[tuple[str, str]]:
    """同じ Run の中で答えた、Agent 自身の確認。"""
    return [
        (
            str(entry["prompt"]),
            "、".join([*entry["selected"], *([entry["other_text"]] if entry["other_text"] else [])])
            or CONFIRMATION_SKIPPED,
        )
        for request in run.confirmations
        if request.source == "agent" and request.status in {"answered", "skipped"}
        for entry in record_entries(request)
    ]


def _answer(run: RunView) -> ExportAnswer:
    text = _without_frame_heading(run_answer_text(run) or "")
    # 根拠の成果物が無い Run は、画面と同じく根拠を出さない。
    evidence = saved_answer_evidence(run) or {}
    sources = _cited_items(text, evidence)
    numbers: dict[tuple[str, str], int] = {}
    chunk_marks: dict[str, str] = {}
    for item in sources:
        number = numbers.setdefault(_source_key(item), len(numbers) + 1)
        chunk_marks[str(item.get("chunk_id") or "")] = f"[{number}]"
    text, marked = _with_marks(text, evidence, chunk_marks)
    return ExportAnswer(
        text,
        note=_note(run, text),
        model=run.usage.model if run.usage else "",
        created_at=run_finished_at(run),
        sql=_sql(run),
        sources=[
            ExportSource(name, location, mark=f"[{number}]" if f"[{number}]" in marked else "")
            for (name, location), number in numbers.items()
        ],
        withheld_sources=run.withheld_evidence_count,
        files=[
            str(item.content.get("file_name") or item.name)
            for item in delivered_artifacts(run.status, run.artifacts)
            if item.kind == FILE_ARTIFACT_KIND
        ],
        warnings=_warnings(run),
        notice=(run_answer_notice(run) or "") if run.status == RunStatus.COMPLETED and text else "",
    )


def _cited_items(text: str, evidence: Mapping[str, Any]) -> list[Mapping[str, Any]]:
    """回答が引用した根拠（検索で AI に渡しただけの資料は入れない）。

    RAG の回答をそのまま返した Run では、まとまり（親）だけを引用した資料に引用の印が無い（MCP の
    `used_in_answer` は箇所の引用だけ）。本文の出典の行に名前がある資料を、名前だけ書く
    （どの箇所かは決まっていない）。
    """
    # `source_items` は、引用が 1 件も無いと全件を返す。
    cited = [item for item in source_items(evidence) if item.get("cited") is True]
    documents = {_source_key(item)[0] for item in cited}
    lines = "\n".join(
        line for line, kind in non_claim_passages(text).items() if kind == KIND_CITATION
    )
    items = [item for item in evidence.get("items") or [] if isinstance(item, Mapping)]
    names = [name for item in items if (name := str(item.get("file_name") or ""))]
    found: set[str] = set()
    # 長い名前から照合する（短い名前が、別の資料の名前の一部のことがある）。
    for name in sorted(dict.fromkeys(names), key=len, reverse=True):
        if name in lines:
            lines = lines.replace(name, "")
            found.add(name)
    named = [{"file_name": name} for name in dict.fromkeys(names) if name in found - documents]
    return [*cited, *named]


def _without_frame_heading(text: str) -> str:
    """本文の先頭の行が見出し「回答」なら除く（書き出しの見出し「回答」と重なるため）。"""
    first, _, rest = text.lstrip().partition("\n")
    if not _FRAME_HEADING.fullmatch(first.strip()):
        return text
    return re.sub(r"\A\s*\n", "", rest)


def _warnings(run: RunState) -> list[str]:
    """画面が回答に付けて出す案内。"""
    found = (
        attachment_notices_text(run.attachment_notices),
        # 差し戻した後も、出力の項目を記録しなかった（画面の `outputMissing` と同じ）。
        OUTPUT_MISSING_WARNING
        if run.status == RunStatus.COMPLETED
        and output_retried(run.metadata)
        and not output_recorded(run.artifacts)
        else "",
    )
    return [text for text in found if text]


def _note(run: RunState, text: str) -> str:
    if run.status == RunStatus.CANCELLED:
        return CANCELLED_NOTE
    if run.status == RunStatus.FAILED:
        return next(
            (
                event.message
                for event in reversed(run.events)
                if event.type == RunEventType.RUNTIME_FAILED and event.message
            ),
            FAILED_NOTE,
        )
    if run.status != RunStatus.COMPLETED:
        return IN_PROGRESS_NOTE
    pending = any(request.status == "pending" for request in run.confirmations)
    return CONFIRMATION_NOTE if pending and not text else ""


def _source_key(item: Mapping[str, Any]) -> tuple[str, str]:
    name = str(item.get("file_name") or item.get("document_id") or "名前の無い資料")
    return name, evidence_location(item.get("locator"))


def _with_marks(
    text: str, evidence: Mapping[str, Any], chunk_marks: Mapping[str, str]
) -> tuple[str, set[str]]:
    """本文の根拠の ID の印を、参照元の番号に置き換える（見られない根拠だけの印は除く）。

    見られない根拠だけに結び付いた出典の行は、資料の名前を含むので除く（画面と同じ）。
    """
    passages = [item for item in evidence.get("passages") or [] if isinstance(item, Mapping)]
    hidden = set(evidence.get("citation_lines") or []) & (
        {item.get("text") for item in passages if item.get("chunk_ids") == []}
        - {item.get("text") for item in passages if item.get("chunk_ids") != []}
    )
    text = "\n".join(line for line in text.split("\n") if line.strip() not in hidden)
    used: set[str] = set()
    markers = [item for item in evidence.get("markers") or [] if isinstance(item, Mapping)]
    # 長い印から置き換える（短い印が、長い印の一部のことがある）。
    for marker in sorted(markers, key=lambda item: -len(str(item.get("text") or ""))):
        marks = dict.fromkeys(
            chunk_marks[chunk] for chunk in marker.get("chunk_ids") or [] if chunk in chunk_marks
        )
        if marker.get("text"):
            text = text.replace(str(marker["text"]), "".join(marks))
            used.update(marks)
    return text, used


def _sql(run: RunState) -> list[str]:
    """ツールが返した SQL（同じジョブの結果は最後の 1 件。画面の結果の表の SQL と同じ）。"""
    found: dict[str, str] = {}
    for step in run.steps:
        output = step.tool_result.output if step.tool_result else None
        if not output or not step.tool_result or not step.tool_result.success:
            continue
        for key in ("executable_sql", "generated_sql"):
            sql = output.get(key)
            if isinstance(sql, str) and sql.strip():
                found[str(output.get("job_id") or step.id)] = sql.strip()
                break
    return list(dict.fromkeys(found.values()))
