"""会話の添付の型（保存・解析・API・ツールで共有する。#2517）。

解析の状態（#2652）: アップロードは原本の保存だけで、解析は送信した後の読み取りで始める。状態は
`OUTLINE_JSON` の `parse_state`（列は足さない）。`parse_state` の無い行は #2652 より前に
アップロードの時点で解析した行で、解析済みとして読む。
"""

from __future__ import annotations

from collections.abc import Iterable, Mapping
from dataclasses import dataclass
from datetime import datetime
from typing import Literal

from pydantic import BaseModel, Field

ChatAttachmentProduct = Literal["rag", "nl2sql", "agent"]
ChatAttachmentKind = Literal["pdf", "word", "powerpoint", "excel", "csv", "text", "image"]
# 解析の状態（#2652）。pending = 未解析・parsing = 解析中（`lease_expires_at` まで）・ready = 完了
# （内容が空でも ready）・failed = 失敗（`error_code`）。
AttachmentParseStatus = Literal["pending", "parsing", "ready", "failed"]
# 添付を読むときの結果（`AttachmentReadResult.status`）。missing = 期限切れ・削除。
AttachmentReadStatus = Literal["ready", "parsing", "failed", "missing"]
# 表として読める種類（`chat_attachment_read_rows` と NL2SQL の照合の対象）。
TABULAR_KINDS: frozenset[str] = frozenset({"excel", "csv"})

# 1 つのセルの値。数値・真偽は保ち、日付・時刻は ISO 8601 の文字列にする。
CellValue = str | int | float | bool | None

# Excel の読み方の版（#2544）。解析の結果（`PARSED_JSON` / `OUTLINE_JSON`）の中に置き、古い版で
# 解析した Excel の添付は、使うときに原本から解析し直す（DB の列は足さない）。
# 3: 表の下の注記の行を表にせず「注記」の節にした（#3566）。
# 4: 途中で切れた表の印を足し、行の上限で読むのをやめる（#7123）。
# 5: 説明・注記のセルの範囲を、全部の行を囲む範囲にした（#7123）。
EXCEL_PARSER_VERSION = 5


class SourceLocation(BaseModel):
    """Excel の元の場所（#2544。シートの元の行番号・セル範囲。空の行を除いても振り直さない）。"""

    row_start: int
    row_end: int
    cell_range: str
    # 帳票の項目のラベルと値のセル（帳票だけ）。
    label_cell: str | None = None
    value_cell: str | None = None

    @classmethod
    def enclosing(cls, cell_ranges: Iterable[str]) -> SourceLocation:
        """全部の範囲を囲む場所。行や項目ごとに列の位置と幅が違っても、端が欠けない。"""
        from openpyxl.utils.cell import coordinate_to_tuple, get_column_letter

        corners = [coordinate_to_tuple(cell) for item in cell_ranges for cell in item.split(":")]
        rows, columns = [row for row, _ in corners], [column for _, column in corners]
        top, bottom = min(rows), max(rows)
        left, right = get_column_letter(min(columns)), get_column_letter(max(columns))
        return cls(row_start=top, row_end=bottom, cell_range=f"{left}{top}:{right}{bottom}")


class ParsedSection(BaseModel):
    """文書の 1 つの節（PDF は 1 頁、PowerPoint は 1 スライド、Word・テキストは見出しの区切り）。"""

    section_id: str
    title: str
    level: int = 1
    page: int | None = None
    text: str
    # Excel の節（手順書の手順・表頭より上の行）の、シートと元の場所（#2544）。
    sheet: str | None = None
    location: SourceLocation | None = None
    # 画像を既定の Vision モデルで読み取った文か（原文の文字ではない。#7123）。
    from_image: bool = False


class AttachmentVisual(BaseModel):
    """文字を取り出せず、画像として読む場所（PDF の文字の無い頁、Word・PowerPoint の中の画像）。

    読み取りは送信の後に必要な分だけ行い、読めた文をここに保存して次の質問でも使う（#7123）。
    """

    # 節の ID と同じ使い方（PDF の頁は `p<頁>`、画像は `i<番号>`）。
    visual_id: str
    title: str
    page: int | None = None
    # Office の zip の中の画像の部分（PDF の頁は None）。
    part: str | None = None
    # この場所より前にある節の数（読み取った文を元の順に差し込む）。
    after: int = 0
    # 読み取った文（None はまだ読めていない。空は、何も描かれていない頁）。
    text: str | None = None
    # 読み取ったモデルと指示の版（`vision:<モデル>@<指示の版>`）。
    extractor: str | None = None
    # 読み取りを試した質問（同じ質問の別の読み取りと、読む数の上限を合わせて数える。無ければ空）。
    question_id: str = ""


