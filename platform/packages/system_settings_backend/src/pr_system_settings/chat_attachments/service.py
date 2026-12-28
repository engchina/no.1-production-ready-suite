"""会話の添付のサービス（受け付け・見え方・会話への結び付け・期限・解析。#2517・#2652）。

- 持ち主: 会話を始める前の添付は添付した人、会話に結び付けたら会話の持ち主（system_admin が
  ほかの利用者の会話で添付したら持ち主はその利用者。`UPLOADED_BY_USER_UUID` は system_admin）。
- 見え方: 「AI 活用」の規則（`auth.visibility`）。他人の添付は 404。製品は自分の製品の行だけを扱う。
- 期限: 添付・送信に使った時刻 + `chat_attachment_ttl_hours`。期限の切れた行は、添付の操作のたびに
  `PURGE_BATCH_SIZE` 件ずつ消す（スケジューラーを持たない）。
- 会話の権限（会話が見えるか・持ち主）は製品が判定し、`conversation_owner` で渡す。
- 受け付け: 原本・種類・大きさ・hash・持ち主・期限を保存して ID を返す。入力の検査
  （`parsing.inspect_attachment`）はするが、本文の解析・OCR・Vision は呼ばない（#2652）。
- 送信: 送信の添付を認可して会話に結び付ける（`prepare_attachments` → `bind_references`）。
  結び付けるのは送信だけで、会話に結び付いた添付だけを読む（送る前の添付はモデルに見せない）。
- 解析: 送信した後に読むとき（`ensure_parsed`）に行い、状態（未解析・解析中・完了・失敗）を
  `OUTLINE_JSON` の `parse_state` に残す。結果は原本の hash・parser の版・解析の設定のキーで
  再利用し、同じ添付の同時のアクセス・再試行で二重に解析しない（process の中は lock、process
  の間は `parse_state.revision` を比べた書き換えと期限つきの lease）。文書は時間とメモリの上限を
  付けた別の process で解析し（`isolation`）、質問の取消しと期限に従う（#7123）。
- 画像の頁と、Word・PowerPoint の中の画像: 質問に使うときに、既定の Vision モデルで上限の数まで
  並列に読む（`_read_visuals`）。読めた文は、時間切れ・取消しのときも保存し、次の質問で使う。
"""

from __future__ import annotations

import asyncio
import hashlib
import logging
import posixpath
import threading
import time
import uuid
import weakref
from collections.abc import Awaitable, Callable, Collection, Mapping, Sequence
from concurrent.futures import FIRST_COMPLETED, Future, ThreadPoolExecutor, wait
from contextlib import nullcontext
from contextvars import copy_context
from datetime import UTC, datetime, timedelta
from typing import Any, Literal, Protocol

from anyio import to_thread
from pr_backend_core.observability.model_purpose import async_call_with_model_purpose
from pr_backend_core.observability.tracing import SpanDisplay, observed_span

from ..auth.visibility import can_access_user_data
from .errors import ChatAttachmentError, attachment_not_found
from .guard import AttachmentGuard
from .isolation import (
    PARSE_TIMEOUT_CODE,
    AttachmentReadStopped,
    ReadControl,
    extract_isolated,
    parse_isolated,
)
from .limits import (
    PURGE_BATCH_SIZE,
    VISUALS_PER_PROCESS,
    ChatAttachmentLimits,
    chat_attachment_limits,
    file_too_large,
)
from .models import (
    EXCEL_PARSER_VERSION,
    AttachmentNotice,
    AttachmentOutline,
    AttachmentParseState,
    AttachmentReadResult,
    AttachmentVisual,
    ChatAttachmentData,
    ChatAttachmentKind,
    ChatAttachmentLimitsData,
    ChatAttachmentListData,
    ChatAttachmentProduct,
    ChatAttachmentRecord,
    ChatAttachmentReference,
    ParsedAttachment,
)
from .parsing import (
    IMAGE_READING_PROMPT,
    VISUAL_MEDIA_TYPE,
    ImageReader,
    accepted_extensions,
    document_parse_key,
    focused_image_prompt,
    image_extractor,
    image_model_missing,
    image_parse_key,
    inspect_attachment,
    read_image,
    visual_text,
)
from .store import ChatAttachmentStore
from .tools import ChatAttachmentToolset, ImageReading

logger = logging.getLogger(__name__)

# 新しい版で解析し直せなかった（前の版の結果のまま使う。#2544・#2652）。
WARNING_EXCEL_REPARSE_FAILED = "excel_reparse_failed"

# 解析の試行の期限（過ぎたら終わった process の試行とみなして引き継ぐ）。
PARSE_LEASE_SECONDS = 300
# 一時的な失敗（モデルの応答・接続など）の再試行の回数と間隔（回数 × 間隔の後に試す）。
MAX_PARSE_ATTEMPTS = 3
PARSE_RETRY_SECONDS = 30
# ほかの試行の解析を待つ時間と、状態を読み直す間隔。
PARSE_WAIT_SECONDS = 30.0
_LOCK_POLL_SECONDS = 0.1
PARSE_POLL_SECONDS = 0.5
# 一時的な失敗の code（入力のせいの失敗は `ChatAttachmentError` の code）。
PARSE_FAILED_CODE = "CHAT_ATTACHMENT_PARSE_FAILED"

