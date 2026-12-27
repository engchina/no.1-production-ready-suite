"""会話の添付（チャットの作業ファイル。3 製品共通。#2517）。

会話の期間だけ使うファイルを Oracle AI Database（`PLATFORM_CHAT_ATTACHMENTS`）に保存し、
送信した後に文字と節・表へ解析して（#2652）、モデルには索引だけを渡し、必要な部分をツールで
読ませる。

検査・解析・画像の読み取り・安全チェック・質問に渡す文の選び方・知らせは、3 製品で同じコードを使う。
製品が持つのは、会話の持ち主の判定、モデルの呼び出し口、結果をその製品の形にするところだけ（#7123）。

- `parsing`: 入力の検査（種類・magic・zip の構造・画素数）と解析（PDF・Word・PowerPoint・
  Excel・CSV・テキスト・画像）
- `isolation`: 解析と画像の取り出しを時間とメモリの上限を付けた別の process で行う
- `guard`: モデルに渡す文の安全チェック
- `reading`: 質問に使う文を選ぶ（RAG・NL2SQL）
- `provider`: 製品が使うサービスの入口
- `store`: 保存（Oracle / メモリ）
- `service`: 受け付け・見え方・会話への結び付け・期限・送信した後の解析・画像の頁の読み取りと再利用
- `tools`: 読むツールの中核（`chat_attachment_list` / `_read_section` / `_read_rows` / `_find`）
- `preview`: 送る前と後のプレビュー（PDF の頁・画像・読み取った文と表）
- `router`: API（`/chat-attachments`）
"""

from .errors import ChatAttachmentError
from .isolation import ReadControl
from .limits import (
    CHAT_ATTACHMENT_DEFAULT_IMAGE_MAX_COUNT,
    CHAT_ATTACHMENT_DEFAULT_IMAGE_PARALLEL,
    CHAT_ATTACHMENT_DEFAULT_IMAGE_TIMEOUT_SECONDS,
    CHAT_ATTACHMENT_DEFAULT_MAX_BYTES,
    CHAT_ATTACHMENT_DEFAULT_MAX_FILES,
    CHAT_ATTACHMENT_DEFAULT_TTL_HOURS,
    CHAT_ATTACHMENT_IMAGE_MAX_COUNT_MAX,
    CHAT_ATTACHMENT_IMAGE_MAX_COUNT_MIN,
    CHAT_ATTACHMENT_IMAGE_PARALLEL_MAX,
    CHAT_ATTACHMENT_IMAGE_PARALLEL_MIN,
    CHAT_ATTACHMENT_IMAGE_TIMEOUT_SECONDS_MAX,
    CHAT_ATTACHMENT_IMAGE_TIMEOUT_SECONDS_MIN,
    CHAT_ATTACHMENT_MAX_BYTES_MAX,
    CHAT_ATTACHMENT_MAX_BYTES_MIN,
    CHAT_ATTACHMENT_MAX_FILES_MAX,
    CHAT_ATTACHMENT_MAX_FILES_MIN,
    CHAT_ATTACHMENT_TTL_HOURS_MAX,
    CHAT_ATTACHMENT_TTL_HOURS_MIN,
    ChatAttachmentLimits,
    chat_attachment_limits,
)
from .models import (
    AttachmentNotice,
    AttachmentParseState,
    AttachmentReadResult,
    ChatAttachmentData,
    ChatAttachmentListData,
    ChatAttachmentRecord,
    ChatAttachmentReference,
    ParsedAttachment,
    attachments_unavailable,
    is_safety_notice,
)
from .notice_text import attachment_notices_text
from .parsing import ImageReader, inspect_attachment, parse_document
from .provider import ChatAttachmentServiceProvider, vision_model_id
from .reading import AttachmentReading, AttachmentUnit, read_attachments, run_coroutine
from .router import build_chat_attachment_router
from .service import ChatAttachmentService
from .settings import (
    CHAT_ATTACHMENT_SETTINGS_TABLE,
    ChatAttachmentSettingsProvider,
    ChatAttachmentSettingsRecord,
    InMemoryChatAttachmentSettingsStore,
    build_chat_attachment_settings_router,
)
from .store import (
    CHAT_ATTACHMENT_TABLES,
    CHAT_ATTACHMENTS_TABLE,
    ChatAttachmentStore,
    InMemoryChatAttachmentStore,
    OracleChatAttachmentStore,
)
from .tools import (
    CHAT_ATTACHMENT_TOOL_NAMES,
    CHAT_ATTACHMENT_TOOL_SPECS,
    VIEW_IMAGE_TOOL_NAME,
    AttachmentImage,
    ChatAttachmentToolError,
    ChatAttachmentToolset,
    ChatAttachmentToolSpec,
)