class ParsedSheet(BaseModel):
    """表の 1 つのシート（「1 行 = 列名 + 値」。`rows` の各行は `columns` と同じ並び）。"""

    sheet: str
    columns: list[str]
    rows: list[list[CellValue]]
    # Excel の行ごとの元の場所（`rows` と同じ並び。#2544。CSV と古い解析の結果は None）。
    locations: list[SourceLocation] | None = None
    # Excel の読み方（table = 表 / form = 帳票の「項目・値」）と、元のシート名・範囲（#2544）。
    layout: str | None = None
    source_sheet: str | None = None
    region: str | None = None
    # 上限の行・列で切れた（途中までの表。集計に使うと誤った値になる。#7123）。
    truncated: bool = False


class ParsedAttachment(BaseModel):
    """解析の結果（`PARSED_JSON`）。"""

    sections: list[ParsedSection] = Field(default_factory=list)
    sheets: list[ParsedSheet] = Field(default_factory=list)
    warnings: list[str] = Field(default_factory=list)
    # 読み方の版（Excel だけ。#2544。None は版を持たない古い結果か Excel 以外）。
    parser_version: int | None = None
    # 画像として読む場所（黙って捨てず、読めなかった場所は知らせる。#2652・#7123）。
    visuals: list[AttachmentVisual] = Field(default_factory=list)
    # 読み取らないグラフ・図形などがあるスライド（警告 `graphics_not_read`）。
    graphics_pages: list[int] = Field(default_factory=list)
    # 内容を取り出したもの（`pdf@1` などの parser と版、画像は `vision:<モデル>@<指示の版>`）。
    extractor: str | None = None

    def is_empty(self) -> bool:
        """読める内容（節・行）が無いか（解析の失敗とは別。#2652）。"""
        return not any(section.text for section in self.sections) and not any(
            sheet.rows for sheet in self.sheets
        )

    def readable(self) -> ParsedAttachment:
        """画像を読み取った文を、元の場所の節として差し込んだ内容。"""
        read = [visual for visual in self.visuals if visual.text]
        if not read:
            return self
        sections: list[ParsedSection] = []
        for index in range(len(self.sections) + 1):
            sections.extend(
                ParsedSection(
                    section_id=visual.visual_id,
                    title=visual.title,
                    page=visual.page,
                    text=visual.text or "",
                    from_image=True,
                )
                for visual in read
                if min(visual.after, len(self.sections)) == index
            )
            sections.extend(self.sections[index : index + 1])
        return self.model_copy(update={"sections": sections})

    def unread(self) -> list[AttachmentVisual]:
        """まだ文にできていない画像の場所。"""
        return [visual for visual in self.visuals if visual.text is None]

    def with_visuals(self, read: Mapping[str, AttachmentVisual]) -> ParsedAttachment:
        """読み取った場所（`visual_id` → 文を入れた場所）を合わせた内容。

        文の無い（試して読めなかった）場所は、試した質問だけを残し、前に読めた文は消さない。
        """

        def merged(visual: AttachmentVisual) -> AttachmentVisual:
            new = read.get(visual.visual_id, visual)
            if new.text is None:
                return visual.model_copy(update={"question_id": new.question_id})
            return new

        return self.model_copy(update={"visuals": [merged(visual) for visual in self.visuals]})

    def outline(self) -> AttachmentOutline:
        return AttachmentOutline(
            sections=[
                SectionOutline(
                    section_id=section.section_id,
                    title=section.title,
                    level=section.level,
                    page=section.page,
                    characters=len(section.text),
                    sheet=section.sheet,
                )
                for section in self.readable().sections
            ],
            sheets=[
                SheetOutline(
                    sheet=sheet.sheet,
                    columns=sheet.columns,
                    row_count=len(sheet.rows),
                    layout=sheet.layout,
                    source_sheet=sheet.source_sheet,
                    region=sheet.region,
                )
                for sheet in self.sheets
            ],
            warnings=list(self.warnings),
            parser_version=self.parser_version,
            unread_images=[
                UnreadImage(section_id=visual.visual_id, title=visual.title, page=visual.page)
                for visual in self.unread()
            ],
            extractor=self.extractor,
        )


