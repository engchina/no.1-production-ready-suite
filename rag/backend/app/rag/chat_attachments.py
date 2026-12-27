"""チャットの添付（会話の期間だけ使う作業ファイル。#2517）。

保存・解析・見え方・期限・質問に使う文の選び方は platform の `pr_system_settings.chat_attachments`。
RAG が持つのは:

- 画像の読み取り（既定の Vision モデル。`OciEnterpriseAiClient.generate_from_image`）。
- 回答の根拠: 共通の `read_attachments` が選んだ節・行を、検索の根拠と同じ chunk
  （`RetrievedChunk`）にする。回答フローは検索の結果と並べて rerank・文脈・引用に使い、画面の
  根拠に添付のファイル名と節・頁・行が出る。

解析・選び方・安全チェック・知らせは 3 製品で同じコードを使う（#7123）。

添付の chunk の `document_id` は `attachment:<添付の ID>`（文書の表には無い）。根拠の原文の
プレビュー・文書のレシピ・フィードバックの文書は、metadata の `chat_attachment_id` で見分けて
開かない。
"""

from __future__ import annotations

import logging
import time
from collections.abc import Callable, Collection, Sequence
from typing import Any, Final

from anyio import to_thread
from pr_backend_core.observability.model_purpose import async_call_with_model_purpose
from pr_system_settings.chat_attachments import (
    AttachmentNotice,
    AttachmentUnit,
    ChatAttachmentReference,
    ChatAttachmentServiceProvider,
    ReadControl,
    attachments_unavailable,
    read_attachments,
)
from pr_system_settings.chat_attachments.reading import RerankFunction
from rag_engine.resources.deadline import current_deadline

from app.clients.oracle import StoredConversation
from app.config import get_settings
from app.rag.degraded_steps import ReportDegraded, not_recorded
from app.schemas.search import RetrievedChunk

logger = logging.getLogger(__name__)

ATTACHMENT_DOCUMENT_PREFIX: Final = "attachment:"
# 引用の metadata の印（添付の ID）。保存した引用にも残す（`stored_answer`）。
ATTACHMENT_METADATA_KEY: Final = "chat_attachment_id"


async def _read_image(data: bytes, media_type: str, prompt: str) -> str:
    """既定の Vision モデルで画像を文にする。"""
    from app.clients.oci_enterprise_ai import OciEnterpriseAiClient

    text: str = await async_call_with_model_purpose(
        "document.read",
        OciEnterpriseAiClient(settings=get_settings()).generate_from_image,
        data,
        prompt,
        mime_type=media_type,
    )
    return text


def _security() -> Any:
    from app.security.service import get_security_service

    return get_security_service()


# process で 1 つの添付のサービス（保存先は共通認証の store と同じ DB）。
chat_attachment_service = ChatAttachmentServiceProvider(
    "rag", settings=lambda: get_settings(), security=_security, image_reader=_read_image
)
set_chat_attachment_service = chat_attachment_service.set


def is_attachment_chunk(metadata: object) -> bool:
    """添付の根拠か（引用の metadata の印）。"""
    return isinstance(metadata, dict) and bool(metadata.get(ATTACHMENT_METADATA_KEY))


def attachment_chunk(unit: AttachmentUnit, score: float) -> RetrievedChunk:
    """添付の箇所を回答の根拠（検索の chunk と同じ形）にする。"""
    record = unit.record
    metadata: dict[str, str | int | None] = {
        ATTACHMENT_METADATA_KEY: record.attachment_id,
        "file_name": record.file_name,
    }
    if unit.section_title:
        metadata["section_title"] = unit.section_title
    if unit.page is not None:
        metadata["page_start"] = unit.page
        metadata["page_end"] = unit.page
    if unit.sheet_name is not None:
        metadata["sheet_name"] = unit.sheet_name
        metadata["row_start"] = unit.row_start
        metadata["row_end"] = unit.row_end
        if unit.cell_range:
            metadata["cell_range"] = unit.cell_range
    return RetrievedChunk(
        document_id=f"{ATTACHMENT_DOCUMENT_PREFIX}{record.attachment_id}",
        chunk_id=f"{ATTACHMENT_DOCUMENT_PREFIX}{record.attachment_id}:{unit.unit_id}",
        text=unit.text,
        score=score,
        file_name=record.file_name,
        metadata=dict(metadata),
    )