# 処理の経過に出す、画像の頁・文書の中の画像の読み取りの工程（`params` は `done` / `total`）。
IMAGE_READING_STEP = "attachment_images"

MAX_FILE_NAME_CHARACTERS = 400

# 1 つの process でまとめて取り出す、1 つの添付の画像の場所。
_Batch = tuple[ChatAttachmentRecord, list[AttachmentVisual]]

_MISSING_MESSAGE = "添付ファイルの期限が切れたか、削除されています。"
_PARSING_MESSAGE = "添付ファイルを解析しています。少し待ってから、もう一度読んでください。"
_STOPPED_MESSAGE = (
    "添付ファイルの読み取りを途中で止めました。もう一度質問すると、続けて読み取ります。"
)
_RETRY_MESSAGE = "添付ファイルを解析できませんでした。しばらくしてからもう一度お試しください。"


class AttachmentPrincipal(Protocol):
    @property
    def user_uuid(self) -> str: ...

    @property
    def is_system_admin(self) -> bool: ...


def _now() -> datetime:
    return datetime.now(UTC)


def _safe_file_name(file_name: str) -> str:
    """path を除いた名前（制御文字を除き、長さを切る）。"""
    base = posixpath.basename(file_name.replace("\\", "/")).strip()
    base = "".join(ch for ch in base if ch.isprintable())
    if not base:
        raise ChatAttachmentError(
            422, "ファイル名がありません。", code="CHAT_ATTACHMENT_NAME_INVALID"
        )
    if len(base) > MAX_FILE_NAME_CHARACTERS:
        stem, extension = posixpath.splitext(base)
        base = stem[: MAX_FILE_NAME_CHARACTERS - len(extension)] + extension
    return base


def _too_many(max_files: int) -> ChatAttachmentError:
    return ChatAttachmentError(
        409,
        f"1 つの会話に添付できるファイルは {max_files} 件までです。不要な添付を外してください。",
        code="CHAT_ATTACHMENT_TOO_MANY",
    )


def run_coroutine[T](factory: Callable[[], Awaitable[T]]) -> T:
    """同期の処理から coroutine を実行する（event loop の thread なら別の thread で）。"""

    async def run() -> T:
        return await factory()

    try:
        asyncio.get_running_loop()
    except RuntimeError:
        return asyncio.run(run())
    with ThreadPoolExecutor(max_workers=1) as pool:
        return pool.submit(copy_context().run, asyncio.run, run()).result()