class SectionOutline(BaseModel):
    section_id: str
    title: str
    level: int = 1
    page: int | None = None
    characters: int
    # Excel の節のシート（#2544）。
    sheet: str | None = None


class UnreadImage(BaseModel):
    """まだ文にしていない画像の場所（`section_id` を指定して読むと読み取る）。"""

    section_id: str
    title: str
    page: int | None = None


class SheetOutline(BaseModel):
    sheet: str
    columns: list[str]
    row_count: int
    # Excel の読み方・元のシート名・範囲（#2544。CSV と古い索引は None）。
    layout: str | None = None
    source_sheet: str | None = None
    region: str | None = None


class AttachmentParseState(BaseModel):
    """解析の状態（`OUTLINE_JSON` の `parse_state`。#2652）。

    書き換えは `revision` を比べて 1 つだけが成功する（同時のアクセス・再試行で二重に解析しない。
    古い試行の遅い完了は `revision` が合わずに捨てる）。
    """

    status: AttachmentParseStatus = "pending"
    # 書き換えのたびに 1 増やす（比べて書き換える。`store.replace_state`）。
    revision: int = 1
    # 解析の結果を再利用するキー（原本の hash・parser の版・出力に影響する解析の設定）。
    parse_key: str | None = None
    attempt_id: str | None = None
    # 同じ `parse_key` で続けて失敗した回数。
    attempts: int = 0
    # 解析中の試行の期限（過ぎたら終わった process の試行とみなし、引き継ぐ）。
    lease_expires_at: datetime | None = None
    # 失敗の後、もう一度試してよい時刻（None は試さない）。
    retry_after: datetime | None = None
    error_code: str | None = None
    error_message: str | None = None
    updated_at: datetime | None = None


class AttachmentOutline(BaseModel):
    """節・シートの索引と解析の状態（`OUTLINE_JSON`。一覧・モデルへの索引に使い、本文を持たない）。"""

    sections: list[SectionOutline] = Field(default_factory=list)
    sheets: list[SheetOutline] = Field(default_factory=list)
    warnings: list[str] = Field(default_factory=list)
    parser_version: int | None = None
    unread_images: list[UnreadImage] = Field(default_factory=list)
    extractor: str | None = None
    # 解析の状態（#2652）。None は #2652 より前にアップロードの時点で解析した行（解析済み）。
    parse_state: AttachmentParseState | None = None

    @property
    def parse_status(self) -> AttachmentParseStatus:
        return self.parse_state.status if self.parse_state is not None else "ready"

    @property
    def revision(self) -> int:
        return self.parse_state.revision if self.parse_state is not None else 0


class ChatAttachmentRecord(BaseModel):
    """保存した添付の 1 行（原本と解析の本文を除く）。"""

    attachment_id: str
    product: ChatAttachmentProduct
    owner_user_uuid: str
    uploaded_by_user_uuid: str
    conversation_id: str | None = None
    file_name: str
    media_type: str
    kind: ChatAttachmentKind
    size_bytes: int
    content_sha256: str
    outline: AttachmentOutline
    created_at: datetime
    expires_at: datetime


class ChatAttachmentData(BaseModel):
    """API が返す添付の要約。"""

    attachment_id: str
    file_name: str
    media_type: str
    kind: ChatAttachmentKind
    size_bytes: int
    conversation_id: str | None = None
    section_count: int
    sheets: list[SheetOutline] = Field(default_factory=list)
    warnings: list[str] = Field(default_factory=list)
    # 解析の状態（#2652。アップロードの直後は pending。解析は送信した後に読むときに行う）。
    parse_status: AttachmentParseStatus = "pending"
    created_at: datetime
    expires_at: datetime
    # 添付した人が見る人でないとき（system_admin がほかの利用者の会話で添付した）だけ False。
    uploaded_by_me: bool = True

    @classmethod
    def from_record(
        cls, record: ChatAttachmentRecord, *, viewer_user_uuid: str
    ) -> ChatAttachmentData:
        return cls(
            attachment_id=record.attachment_id,
            file_name=record.file_name,
            media_type=record.media_type,
            kind=record.kind,
            size_bytes=record.size_bytes,
            conversation_id=record.conversation_id,
            section_count=len(record.outline.sections),
            sheets=record.outline.sheets,
            warnings=record.outline.warnings,
            parse_status=record.outline.parse_status,
            created_at=record.created_at,
            expires_at=record.expires_at,
            uploaded_by_me=record.uploaded_by_user_uuid == viewer_user_uuid,
        )