def _reading_control() -> ReadControl:
    """添付の解析と読み取りの期限（回答の残りの時間の半分まで。残りは検索と回答に使う）。"""
    deadline = current_deadline()
    remaining = deadline.remaining() if deadline is not None else None
    if remaining is None:
        return ReadControl()
    return ReadControl(deadline=time.monotonic() + remaining / 2)


async def attachment_evidence(
    question: str,
    conversation_id: str,
    *,
    attachment_ids: Collection[str] | None = None,
    rerank: RerankFunction | None,
    report_degraded: ReportDegraded = not_recorded,
    report_notices: Callable[[Sequence[AttachmentNotice]], None] = lambda _notices: None,
    include: set[str] | None = None,
    exclude: set[str] | None = None,
) -> list[RetrievedChunk]:
    """会話の添付から、質問の根拠にする箇所（添付が無ければ空。読めなくても回答は止めない）。

    ``attachment_ids`` はこの質問の分岐に付けた添付（ほかの分岐の添付は読まない。None は会話の
    すべて。#7236）。

    読めない添付と rerank の失敗は ``report_degraded``（回答の診断の degraded_steps。#3286）、
    使わなかった・一部だけ使った添付は ``report_notices`` に残す。
    """

    def wanted(attachment_id: str) -> bool:
        document_id = ATTACHMENT_DOCUMENT_PREFIX + attachment_id
        return (include is None or document_id in include) and document_id not in (exclude or ())

    try:
        control = _reading_control()
        toolset = await to_thread.run_sync(
            lambda: chat_attachment_service().toolset(
                conversation_id, only=attachment_ids, observe=False, control=control
            )
        )
        reading = await read_attachments(
            toolset, question, rerank=rerank, wanted=wanted, report_degraded=report_degraded
        )
    except Exception as exc:  # noqa: BLE001 - 添付を読めなくても回答は続ける
        logger.warning(
            "rag_chat_attachments_unavailable",
            extra={"conversation_id": conversation_id, "error_type": type(exc).__name__},
        )
        report_degraded("chat_attachments", exc)
        report_notices([attachments_unavailable()])
        return []
    report_notices(reading.notices)
    return [attachment_chunk(unit, score) for unit, score in reading.units]


def attach_to_conversation(
    principal: Any, attachment_ids: Sequence[str], conversation: StoredConversation
) -> list[ChatAttachmentReference]:
    """質問の添付を会話に結び付け、質問に残す参照を返す。

    会話の権限（見えるか・持ち主だけが送れるか。#3244）は呼ぶ側が確かめるので、添付の持ち主は
    送った人（= 会話の持ち主）。
    """
    return chat_attachment_service().attach_to_conversation(
        principal,
        attachment_ids,
        conversation_id=conversation.id,
        owner_user_uuid=str(principal.user_uuid),
    )


def conversation_owner_for_attachments(principal: Any, conversation_id: str) -> str:
    """添付の API の会話の持ち主の UUID（見えない会話は 404。threadpool から呼ぶ）。

    会話は利用者を hash でしか持たないので、持ち主の UUID は呼んだ利用者の会話のときだけ分かる。
    他の利用者の会話・持ち主の分からない会話は空文字を返し、platform の添付の API が添付（内容を
    足す操作）を 403 にする（system_admin でも。#3244）。添付の一覧は閲覧なので見える会話なら返す。
    """
    from anyio import from_thread
    from fastapi import HTTPException

    from app.clients.oracle import OracleClient
    from app.rag.request_context import caller_owns

    conversation = from_thread.run(OracleClient().get_conversation, conversation_id)
    if conversation is None:
        raise HTTPException(status_code=404, detail="会話が見つかりません。")
    return str(principal.user_uuid) if caller_owns(conversation.user_id_hash) else ""


def delete_conversation_attachments(conversation_id: str) -> None:
    """会話の削除に合わせて添付も消す（消せなくても期限で消える）。"""
    try:
        chat_attachment_service().delete_conversation(conversation_id)
    except Exception as exc:  # noqa: BLE001 - 会話の削除は止めない
        logger.warning(
            "rag_conversation_attachments_delete_failed",
            extra={"conversation_id": conversation_id, "error_type": type(exc).__name__},
        )