class ChatAttachmentService:
    def __init__(
        self,
        store: ChatAttachmentStore,
        *,
        product: ChatAttachmentProduct,
        settings: Callable[[], object],
        image_reader: ImageReader | None = None,
        image_model_id: Callable[[], str | None] = lambda: None,
        guard: AttachmentGuard | None = None,
        parse: Callable[
            [str, bytes, ChatAttachmentKind, ReadControl], ParsedAttachment
        ] = parse_isolated,
        extract_images: Callable[
            [str, bytes, Sequence[AttachmentVisual], ReadControl], dict[str, bytes]
        ] = extract_isolated,
        enabled: Callable[[], bool] = lambda: True,
        settings_failure: Callable[[], ChatAttachmentError | None] = lambda: None,
        clock: Callable[[], datetime] = _now,
        parse_wait_seconds: float = PARSE_WAIT_SECONDS,
        sleep: Callable[[float], None] = time.sleep,
    ) -> None:
        self.store = store
        # 製品の「運用設定 › チャットの添付」で有効か（`settings.ChatAttachmentSettingsProvider`）。
        self.enabled = enabled
        # 設定を読めなかった理由（`ChatAttachmentSettingsProvider.failure`。#2555）。
        self._settings_failure = settings_failure
        self.product: ChatAttachmentProduct = product
        self._settings = settings
        # 既定の Vision モデルの呼び出しと、モデルの ID（使えなければ None。結果の再利用のキー）。
        self._image_reader = image_reader
        self._image_model_id = image_model_id
        # モデルに渡す文の安全チェック（設定がオンのときだけ検査する。#7123）。
        self._guard = guard or AttachmentGuard(settings)
        self._parse = parse
        self._extract_images = extract_images
        self._clock = clock
        self._parse_wait_seconds = parse_wait_seconds
        self._sleep = sleep
        # 同じ process の中で同じ添付を同時に解析しない（process の間は `parse_state` の lease）。
        self._parse_locks: weakref.WeakValueDictionary[str, threading.Lock] = (
            weakref.WeakValueDictionary()
        )
        self._parse_locks_guard = threading.Lock()

    # ---- 設定 ----

    def limits(self) -> ChatAttachmentLimits:
        return chat_attachment_limits(self._settings())

    def limits_data(self) -> ChatAttachmentLimitsData:
        limits = self.limits()
        return ChatAttachmentLimitsData(
            max_bytes=limits.max_bytes,
            max_files=limits.max_files,
            ttl_hours=limits.ttl_hours,
            accept=accepted_extensions(),
            image_enabled=self._image_reading() is not None,
            enabled=self.enabled(),
        )

    def _image_reading(self) -> tuple[ImageReader, str] | None:
        """画像の読み取りの関数とモデルの ID（どちらかが無ければ None）。"""
        reader = self._image_reader
        model_id = self._image_model_id() if reader is not None else None
        if reader is None or not model_id:
            return None

        async def read(data: bytes, media_type: str, prompt: str) -> str:
            return await async_call_with_model_purpose(
                "document.read", reader, data, media_type, prompt
            )

        return read, model_id

    def _describe_image(self, data: bytes, media_type: str, focus: str) -> tuple[str, str] | None:
        """画像を質問の観点で読む（読んだ文とモデルの ID。モデルが無ければ None）。"""
        reading = self._image_reading()
        if reading is None:
            return None
        reader, model_id = reading
        prompt = focused_image_prompt(focus)
        return run_coroutine(lambda: reader(data, media_type, prompt)), model_id

    def _require_enabled(self) -> None:
        if not self.enabled():
            # 設定を読めないときは、管理者が無効にしたとは案内しない（#2555）。
            failure = self._settings_failure()
            if failure is not None:
                raise failure
            raise ChatAttachmentError(
                403,
                "この製品ではチャットの添付を使えません。管理者が「運用設定 › チャットの添付」で"
                "有効にすると使えます。",
                code="CHAT_ATTACHMENT_DISABLED",
            )

    def _expires_at(self, now: datetime) -> datetime:
        return now + timedelta(hours=self.limits().ttl_hours)

    def purge_expired(self) -> int:
        """期限の切れた行を上限の件数まで消す（失敗しても操作は止めない）。"""
        try:
            return self.store.purge_expired(now=self._clock(), limit=PURGE_BATCH_SIZE)
        except ChatAttachmentError:
            raise
        except Exception:  # 消せなくても次の操作で消す
            logger.warning("chat_attachment_purge_failed", exc_info=True)
            return 0

    # ---- 見え方 ----

    def visible_record(
        self, principal: AttachmentPrincipal, attachment_id: str
    ) -> ChatAttachmentRecord:
        record = self.store.get(attachment_id)
        if (
            record is None
            or record.product != self.product
            or record.expires_at <= self._clock()
            or not can_access_user_data(principal, record.owner_user_uuid)
        ):
            raise attachment_not_found()
        return record

    # ---- 受け付け ----

    async def upload(
        self,
        principal: AttachmentPrincipal,
        *,
        file_name: str,
        data: bytes,
        conversation_id: str | None = None,
        conversation_owner_user_uuid: str | None = None,
    ) -> ChatAttachmentData:
        """ファイルを検査して原本を保存する（解析しない。#2652）。

        `conversation_id` は添付する会話（製品が会話の権限を確かめ、持ち主を
        `conversation_owner_user_uuid` で渡す）。会話への結び付けは送信のとき
        （`prepare_attachments` → `bind_references`）だけで、送る前の添付はモデルに見せない。
        """
        started = time.monotonic()
        self._require_enabled()
        limits = self.limits()
        if len(data) >= limits.max_bytes:
            raise file_too_large(limits.max_bytes)
        name = _safe_file_name(file_name)
        await to_thread.run_sync(self.purge_expired)
        now = self._clock()
        existing = await to_thread.run_sync(
            lambda: self.store.list_pending(self.product, principal.user_uuid, now=now)
        )
        if len(existing) >= limits.max_files:
            raise _too_many(limits.max_files)
        spec, warnings = await to_thread.run_sync(lambda: inspect_attachment(name, data))
        owner = (
            conversation_owner_user_uuid
            if conversation_id and conversation_owner_user_uuid
            else principal.user_uuid
        )
        record = ChatAttachmentRecord(
            attachment_id=str(uuid.uuid4()),
            product=self.product,
            owner_user_uuid=owner,
            uploaded_by_user_uuid=principal.user_uuid,
            conversation_id=None,
            file_name=name,
            media_type=spec.media_type,
            kind=spec.kind,
            size_bytes=len(data),
            content_sha256=hashlib.sha256(data).hexdigest(),
            outline=AttachmentOutline(
                warnings=warnings, parse_state=AttachmentParseState(updated_at=now)
            ),
            created_at=now,
            expires_at=self._expires_at(now),
        )
        await to_thread.run_sync(lambda: self.store.insert(record, data, ParsedAttachment()))
        logger.info(
            "chat_attachment_uploaded",
            extra={
                "attachment_id": record.attachment_id,
                "product": self.product,
                "kind": record.kind,
                "size_bytes": record.size_bytes,
                "elapsed_ms": round((time.monotonic() - started) * 1000),
                "model_calls": 0,
            },
        )
        return ChatAttachmentData.from_record(record, viewer_user_uuid=principal.user_uuid)

    def _existing(
        self, principal: AttachmentPrincipal, conversation_id: str | None, *, now: datetime
    ) -> list[ChatAttachmentRecord]:
        if conversation_id:
            return self.store.list_for_conversation(self.product, conversation_id, now=now)
        return self.store.list_pending(self.product, principal.user_uuid, now=now)

    # ---- 一覧・削除 ----

    def list_items(
        self, principal: AttachmentPrincipal, *, conversation_id: str | None = None
    ) -> ChatAttachmentListData:
        """会話の添付（`conversation_id` が無ければ、自分が添付して送る前のもの）。

        会話の権限は製品が先に確かめる。
        """
        self.purge_expired()
        records = self._existing(principal, conversation_id, now=self._clock())
        return ChatAttachmentListData(
            items=[
                ChatAttachmentData.from_record(record, viewer_user_uuid=principal.user_uuid)
                for record in records
            ],
            limits=self.limits_data(),
        )

    def delete(self, principal: AttachmentPrincipal, attachment_id: str) -> None:
        self.visible_record(principal, attachment_id)
        self.store.delete(attachment_id)

    def delete_conversation(self, conversation_id: str) -> int:
        """会話の削除に合わせて、その会話の添付を消す（会話の権限は製品が確かめる）。"""
        return self.store.delete_conversation(self.product, conversation_id)

    # ---- 送信 ----

    def prepare_attachments(
        self,
        principal: AttachmentPrincipal,
        attachment_ids: Sequence[str],
        *,
        conversation_id: str | None,
    ) -> list[ChatAttachmentReference]:
        """送信の添付を確かめ、発話に残す参照を返す（まだ会話に結び付けない）。

        会話を送信で作る製品（会話の ID が送信の後に決まる）は、これで確かめてから送信を受け付け、
        会話の ID が決まった後に `bind_references` で結び付ける。見えない・期限の切れた添付は 404、
        別の会話の添付は 409、会話の件数の上限を超えると 409。参照には原本の hash を残す（読む対象
        と版を固定する。#2652）。
        """
        self._require_enabled()
        self.purge_expired()
        unique_ids = list(dict.fromkeys(attachment_ids))
        records = [self.visible_record(principal, attachment_id) for attachment_id in unique_ids]
        for record in records:
            if record.conversation_id and record.conversation_id != conversation_id:
                raise ChatAttachmentError(
                    409,
                    f"「{record.file_name}」は別の会話の添付です。この会話に添付し直してください。",
                    code="CHAT_ATTACHMENT_OTHER_CONVERSATION",
                )
        limits = self.limits()
        current: set[str] = set()
        if conversation_id:
            current = {
                record.attachment_id
                for record in self.store.list_for_conversation(
                    self.product, conversation_id, now=self._clock()
                )
            }
        if len(current | set(unique_ids)) > limits.max_files:
            raise _too_many(limits.max_files)
        return [
            ChatAttachmentReference(
                attachment_id=record.attachment_id,
                file_name=record.file_name,
                kind=record.kind,
                size_bytes=record.size_bytes,
                content_sha256=record.content_sha256,
            )
            for record in records
        ]

    def bind_references(
        self,
        references: Sequence[ChatAttachmentReference],
        *,
        conversation_id: str,
        owner_user_uuid: str,
    ) -> None:
        """確かめた添付を会話に結び付け、会話の添付の期限を延ばす（`prepare_attachments` の後）。"""
        # 準備後に期限切れや別の会話への送信が起こり得る。確定時にも更新条件で確認する。
        now = self._clock()
        expires_at = self._expires_at(now)
        if references:
            self.store.bind(
                [reference.attachment_id for reference in references],
                conversation_id=conversation_id,
                owner_user_uuid=owner_user_uuid,
                now=now,
                expires_at=expires_at,
            )
        self.store.touch_conversation(self.product, conversation_id, now=now, expires_at=expires_at)

    def attach_to_conversation(
        self,
        principal: AttachmentPrincipal,
        attachment_ids: Sequence[str],
        *,
        conversation_id: str,
        owner_user_uuid: str,
    ) -> list[ChatAttachmentReference]:
        """送信の添付を確かめて会話に結び付け、発話に残す参照を返す。

        会話の ID が送信の前に決まる製品が使う。
        """
        references = self.prepare_attachments(
            principal, attachment_ids, conversation_id=conversation_id
        )
        self.bind_references(
            references, conversation_id=conversation_id, owner_user_uuid=owner_user_uuid
        )
        return references

    # ---- 読む ----

    def conversation_records(self, conversation_id: str) -> list[ChatAttachmentRecord]:
        """会話に送信した期限内の添付（会話の権限は製品が確かめる。解析はしない）。"""
        return self.store.list_for_conversation(self.product, conversation_id, now=self._clock())

    def _selected_records(
        self, conversation_id: str, only: Collection[str] | None
    ) -> list[ChatAttachmentRecord]:
        records = self.conversation_records(conversation_id)
        return records if only is None else [item for item in records if item.attachment_id in only]

    def _extend_expiry(
        self, conversation_id: str | None, records: Sequence[ChatAttachmentRecord]
    ) -> None:
        """質問のために読む会話の添付の期限を延ばす（最後に使ってから。#7246）。"""
        if not conversation_id or not records:
            return
        now = self._clock()
        try:
            self.store.touch_conversation(
                self.product, conversation_id, now=now, expires_at=self._expires_at(now)
            )
        except Exception as exc:  # 延ばせなくても、読めた添付で答える
            logger.warning(
                "chat_attachment_expiry_extension_failed", extra={"error_type": type(exc).__name__}
            )

    def reading_status(self) -> Literal["done", "skipped", "failed"]:
        """添付の読み取りの可否。設定を読めない状態を管理者による無効と区別する。"""
        if self.enabled():
            return "done"
        return "failed" if self._settings_failure() is not None else "skipped"

    def _toolset(
        self,
        records: Sequence[ChatAttachmentRecord],
        control: ReadControl | None,
        on_notices: Callable[[Sequence[AttachmentNotice]], None],
        question_id: str,
    ) -> ChatAttachmentToolset:
        reading = self._image_reading()
        return ChatAttachmentToolset(
            records,
            self.ensure_parsed,
            self.content,
            guard=self._guard,
            describe=self._describe_image,
            images=ImageReading(
                extractor=image_extractor(reading[1]),
                limit=self.limits().image_max_count,
                read=self._read_visuals,
            )
            if reading is not None
            else None,
            control=control,
            on_notices=on_notices,
            question_id=question_id,
        )

    def toolset(
        self,
        conversation_id: str,
        *,
        only: Collection[str] | None = None,
        observe: bool = True,
        control: ReadControl | None = None,
        on_notices: Callable[[Sequence[AttachmentNotice]], None] = lambda _notices: None,
        question_id: str = "",
    ) -> ChatAttachmentToolset:
        """質問に答えるために会話の添付を読むツール。

        既存の工程で計測する呼び出しは span を重ねない。

        `only` は、読んでよい添付の ID（会話の選んでいる分岐に付けたもの。#7236）。None は会話の
        すべて。

        `question_id` は、1 つの質問を分けて処理する製品（NL2SQL の確認と生成）が、画像を読む数の
        上限を質問の合計で守るために渡す。

        添付のある会話で設定を読めないときは、添付なしと区別できるように例外にする（製品は
        「添付を読み込めずに続けた」知らせを残す）。
        """
        context = observed_span(f"{self.product}.attachment_evidence") if observe else nullcontext()
        with context as span:
            status = self.reading_status()
            if span is not None:
                span.set_status(status)
            records = [] if status == "skipped" else self._selected_records(conversation_id, only)
            failure = self._settings_failure() if status == "failed" and records else None
            if failure is not None:
                raise failure
            self._extend_expiry(conversation_id, records)
            return self._toolset(records, control, on_notices, question_id)

    def preparation_toolset(
        self,
        principal: AttachmentPrincipal,
        attachment_ids: Sequence[str],
        *,
        conversation_id: str | None,
        only: Collection[str] | None = None,
        control: ReadControl | None = None,
        question_id: str = "",
    ) -> ChatAttachmentToolset:
        """送信された質問の確認に使う添付。認可し、会話への結び付けは確定時まで保留する。

        `only` は `toolset` と同じ（送信する添付は、これに無くても読む）。
        """
        self.prepare_attachments(principal, attachment_ids, conversation_id=conversation_id)
        records = self._selected_records(conversation_id, only) if conversation_id else []
        self._extend_expiry(conversation_id, records)
        known = {record.attachment_id for record in records}
        records.extend(
            self.visible_record(principal, attachment_id)
            for attachment_id in dict.fromkeys(attachment_ids)
            if attachment_id not in known
        )
        return self._toolset(records, control, lambda _notices: None, question_id)

    def content(self, attachment_id: str) -> bytes | None:
        """送信した期限内の添付の原本（会話の権限は製品が確かめる。無ければ None）。"""
        record = self.store.get(attachment_id)
        if record is None or record.product != self.product or record.expires_at <= self._clock():
            return None
        return self.store.content(attachment_id)

    async def ensure_parsed_async(self, attachment_id: str) -> AttachmentReadResult:
        """`ensure_parsed` を thread で実行する（event loop を止めない）。"""
        return await to_thread.run_sync(self.ensure_parsed, attachment_id)

    def _parse_key(self, record: ChatAttachmentRecord) -> str | None:
        """今の解析の結果を再利用するキー（画像を読み取るモデルが無ければ None）。"""
        if record.kind == "image":
            reading = self._image_reading()
            return image_parse_key(record.content_sha256, reading[1]) if reading else None
        return document_parse_key(record.content_sha256, record.kind)

    @staticmethod
    def _legacy_current(record: ChatAttachmentRecord) -> bool:
        """#2652 より前に解析した行（`parse_state` が無い）の結果をそのまま使えるか。"""
        if record.kind == "excel":
            return (record.outline.parser_version or 0) >= EXCEL_PARSER_VERSION
        return True

    def _parse_lock(self, attachment_id: str) -> threading.Lock:
        with self._parse_locks_guard:
            lock = self._parse_locks.get(attachment_id)
            if lock is None:
                lock = threading.Lock()
                self._parse_locks[attachment_id] = lock
            return lock

    def ensure_parsed(
        self, attachment_id: str, control: ReadControl | None = None
    ) -> AttachmentReadResult:
        """送信した添付を読めるようにする（未解析なら解析し、結果を保存して再利用する。#2652）。

        会話の権限は製品が先に確かめる。同期で、文書は parser を、画像は既定の Vision モデルを
        呼ぶ（async の処理からは `ensure_parsed_async`）。`control` の取消し・期限では途中でやめる。
        """
        control = control or ReadControl()
        lock = self._parse_lock(attachment_id)
        if not self._acquire(lock, control):
            return AttachmentReadResult(
                attachment_id,
                "parsing",
                record=self.store.get(attachment_id),
                message=_PARSING_MESSAGE,
            )
        try:
            return self._ensure_parsed_locked(attachment_id, control)
        finally:
            lock.release()

    def _acquire(self, lock: threading.Lock, control: ReadControl) -> bool:
        """同じ添付のほかの解析を待つ（取消しでは待つのをやめる）。"""
        deadline = time.monotonic() + self._parse_wait_seconds
        while not lock.acquire(timeout=min(self._parse_wait_seconds, _LOCK_POLL_SECONDS)):
            if control.stopped or time.monotonic() >= deadline:
                return False
        return True

    def _ensure_parsed_locked(
        self, attachment_id: str, control: ReadControl
    ) -> AttachmentReadResult:
        deadline = time.monotonic() + self._parse_wait_seconds
        while True:
            now = self._clock()
            record = self.store.get(attachment_id)
            if record is None or record.product != self.product or record.expires_at <= now:
                return AttachmentReadResult(attachment_id, "missing", message=_MISSING_MESSAGE)
            state = record.outline.parse_state
            key = self._parse_key(record)
            if state is None and self._legacy_current(record):
                return self._stored(record)
            if state is not None and state.status == "ready" and state.parse_key == key:
                return self._stored(record)
            if key is None:
                error = image_model_missing()
                return AttachmentReadResult(
                    attachment_id,
                    "failed",
                    record=record,
                    error_code=error.code,
                    message=error.public_message,
                )
            if state is not None and state.parse_key == key:
                if (
                    state.status == "parsing"
                    and state.lease_expires_at is not None
                    and state.lease_expires_at > now
                ):
                    if time.monotonic() >= deadline or control.stopped:
                        return AttachmentReadResult(
                            attachment_id, "parsing", record=record, message=_PARSING_MESSAGE
                        )
                    self._sleep(PARSE_POLL_SECONDS)
                    continue
                if state.status == "failed" and (
                    state.retry_after is None or state.retry_after > now
                ):
                    return self._failed(record, state)
            attempts = state.attempts if state is not None and state.parse_key == key else 0
            claimed = self._claim(record, key, attempts, now=now)
            if claimed is None:
                continue  # ほかの試行が先に書き換えた。読み直す
            result = self._parse_claimed(claimed, key, control)
            if result is not None:
                return result

    def _stored(self, record: ChatAttachmentRecord) -> AttachmentReadResult:
        parsed = self.store.parsed(record.attachment_id)
        if parsed is None:
            return AttachmentReadResult(record.attachment_id, "missing", message=_MISSING_MESSAGE)
        return AttachmentReadResult(
            record.attachment_id, "ready", record=record, parsed=parsed, reused=True
        )

    def _failed(
        self, record: ChatAttachmentRecord, state: AttachmentParseState
    ) -> AttachmentReadResult:
        """失敗の結果。前の版の結果があれば、警告を付けてそれを読む（#2544）。"""
        previous = self.store.parsed(record.attachment_id)
        if previous is not None and not previous.is_empty():
            warnings = [*previous.warnings, WARNING_EXCEL_REPARSE_FAILED]
            return AttachmentReadResult(
                record.attachment_id,
                "ready",
                record=record,
                parsed=previous.model_copy(update={"warnings": warnings}),
                reused=True,
            )
        return AttachmentReadResult(
            record.attachment_id,
            "failed",
            record=record,
            error_code=state.error_code,
            message=state.error_message,
        )

    def _claim(
        self, record: ChatAttachmentRecord, key: str, attempts: int, *, now: datetime
    ) -> ChatAttachmentRecord | None:
        """解析の試行を始める（`parse_state` を解析中にする）。ほかの試行が先なら None。"""
        state = AttachmentParseState(
            status="parsing",
            revision=record.outline.revision + 1,
            parse_key=key,
            attempt_id=str(uuid.uuid4()),
            attempts=attempts,
            lease_expires_at=now + timedelta(seconds=PARSE_LEASE_SECONDS),
            updated_at=now,
        )
        outline = record.outline.model_copy(update={"parse_state": state})
        if not self.store.replace_state(
            record.attachment_id, outline, expected_revision=record.outline.revision, now=now
        ):
            return None
        return record.model_copy(update={"outline": outline})

    def _release(
        self, record: ChatAttachmentRecord, state: AttachmentParseState, key: str
    ) -> AttachmentReadResult:
        """途中でやめた試行を未解析に戻す（次の質問で読み直す。失敗の回数に数えない）。"""
        now = self._clock()
        released = AttachmentParseState(
            revision=state.revision + 1, parse_key=key, attempts=state.attempts, updated_at=now
        )
        self.store.replace_state(
            record.attachment_id,
            record.outline.model_copy(update={"parse_state": released}),
            expected_revision=state.revision,
            now=now,
        )
        return AttachmentReadResult(
            record.attachment_id, "parsing", record=record, message=_STOPPED_MESSAGE
        )

    def _extract(
        self, record: ChatAttachmentRecord, content: bytes, control: ReadControl
    ) -> ParsedAttachment:
        control.check()
        if record.kind != "image":
            return self._parse(record.file_name, content, record.kind, control)
        reading = self._image_reading()
        if reading is None:
            raise image_model_missing()
        reader, model_id = reading
        return run_coroutine(
            lambda: read_image(
                record.file_name,
                content,
                record.media_type,
                image_reader=reader,
                model_id=model_id,
            )
        )

    # ---- 画像の頁・文書の中の画像 ----

    def _read_visuals(
        self,
        queue: Sequence[tuple[ChatAttachmentRecord, AttachmentVisual]],
        control: ReadControl,
        question_id: str,
    ) -> dict[str, dict[str, AttachmentVisual]]:
        """画像の場所を並列に読んで保存する（添付の ID → `visual_id` → 文を入れた場所）。

        待つ時間を過ぎた・取り消したら、読めた分と、試して読めなかった場所（文は None）を返す。
        1 つの失敗でほかを止めない。
        """
        reading = self._image_reading()
        if reading is None:
            return {}
        reader, model_id = reading
        limits = self.limits()
        started = time.monotonic()
        deadline = started + limits.image_timeout_seconds
        control = ReadControl(
            cancelled=control.cancelled,
            deadline=min(deadline, control.deadline) if control.deadline is not None else deadline,
        )

        files: dict[str, tuple[ChatAttachmentRecord, list[AttachmentVisual]]] = {}
        for record, visual in queue:
            files.setdefault(record.attachment_id, (record, []))[1].append(visual)
        found: dict[str, dict[str, AttachmentVisual]] = {}
        failed: list[str] = []
        finished = 0
        contents: dict[str, bytes | None] = {}
        for attachment_id in files:
            try:
                contents[attachment_id] = self.content(attachment_id)
            except Exception as exc:  # 画像だけを諦め、読めている本文は使う
                failed.append(type(exc).__name__)
                logger.warning(
                    "chat_attachment_images_content_failed",
                    extra={"attachment_id": attachment_id, "error_type": type(exc).__name__},
                )
                contents[attachment_id] = None
        # 抜けた後に残る処理も止める（製品の取消しの確認は、この thread だけで呼ぶ）。
        halted = threading.Event()
        halt = ReadControl(cancelled=halted.is_set, deadline=control.deadline)

        def extract(batch: _Batch) -> dict[str, bytes]:
            record, visuals = batch
            content = contents[record.attachment_id]
            if content is None:
                return {}
            return self._extract_images(record.file_name, content, visuals, halt)

        def read(image: bytes) -> str:
            return run_coroutine(lambda: reader(image, VISUAL_MEDIA_TYPE, IMAGE_READING_PROMPT))

        def keep(record: ChatAttachmentRecord, visual: AttachmentVisual, text: str | None) -> None:
            """結果を残す（None は、試して読めなかった場所。読む数の上限に数える）。"""
            found.setdefault(record.attachment_id, {})[visual.visual_id] = visual.model_copy(
                update={
                    "text": text,
                    "extractor": image_extractor(model_id),
                    "question_id": question_id,
                }
            )

        with observed_span(
            f"{self.product}.attachment_images",
            display=SpanDisplay(kind=IMAGE_READING_STEP, params={"done": 0, "total": len(queue)}),
        ) as span:
            # 呼び出しの記録（span・利用量）を引き継ぐ。止めたときは、応答を待たずに抜ける。
            pool = ThreadPoolExecutor(max_workers=limits.image_parallel)

            def start_extracting(batch: _Batch) -> None:
                extracting[pool.submit(copy_context().run, extract, batch)] = batch

            extracting: dict[Future[dict[str, bytes]], _Batch] = {}
            calling: dict[Future[str], tuple[ChatAttachmentRecord, AttachmentVisual]] = {}
            try:
                for record, visuals in files.values():
                    for start in range(0, len(visuals), VISUALS_PER_PROCESS):
                        start_extracting((record, visuals[start : start + VISUALS_PER_PROCESS]))
                while (extracting or calling) and not control.stopped:
                    waiting: list[Future[Any]] = [*extracting, *calling]
                    done, _ = wait(waiting, timeout=_LOCK_POLL_SECONDS, return_when=FIRST_COMPLETED)
                    for future in done:
                        error = future.exception()
                        if error is not None:
                            failed.append(type(error).__name__)
                        if future in extracting:
                            record, visuals = extracting.pop(future)
                            if error is not None and len(visuals) > 1:
                                # 重い・壊れた 1 つのために、一緒に取り出すほかの場所を諦めない。
                                for visual in visuals:
                                    start_extracting((record, [visual]))
                                continue
                            images = future.result() if error is None else {}
                            for visual in visuals:
                                image = images.get(visual.visual_id)
                                if image:
                                    call = pool.submit(copy_context().run, read, image)
                                    calling[call] = (record, visual)
                                    continue
                                finished += 1
                                if image is not None:  # 何も描かれていない
                                    keep(record, visual, "")
                        else:
                            record, visual = calling.pop(future)
                            finished += 1
                            text = visual_text(future.result()) if error is None else ""
                            keep(record, visual, text or None)
                    if done:
                        span.set_display(params={"done": finished})
            finally:
                halted.set()
                pool.shutdown(wait=False, cancel_futures=True)
            for future, (record, visual) in calling.items():
                if not future.cancelled():  # 応答を待たずに抜けた呼び出し
                    keep(record, visual, None)
            read_count = sum(
                visual.text is not None for items in found.values() for visual in items.values()
            )
            if not read_count:
                span.set_status("cancelled" if control.cancelled() else "failed")
        for attachment_id, items in found.items():
            self._save_visuals(attachment_id, items)
        logger.info(
            "chat_attachment_images_read",
            extra={
                "product": self.product,
                "requested": len(queue),
                "read": read_count,
                "error_types": sorted(set(failed)),
                "stopped": control.stopped,
                "elapsed_ms": round((time.monotonic() - started) * 1000),
            },
        )
        return found

    def _save_visuals(self, attachment_id: str, visuals: Mapping[str, AttachmentVisual]) -> None:
        """読めた文を解析の結果に足す（保存できなくても、この質問では使う）。"""
        lock = self._parse_lock(attachment_id)
        if not self._acquire(lock, ReadControl()):
            return
        try:
            # ほかの process が先に書き換えたら、読み直して合わせる。
            for _attempt in range(MAX_PARSE_ATTEMPTS):
                now = self._clock()
                record = self.store.get(attachment_id)
                parsed = self.store.parsed(attachment_id)
                state = record.outline.parse_state if record is not None else None
                if (
                    record is None
                    or parsed is None
                    or state is None
                    or state.status != "ready"
                    or state.parse_key != self._parse_key(record)
                ):
                    return
                merged = parsed.with_visuals(visuals)
                saved_state = state.model_copy(
                    update={"revision": state.revision + 1, "updated_at": now}
                )
                if self.store.replace_state(
                    attachment_id,
                    merged.outline().model_copy(update={"parse_state": saved_state}),
                    expected_revision=state.revision,
                    now=now,
                    parsed=merged,
                ):
                    return
        except Exception as exc:  # 保存だけの失敗。次の質問で読み直す
            logger.warning(
                "chat_attachment_images_save_failed",
                extra={"attachment_id": attachment_id, "error_type": type(exc).__name__},
            )
        finally:
            lock.release()

    def _parse_claimed(
        self, record: ChatAttachmentRecord, key: str, control: ReadControl
    ) -> AttachmentReadResult | None:
        """始めた試行で解析して保存する。ほかの試行が引き継いでいれば None（読み直す）。"""
        state = record.outline.parse_state
        if state is None:  # `_claim` が付けるので来ない
            raise RuntimeError("parse state missing")
        started = time.monotonic()
        content = self.store.content(record.attachment_id)
        if content is None:
            return AttachmentReadResult(record.attachment_id, "missing", message=_MISSING_MESSAGE)
        parsed: ParsedAttachment | None = None
        error_code = PARSE_FAILED_CODE
        error_message = _RETRY_MESSAGE
        retry_after: datetime | None = None
        attempts = state.attempts
        try:
            parsed = self._extract(record, content, control)
        except AttachmentReadStopped:
            return self._release(record, state, key)
        except ChatAttachmentError as exc:
            # 入力のせいの失敗（壊れた・暗号化・モデルが無い）。同じ原本と版では試し直さない。
            # 時間切れだけは機械の負荷でも起きるので、回数を決めて試し直す。
            attempts += 1
            if exc.code == PARSE_TIMEOUT_CODE and attempts < MAX_PARSE_ATTEMPTS:
                retry_after = self._clock() + timedelta(seconds=PARSE_RETRY_SECONDS * attempts)
            error_code = exc.code or PARSE_FAILED_CODE
            error_message = exc.public_message
        except Exception as exc:  # noqa: BLE001 - 一時的な失敗は回数と間隔を決めて試し直す
            attempts += 1
            if attempts < MAX_PARSE_ATTEMPTS:
                retry_after = self._clock() + timedelta(seconds=PARSE_RETRY_SECONDS * attempts)
            logger.warning(
                "chat_attachment_parse_error",
                extra={
                    "attachment_id": record.attachment_id,
                    "kind": record.kind,
                    "attempts": attempts,
                    "error_type": type(exc).__name__,
                },
            )
        now = self._clock()
        if parsed is not None:
            done = AttachmentParseState(
                status="ready",
                revision=state.revision + 1,
                parse_key=key,
                attempt_id=state.attempt_id,
                updated_at=now,
            )
            outline = parsed.outline().model_copy(update={"parse_state": done})
        else:
            done = AttachmentParseState(
                status="failed",
                revision=state.revision + 1,
                parse_key=key,
                attempt_id=state.attempt_id,
                attempts=attempts,
                retry_after=retry_after,
                error_code=error_code,
                error_message=error_message,
                updated_at=now,
            )
            # 前の結果の索引（#2652 より前の行・前の版）は残す（`_failed` が前の結果を読む）。
            outline = record.outline.model_copy(update={"parse_state": done})
        saved = self.store.replace_state(
            record.attachment_id,
            outline,
            expected_revision=state.revision,
            now=now,
            parsed=parsed,
        )
        logger.info(
            "chat_attachment_parsed",
            extra={
                "attachment_id": record.attachment_id,
                "product": self.product,
                "kind": record.kind,
                "status": done.status,
                "saved": saved,
                "extractor": parsed.extractor if parsed is not None else None,
                "elapsed_ms": round((time.monotonic() - started) * 1000),
                "model_calls": 1 if record.kind == "image" else 0,
            },
        )
        if not saved:
            # 消えた・期限の切れた行は復活させない。ほかの試行が引き継いだなら、その結果を読む。
            return None
        updated = record.model_copy(update={"outline": outline})
        if parsed is not None:
            return AttachmentReadResult(
                record.attachment_id, "ready", record=updated, parsed=parsed
            )
        return self._failed(updated, done)
