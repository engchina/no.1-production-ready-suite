"""共有した会話の中身（D-7303）。共有された人に見せてよい項目だけを詰め直す。

会話の応答（``ChatMessage``）に項目が増えても、ここに足すまでは共有に出ない。
"""

from __future__ import annotations

from collections.abc import Sequence

from pr_system_settings.chat_sharing.service import SHARED_FAILED_ANSWER, SHARED_STOPPED_ANSWER

from app.clients.oracle import StoredMessage, conversation_title_from_message
from app.rag.chat_attachments import ATTACHMENT_DOCUMENT_PREFIX
from app.rag.chat_branch import conversation_branch
from app.schemas.chat import ChatMessage, MessageRole, MessageStatus
from app.schemas.search import RetrievedChunk

# 見られない資料の名前の代わり（根拠の一覧の「権限の無い根拠」と同じ語）。
WITHHELD_SOURCE = "（権限の無い根拠）"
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


def shared_message(
    message: ChatMessage, citations: Sequence[RetrievedChunk], visible: Sequence[RetrievedChunk]
) -> ChatMessage:
    """共有された人に返す 1 件。

    ``citations`` は保存した根拠、``visible`` はそのうち見る人が今見られるもの。会話の添付の根拠は、
    持ち主の物なので見せない。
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
    shown = [
        item for item in visible if not item.document_id.startswith(ATTACHMENT_DOCUMENT_PREFIX)
    ]
    keys = {(item.document_id, item.chunk_id) for item in shown}
    withheld = [item for item in citations if (item.document_id, item.chunk_id) not in keys]
    prefix = (message.answer_format or {}).get("citation_prefix") or _CITATION_PREFIX
    content = message.content
    if withheld:
        content = _masked_sources(content, _lines(shown) - _lines(withheld), prefix)
    return base.model_copy(
        update={
            "content": content,
            "citations": shown,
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


def _masked_sources(text: str, readable: set[object], prefix: str) -> str:
    """見られない資料の名前を、本文の根拠の行から伏せる。

    根拠との対応が無い行も、どの資料か確かめられないので伏せる。行の数は変えない（引用は「本文の
    何番目の根拠の行か」で行と結び付く）。
    """
    number = 0
    lines = []
    for line in text.split("\n"):
        if line.strip().startswith(prefix):
            number += 1
            if number not in readable:
                line = f"{prefix}{WITHHELD_SOURCE}"
        lines.append(line)
    return "\n".join(lines)
