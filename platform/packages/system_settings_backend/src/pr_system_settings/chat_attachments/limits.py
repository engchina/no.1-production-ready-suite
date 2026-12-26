"""会話の添付の上限（共通の設定と、解析の安全のための定数。#2517）。

設定は `platform/.env`（3 製品で同じ値。属性は製品の Settings の同じ名前）:

- `PLATFORM_CHAT_ATTACHMENT_TTL_HOURS`（`chat_attachment_ttl_hours`）: 最後に使ってから
  消すまでの時間。
- `PLATFORM_CHAT_ATTACHMENT_MAX_BYTES`（`chat_attachment_max_bytes`）: 1 つのファイルの上限
  （この値未満を受け付ける。#7123）。
- `PLATFORM_CHAT_ATTACHMENT_MAX_FILES`（`chat_attachment_max_files`）: 1 つの会話（と送る前の
  1 回）の件数。
- `PLATFORM_CHAT_ATTACHMENT_IMAGE_MAX_COUNT`（`chat_attachment_image_max_count`）: 1 回の質問で
  画像として読む PDF の頁と、Word・PowerPoint の中の画像の合計（#7123）。
- `PLATFORM_CHAT_ATTACHMENT_IMAGE_PARALLEL`（`chat_attachment_image_parallel`）: 同時に読む数。
- `PLATFORM_CHAT_ATTACHMENT_IMAGE_TIMEOUT_SECONDS`（`chat_attachment_image_timeout_seconds`）: その
  読み取りを待つ時間。過ぎたら、読めた分で続ける。

解析の上限（文字数・行数・列数・zip の展開の大きさ）は、保存と解析の安全のための定数で設定にしない
（モデルへ渡す量はツールが 1 回に返す量で決まる）。
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Final

from .errors import ChatAttachmentError

CHAT_ATTACHMENT_DEFAULT_TTL_HOURS: Final = 24
CHAT_ATTACHMENT_TTL_HOURS_MIN: Final = 1
CHAT_ATTACHMENT_TTL_HOURS_MAX: Final = 720
CHAT_ATTACHMENT_DEFAULT_MAX_BYTES: Final = 50 * 1024 * 1024
CHAT_ATTACHMENT_MAX_BYTES_MIN: Final = 1024 * 1024
# Nginx の client_max_body_size（Agent 110M・RAG / NL2SQL 210M）に収まる値。
CHAT_ATTACHMENT_MAX_BYTES_MAX: Final = 100 * 1024 * 1024
CHAT_ATTACHMENT_DEFAULT_MAX_FILES: Final = 5
CHAT_ATTACHMENT_MAX_FILES_MIN: Final = 1
CHAT_ATTACHMENT_MAX_FILES_MAX: Final = 50
CHAT_ATTACHMENT_DEFAULT_IMAGE_MAX_COUNT: Final = 20
CHAT_ATTACHMENT_IMAGE_MAX_COUNT_MIN: Final = 1
CHAT_ATTACHMENT_IMAGE_MAX_COUNT_MAX: Final = 100
CHAT_ATTACHMENT_DEFAULT_IMAGE_PARALLEL: Final = 8
CHAT_ATTACHMENT_IMAGE_PARALLEL_MIN: Final = 1
CHAT_ATTACHMENT_IMAGE_PARALLEL_MAX: Final = 16
CHAT_ATTACHMENT_DEFAULT_IMAGE_TIMEOUT_SECONDS: Final = 120
CHAT_ATTACHMENT_IMAGE_TIMEOUT_SECONDS_MIN: Final = 10
CHAT_ATTACHMENT_IMAGE_TIMEOUT_SECONDS_MAX: Final = 600

# 解析の上限（定数）。
MAX_TEXT_CHARACTERS: Final = 2_000_000
MAX_TABLE_ROWS: Final = 50_000
MAX_TABLE_COLUMNS: Final = 200
MAX_CELL_CHARACTERS: Final = 4_000
MAX_PDF_PAGES: Final = 2_000
MAX_SLIDES: Final = 1_000
# Office（zip）の展開の合計と 1 つの部分の上限（zip bomb）。
MAX_ZIP_UNCOMPRESSED_BYTES: Final = 300 * 1024 * 1024
MAX_ZIP_MEMBER_BYTES: Final = 100 * 1024 * 1024
MAX_ZIP_ENTRIES: Final = 20_000
# 画像の画素数（幅 × 高さ）の上限。圧縮した大きさが小さくても、開くとメモリを使い切る画像を断る。
MAX_IMAGE_PIXELS: Final = 64_000_000
# プレビューの頁の画像の画素数（A4 の 288 dpi は 786 万画素）。
MAX_PREVIEW_PIXELS: Final = 16_000_000
# モデルへ渡す頁・文書の中の画像の、長い辺の画素数。
VISUAL_MAX_SIDE: Final = 2_200
# これより短い辺の画像は、線・記号の飾りとして読まない。
VISUAL_MIN_SIDE: Final = 32
# 頁・画像を取り出す 1 回の process の、時間の上限（秒）と数。起動に 1 秒ほどかかるのでまとめて
# 取り出し、失敗したら 1 つずつ取り出し直す。
VISUAL_TIMEOUT_SECONDS: Final = 30
VISUALS_PER_PROCESS: Final = 5
# 解析の別 process（`isolation`）の上限: 時間（秒）・メモリ・結果の大きさ・同時に動かす数。
# 実測: 50,000 行の Excel で 10 列は 22 秒、20 列（55 MB）は 52 秒。
# 数式のある Excel は 2 回開くので、さらにかかる。
PARSE_TIMEOUT_SECONDS: Final = 120.0
PARSE_MEMORY_BYTES: Final = 2 * 1024 * 1024 * 1024
MAX_PARSED_JSON_BYTES: Final = 128 * 1024 * 1024
MAX_PARSE_PROCESSES: Final = 4
# 1 回の質問でモデルへ渡す添付の文の合計（見積もりの token。超えたら関係する箇所を選ぶ。#7123）。
MODEL_TEXT_TOKENS: Final = 12_000
# 見出しの無いテキストを区切る大きさ（文字）。
TEXT_SECTION_CHARACTERS: Final = 4_000
# 期限の切れた行を 1 回の操作で消す件数。
PURGE_BATCH_SIZE: Final = 100


@dataclass(frozen=True)
class ChatAttachmentLimits:
    ttl_hours: int
    max_bytes: int
    max_files: int
    image_max_count: int
    image_parallel: int
    image_timeout_seconds: int


def _clamped(settings: object, name: str, default: int, low: int, high: int) -> int:
    raw = getattr(settings, name, default)
    try:
        value = int(raw)
    except (TypeError, ValueError):
        return default
    return min(max(value, low), high)


def chat_attachment_limits(settings: object) -> ChatAttachmentLimits:
    """製品の Settings の共通の設定（無い属性は既定、範囲の外は寄せる）。"""
    return ChatAttachmentLimits(
        ttl_hours=_clamped(
            settings,
            "chat_attachment_ttl_hours",
            CHAT_ATTACHMENT_DEFAULT_TTL_HOURS,
            CHAT_ATTACHMENT_TTL_HOURS_MIN,
            CHAT_ATTACHMENT_TTL_HOURS_MAX,
        ),
        max_bytes=_clamped(
            settings,
            "chat_attachment_max_bytes",
            CHAT_ATTACHMENT_DEFAULT_MAX_BYTES,
            CHAT_ATTACHMENT_MAX_BYTES_MIN,
            CHAT_ATTACHMENT_MAX_BYTES_MAX,
        ),
        max_files=_clamped(
            settings,
            "chat_attachment_max_files",
            CHAT_ATTACHMENT_DEFAULT_MAX_FILES,
            CHAT_ATTACHMENT_MAX_FILES_MIN,
            CHAT_ATTACHMENT_MAX_FILES_MAX,
        ),
        image_max_count=_clamped(
            settings,
            "chat_attachment_image_max_count",
            CHAT_ATTACHMENT_DEFAULT_IMAGE_MAX_COUNT,
            CHAT_ATTACHMENT_IMAGE_MAX_COUNT_MIN,
            CHAT_ATTACHMENT_IMAGE_MAX_COUNT_MAX,
        ),
        image_parallel=_clamped(
            settings,
            "chat_attachment_image_parallel",
            CHAT_ATTACHMENT_DEFAULT_IMAGE_PARALLEL,
            CHAT_ATTACHMENT_IMAGE_PARALLEL_MIN,
            CHAT_ATTACHMENT_IMAGE_PARALLEL_MAX,
        ),
        image_timeout_seconds=_clamped(
            settings,
            "chat_attachment_image_timeout_seconds",
            CHAT_ATTACHMENT_DEFAULT_IMAGE_TIMEOUT_SECONDS,
            CHAT_ATTACHMENT_IMAGE_TIMEOUT_SECONDS_MIN,
            CHAT_ATTACHMENT_IMAGE_TIMEOUT_SECONDS_MAX,
        ),
    )


def file_too_large(max_bytes: int) -> ChatAttachmentError:
    return ChatAttachmentError(
        413,
        f"添付できるファイルは 1 つ {format_bytes(max_bytes)} 未満です。",
        code="CHAT_ATTACHMENT_TOO_LARGE",
    )


def format_bytes(value: int) -> str:
    """画面と同じ「50 MB」の形（1024 の倍数）。"""
    if value >= 1024 * 1024:
        size = value / (1024 * 1024)
        return f"{size:.0f} MB" if size >= 10 or size.is_integer() else f"{size:.1f} MB"
    if value >= 1024:
        return f"{value / 1024:.0f} KB"
    return f"{value} B"