class ChatAttachmentLimitsData(BaseModel):
    """画面が添付の前に確かめる上限（`platform/.env` の共通の設定）。"""

    # この値未満のファイルを受け付ける。
    max_bytes: int
    max_files: int
    ttl_hours: int
    # 受け付ける拡張子（`.pdf` など。画面の `accept` と案内）。
    accept: list[str]
    # 製品の「運用設定 › チャットの添付」で有効か（無効なら画面は添付の操作を出さない）。
    enabled: bool = False
    # 画像を読み取れるモデル（既定の Vision モデル）があるか。画像は無くても添付でき（#2652）、
    # 読み取るときにモデルが無いことを示す。
    image_enabled: bool


class ChatAttachmentListData(BaseModel):
    items: list[ChatAttachmentData]
    limits: ChatAttachmentLimitsData


class ChatAttachmentReference(BaseModel):
    """発話の記録に残す添付（名前と種類。期限で添付が消えても発話の表示に残す）。"""

    attachment_id: str
    file_name: str
    kind: ChatAttachmentKind
    size_bytes: int = 0
    # 送信の時点の原本の hash（読む対象と版を固定する。#2652。古い発話の記録は None）。
    content_sha256: str | None = None


class AttachmentNotice(BaseModel):
    """添付の使い方の知らせ（3 製品で同じ形。回答の下に出す。#7123）。

    `code` は解析の警告（`parsing.WARNING_*`）か、質問に使うときの理由（`NOTICE_*`）。文は画面が
    code から作る。`pages` は読めなかった頁など。
    """

    attachment_id: str
    file_name: str
    code: str
    pages: list[int] = Field(default_factory=list)


# 会話の添付そのものを読み込めなかった（どの添付かは分からない）。
NOTICE_UNAVAILABLE = "unavailable"
# 読めなかった（壊れた・暗号化・時間切れなど）。
NOTICE_UNREADABLE = "unreadable"
# 質問に関係する箇所だけを使った。
NOTICE_PARTIAL = "partial"
# Word・PowerPoint の中の画像を読めなかった（PDF の頁は `pdf_page_without_text`）。
NOTICE_IMAGE_NOT_READ = "image_not_read"
# 途中で切れた表なので、集計に使わなかった。
NOTICE_TABLE_NOT_USED = "table_not_used"
# 安全チェックで問題が見つかった・検査を完了できなかったので、使わなかった。
NOTICE_SAFETY_BLOCKED = "safety_blocked"
NOTICE_SAFETY_UNAVAILABLE = "safety_unavailable"


@dataclass(frozen=True)
class AttachmentReadResult:
    """添付を読むための解析の結果（`ensure_parsed`。#2652）。

    - ready: `parsed` を読める（内容が空なら `parsed.is_empty()`）。`reused` は保存の再利用。
    - parsing: ほかの試行が解析中（待つ時間を過ぎた）。
    - failed: 解析に失敗した・読み取りのモデルが無い（`error_code` / `message`）。
    - missing: 期限が切れた・削除された（読めない。別のファイルや版で補わない）。
    """

    attachment_id: str
    status: AttachmentReadStatus
    record: ChatAttachmentRecord | None = None
    parsed: ParsedAttachment | None = None
    reused: bool = False
    error_code: str | None = None
    message: str | None = None


def attachments_unavailable() -> AttachmentNotice:
    """会話の添付を読み込めずに続けたことの知らせ。"""
    return AttachmentNotice(attachment_id="", file_name="", code=NOTICE_UNAVAILABLE)


def is_safety_notice(notice: AttachmentNotice) -> bool:
    """安全チェックで外した添付の知らせか。"""
    return notice.code in (NOTICE_SAFETY_BLOCKED, NOTICE_SAFETY_UNAVAILABLE)
