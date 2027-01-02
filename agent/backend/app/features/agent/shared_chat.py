"""共有した会話の中身（D-7303）。共有された人に見せてよい項目だけを詰め直す。

見せるのは質問・回答の本文・見る人が見られる RAG の根拠だけ。手順・道具の結果・承認・確認・作った
ファイル・添付・資料の範囲・処理の経過は入れない（見る人の権限で判定できない）。Run に項目が
増えても、ここに足すまでは共有に出ない。
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from typing import Any

from pr_system_settings.chat_sharing.masking import SourceNames, names_file, without_sections
from pr_system_settings.chat_sharing.service import SHARED_FAILED_ANSWER, SHARED_STOPPED_ANSWER

from app.features.agent.answer_evidence import (
    ANSWER_EVIDENCE_KIND,
    APPROVED_FAQ_DOCUMENT_PREFIX,
    NON_RAG_DOCUMENT_PREFIXES,
)
from app.features.agent.answer_passage_vocabulary import vocabulary
from app.features.agent.answer_passages import (
    KIND_CITATION,
    citation_notes,
    cited_titles,
    non_claim_passages,
    passage_spans,
)
from app.features.agent.evidence_access import document_ids_in_content, withhold_evidence_items
from app.features.agent.run_evidence import run_evidence
from app.features.agent.runtime import (
    Artifact,
    RunState,
    RunStatus,
    RunView,
    ThreadView,
    run_answer_notice,
    run_answer_text,
)
from app.features.agent.section_coverage import UNREAD_SECTIONS_HEADING

_EVIDENCE_KEYS = (
    "items",
    "passed",
    "cited",
    "markers",
    "passages",
    "binding",
    "references",
    "citation_lines",
    "answer_format",
)
_FINISHED = frozenset({RunStatus.COMPLETED, RunStatus.FAILED, RunStatus.CANCELLED})


class SharedThreadView(ThreadView):
    """共有された会話（`ThreadView` と同じ形で、共有した時点の名前を足す）。"""

    title: str = ""


def shareable_runs(runs: Sequence[RunState]) -> list[RunState]:
    """分岐（古い順）の、終わった往復だけ。

    作成中・承認待ち・確認待ちの往復から後は入れない。答えた往復が 1 つも無ければ空。
    """
    kept: list[RunState] = []
    for run in runs:
        if run.status not in _FINISHED or any(
            item.status == "pending" for item in run.confirmations
        ):
            break
        kept.append(run)
    answered = any(run.status == RunStatus.COMPLETED and run_answer_text(run) for run in kept)
    return kept if answered else []


def shared_evidence_document_ids(evidence: Sequence[Mapping[str, Any]]) -> set[str]:
    """見る人が見られるかを RAG に確かめる文書。"""
    return document_ids_in_content([item.get("items") for item in evidence])


def _items(evidence: Mapping[str, Any]) -> list[Mapping[str, Any]]:
    return [item for item in evidence.get("items") or [] if isinstance(item, Mapping)]


def _hidden(item: Mapping[str, Any], unreadable: frozenset[str]) -> bool:
    # 会話の添付・登録済み Q&A の根拠は、見る人の権限で判定できないので出さない。
    document_id = str(item.get("document_id") or "")
    return (
        not document_id
        or document_id.startswith(NON_RAG_DOCUMENT_PREFIXES)
        or document_id in unreadable
    )


def shared_source_names(
    evidence: Sequence[Mapping[str, Any]], unreadable: frozenset[str]
) -> SourceNames:
    """会話の全体の根拠の資料の名前（登録済み Q&A の名前は、どれも同じ決まった語なので除く）。"""
    items = [
        item
        for content in evidence
        for item in _items(content)
        if not str(item.get("document_id") or "").startswith(APPROVED_FAQ_DOCUMENT_PREFIX)
    ]
    return SourceNames.of(
        (item.get("file_name") for item in items if not _hidden(item, unreadable)),
        (item.get("file_name") for item in items if _hidden(item, unreadable)),
    )


def shared_run(
    run: RunState, evidence: Mapping[str, Any], unreadable: frozenset[str], names: SourceNames
) -> RunView:
    """共有された人に返す 1 往復。

    `evidence` は保存した「回答の根拠」、`names` は会話の全体の根拠の資料の名前。
    """
    text = run_answer_text(run) if run.status == RunStatus.COMPLETED else None
    withheld = 0
    artifacts: list[Artifact] = []
    if text:
        items = _items(evidence)
        hidden = [item for item in items if _hidden(item, unreadable)]
        withheld = len(hidden)
        text = _without_hidden_sources(
            text, evidence, {str(item.get("chunk_id")) for item in hidden}, names
        )
        artifacts.append(
            Artifact(
                name="回答",
                kind="answer",
                content={"text": text, "notice": run_answer_notice(run)},
                created_at=run.updated_at,
            )
        )
        if items:
            known = {key: evidence[key] for key in _EVIDENCE_KEYS if key in evidence}
            content = withhold_evidence_items(known, lambda item: _hidden(item, unreadable))
            # 根拠の側の文も本文と同じに伏せ（画面は同じ文字で結ぶ）、本文から除いたものは残さない。
            content["passages"] = [
                {**entry, "text": shown}
                for entry in content.get("passages") or []
                if isinstance(entry, Mapping)
                and (shown := _masked(str(entry.get("text") or ""), names)) in text
            ]
            content["citation_lines"] = [
                shown
                for line in content.get("citation_lines") or []
                # 画面は出典の行を本文に重ねて出さない。表の行は残す。
                if not _is_row(str(line)) and (shown := names.mask(str(line))) in text
            ]
            artifacts.append(
                Artifact(
                    name="回答の根拠",
                    kind=ANSWER_EVIDENCE_KIND,
                    content=content,
                    created_at=run.updated_at,
                )
            )
    else:
        reason = (
            SHARED_STOPPED_ANSWER if run.status == RunStatus.CANCELLED else SHARED_FAILED_ANSWER
        )
        artifacts.append(
            Artifact(
                name="回答", kind="answer", content={"text": reason}, created_at=run.updated_at
            )
        )
    return RunView(
        id=run.id,
        goal=run.goal,
        agent_id=run.agent_id,
        # 失敗・停止の理由と途中の結果は持ち主だけが見る。定型の文を回答として返す。
        status=RunStatus.COMPLETED,
        thread_id=run.thread_id,
        artifacts=artifacts,
        created_at=run.created_at,
        updated_at=run.updated_at,
        executed_by_me=False,
        owned_by_me=False,
        can_decide=False,
        withheld_evidence_count=withheld,
    )


def _is_row(line: str) -> bool:
    return line.lstrip().startswith("|")


def _masked(line: str, names: SourceNames) -> str:
    return names.mask_row(line) if _is_row(line) else names.mask(line)


def _without_hidden_sources(
    text: str, evidence: Mapping[str, Any], hidden_chunks: set[str], names: SourceNames
) -> str:
    """見られない資料の名前を、本文から除く。

    出典は、見られる根拠だけに結び付いたものを残す。根拠の記録の無い出典（道具を使わない続きの質問の
    回答など）は、`SourceNames` の規則で残すか決める。文と同じ行の出典は、出典だけを除く（出典の節の
    行は、題も資料の名前なので行ごと除く）。表の行は出典の名前があっても除かず、名前だけを伏せる。
    読めなかった資料・章節の名前を並べる節（Agent が足す節と、そのまま出した RAG の回答の節）は、
    節ごと除く。
    """
    text = without_sections(text, {UNREAD_SECTIONS_HEADING, *vocabulary()["unread_section_titles"]})
    bound: dict[str, set[str]] = {}
    for entry in evidence.get("passages") or []:
        if isinstance(entry, Mapping):
            # 同じ文字の行が別の根拠を指すことがある。1 つでも見られなければ、その文字の行は除く。
            bound.setdefault(str(entry.get("text")), set()).update(
                str(chunk) for chunk in entry.get("chunk_ids") or []
            )
    titles = cited_titles(text)
    sources = {
        *titles,
        *(line for line, kind in non_claim_passages(text).items() if kind == KIND_CITATION),
        *(str(line) for line in evidence.get("citation_lines") or []),
    }

    def shown(source: str, passage: str) -> bool:
        chunks = bound.get(passage)
        return not chunks & hidden_chunks if chunks else names.keeps_unrecorded_source(source)

    kept: list[str] = []
    for line in text.split("\n"):
        if _is_row(line):
            kept.append(names.mask_row(line))
            continue
        rest = line
        for start, end, passage in reversed(passage_spans(line)):
            # 文の中の出典の括弧は、括弧だけを除く（「（参考：前年は 100 件）」は出典でない）。
            notes = [
                (first, last)
                for first, last in citation_notes(passage)
                if passage not in titles and names_file(passage[first:last])
            ]
            whole = [(0, end - start)] if passage in sources else []
            for first, last in reversed(notes or whole):
                if not shown(passage[first:last], passage):
                    rest = rest[: start + first] + rest[start + last :]
        if rest == line or rest.strip():
            kept.append(rest if rest == line else rest.rstrip())
    return names.mask("\n".join(kept))


def saved_evidence(run: RunState, artifacts: Sequence[Artifact]) -> Mapping[str, Any]:
    """保存した「回答の根拠」（中身が別の保存先にある成果物は、読み込んだ `artifacts` を使う）。"""
    loaded = {item.id: item for item in artifacts}
    return run_evidence(
        run.model_copy(update={"artifacts": [loaded.get(item.id, item) for item in run.artifacts]})
    )
