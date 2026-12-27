"""共有した会話の中身（D-7303）。共有された人に見せてよい項目だけを詰め直す。

見せるのは質問・回答の本文・見る人が見られる RAG の根拠だけ。手順・道具の結果・承認・確認・作った
ファイル・添付・資料の範囲・処理の経過は入れない（見る人の権限で判定できない）。Run に項目が
増えても、ここに足すまでは共有に出ない。
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from typing import Any

from pr_system_settings.chat_sharing.service import SHARED_FAILED_ANSWER, SHARED_STOPPED_ANSWER

from app.features.agent.answer_evidence import ANSWER_EVIDENCE_KIND, NON_RAG_DOCUMENT_PREFIXES
from app.features.agent.answer_passages import KIND_CITATION, non_claim_passages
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

_EVIDENCE_KEYS = (
    "items",
    "passed",
    "cited",
    "markers",
    "passages",
    "binding",
    "references",
    "citation_lines",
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


def shared_run(run: RunState, evidence: Mapping[str, Any], unreadable: frozenset[str]) -> RunView:
    """共有された人に返す 1 往復。`evidence` は保存した「回答の根拠」。"""
    text = run_answer_text(run) if run.status == RunStatus.COMPLETED else None
    withheld = 0
    artifacts: list[Artifact] = []
    if text:

        def hidden(item: Mapping[str, Any]) -> bool:
            # 会話の添付・登録済み Q&A の根拠は、見る人の権限で判定できないので出さない。
            document_id = str(item.get("document_id") or "")
            return (
                not document_id
                or document_id.startswith(NON_RAG_DOCUMENT_PREFIXES)
                or document_id in unreadable
            )

        items = [item for item in evidence.get("items") or [] if isinstance(item, Mapping)]
        withheld = sum(1 for item in items if hidden(item))
        if withheld:
            text = _without_hidden_sources(
                text, evidence, {str(item.get("chunk_id")) for item in items if hidden(item)}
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
            content = withhold_evidence_items(known, hidden)
            if withheld:
                lines = {line.strip() for line in text.split("\n")}
                for key in ("passages", "citation_lines"):
                    content[key] = [
                        entry
                        for entry in content.get(key) or []
                        if (entry.get("text") if isinstance(entry, Mapping) else entry) in lines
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


def _without_hidden_sources(text: str, evidence: Mapping[str, Any], hidden_chunks: set[str]) -> str:
    """見られない根拠があるとき、資料の名前を書いた出典の行を、本文から除く。

    残すのは、見られる根拠だけに結び付いた行。どの根拠の行か分からない行も除く。
    """
    bound = {
        str(entry.get("text")): {str(chunk) for chunk in entry.get("chunk_ids") or []}
        for entry in evidence.get("passages") or []
        if isinstance(entry, Mapping)
    }
    sources = {line for line, kind in non_claim_passages(text).items() if kind == KIND_CITATION} | {
        str(line) for line in evidence.get("citation_lines") or []
    }

    def shown(line: str) -> bool:
        if line not in sources:
            return True
        chunks = bound.get(line, set())
        return bool(chunks) and not chunks & hidden_chunks

    return "\n".join(line for line in text.split("\n") if shown(line.strip()))


def saved_evidence(run: RunState, artifacts: Sequence[Artifact]) -> Mapping[str, Any]:
    """保存した「回答の根拠」（中身が別の保存先にある成果物は、読み込んだ `artifacts` を使う）。"""
    loaded = {item.id: item for item in artifacts}
    return run_evidence(
        run.model_copy(update={"artifacts": [loaded.get(item.id, item) for item in run.artifacts]})
    )
