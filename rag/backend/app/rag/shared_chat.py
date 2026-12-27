"""共有した会話の中身（D-7303）。共有された人に見せてよい項目だけを詰め直す。

会話の応答（``ChatMessage``）に項目が増えても、ここに足すまでは共有に出ない。
"""

from __future__ import annotations

from collections.abc import Sequence

from pr_system_settings.chat_sharing.masking import (
    WITHHELD_SOURCE,
    SourceNames,
    without_sections,
)
from pr_system_settings.chat_sharing.service import SHARED_FAILED_ANSWER, SHARED_STOPPED_ANSWER
from rag_engine.generation.answer_labels import LEGACY_UNVERIFIED_SECTION, answer_labels

from app.clients.oracle import StoredMessage, conversation_title_from_message
from app.rag.chat_attachments import ATTACHMENT_DOCUMENT_PREFIX
from app.rag.chat_branch import conversation_branch
from app.schemas.chat import ChatMessage, MessageRole, MessageStatus
from app.schemas.search import RetrievedChunk

# 読めなかった資料・章節の名前を並べる節。見る人に見える資料かを確かめられないので、節ごと出さない。
_UNREAD_SECTIONS = ("unverified_section", "deadline_section")
_CITATION_PREFIX = "根拠："
_LINE_KEYS = ("answer_citation_lines", "answer_citation_candidate_lines")


def shareable_messages(
    messages: Sequence[StoredMessage], leaf: str | None
) -> tuple[list[StoredMessage], str | None]:
    """``leaf`` までの分岐の、終わった往復だけと、その最後の質問の ID。

    作成中の往復から後は入れない。答えられた回答が 1 つも無ければ、最後の質問は None。
    """
    branch = conversation_branch(messages, leaf)
    kept: list[StoredMessage] = []
    last: str | None = None
    answered = False
    for question in (item for item in branch.messages if item.role == "USER"):
        answers = [
            item
            for item in branch.messages
            if item.role == "ASSISTANT" and item.reply_to_message_id == question.id
        ]
        # 安全チェックで止めた質問は、回答を持たないまま終わっている。
        unanswered = not answers and question.status != "ERROR"
        if unanswered or any(item.status == "STREAMING" for item in answers):
            break
        kept += [question, *answers]
        last = question.id
        answered = answered or any(item.status == "COMPLETE" for item in answers)
    return (kept, last) if answered else ([], None)


def shared_title(title: str | None, messages: Sequence[StoredMessage], first_question: str) -> str:
    """共有した会話の名前。

    自動の名前は会話の最初の質問で、見せない分岐の質問のことがある。利用者が付けた名前だけを使い、
    自動の名前は見せる範囲の最初の質問から作り直す。
    """
    automatic = {
        conversation_title_from_message(item.content) for item in messages if item.role == "USER"
    }
    if title and title not in automatic:
        return title
    return conversation_title_from_message(first_question) or ""


def shareable_citations(visible: Sequence[RetrievedChunk]) -> list[RetrievedChunk]:
    """見る人が今見られる根拠から、持ち主の物である会話の添付の根拠を除く。"""
    return [item for item in visible if not item.document_id.startswith(ATTACHMENT_DOCUMENT_PREFIX)]


def shared_message(
    message: ChatMessage,
    citations: Sequence[RetrievedChunk],
    shown: Sequence[RetrievedChunk],
    names: SourceNames,
) -> ChatMessage:
    """共有された人に返す 1 件。

    ``citations`` は保存した根拠、``shown`` はそのうち見せてよいもの（``shareable_citations``）、
    ``names`` は会話の全体の根拠の資料の名前。
    """
    status = message.status
    base = ChatMessage(
        message_id=message.message_id,
        conversation_id=message.conversation_id,
        role=message.role,
        content=message.content,
        model=message.model,
        status=status,
        reply_to_message_id=message.reply_to_message_id,
        created_at=message.created_at,
        clarification=message.clarification,
    )
    if message.role != MessageRole.ASSISTANT:
        return base
    if status != MessageStatus.COMPLETE:
        reason = SHARED_FAILED_ANSWER if status == MessageStatus.ERROR else SHARED_STOPPED_ANSWER
        return base.model_copy(update={"content": reason})
    keys = {(item.document_id, item.chunk_id) for item in shown}
    withheld = [item for item in citations if (item.document_id, item.chunk_id) not in keys]
    saved = message.answer_format or {}
    headings = {LEGACY_UNVERIFIED_SECTION} | {
        title
        for key in _UNREAD_SECTIONS
        for title in (getattr(answer_labels(), key), saved.get(key))
        if title
    }
    prefix = saved.get("citation_prefix") or _CITATION_PREFIX
    content = _masked_sources(message.content, _lines(shown), _lines(withheld), prefix, names)
    content = names.mask(without_sections(content, headings))
    return base.model_copy(
        update={
            "content": content,
            "citations": list(shown),
            "withheld_evidence_count": len(withheld),
            "notice": message.notice,
            "answer_format": message.answer_format,
            "approved_faq_answer": message.approved_faq_answer,
        }
    )


def _lines(citations: Sequence[RetrievedChunk]) -> set[object]:
    """根拠が結び付く、本文の根拠の行の番号（1 始まり）。"""
    return {
        line
        for chunk in citations
        for key in _LINE_KEYS
        if isinstance(values := chunk.metadata.get(key), list)
        for line in values
    }


def _masked_sources(
    text: str, readable: set[object], withheld: set[object], prefix: str, names: SourceNames
) -> str:
    """見られない資料の名前を、本文の根拠の行から伏せる。

    根拠との対応が無い行（続きの質問の回答など）は、会話で見られる資料の名前だけを書いた行を残し、
    ほかは、どの資料か確かめられないので伏せる。行の数は変えない（引用は「本文の何番目の根拠の行か」
    で行と結び付く）。画面は根拠の行を文字の重複なしに数えて表の出典の番号と結ぶので、伏せた行も、
    元が同じ行だけを同じ文字にする。
    """
    lines = text.split("\n")
    sources = [index for index, line in enumerate(lines) if line.strip().startswith(prefix)]
    shown = {
        lines[index].strip()
        for number, index in enumerate(sources, start=1)
        if number not in withheld
        and (number in readable or names.cites_only_readable(lines[index].strip()))
    }
    hidden: dict[str, int] = {}
    for index in sources:
        line = lines[index].strip()
        if line not in shown:
            number = hidden.setdefault(line, len(hidden) + 1)
            lines[index] = f"{prefix}{WITHHELD_SOURCE[:-1]} {number}）"
    return "\n".join(lines)