__all__ = [
    "VIEW_IMAGE_TOOL_NAME",
    "AttachmentImage",
    "AttachmentNotice",
    "AttachmentParseState",
    "AttachmentReadResult",
    "AttachmentReading",
    "AttachmentUnit",
    "CHAT_ATTACHMENT_SETTINGS_TABLE",
    "ChatAttachmentSettingsProvider",
    "ChatAttachmentSettingsRecord",
    "InMemoryChatAttachmentSettingsStore",
    "build_chat_attachment_settings_router",
    "CHAT_ATTACHMENTS_TABLE",
    "CHAT_ATTACHMENT_TABLES",
    "CHAT_ATTACHMENT_DEFAULT_IMAGE_MAX_COUNT",
    "CHAT_ATTACHMENT_DEFAULT_IMAGE_PARALLEL",
    "CHAT_ATTACHMENT_DEFAULT_IMAGE_TIMEOUT_SECONDS",
    "CHAT_ATTACHMENT_IMAGE_MAX_COUNT_MAX",
    "CHAT_ATTACHMENT_IMAGE_MAX_COUNT_MIN",
    "CHAT_ATTACHMENT_IMAGE_PARALLEL_MAX",
    "CHAT_ATTACHMENT_IMAGE_PARALLEL_MIN",
    "CHAT_ATTACHMENT_IMAGE_TIMEOUT_SECONDS_MAX",
    "CHAT_ATTACHMENT_IMAGE_TIMEOUT_SECONDS_MIN",
    "CHAT_ATTACHMENT_DEFAULT_MAX_BYTES",
    "CHAT_ATTACHMENT_DEFAULT_MAX_FILES",
    "CHAT_ATTACHMENT_DEFAULT_TTL_HOURS",
    "CHAT_ATTACHMENT_MAX_BYTES_MAX",
    "CHAT_ATTACHMENT_MAX_BYTES_MIN",
    "CHAT_ATTACHMENT_MAX_FILES_MAX",
    "CHAT_ATTACHMENT_MAX_FILES_MIN",
    "CHAT_ATTACHMENT_TOOL_NAMES",
    "CHAT_ATTACHMENT_TOOL_SPECS",
    "CHAT_ATTACHMENT_TTL_HOURS_MAX",
    "CHAT_ATTACHMENT_TTL_HOURS_MIN",
    "ChatAttachmentData",
    "ChatAttachmentError",
    "ChatAttachmentLimits",
    "ChatAttachmentListData",
    "ChatAttachmentRecord",
    "ChatAttachmentReference",
    "ChatAttachmentService",
    "ChatAttachmentServiceProvider",
    "ChatAttachmentStore",
    "ChatAttachmentToolError",
    "ChatAttachmentToolSpec",
    "ChatAttachmentToolset",
    "ImageReader",
    "InMemoryChatAttachmentStore",
    "OracleChatAttachmentStore",
    "ParsedAttachment",
    "ReadControl",
    "build_chat_attachment_router",
    "chat_attachment_limits",
    "inspect_attachment",
    "attachment_notices_text",
    "attachments_unavailable",
    "parse_document",
    "read_attachments",
    "is_safety_notice",
    "run_coroutine",
    "vision_model_id",
]
