"""チャンク分割。日本語テキストと章節構造を考慮した分割を行う。"""

import hashlib
import json
import re
from bisect import bisect_left, bisect_right
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field, replace
from typing import Annotated

from pydantic import BeforeValidator
from rag_parser_core.chunk_separators import (
    separator_unit_spans,
    split_delimiter_spans,
    split_oversized_span,
)
from rag_parser_core.extraction import (
    EXTRACTED_FIELD_KEY,
    FIELD_SOURCE_ELEMENT_KEY,
    NAV_SUMMARY_KEY,
    SEARCHABLE_ELEMENT_KINDS,
    DocumentElement,
    StructuredExtraction,
    bullet_line,
    heading_level_from_prefix,
    is_derived_content,
    numbered_heading_line,
)
from rag_parser_core.language.text import text_patterns
from rag_parser_core.non_source_text import (
    NON_SOURCE_RANGES_KEY,
    TextRanges,
    dump_ranges,
    join_ranges,
    load_ranges,
    slice_ranges,
)
from rag_parser_core.parsed_table import (
    ParsedTableBinding,
    html_table_layout,
    parsed_table_bindings,
)
from rag_parser_core.sheet_records import TABLE_LOCATOR_METADATA_KEYS
from rag_parser_core.structured_records import (
    JSONL_RECORD_BOUNDARY,
    STRUCTURED_RECORD_ID_KEY,
    RecordBoundaryError,
    has_record_boundaries,
    record_boundary_plain_text,
    split_record_boundary_text,
)
from rag_parser_core.vision_text import load_vision_text_projection, text_sha256
from rag_parser_core.vision_text_map import (
    VISION_ASSEMBLY_KEY,
    VISION_CHUNK_MAP_KEY,
    VISION_RAW_PROJECTION_KEY,
    ProjectedVisionText,
    VisionTextRange,
    VisionTextSource,
    chunk_projected_text,
    chunk_projection_metadata,
    positioned_vision_assembly,
    projected_element_text,
    require_element_vision_projection,
)
from rag_parser_core.xml_tree_json import (
    XML_TREE_LOOKUP_KEYS_KEY,
    XML_TREE_METADATA_PREFIX,
    SourceParagraph,
    source_paragraphs,
    xml_tree_lookup_keys,
    xml_tree_search_text,
)

# 終端句読点 + 後続の閉じ記号列(」』)】等)の直後を文境界とする。
# 閉じ記号を次文の先頭へ送らないため、lookbehind ではなく境界そのものを match する。
_sentence_boundaries: dict[str, re.Pattern[str]] = {}


def sentence_boundary() -> re.Pattern[str]:
    """文の終わりの記号と後続の閉じ記号列の直後（文末の記号・閉じ記号は言語資源。#2181）。"""
    text = text_patterns()
    key = text.sentence_end + text.sentence_closer
    pattern = _sentence_boundaries.get(key)
    if pattern is None:
        pattern = re.compile(rf"{text.sentence_end}{text.sentence_closer}*\s*")
        _sentence_boundaries.clear()
        _sentence_boundaries[key] = pattern
    return pattern


MARKDOWN_HEADING = re.compile(r"^(?P<marks>#{1,6})\s+(?P<title>.+)$")
TABLE_LINE = re.compile(r"^\s*\|.+\|\s*$")

type ChunkMetadata = dict[str, str | int | float | bool | None]


@dataclass
class Chunk:
    """分割後のチャンク。"""

    text: str
    index: int
    start_offset: int
    end_offset: int
    metadata: ChunkMetadata = field(default_factory=dict)


@dataclass(frozen=True)
class _SectionSegment:
    """章節単位の入力断片。"""

    text: str
    start_offset: int
    level: int
    title: str | None
    path: tuple[str, ...]


@dataclass(frozen=True)
class _ElementSpan:
    """構造化抽出 element を chunking しやすい形にしたもの。"""

    text: str
    start_offset: int
    end_offset: int
    kind: str
    content_kind: str
    page_number: int | None
    section_path: tuple[str, ...]
    section_level: int
    section_title: str | None
    element_id: str
    parent_id: str | None
    source_parser: str | None
    link_urls: tuple[str, ...]
    link_texts: tuple[str, ...]
    page_width: float | None
    page_height: float | None
    page_rotation: int | None
    bbox_json: str | None
    bbox_coordinate_mode: str | None
    bbox_unit: str | None
    chunk_template: str | None
    code_language: str | None
    equation_delimiter: str | None
    equation_format: str | None
    formula_count: int | None
    formula_cell_refs: tuple[str, ...]
    formula_cells: tuple[str, ...]
    formula_cell_row: int | None
    formula_cell_col: int | None
    formula_value: str | None
    table_id: str | None
    table_caption: str | None
    table_row_count: int | None
    table_column_count: int | None
    asset_id: str | None
    asset_kind: str | None
    # 表計算の行の場所（前処理 excel_to_jsonl の行の記録。#1221）。
    vision_projection: ProjectedVisionText | None = None
    sheet_name: str | None = None
    sheet_row_start: int | None = None
    sheet_row_end: int | None = None
    sheet_column_start: str | None = None
    sheet_column_end: str | None = None
    # 1 シートを複数の表に分けたときの表の番号（#2516。親・chunk を表ごとに分ける）。
    sheet_table_index: int | None = None
    # 図の本文を Vision（VLM）が書いたか（解析の OCR・キャプションのままなら False。#1282）。
    vision_described: bool = False
    # 原本でこの要素の前に空行がある（#5422）。chunk の本文で要素の間を空行にする。
    blank_line_before: bool = False
    # XML ツリー JSON の解析の要素の引用ラベルなどの metadata（``xml_tree_`` で始まる key。#2024）。
    xml_tree_metadata: tuple[tuple[str, str | int | float | bool | None], ...] = ()
    # 要素の由来の metadata（``ELEMENT_PROVENANCE_METADATA_KEYS``。#2590）。
    provenance_metadata: tuple[tuple[str, str | int | float | bool], ...] = ()
    # 表の 1 行の記録のセルの座標（``TABLE_LOCATOR_METADATA_KEYS``。#3262）。
    table_locator_metadata: tuple[tuple[str, str | int], ...] = ()
    # 解析の表の格子と要素の本文の行の対応（``row_basis=parsed_table``。#3429）。
    parsed_table: ParsedTableBinding | None = None
    # 解析器が本文に付けた、原文に無い範囲（span の本文の座標。#5305）。
    non_source_ranges: TextRanges = ()

    @property
    def xml_tree_citation_label(self) -> str | None:
        for key, value in self.xml_tree_metadata:
            if key == "xml_tree_citation_label" and isinstance(value, str):
                return value
        return None


@dataclass(frozen=True)
class _TablePart:
    """長い表を行グループ単位にした chunk 入力。

    ``row_start`` / ``row_end`` は表頭の後のデータの行の番号（1 始まり）、``header_rows`` は表頭の
    行の数（Markdown の表は 1。HTML の表は先頭の ``th`` の行の数で 0 もある。#3547）。
    """

    text: str
    row_start: int | None
    row_end: int | None
    header_repeated: bool
    header_rows: int = 1
    vision_projection: ProjectedVisionText | None = None


STRUCTURE_CHUNK_PROFILE = "structure_v1"
TEXT_CHUNK_PROFILE = "text_v1"
TABLE_PRESERVE_ROWS_TEMPLATE = "table_preserve_rows"
NON_INDEXED_ELEMENT_KINDS = {"header", "footer"}
FIGURE_ELEMENT_KINDS = {"figure", "figure_caption"}
# 表計算の行の記録（前処理 excel_to_jsonl。rag_parser_core.sheet_records の content_kind）。
# 1 記録（表の 1 行・手順書の 1 手順）を 1 chunk にし、他の記録・要素と結合せず、途中で切らない
# （#1349。engchina/no.1-rag の「1 行 = 1 chunk」に合わせる）。
SHEET_RECORD_CONTENT_KIND = "record"
SHEET_RECORD_GROUP_KIND = "sheet_record"
# 図の chunk の本文の出どころ（MCP の根拠の evidence_type に使う。#1282）。
FIGURE_TEXT_SOURCE_KEY = "figure_text_source"
FIGURE_TEXT_SOURCE_VISION = "vision"
FIGURE_TEXT_SOURCE_OCR = "ocr"
BBOX_COORDINATE_MODE_KEYS = (
    "bbox_coordinate_mode",
    "bbox_mode",
    "bbox_format",
    "coordinate_mode",
)
BBOX_UNIT_KEYS = ("bbox_unit", "coordinate_unit")
# 要素の由来（取込が作った派生の要素か・どの章節から作ったか）の metadata。どの分割の経路でも
# 同じ key で chunk に引き継ぎ、由来の違う要素を 1 つの chunk に結合しない（#2590。章節の本文・
# 引用の根拠は ``rag_parser_core.extraction.is_derived_content`` で派生を除く）。
ELEMENT_PROVENANCE_METADATA_KEYS: tuple[str, ...] = (
    NAV_SUMMARY_KEY,
    "html_region_role",
    "section_id",
    "parent_section_id",
    "nav_depth",
    "nav_source_element_ids",
    EXTRACTED_FIELD_KEY,
    # 項目抽出の値の元の要素（検索で当たった値の chunk の原文を読む。#2641）。
    FIELD_SOURCE_ELEMENT_KEY,
)
# 表の中の画像を Vision で読み取った説明文(#502 / #513)。要素の metadata の key と、表の本文の
# 後ろに足す補足の見出し。rag_engine の親子階層（small-to-big）(chunking/records.py)と
# 同じ書式にする。
TABLE_VISION_TEXT_KEY = "table_vision_text"
TABLE_VISION_SUPPLEMENT_LABEL = "表内画像の補足:"

# 設定/API が受け付ける製品上の文字数範囲。低レベル関数は小さい値を使う単体テストも許容する。
CHUNK_SIZE_MIN_CHARS = 200
CHUNK_SIZE_MAX_CHARS = 32_000
CHUNK_OVERLAP_MAX_CHARS = 8_000


def table_vision_supplement(text: str) -> str:
    """表の中の画像の説明文を、表の本文の後ろに足す区切り付きの補足にする。空なら空文字。"""
    body = text.strip()
    return f"{TABLE_VISION_SUPPLEMENT_LABEL}\n{body}" if body else ""


def chunk_text(
    text: str,
    chunk_size: int = 800,
    overlap: int = 120,
    *,
    separators: Sequence[str] = (),
) -> list[Chunk]:
    """テキストを重複付きで分割する。

    OCR / Markdown / Office 由来の文書では改行・句点・見出し・表を含むため、まず章節境界を
    推定し、その中で文境界を尊重する。長すぎる文だけを文字数で分割する。トークン化
    ライブラリに依存しないため CI でも安定する。
    """
    if chunk_size <= 0:
        raise ValueError("chunk_size は 1 以上である必要があります。")
    if overlap < 0:
        raise ValueError("overlap は 0 以上である必要があります。")
    if overlap >= chunk_size:
        raise ValueError("overlap は chunk_size より小さい必要があります。")

    source = text.replace("\r\n", "\n").replace("\r", "\n")
    if not source.strip():
        return []

    return _chunk_sectioned_text(
        source, chunk_size=chunk_size, overlap=overlap, separators=separators
    )


def _chunk_sectioned_text(
    source: str,
    *,
    chunk_size: int,
    overlap: int,
    projection: ProjectedVisionText | None = None,
    separators: Sequence[str] = (),
) -> list[Chunk]:
    """既存の章節・group処理へ任意の同座標投影を並走させる。"""
    chunks: list[Chunk] = []
    for segment in _section_segments(source):
        raw_projection = (
            projection.slice(segment.start_offset, segment.start_offset + len(segment.text))
            if projection is not None
            else None
        )
        segment_projection = (
            raw_projection.whitespace_normalized() if raw_projection is not None else None
        )
        normalized = (
            segment_projection.text
            if segment_projection is not None
            else ProjectedVisionText(segment.text).whitespace_normalized().text
        )
        if not normalized:
            continue
        metadata = _segment_metadata(segment)
        segment_chunks = _chunk_normalized_text(
            normalized,
            projection=segment_projection,
            chunk_size=chunk_size,
            overlap=overlap,
            base_offset=segment.start_offset,
            metadata=metadata,
            start_index=len(chunks),
            raw_text=segment.text,
            raw_projection=raw_projection,
            separators=separators,
        )
        chunks.extend(
            _with_chunk_group_metadata(
                segment_chunks,
                group_kind="section",
                group_text=normalized,
            )
        )

    final_chunks = [_with_chunk_metadata(chunk) for chunk in chunks]
    return _with_chunk_size_compliance_metadata(
        final_chunks,
        chunk_size=chunk_size,
        overlap=overlap,
    )


def chunk_extraction(
    extraction: StructuredExtraction,
    chunk_size: int = 800,
    overlap: int = 120,
    *,
    table_chunk_size: int | None = None,
    separators: Sequence[str] = (),
) -> list[Chunk]:
    """構造化抽出 element を優先して分割する。

    Docling / Marker / Unstructured / RAGFlow 系の「要素単位を壊さずに RAG index 化する」
    方針を、外部 parser 依存なしで本プロジェクトの `StructuredExtraction` に再マップする。
    ``table_chunk_size`` は表を行のまとまりに分ける目標(None は ``chunk_size``)。親子階層の
    子は表だけ別の目標で分ける(#3377)。
    """
    _validate_chunk_settings(chunk_size, overlap)
    table_size = table_chunk_size or chunk_size
    spans = [
        span
        for span in _element_spans(extraction.elements, parsed_table_bindings(extraction))
        if span.kind not in NON_INDEXED_ELEMENT_KINDS
    ]
    if not spans:
        return chunk_text(
            _raw_text_with_table_vision(extraction),
            chunk_size=chunk_size,
            overlap=overlap,
            separators=separators,
        )

    chunks: list[Chunk] = []
    buffer: list[_ElementSpan] = []

    def flush_buffer() -> None:
        nonlocal buffer
        if not buffer:
            return
        chunks.extend(
            _chunk_span_group(
                buffer,
                chunk_size=chunk_size,
                overlap=overlap,
                start_index=len(chunks),
                separators=separators,
            )
        )
        buffer = []

    for span in spans:
        if span.content_kind == "table":
            flush_buffer()
            chunks.extend(_chunk_table_span(span, chunk_size=table_size, start_index=len(chunks)))
            continue
        if span.xml_tree_metadata:
            # XML ツリー JSON の段落（#2024）は段落ごとに chunk にする。長い段落は
            # 行（細目・表の行）の境目で分け、各部分の先頭に引用ラベルの行（表の途中なら列見出し）
            # を繰り返す。
            flush_buffer()
            chunks.extend(
                _chunk_xml_tree_span(span, chunk_size=chunk_size, start_index=len(chunks))
            )
            continue
        if span.content_kind == SHEET_RECORD_CONTENT_KIND:
            # 表計算の 1 行（1 記録）は単独の chunk にする。列名つきの値を 1 つの chunk に保ち、
            # 1 行の実体で検索したときに他の行と混ざって埋もれないようにする（#1349）。
            flush_buffer()
            chunks.append(_chunk_record_span(span, start_index=len(chunks)))
            continue
        if not buffer:
            buffer = [span]
            continue
        if _can_merge_spans(buffer, span, chunk_size):
            buffer.append(span)
            continue
        flush_buffer()
        buffer = [span]

    flush_buffer()
    return with_xml_tree_search_text(
        _with_chunk_size_compliance_metadata(
            _with_table_row_tree_metadata(
                _with_table_continuity_metadata([_with_chunk_metadata(chunk) for chunk in chunks])
            ),
            chunk_size=chunk_size,
            overlap=overlap,
            table_chunk_size=table_size,
        )
    )


CHUNKING_STRATEGIES: tuple[str, ...] = (
    "structure_aware",
    "recursive_character",
    "markdown_heading",
    "page_level",
    "fixed_size",
    "fixed_delimiter",
)
_DEFAULT_CHUNKING_STRATEGY = "structure_aware"
# 固定分割符の既定は構造化レコード JSONL の記録の境界のマーカーだけ(#2457・#4733)。
DEFAULT_FIXED_DELIMITERS: tuple[str, ...] = (JSONL_RECORD_BOUNDARY,)
FIXED_DELIMITERS_MAX_ITEMS = 32
FIXED_DELIMITER_MAX_CHARS = 256


def _delimiter_items(value: object) -> object:
    """保存済みの 1 つの文字列・JSON の配列を一覧の形にする。"""
    if not isinstance(value, str):
        return value
    text = value.strip()
    try:
        parsed = json.loads(text)
    except ValueError:
        parsed = None
    return parsed if isinstance(parsed, list) else [text]


def _checked_delimiters(value: object, *, allow_blank: bool) -> list[str]:
    if not isinstance(value, list | tuple) or not all(
        isinstance(item, str)
        and (item if allow_blank else item.strip())
        and len(item) <= FIXED_DELIMITER_MAX_CHARS
        for item in value
    ):
        raise ValueError(f"分割符は {FIXED_DELIMITER_MAX_CHARS} 文字以内で入力してください。")
    items = list(dict.fromkeys(value))
    if not 1 <= len(items) <= FIXED_DELIMITERS_MAX_ITEMS:
        raise ValueError(f"分割符は 1〜{FIXED_DELIMITERS_MAX_ITEMS} 個で指定してください。")
    return items


def normalize_fixed_delimiters(value: object) -> list[str]:
    """固定分割符の一覧(優先度順)を検証する。保存済みの 1 つの文字列・JSON の配列も読む。"""
    return _checked_delimiters(_delimiter_items(value), allow_blank=False)


def normalize_chunk_separators(value: object) -> list[str]:
    """本文の区切りの一覧(優先度順)を検証する。改行だけの区切りも認める。"""
    items = _delimiter_items(value)
    if isinstance(items, list | tuple):
        items = [decode_fixed_delimiter(item) if isinstance(item, str) else item for item in items]
    return _checked_delimiters(items, allow_blank=True)


FixedDelimiters = Annotated[list[str], BeforeValidator(normalize_fixed_delimiters)]
ChunkSeparators = Annotated[list[str], BeforeValidator(normalize_chunk_separators)]
# 撤去済み戦略の既存設定を後継戦略へ読み替える(sentence_window は小 chunk 化のみで
# recursive_character + 検索時 neighbor expansion で代替)
_LEGACY_CHUNKING_STRATEGY_ALIASES: dict[str, str] = {
    "sentence_window": "recursive_character",
}


def chunk_extraction_with_strategy(
    extraction: StructuredExtraction,
    *,
    strategy: str = _DEFAULT_CHUNKING_STRATEGY,
    chunk_size: int = 800,
    overlap: int = 120,
    min_chars: int = 0,
    delimiter: str | Sequence[str] = DEFAULT_FIXED_DELIMITERS,
    separators: Sequence[str] = (),
) -> list[Chunk]:
    """選択された chunking 戦略(Chunking アダプター)で構造化抽出を分割する。

    業界の代表的な chunking 手法(LangChain / LlamaIndex / PageIndex 等)を外部依存なしで
    本プロジェクトの `StructuredExtraction` に再マップし、chunks 段階で手動選択できるようにする。
    未知 / 既定の戦略は structure_aware へ安全に fallback する。
    """
    derived = [
        element
        for element in extraction.elements
        if is_derived_content(element.content_kind, element.metadata)
    ]
    if derived:
        source = without_derived_elements(extraction)
        originals = (
            chunk_extraction_with_strategy(
                source,
                strategy=strategy,
                chunk_size=chunk_size,
                overlap=overlap,
                min_chars=min_chars,
                delimiter=delimiter,
                separators=separators,
            )
            if source.elements or source.raw_text
            else []
        )
        return [
            *originals,
            *chunk_derived_elements(
                derived, start_index=len(originals), chunk_size=chunk_size, strategy=strategy
            ),
        ]
    aliased_strategy = _LEGACY_CHUNKING_STRATEGY_ALIASES.get(strategy, strategy)
    normalized_strategy = (
        aliased_strategy if aliased_strategy in CHUNKING_STRATEGIES else _DEFAULT_CHUNKING_STRATEGY
    )
    if normalized_strategy != "fixed_delimiter":
        _validate_chunk_settings(chunk_size, overlap)
    if normalized_strategy == "recursive_character":
        chunks = _chunk_recursive_character(
            extraction, chunk_size=chunk_size, overlap=overlap, separators=separators
        )
    elif normalized_strategy == "markdown_heading":
        chunks = _chunk_markdown_heading(extraction, chunk_size=chunk_size, overlap=overlap)
    elif normalized_strategy == "page_level":
        chunks = _chunk_page_level(extraction, chunk_size=chunk_size, overlap=overlap)
    elif normalized_strategy == "fixed_size":
        chunks = _chunk_fixed_size(extraction, chunk_size=chunk_size, overlap=overlap)
    elif normalized_strategy == "fixed_delimiter":
        chunks = _chunk_fixed_delimiter(
            extraction,
            delimiters=[delimiter] if isinstance(delimiter, str) else delimiter,
            chunk_size=chunk_size,
        )
    else:
        chunks = chunk_extraction(
            extraction, chunk_size=chunk_size, overlap=overlap, separators=separators
        )
    if normalized_strategy in {"fixed_delimiter", "fixed_size"}:
        return _with_chunk_strategy_metadata(chunks, normalized_strategy)
    absorbed = _absorb_small_chunks(chunks, min_chars=min_chars, chunk_size=chunk_size)
    return with_xml_tree_search_text(_with_chunk_strategy_metadata(absorbed, normalized_strategy))


def decode_fixed_delimiter(value: str) -> str:
    """UI/env 向けの最小 escape 表現を実際の分割符へ戻す。"""
    result: list[str] = []
    index = 0
    while index < len(value):
        char = value[index]
        if char != "\\" or index + 1 >= len(value):
            result.append(char)
            index += 1
            continue
        escaped = value[index + 1]
        if escaped == "n":
            result.append("\n")
        elif escaped == "t":
            result.append("\t")
        elif escaped == "\\":
            result.append("\\")
        else:
            result.append(char + escaped)
        index += 2
    return "".join(result)


def _chunk_recursive_character(
    extraction: StructuredExtraction,
    *,
    chunk_size: int,
    overlap: int,
    separators: Sequence[str] = (),
) -> list[Chunk]:
    """LangChain RecursiveCharacterTextSplitter 風に raw_text を固定長で分割する。"""
    projection = _extraction_vision_projection(extraction)
    if projection.ranges:
        value = projection.line_endings_normalized()
        return _chunk_sectioned_text(
            value.text,
            projection=value,
            chunk_size=chunk_size,
            overlap=overlap,
            separators=separators,
        )
    return chunk_text(
        projection.text, chunk_size=chunk_size, overlap=overlap, separators=separators
    )


def _chunk_fixed_size(
    extraction: StructuredExtraction,
    *,
    chunk_size: int,
    overlap: int,
) -> list[Chunk]:
    """RAGFlow / Dify の "General(固定長)" 風に、章節・文境界を無視して全文を固定長窓で分割する。

    `recursive_character` が章節・文境界を尊重するのに対し、本戦略は決定論的に
    `chunk_size` 文字ごと(`overlap` 文字ぶん戻して再開)へ純粋に切る。KB 単位で
    chunk_size / overlap を固定したい運用(機械的に揃った chunk 長が欲しい場合)向け。
    トークン化ライブラリに依存しないため CI でも安定する。
    """
    projection = _extraction_vision_projection(extraction).whitespace_normalized()
    normalized = projection.text
    if not normalized:
        return []
    metadata: ChunkMetadata = {
        "chunk_template": TEXT_CHUNK_PROFILE,
        "chunk_fixed_size": True,
    }
    step = max(1, chunk_size - overlap)
    chunks: list[Chunk] = []
    cursor = 0
    length = len(normalized)
    while cursor < length:
        window = normalized[cursor : cursor + chunk_size]
        piece = window.strip()
        if piece:
            chunks.append(
                Chunk(
                    text=piece,
                    index=len(chunks),
                    start_offset=cursor + len(window) - len(window.lstrip()),
                    end_offset=cursor + len(window.rstrip()),
                    metadata={
                        **metadata,
                        **chunk_projection_metadata(
                            projection.slice(cursor, min(cursor + chunk_size, length)).stripped()
                        ),
                    },
                )
            )
        if cursor + chunk_size >= length:
            break
        cursor += step
    final_chunks = [_with_chunk_metadata(chunk) for chunk in chunks]
    return _with_chunk_size_compliance_metadata(
        final_chunks,
        chunk_size=chunk_size,
        overlap=overlap,
    )


def _chunk_fixed_delimiter(
    extraction: StructuredExtraction,
    *,
    delimiters: Sequence[str],
    chunk_size: int,
) -> list[Chunk]:
    """分割符を優先度順に試して全文を分割する。

    1 番目の分割符では必ず切り、その境界はまたがない。2 番目以降は ``chunk_size`` を超えた断片
    だけに順に使い、切った断片は ``chunk_size`` まで前からまとめる。overlap は付けず、どの分割符
    でも切れない断片は ``chunk_size`` を超えてもそのまま 1 chunk にする。

    構造化レコード JSONL の解析の抽出(raw_text が記録の境界で区切られている。#2457)は、
    分割符の設定に関係なく記録の境界で 1 記録 1 chunk にする(`_chunk_structured_records`)。
    """
    if has_record_boundaries(extraction):
        return _chunk_structured_records(extraction)
    projection = _extraction_vision_projection(extraction).line_endings_normalized()
    source = projection.text
    decoded = [
        decode_fixed_delimiter(item).replace("\r\n", "\n").replace("\r", "\n")
        for item in delimiters
        if item
    ]
    if not source.strip() or not decoded:
        return []
    first, *rest = decoded
    metadata: ChunkMetadata = {
        "chunk_template": TEXT_CHUNK_PROFILE,
        "chunk_fixed_delimiter": True,
    }
    paragraphs = source_paragraphs(extraction, source)
    if paragraphs is None:
        spans = [
            span
            for start, end in split_delimiter_spans(source, 0, len(source), first)
            for span in _merge_delimiter_spans(
                source, split_oversized_span(source, start, end, rest, chunk_size), chunk_size
            )
        ]
    else:
        spans = _fixed_paragraph_spans(source, paragraphs, first, chunk_size)
    chunks = [
        Chunk(
            text=source[start:end],
            index=index,
            start_offset=start,
            end_offset=end,
            metadata={
                **metadata,
                **chunk_projection_metadata(projection.slice(start, end).stripped()),
            },
        )
        for index, (start, end) in enumerate(spans)
    ]
    if paragraphs:
        # 分割符の一部だった解析器の見出しも本文に残る。引用から除く範囲を新しい座標へ写す。
        marked = [span for paragraph in paragraphs for span in paragraph.non_source_ranges]
        for chunk in chunks:
            lo = bisect_right(marked, chunk.start_offset, key=lambda span: span[1])
            hi = bisect_left(marked, chunk.end_offset, key=lambda span: span[0])
            _with_non_source_ranges(
                chunk.metadata, slice_ranges(marked[lo:hi], chunk.start_offset, chunk.end_offset)
            )
    return [_with_chunk_metadata(chunk) for chunk in chunks]


def _fixed_paragraph_spans(
    text: str, paragraphs: Sequence[SourceParagraph], first: str, limit: int
) -> list[tuple[int, int]]:
    """段落間の第 1 分割符を尊重し、長い段落だけを原文の文末で区切る。"""
    spans: list[tuple[int, int]] = []
    group: list[tuple[int, int]] = []
    last = 0
    for paragraph in paragraphs:
        start, end = paragraph.start, paragraph.end
        # 分割符に原文が含まれることもある。構造の境界で切り、その原文は落とさない。
        if group and first in text[max(0, last - len(first)) : start + len(first)]:
            spans.extend(_merge_delimiter_spans(text, group, limit))
            group.clear()
        source_size = paragraph.source_chars if paragraph.source_chars is not None else end - start
        cuts = paragraph.sentence_ends if source_size > limit else ()
        for cut in (*cuts, end):
            group.append((start, cut))
            start = cut
        last = end
    spans.extend(_merge_delimiter_spans(text, group, limit))
    result = []
    for start, end in spans:
        value = text[start:end]
        if value.strip():
            result.append((start + len(value) - len(value.lstrip()), start + len(value.rstrip())))
    return result


def _merge_delimiter_spans(
    text: str, spans: Sequence[tuple[int, int]], limit: int
) -> list[tuple[int, int]]:
    """隣り合う範囲を ``limit`` まで前からまとめる。間に独自の分割符があればまとめない。"""
    merged: list[tuple[int, int]] = []
    for start, end in spans:
        if merged and end - merged[-1][0] <= limit and not text[merged[-1][1] : start].strip():
            merged[-1] = (merged[-1][0], end)
        else:
            merged.append((start, end))
    return merged


# 記録の要素の metadata のうち、chunk に引き継ぐもの(場所・列の役割・見出しの位置・記録の ID。
# #2457)。
# 見出しの階層は要素の section_path から chunk の section_path / section_title に入る。
_STRUCTURED_RECORD_METADATA_KEYS: tuple[str, ...] = (
    STRUCTURED_RECORD_ID_KEY,
    "sheet_name",
    "row_start",
    "row_end",
    "cell_range",
    "header_row",
    "csv_header_row",
    "sheet_block_kind",
    "sheet_column_roles",
    # Excel の版式・1 シートの複数の表・帳票の項目のセル(#2516)。
    "sheet_layout",
    "sheet_table_index",
    "sheet_region",
    "form_label_cell",
    "form_value_cell",
    # 選択の記号を読む前の帳票の値・図形の文字を置いたセル範囲(#2526)。
    "form_value_original",
    "sheet_shape_cells",
    # 表の 1 行の記録のセルの座標(#3262)。
    *TABLE_LOCATOR_METADATA_KEYS,
    "record_kind",
    # Word の記録(前処理 word_to_jsonl): 本文の順の位置・表の番号・大きい節を分けた部分。
    "word_location_basis",
    "word_body_start",
    "word_body_end",
    "word_paragraph_start",
    "word_paragraph_end",
    "word_table_indices",
    "word_block_kinds",
    "word_part_group",
    "word_part_index",
    "word_part_count",
    "word_part_body_start",
    "word_part_body_end",
)


def _chunk_structured_records(extraction: StructuredExtraction) -> list[Chunk]:
    """記録の境界で区切った検索用テキストを、1 記録 1 chunk にする(#2457)。

    chunk の本文はエスケープを戻した原文で、境界のマーカーと境界の改行を含まない。記録の要素
    (``structured_record_id`` を持つ要素。順番どおり)の metadata(シート・行・セル範囲・列の役割・
    記録の ID)を chunk に引き継ぐ。chunk size / overlap で再分割・結合しない。境界の数が記録の数
    − 1 と合わない・境界が壊れている・本文が chunk の上限を超えるときは `RecordBoundaryError` で
    止める(黙って結合・切り捨てをしない)。一記録で境界が無いのは正常。
    """
    records = [
        element
        for element in extraction.elements
        if element.metadata.get(STRUCTURED_RECORD_ID_KEY) and element.text.strip()
    ]
    if not records:
        return []
    parts = split_record_boundary_text(extraction.raw_text)
    if len(parts) != len(records):
        raise RecordBoundaryError(
            "boundary_count_mismatch",
            f"boundaries={len(parts) - 1} records={len(records)}",
        )
    chunks: list[Chunk] = []
    for part, element in zip(parts, records, strict=True):
        if len(part.text) > CHUNK_SIZE_MAX_CHARS:
            raise RecordBoundaryError(
                "record_too_large",
                f"record={element.metadata[STRUCTURED_RECORD_ID_KEY]} chars={len(part.text)}",
            )
        span = _element_spans([element])[0]
        metadata: ChunkMetadata = {
            **_span_group_metadata([span]),
            **{
                key: value
                for key in _STRUCTURED_RECORD_METADATA_KEYS
                if isinstance(value := element.metadata.get(key), str | int | float | bool)
            },
            "chunk_fixed_delimiter": True,
            "chunk_record_boundary": True,
        }
        chunks.extend(
            _with_chunk_group_metadata(
                [
                    Chunk(
                        text=part.text,
                        index=len(chunks),
                        start_offset=part.start_offset,
                        end_offset=part.end_offset,
                        metadata=metadata,
                    )
                ],
                group_kind=SHEET_RECORD_GROUP_KIND,
                group_text=part.text,
            )
        )
    return [_with_chunk_metadata(chunk) for chunk in chunks]


def _chunk_markdown_heading(
    extraction: StructuredExtraction,
    *,
    chunk_size: int,
    overlap: int,
) -> list[Chunk]:
    """章節(見出し)単位で 1 chunk にまとめ、超過時のみ size 分割する。"""
    projection = _extraction_vision_projection(extraction).line_endings_normalized()
    source = projection.text
    if not source.strip():
        return []
    chunks: list[Chunk] = []
    for segment in _section_segments(source):
        normalized_projection = projection.slice(
            segment.start_offset, segment.start_offset + len(segment.text)
        ).whitespace_normalized()
        normalized = normalized_projection.text
        if not normalized:
            continue
        metadata = _segment_metadata(segment)
        if len(normalized) <= chunk_size:
            segment_chunks = [
                Chunk(
                    text=normalized,
                    index=len(chunks),
                    start_offset=segment.start_offset,
                    end_offset=segment.start_offset + len(normalized),
                    metadata={**metadata, **chunk_projection_metadata(normalized_projection)},
                )
            ]
        else:
            segment_chunks = _chunk_normalized_text(
                normalized,
                projection=normalized_projection,
                chunk_size=chunk_size,
                overlap=overlap,
                base_offset=segment.start_offset,
                metadata=metadata,
                start_index=len(chunks),
            )
        chunks.extend(
            _with_chunk_group_metadata(
                segment_chunks,
                group_kind="section",
                group_text=normalized,
            )
        )
    final_chunks = [_with_chunk_metadata(chunk) for chunk in chunks]
    return _with_chunk_size_compliance_metadata(
        final_chunks,
        chunk_size=chunk_size,
        overlap=overlap,
    )


def _chunk_page_level(
    extraction: StructuredExtraction,
    *,
    chunk_size: int,
    overlap: int,
) -> list[Chunk]:
    """PageIndex 風にページ単位で 1 chunk にまとめる。無ページ文書は章節へ fallback する。"""
    spans = [
        span
        for span in _element_spans(extraction.elements, parsed_table_bindings(extraction))
        if span.kind not in NON_INDEXED_ELEMENT_KINDS
    ]
    if not spans:
        return _chunk_markdown_heading(extraction, chunk_size=chunk_size, overlap=overlap)
    if all(span.page_number is None for span in spans):
        return _chunk_markdown_heading(extraction, chunk_size=chunk_size, overlap=overlap)

    chunks: list[Chunk] = []
    buffer: list[_ElementSpan] = []
    buffer_page: int | None = None

    def flush_buffer() -> None:
        nonlocal buffer, buffer_page
        if not buffer:
            return
        chunks.extend(
            _chunk_span_group(
                buffer,
                chunk_size=chunk_size,
                overlap=overlap,
                start_index=len(chunks),
            )
        )
        buffer = []
        buffer_page = None

    for span in spans:
        if span.content_kind == "table":
            flush_buffer()
            chunks.extend(_chunk_table_span(span, chunk_size=chunk_size, start_index=len(chunks)))
            continue
        # 同じページでも、由来の違う要素（派生の要素と原文の要素。#2590）は別の chunk にする。
        if buffer and (
            span.page_number != buffer_page
            or span.provenance_metadata != buffer[0].provenance_metadata
        ):
            flush_buffer()
        if not buffer:
            buffer_page = span.page_number
        buffer.append(span)
    flush_buffer()
    return _with_chunk_size_compliance_metadata(
        _with_table_row_tree_metadata(
            _with_table_continuity_metadata([_with_chunk_metadata(chunk) for chunk in chunks])
        ),
        chunk_size=chunk_size,
        overlap=overlap,
    )


# 微小 chunk の吸収の対象にしない種類（表と、表計算の 1 行の記録。#1349）。
_UNABSORBED_CONTENT_KINDS = frozenset({"table", SHEET_RECORD_CONTENT_KIND})


def _absorb_small_chunks(
    chunks: list[Chunk],
    *,
    min_chars: int,
    chunk_size: int,
) -> list[Chunk]:
    """min_chars 未満の微小 chunk を、同一 chunk group 内の直前 chunk へ吸収する。"""
    if min_chars <= 0 or len(chunks) <= 1:
        return chunks
    merged: list[Chunk] = []
    for chunk in chunks:
        previous = merged[-1] if merged else None
        if (
            previous is not None
            and len(chunk.text) < min_chars
            and chunk.metadata.get("content_kind") not in _UNABSORBED_CONTENT_KINDS
            and previous.metadata.get("content_kind") not in _UNABSORBED_CONTENT_KINDS
            and previous.metadata.get("chunk_group_id") == chunk.metadata.get("chunk_group_id")
            and previous.metadata.get("chunk_group_id") is not None
        ):
            projection = ProjectedVisionText.join(
                [
                    chunk_projected_text(previous.text, previous.metadata),
                    chunk_projected_text(chunk.text, chunk.metadata),
                ],
                "\n",
            ).stripped()
            joined = projection.text
            merged[-1] = _restamp_merged_chunk(
                Chunk(
                    text=joined,
                    index=previous.index,
                    start_offset=previous.start_offset,
                    end_offset=chunk.end_offset,
                    metadata=_with_non_source_ranges(
                        {**previous.metadata, **chunk_projection_metadata(projection)},
                        _joined_non_source_ranges(previous, chunk, joined),
                    ),
                ),
                chunk_size=chunk_size,
            )
            continue
        merged.append(chunk)
    return [
        Chunk(
            text=chunk.text,
            index=index,
            start_offset=chunk.start_offset,
            end_offset=chunk.end_offset,
            metadata=chunk.metadata,
        )
        for index, chunk in enumerate(merged)
    ]


def _joined_non_source_ranges(previous: Chunk, chunk: Chunk, joined: str) -> TextRanges:
    """吸収でつないだ本文の、原文に無い範囲（#5305）。前後の空白を除いた分の位置をずらす。"""
    raw = previous.text + "\n" + chunk.text
    leading = len(raw) - len(raw.lstrip())
    if raw[leading : leading + len(joined)] != joined:
        return ()
    ranges = join_ranges(
        [
            (
                previous.text,
                load_ranges(previous.metadata.get(NON_SOURCE_RANGES_KEY), len(previous.text)),
            ),
            (chunk.text, load_ranges(chunk.metadata.get(NON_SOURCE_RANGES_KEY), len(chunk.text))),
        ],
        "\n",
    )
    return slice_ranges(ranges, leading, leading + len(joined))


def _restamp_merged_chunk(chunk: Chunk, *, chunk_size: int) -> Chunk:
    """吸収で本文が変わった chunk の sha / 文字数 / size compliance を再計算する。"""
    metadata = dict(chunk.metadata)
    metadata["text_sha256"] = hashlib.sha256(chunk.text.encode("utf-8")).hexdigest()
    metadata["text_chars"] = len(chunk.text)
    limit = _metadata_int(metadata.get("chunk_size_limit"), chunk_size)
    if len(chunk.text) <= limit:
        metadata["chunk_size_compliance"] = "within_limit"
        metadata.pop("chunk_size_overflow_reason", None)
    elif reason := _chunk_size_overflow_reason(chunk):
        metadata["chunk_size_compliance"] = "overflow_justified"
        metadata["chunk_size_overflow_reason"] = reason
    else:
        metadata["chunk_size_compliance"] = "overflow"
        metadata.pop("chunk_size_overflow_reason", None)
    return Chunk(
        text=chunk.text,
        index=chunk.index,
        start_offset=chunk.start_offset,
        end_offset=chunk.end_offset,
        metadata=metadata,
    )


def _with_chunk_strategy_metadata(chunks: list[Chunk], strategy: str) -> list[Chunk]:
    """全 chunk に選択された chunking 戦略名を刻む。"""
    return [
        Chunk(
            text=chunk.text,
            index=chunk.index,
            start_offset=chunk.start_offset,
            end_offset=chunk.end_offset,
            metadata={**chunk.metadata, "chunk_strategy": strategy},
        )
        for chunk in chunks
    ]


def _validate_chunk_settings(chunk_size: int, overlap: int) -> None:
    """chunk size / overlap の共通検証。"""
    if chunk_size <= 0:
        raise ValueError("chunk_size は 1 以上である必要があります。")
    if overlap < 0:
        raise ValueError("overlap は 0 以上である必要があります。")
    if overlap >= chunk_size:
        raise ValueError("overlap は chunk_size より小さい必要があります。")


def _table_supplement_source(element: DocumentElement, occurrence: int) -> VisionTextSource | None:
    projection = load_vision_text_projection(element.metadata.get("vision_text_projection"))
    if projection is None:
        return None
    binding = (
        json.loads(str(element.metadata["vision_text_binding"]))
        if "vision_text_binding" in element.metadata
        else {}
    )
    return VisionTextSource(
        element.element_id or "",
        occurrence,
        projection,
        "image_table_supplement",
        str(binding.get("record_id") or element.element_id or ""),
        text_sha256(element.text),
    )


def pending_table_supplement_source(element: DocumentElement) -> VisionTextSource | None:
    """分割のときに足す表の補足の出所。足さない要素は None。"""
    if not _pending_table_vision_supplement(element):
        return None
    return _table_supplement_source(element, 0)


def _append_table_projection(
    value: ProjectedVisionText, element: DocumentElement, supplement: str, occurrence: int
) -> ProjectedVisionText:
    source = _table_supplement_source(element, occurrence)
    if source is None:
        return ProjectedVisionText.join([value, ProjectedVisionText(supplement)], "\n")
    addition = ProjectedVisionText(supplement, (VisionTextRange(0, len(supplement), source),))
    return ProjectedVisionText.join([value, addition], "\n")


def _extraction_vision_projection(extraction: StructuredExtraction) -> ProjectedVisionText:
    for element in extraction.elements:
        require_element_vision_projection(element.metadata)
    if VISION_RAW_PROJECTION_KEY in extraction.parser_artifacts:
        value = chunk_projected_text(
            extraction.raw_text,
            {VISION_CHUNK_MAP_KEY: extraction.parser_artifacts[VISION_RAW_PROJECTION_KEY]},
        )
        current = {}
        ambiguous = set()
        for element in extraction.elements:
            if not element.element_id:
                continue
            if element.element_id in current:
                ambiguous.add(element.element_id)
            current[element.element_id] = element
        for item in value.ranges:
            if item.source.element_id in ambiguous:
                raise ValueError("画像本文の出所 ID が重複しています。再解析してください。")
            source = current.get(item.source.element_id)
            if (
                source is None
                or load_vision_text_projection(source.metadata.get("vision_text_projection"))
                != item.source.projection
            ):
                raise ValueError("画像本文と画像出所が一致しません。再解析してください。")
            projected_element_text(source.element_id or "", source.text, source.metadata)
            binding = (
                json.loads(str(source.metadata["vision_text_binding"]))
                if "vision_text_binding" in source.metadata
                else {}
            )
            if item.source.element_body_sha256 != text_sha256(
                source.text
            ) or item.source.record_id != str(binding.get("record_id") or source.element_id or ""):
                raise ValueError("画像本文と元要素の版が一致しません。再解析してください。")
        represented = {item.source.element_id for item in value.ranges}
        for index, element in enumerate(extraction.elements):
            if "vision_text_binding" not in element.metadata:
                continue
            projected = projected_element_text(
                element.element_id or "", element.text, element.metadata
            )
            if projected.ranges and element.element_id not in represented:
                raise ValueError("画像本文の出所位置が未記録です。再解析してください。")
            if supplement := _pending_table_vision_supplement(element):
                # 元の抽出全文は不変。分割用viewにだけ、検証済み要素の補足を足す。
                value = _append_table_projection(value, element, supplement, index)
        return value
    if not any(
        "vision_text_projection" in element.metadata or "vision_text_binding" in element.metadata
        for element in extraction.elements
    ):
        return ProjectedVisionText(_raw_text_with_table_vision(extraction))
    assembly = positioned_vision_assembly(
        extraction.raw_text,
        [(element.element_id or "", element.text, element.kind) for element in extraction.elements],
        [element.metadata for element in extraction.elements],
    )
    saved = extraction.parser_artifacts.get(VISION_ASSEMBLY_KEY)
    if saved is not None and saved != assembly:
        raise ValueError("画像本文と保存済み全文の組み立てが一致しません。再解析してください。")
    if assembly["status"] != "mapped":
        raise ValueError("画像本文と全文の組み立てが未記録または不一致です。再解析してください。")
    ranges: list[VisionTextRange] = []
    for row in assembly["ranges"]:
        index = row["occurrence"]
        element = extraction.elements[index]
        projected = projected_element_text(
            element.element_id or "", element.text, element.metadata, occurrence=index
        )
        ranges.extend(
            VisionTextRange(row["start"] + item.start, row["start"] + item.end, item.source)
            for item in projected.ranges
        )
    value = ProjectedVisionText(
        extraction.raw_text, tuple(sorted(ranges, key=lambda item: item.start))
    )
    for index, element in enumerate(extraction.elements):
        if supplement := _pending_table_vision_supplement(element):
            value = _append_table_projection(value, element, supplement, index)
    return value


def _packed_sentence_ranges(
    text: str, sentences: Sequence[str], chunk_size: int
) -> list[tuple[int, int]]:
    """文を本文の中の位置で ``chunk_size`` まで詰め、chunk ごとの本文の範囲を返す。

    chunk の本文は本文の連続した範囲なので、文の間の改行・空行・空白は元のまま残る（#5419）。
    収まらない 1 文だけを文字数で切る。
    """
    ranges: list[tuple[int, int]] = []
    buffer: tuple[int, int] | None = None
    position = 0
    for sentence in sentences:
        start = text.find(sentence, position)
        if start < 0:
            raise ValueError("文の位置が本文にありません。")
        end = position = start + len(sentence)
        if buffer and end - buffer[0] <= chunk_size:
            buffer = (buffer[0], end)
            continue
        if buffer:
            ranges.append(buffer)
            buffer = None
        if end - start <= chunk_size:
            # 収まらなかった文は次の chunk の先頭にする(文だけの小さな chunk にしない。#3380)。
            buffer = (start, end)
            continue
        ranges.extend(
            (offset, min(end, offset + chunk_size)) for offset in range(start, end, chunk_size)
        )
    if buffer:
        ranges.append(buffer)
    return ranges


def _chunk_projected_sentences(
    value: ProjectedVisionText,
    *,
    chunk_size: int,
    overlap: int,
    base_offset: int,
    metadata: ChunkMetadata,
    start_index: int,
    units: Sequence[ProjectedVisionText] | None = None,
) -> list[Chunk]:
    sentences = [unit.text for unit in units] if units is not None else _split_sentences(value.text)
    chunks: list[Chunk] = []
    for start, end in _packed_sentence_ranges(value.text, sentences, chunk_size):
        part = value.slice(start, end)
        chunks.append(
            Chunk(
                text=part.text,
                index=start_index + len(chunks),
                start_offset=base_offset + start,
                end_offset=base_offset + end,
                metadata={**metadata, **chunk_projection_metadata(part)},
            )
        )
    return _apply_overlap(chunks, overlap) if overlap and len(chunks) > 1 else chunks


def _chunk_normalized_text(
    text: str,
    *,
    chunk_size: int,
    overlap: int,
    base_offset: int,
    metadata: ChunkMetadata,
    start_index: int,
    projection: ProjectedVisionText | None = None,
    raw_text: str | None = None,
    raw_projection: ProjectedVisionText | None = None,
    separators: Sequence[str] = (),
) -> list[Chunk]:
    """正規化済みテキストを chunk 化する。

    ``separators`` があれば正規化の前の本文(改行が残る)を優先度順に切り、無ければ文境界で切る。
    """
    if projection is not None and projection.ranges:
        projected_units = None
        if separators and raw_projection is not None:
            projected_units = [
                part
                for start, end in separator_unit_spans(raw_projection.text, separators, chunk_size)
                if (part := raw_projection.slice(start, end).whitespace_normalized()).text
            ]
        return _chunk_projected_sentences(
            projection,
            chunk_size=chunk_size,
            overlap=overlap,
            base_offset=base_offset,
            metadata=metadata,
            start_index=start_index,
            units=projected_units,
        )
    sentences = (
        [
            unit
            for start, end in separator_unit_spans(raw_text, separators, chunk_size)
            if (unit := ProjectedVisionText(raw_text[start:end]).whitespace_normalized().text)  # noqa: E501
        ]
        if separators and raw_text is not None
        else _split_sentences(text)
    )
    chunks = [
        Chunk(
            text=text[start:end],
            index=start_index + index,
            start_offset=base_offset + start,
            end_offset=base_offset + end,
            metadata=dict(metadata),
        )
        for index, (start, end) in enumerate(_packed_sentence_ranges(text, sentences, chunk_size))
    ]
    return _apply_overlap(chunks, overlap) if overlap and len(chunks) > 1 else chunks


def _element_spans(
    elements: list[DocumentElement],
    parsed_tables: Mapping[str, ParsedTableBinding] | None = None,
) -> list[_ElementSpan]:
    """DocumentElement を offset / section metadata 付き span に変換する。

    ``parsed_tables`` は表の要素（``element_id``）ごとの解析の表の格子の対応（#3429）。
    """
    spans: list[_ElementSpan] = []
    cursor = 0
    for occurrence, element in enumerate(elements):
        # 行頭の字下げは本文として残す（手順・設定の行の揃え。#5422）。
        projection = projected_element_text(
            element.element_id or "", element.text, element.metadata, occurrence=occurrence
        ).stripped(keep_indent=True)
        text = projection.text
        if not text:
            continue
        start_offset = _metadata_int(element.metadata.get("raw_start"), cursor)
        end_offset = _metadata_int(
            element.metadata.get("raw_end"),
            start_offset + len(text),
        )
        if end_offset < start_offset:
            end_offset = start_offset + len(text)
        cursor = max(cursor + len(text) + 1, end_offset + 1)
        # 表の中の画像の説明文は、元の表の本文の後ろに区切って足す(#513)。位置(offset)は元の
        # 本文のまま変えない。
        if supplement := _pending_table_vision_supplement(element):
            projection = _append_table_projection(projection, element, supplement, occurrence)
            text = projection.text
        section_path = tuple(element.section_path)
        section_level = _metadata_int(
            element.metadata.get("section_level"),
            len(section_path) if section_path else 0,
        )
        content_kind = _element_content_kind(element)
        element_id = _element_id(element)
        table_id = _metadata_label(element.metadata.get("table_id"), max_length=80)
        if not table_id and content_kind == "table":
            table_id = element_id
        spans.append(
            _ElementSpan(
                text=text,
                vision_projection=projection,
                blank_line_before=element.metadata.get("source_blank_line_before") is True,
                start_offset=start_offset,
                end_offset=end_offset,
                kind=element.kind,
                content_kind=content_kind,
                page_number=element.page_number,
                section_path=section_path,
                section_level=section_level,
                section_title=section_path[-1] if section_path else None,
                element_id=element_id,
                parent_id=element.parent_id
                or _metadata_label(element.metadata.get("parent_id"), max_length=80),
                source_parser=element.source_parser
                or _metadata_label(
                    element.metadata.get("source_parser"),
                    max_length=80,
                ),
                link_urls=_metadata_text_tuple(element.metadata.get("link_urls")),
                link_texts=_metadata_text_tuple(element.metadata.get("link_texts")),
                page_width=_metadata_float(element.metadata.get("page_width")),
                page_height=_metadata_float(element.metadata.get("page_height")),
                page_rotation=_metadata_optional_int(element.metadata.get("page_rotation")),
                bbox_json=_bbox_json(element.bbox),
                bbox_coordinate_mode=_bbox_coordinate_mode(element.metadata),
                bbox_unit=_bbox_unit(element.bbox, element.metadata),
                chunk_template=_metadata_label(
                    element.metadata.get("chunk_template"),
                    max_length=80,
                ),
                code_language=_metadata_label(
                    element.metadata.get("code_language"),
                    max_length=40,
                ),
                equation_delimiter=_metadata_label(
                    element.metadata.get("equation_delimiter"),
                    max_length=40,
                ),
                equation_format=_metadata_label(
                    element.metadata.get("equation_format"),
                    max_length=40,
                ),
                formula_count=_metadata_positive_int(element.metadata.get("formula_count")),
                formula_cell_refs=_formula_cell_refs(element.metadata),
                formula_cells=_metadata_text_tuple(element.metadata.get("formula_cells")),
                formula_cell_row=_metadata_optional_int(element.metadata.get("formula_cell_row")),
                formula_cell_col=_metadata_optional_int(element.metadata.get("formula_cell_col")),
                formula_value=_metadata_label(
                    element.metadata.get("formula_value"),
                    max_length=500,
                ),
                table_id=table_id,
                table_caption=_metadata_label(
                    element.metadata.get("table_caption"),
                    max_length=500,
                ),
                table_row_count=_metadata_positive_int(element.metadata.get("row_count")),
                table_column_count=_metadata_positive_int(element.metadata.get("column_count")),
                asset_id=_metadata_label(element.metadata.get("asset_id"), max_length=80),
                asset_kind=_metadata_label(element.metadata.get("asset_kind"), max_length=40),
                sheet_name=_metadata_label(element.metadata.get("sheet_name"), max_length=120),
                sheet_row_start=_metadata_positive_int(element.metadata.get("row_start")),
                sheet_row_end=_metadata_positive_int(element.metadata.get("row_end")),
                sheet_column_start=_metadata_label(
                    element.metadata.get("cell_column_start"), max_length=4
                ),
                sheet_column_end=_metadata_label(
                    element.metadata.get("cell_column_end"), max_length=4
                ),
                sheet_table_index=_metadata_positive_int(element.metadata.get("sheet_table_index")),
                vision_described=element.kind == "figure"
                and (
                    any(item.source.role != "image_ocr" for item in projection.ranges)
                    if projection.ranges
                    else str(element.metadata.get("vision_status") or "") == "succeeded"
                ),
                xml_tree_metadata=tuple(
                    (key, value)
                    for key, value in element.metadata.items()
                    if key.startswith(XML_TREE_METADATA_PREFIX)
                ),
                provenance_metadata=_provenance_metadata(element),
                table_locator_metadata=tuple(
                    (key, value)
                    for key in TABLE_LOCATOR_METADATA_KEYS
                    if isinstance(value := element.metadata.get(key), str | int)
                    and not isinstance(value, bool)
                ),
                parsed_table=(parsed_tables or {}).get(element.element_id or "")
                if content_kind == "table"
                else None,
                non_source_ranges=_element_non_source_ranges(element, text),
            )
        )
    return spans


def _element_non_source_ranges(element: DocumentElement, text: str) -> TextRanges:
    """要素が宣言した、原文に無い範囲を span の本文の座標で返す（#5305）。

    span の本文が要素の本文の前後の空白を除いただけのときだけ移す。ほかの変換（画像の説明の
    補足など）で位置が決まらないときは範囲を持たない（推測で結び付けない）。
    """
    ranges = load_ranges(element.metadata.get(NON_SOURCE_RANGES_KEY), len(element.text))
    stripped = element.text.strip()
    if not ranges or not text.startswith(stripped):
        return ()
    leading = len(element.text) - len(element.text.lstrip())
    return slice_ranges(ranges, leading, leading + len(stripped))


def _provenance_metadata(
    element: DocumentElement,
) -> tuple[tuple[str, str | int | float | bool], ...]:
    """要素の由来の metadata（``ELEMENT_PROVENANCE_METADATA_KEYS`` の値のある key。#2590）。"""
    return tuple(
        (key, value)
        for key in ELEMENT_PROVENANCE_METADATA_KEYS
        if isinstance(value := element.metadata.get(key), str | int | float | bool)
    )


def _column_index(letters: str) -> int:
    index = 0
    for char in letters.upper():
        index = index * 26 + (ord(char) - 64)
    return index


def _sheet_location_metadata(group: list[_ElementSpan]) -> ChunkMetadata:
    """表計算の行の要素の場所を chunk の場所（シート・行の範囲・セル範囲）にまとめる。

    シートが 1 つのときだけ出す。セル範囲は行の範囲と、列の最も左・右（例: ``A3:F7``）。
    """
    sheets = {span.sheet_name for span in group if span.sheet_name}
    starts = [span.sheet_row_start for span in group if span.sheet_row_start is not None]
    row_ends = [span.sheet_row_end or span.sheet_row_start for span in group]
    ends = [row for row in row_ends if row is not None]
    if len(sheets) != 1 or not starts or not ends:
        return {}
    row_start, row_end = min(starts), max(ends)
    metadata: ChunkMetadata = {
        "sheet_name": next(iter(sheets)),
        "row_start": row_start,
        "row_end": row_end,
    }
    tables = {span.sheet_table_index for span in group}
    if len(tables) == 1 and (table_index := next(iter(tables))) is not None:
        metadata["sheet_table_index"] = table_index
    column_starts = [span.sheet_column_start for span in group if span.sheet_column_start]
    column_ends = [span.sheet_column_end for span in group if span.sheet_column_end]
    if column_starts and column_ends:
        first = min(column_starts, key=_column_index)
        last = max(column_ends, key=_column_index)
        metadata["cell_range"] = f"{first}{row_start}:{last}{row_end}"
    return metadata


def _pending_table_vision_supplement(element: DocumentElement) -> str:
    """表の要素の本文にまだ入っていない、表の中の画像の説明文の補足(#513)。

    Docling は説明文を表の要素の metadata(``table_vision_text``)と layout_records の record に
    だけ持ち、表の本文(HTML)は変えない。Docling 以外は Vision の段が表の本文へ補足を足して
    いるので、本文に説明文がある表は足さない(二重にしない)。
    """
    value = element.metadata.get(TABLE_VISION_TEXT_KEY)
    if not isinstance(value, str) or not value.strip():
        return ""
    if _element_content_kind(element) != "table":
        return ""
    if "vision_text_binding" in element.metadata:
        projected_element_text(element.element_id or "", element.text, element.metadata)
        binding = json.loads(str(element.metadata["vision_text_binding"]))
        if binding["role"] == "image_table_supplement":
            if binding["ranges"]:
                return ""
            projection = load_vision_text_projection(binding["projection"])
            if projection is None or value != projection.answer_description:
                raise ValueError("画像補足と保存済みの本文が一致しません。再解析してください。")
            return table_vision_supplement(value)
    if value.strip() in element.text:
        return ""
    return table_vision_supplement(value)


def _raw_text_with_table_vision(extraction: StructuredExtraction) -> str:
    """raw_text を分割する方法のために、表の中の画像の説明文を表の位置へ入れた raw_text(#513)。

    Docling の raw_text は表を含まない(docling サービスの ``layout_to_extraction``)ので、表の
    要素の直前の要素の後ろに補足だけを入れる。Docling 以外は Vision の段が表の本文と raw_text へ
    補足を足しているので、raw_text に説明文がある表は入れない。保存する抽出結果は変えない。
    """
    # 構造化レコード JSONL の解析の境界のマーカー(#2457)は、raw_text を分割する方法の chunk に
    # 残さない(エスケープを戻した原文を記録ごとに改行でつなぐ)。
    raw_text = record_boundary_plain_text(extraction)
    if not any(_pending_table_vision_supplement(element) for element in extraction.elements):
        return raw_text
    cursor = 0
    for element in extraction.elements:
        text = element.text.strip()
        found = raw_text.find(text, cursor) if text else -1
        if found >= 0:
            cursor = found + len(text)
        supplement = _pending_table_vision_supplement(element)
        value = str(element.metadata.get(TABLE_VISION_TEXT_KEY) or "").strip()
        if not supplement or value in raw_text:
            continue
        if cursor:
            inserted = f"\n\n{supplement}"
            raw_text = f"{raw_text[:cursor]}{inserted}{raw_text[cursor:]}"
            cursor += len(inserted)
        else:
            raw_text = f"{supplement}\n\n{raw_text}" if raw_text else supplement
            cursor = len(supplement)
    return raw_text


def _element_content_kind(element: DocumentElement) -> str:
    """検索 metadata に保存する低 cardinality の content kind。"""
    if element.content_kind:
        return element.content_kind
    if element.kind in {"table", "table_caption"}:
        return "table"
    if element.kind in FIGURE_ELEMENT_KINDS:
        return "figure"
    if element.kind == "equation":
        return "equation"
    if element.kind == "code":
        return "code"
    if element.kind == "list" or _content_kind(element.text) == "list":
        return "list"
    return "text"


def _element_id(element: DocumentElement) -> str:
    """metadata 用の安定した element id を作る。"""
    if element.element_id:
        return element.element_id[:80]
    for key in ("element_id", "id"):
        value = element.metadata.get(key)
        if isinstance(value, str | int):
            cleaned = str(value).strip()
            if cleaned:
                return cleaned[:80]
    return f"el-{element.order:04d}"


def _metadata_label(value: object, *, max_length: int) -> str | None:
    """metadata の短いラベル値を読む。"""
    if isinstance(value, str | int):
        cleaned = str(value).strip()
        return cleaned[:max_length] if cleaned else None
    return None


def _metadata_text_tuple(value: object) -> tuple[str, ...]:
    """metadata の改行区切り文字列を短い tuple として読む。"""
    if not isinstance(value, str):
        return ()
    items: list[str] = []
    for raw in value.splitlines():
        cleaned = raw.strip()
        if cleaned:
            items.append(cleaned[:500])
    return tuple(_ordered_unique(items))


def _formula_cell_refs(metadata: ChunkMetadata) -> tuple[str, ...]:
    """table / equation metadata から Excel formula cell refs を集約する。"""
    refs = list(_metadata_text_tuple(metadata.get("formula_cell_refs")))
    single_ref = _metadata_label(metadata.get("formula_cell_ref"), max_length=80)
    if single_ref is not None:
        refs.append(single_ref)
    return tuple(_ordered_unique(refs))


def _ordered_unique(values: list[str]) -> list[str]:
    seen: set[str] = set()
    result: list[str] = []
    for value in values:
        if value in seen:
            continue
        seen.add(value)
        result.append(value)
    return result


def _bbox_json(value: list[float] | None) -> str | None:
    """bbox は JSON 文字列として chunk metadata に保存する。"""
    if not value:
        return None
    return json.dumps([round(float(item), 6) for item in value], separators=(",", ":"))


def _parse_bbox_json(value: str | None) -> list[float] | None:
    """chunk metadata 用の bbox JSON 文字列を [x1,y1,x2,y2] へ戻す。"""
    if not value:
        return None
    try:
        parsed = json.loads(value)
    except (json.JSONDecodeError, ValueError):
        return None
    if not isinstance(parsed, list) or len(parsed) < 4:
        return None
    try:
        return [float(parsed[index]) for index in range(4)]
    except (TypeError, ValueError):
        return None


def _union_bbox(boxes: list[list[float]]) -> list[float] | None:
    """同一座標系の xyxy bbox 群を囲む最小矩形 [x1,y1,x2,y2] を返す。"""
    valid = [box for box in boxes if len(box) >= 4]
    if not valid:
        return None
    x1 = min(box[0] for box in valid)
    y1 = min(box[1] for box in valid)
    x2 = max(box[2] for box in valid)
    y2 = max(box[3] for box in valid)
    if x2 <= x1 or y2 <= y1:
        return None
    return [x1, y1, x2, y2]


def _bbox_coordinate_mode(metadata: ChunkMetadata) -> str | None:
    """metadata から明示 bbox coordinate mode を低 cardinality に寄せる。"""
    for key in BBOX_COORDINATE_MODE_KEYS:
        label = _metadata_label(metadata.get(key), max_length=40)
        if not label:
            continue
        normalized = re.sub(r"[^a-z0-9]+", "_", label.casefold()).strip("_")
        if normalized in {"xyxy", "x1_y1_x2_y2"}:
            return "xyxy"
        if normalized in {"xywh", "x_y_width_height", "left_top_width_height"}:
            return "xywh"
    return None


def _bbox_unit(value: list[float] | None, metadata: ChunkMetadata) -> str | None:
    """bbox 座標単位を metadata または値域から低 cardinality に寄せる。"""
    for key in BBOX_UNIT_KEYS:
        label = _metadata_label(metadata.get(key), max_length=40)
        if not label:
            continue
        normalized = re.sub(r"[^a-z0-9]+", "_", label.casefold()).strip("_")
        if normalized in {"ratio", "normalized", "relative"}:
            return "ratio"
        if normalized in {"percent", "percentage"}:
            return "percent"
        if normalized in {"absolute", "pixel", "pixels", "point", "points"}:
            return "absolute"
    if not value:
        return None
    max_value = max(abs(float(item)) for item in value)
    if max_value <= 1:
        return "ratio"
    if max_value <= 100:
        return "percent"
    return "absolute"


def _metadata_int(value: object, default: int) -> int:
    """metadata の整数値を安全に読む。"""
    if isinstance(value, bool):
        return default
    if isinstance(value, int):
        return value
    if isinstance(value, float):
        return int(value)
    if isinstance(value, str) and value.strip().lstrip("-").isdigit():
        return int(value)
    return default


def _metadata_positive_int(value: object) -> int | None:
    """metadata の正の整数値を読む。"""
    parsed = _metadata_int(value, default=0)
    return parsed if parsed > 0 else None


def _metadata_optional_int(value: object) -> int | None:
    """metadata の任意整数値を読む。"""
    if value is None or isinstance(value, bool):
        return None
    if isinstance(value, int):
        return value
    if isinstance(value, float):
        return int(value)
    if isinstance(value, str) and value.strip().lstrip("-").isdigit():
        return int(value)
    return None


def _metadata_float(value: object) -> float | None:
    """metadata の正の数値を読む。"""
    if isinstance(value, bool):
        return None
    if isinstance(value, int | float):
        number = float(value)
        return number if number > 0 else None
    if isinstance(value, str):
        try:
            number = float(value.strip())
        except ValueError:
            return None
        return number if number > 0 else None
    return None


def _can_merge_spans(group: list[_ElementSpan], span: _ElementSpan, chunk_size: int) -> bool:
    """同じ章節・同じ content kind の要素だけを chunk 内で結合する。"""
    first = group[0]
    if first.section_path != span.section_path:
        return False
    if first.content_kind != span.content_kind:
        return False
    # 派生の要素（章節の要約など）と原文の要素、別の章節の派生の要素を結合しない(#2590)。
    if first.provenance_metadata != span.provenance_metadata:
        return False
    # XML ツリー JSON の段落(#2024)は段落ごとに 1 chunk にする（同じ単位の別の段落と結合しない）。
    if first.xml_tree_citation_label != span.xml_tree_citation_label:
        return False
    return len(_join_span_text([*group, span])) <= chunk_size


def _chunk_span_group(
    group: list[_ElementSpan],
    *,
    chunk_size: int,
    overlap: int,
    start_index: int,
    separators: Sequence[str] = (),
) -> list[Chunk]:
    """非 table element group を chunk 化する。"""
    pieces: list[ProjectedVisionText] = []
    for span in (span for span in group if span.text.strip()):
        if pieces:
            pieces.append(ProjectedVisionText(_span_separator(span)))
        pieces.append(span.vision_projection or ProjectedVisionText(span.text))
    projection = ProjectedVisionText.join(pieces, "").stripped()
    text = projection.text
    metadata = _span_group_metadata(group)
    start_offset = min(span.start_offset for span in group)
    end_offset = max(span.end_offset for span in group)
    if len(text) <= chunk_size:
        return _with_chunk_group_metadata(
            [
                Chunk(
                    text=text,
                    index=start_index,
                    start_offset=start_offset,
                    end_offset=end_offset,
                    metadata={**metadata, **chunk_projection_metadata(projection)},
                )
            ],
            group_kind="element_group",
            group_text=text,
        )
    if metadata["content_kind"] == "list":
        list_chunks = _chunks_from_parts(
            _split_lines_by_size(text, chunk_size),
            start_index=start_index,
            start_offset=start_offset,
            metadata=metadata,
        )
        if projection.ranges:
            mapped = _split_projected_lines(projection, chunk_size)
            if [chunk.text for chunk in list_chunks] != [item.text for item in mapped]:
                raise ValueError("画像本文の行分割が一致しません。再解析してください。")
            list_chunks = [
                replace(chunk, metadata={**chunk.metadata, **chunk_projection_metadata(item)})
                for chunk, item in zip(list_chunks, mapped, strict=True)
            ]
        return _with_chunk_group_metadata(
            _apply_overlap(list_chunks, overlap) if overlap else list_chunks,
            group_kind="element_group",
            group_text=text,
        )
    normalized_projection = projection.whitespace_normalized()
    normalized = normalized_projection.text
    return _with_chunk_group_metadata(
        _chunk_normalized_text(
            normalized,
            projection=normalized_projection,
            chunk_size=chunk_size,
            overlap=overlap,
            base_offset=start_offset,
            metadata=metadata,
            start_index=start_index,
            raw_text=text,
            raw_projection=projection,
            separators=separators,
        ),
        group_kind="element_group",
        group_text=normalized,
    )


def _chunk_table_span(
    span: _ElementSpan,
    *,
    chunk_size: int,
    start_index: int,
) -> list[Chunk]:
    """表は他要素と結合せず、必要な場合だけ行単位で分割する。"""
    metadata = {
        **_span_group_metadata([span]),
        **chunk_projection_metadata(span.vision_projection or ProjectedVisionText(span.text)),
    }
    source_template = metadata.get("chunk_template")
    if source_template and source_template != TABLE_PRESERVE_ROWS_TEMPLATE:
        metadata["source_chunk_template"] = source_template
    metadata["chunk_template"] = TABLE_PRESERVE_ROWS_TEMPLATE
    if len(span.text) <= chunk_size:
        if span.parsed_table is not None:
            metadata.update(span.parsed_table.chunk_metadata(span.text))
        return _with_chunk_group_metadata(
            [
                Chunk(
                    text=span.text,
                    index=start_index,
                    start_offset=span.start_offset,
                    end_offset=span.end_offset,
                    metadata=_with_non_source_ranges(metadata, span.non_source_ranges),
                )
            ],
            group_kind="table",
            group_text=span.text,
        )
    metadata = {
        key: value
        for key, value in metadata.items()
        if key not in {"vision_text_chunk_map", "answer_text_projection_json", "engine_search_text"}
    }
    parts = _split_table_rows_by_size(span.text, chunk_size)
    if span.vision_projection is not None and span.vision_projection.ranges:
        parts = _project_table_parts(span.vision_projection, parts, chunk_size)
    chunks = _chunks_from_table_parts(
        parts,
        start_index=start_index,
        start_offset=span.start_offset,
        metadata=metadata,
        parsed_table=span.parsed_table,
    )
    for chunk in chunks:
        _with_non_source_ranges(chunk.metadata, _part_non_source_ranges(span, chunk.text))
    return _with_chunk_group_metadata(chunks, group_kind="table", group_text=span.text)


XML_TREE_GROUP_KIND = "xml_tree_part"


def _xml_tree_line_pieces(lines: list[str], budget: int) -> list[str]:
    """行を ``budget`` 以内の部分にする（長い行は文の境目、それでも長ければ文字数で分ける）。"""
    pieces: list[str] = []
    for line in lines:
        if len(line) <= budget:
            pieces.append(line)
            continue
        current = ""
        for sentence in _split_sentences(line) or [line]:
            if current and len(current) + len(sentence) > budget:
                pieces.append(current)
                current = ""
            while len(sentence) > budget:
                pieces.append(sentence[:budget])
                sentence = sentence[budget:]
            current += sentence
        if current:
            pieces.append(current)
    return pieces


def _xml_tree_text_parts(text: str, chunk_size: int) -> list[str]:
    """段落の本文を行の境目で ``chunk_size`` 以内に分ける（先頭の行のラベルを繰り返す）。

    表の途中で分けたときは、表の列見出し（1 行目と区切りの行）を次の部分の先頭にも入れる。
    """
    lines = text.split("\n")
    if len(text) <= chunk_size or len(lines) < 2:
        return [text]
    heading = lines[0]
    budget = max(chunk_size - len(heading) - 1, 80)
    pieces = _xml_tree_line_pieces(lines[1:], budget)
    parts: list[str] = []
    current: list[str] = []
    table_header: list[str] = []
    previous_is_table = False
    for piece in pieces:
        is_table_row = bool(TABLE_LINE.match(piece))
        if is_table_row and not previous_is_table:
            table_header = [piece]
        elif is_table_row and len(table_header) == 1 and _is_markdown_table_separator(piece):
            table_header.append(piece)
        elif not is_table_row:
            table_header = []
        previous_is_table = is_table_row
        if current and len("\n".join([*current, piece])) > budget:
            parts.append("\n".join([heading, *current]))
            current = []
            if is_table_row and len(table_header) == 2 and piece not in table_header:
                current.extend(table_header)
        current.append(piece)
    if current:
        parts.append("\n".join([heading, *current]))
    return parts


def _chunk_xml_tree_span(span: _ElementSpan, *, chunk_size: int, start_index: int) -> list[Chunk]:
    """XML ツリー JSON の段落（#2024）を 1 つ（長ければ行の境目で複数）の chunk にする。"""
    metadata = _span_group_metadata([span])
    parts = _xml_tree_text_parts(span.text, chunk_size)
    chunks = [
        Chunk(
            text=part,
            index=start_index + offset,
            start_offset=span.start_offset,
            end_offset=span.end_offset,
            metadata=_with_non_source_ranges(dict(metadata), _part_non_source_ranges(span, part)),
        )
        for offset, part in enumerate(parts)
    ]
    return _with_chunk_group_metadata(chunks, group_kind=XML_TREE_GROUP_KIND, group_text=span.text)


def _part_non_source_ranges(span: _ElementSpan, part: str) -> TextRanges:
    """要素の本文を分けた部分の、原文に無い範囲（#5305）。

    分けない本文は要素の範囲のまま。分けた部分は、要素の本文の先頭からその範囲の終わりまでを部分の先頭に
    そのまま持つ範囲だけを移す（分割が各部分の先頭に繰り返す見出しの行・表の前の行）。ほかの範囲は
    分けると位置が決まらないので移さない。
    """
    if part == span.text:
        return span.non_source_ranges
    return tuple(
        (start, end) for start, end in span.non_source_ranges if part.startswith(span.text[:end])
    )


def _with_non_source_ranges(metadata: ChunkMetadata, ranges: TextRanges) -> ChunkMetadata:
    """chunk の metadata に、本文の中の原文に無い範囲を入れる（無ければ key を持たない。#5305）。"""
    if ranges:
        metadata[NON_SOURCE_RANGES_KEY] = dump_ranges(ranges)
    else:
        metadata.pop(NON_SOURCE_RANGES_KEY, None)
    return metadata


def _chunk_record_span(span: _ElementSpan, *, start_index: int) -> Chunk:
    """表計算の 1 記録を 1 chunk にする（結合も分割もしない。場所は記録の行・セル範囲）。

    記録ごとに別の chunk group にし、同じ group の兄弟として他の行を文脈に足さない。
    長い記録は chunk_size を超えても切らない（``atomic_block``。本文の上限は parser が持つ）。
    """
    metadata = _span_group_metadata([span])
    return _with_chunk_group_metadata(
        [
            Chunk(
                text=span.text,
                index=start_index,
                start_offset=span.start_offset,
                end_offset=span.end_offset,
                metadata=metadata,
            )
        ],
        group_kind=SHEET_RECORD_GROUP_KIND,
        group_text=span.text,
    )[0]


def _chunks_from_table_parts(
    parts: list[_TablePart],
    *,
    start_index: int,
    start_offset: int,
    metadata: ChunkMetadata,
    parsed_table: ParsedTableBinding | None = None,
) -> list[Chunk]:
    """表の行グループ分割結果を Chunk にする。

    ``parsed_table`` があれば、各部分が行として含む解析の表の格子の行を付ける（#3429）。部分の
    データの行 d は要素の本文の ``表頭の行の数 + d - 1`` 番目の行で、表頭を繰り返した部分は表頭を
    数えない。最初の部分（表頭を含む）は要素の本文の先頭から数える（#3547）。
    """
    chunks: list[Chunk] = []
    cursor = start_offset
    for part in parts:
        if not part.text.strip():
            continue
        part_metadata = {
            **metadata,
            **chunk_projection_metadata(part.vision_projection or ProjectedVisionText(part.text)),
        }
        if part.row_start is not None:
            part_metadata["table_data_row_start"] = part.row_start
        if part.row_end is not None:
            part_metadata["table_data_row_end"] = part.row_end
        part_metadata["table_header_repeated"] = part.header_repeated
        if parsed_table is not None and part.row_start is not None:
            continued = part.header_repeated or part.header_rows == 0
            part_metadata.update(
                parsed_table.chunk_metadata(
                    part.text,
                    first_text_row=part.header_rows + part.row_start - 1 if continued else 0,
                    header_rows=part.header_rows if part.header_repeated else 0,
                )
            )
        chunks.append(
            Chunk(
                text=part.text,
                index=start_index + len(chunks),
                start_offset=cursor,
                end_offset=cursor + len(part.text),
                metadata=part_metadata,
            )
        )
        cursor += len(part.text) + 1
    return chunks


def _chunks_from_parts(
    parts: list[str],
    *,
    start_index: int,
    start_offset: int,
    metadata: ChunkMetadata,
) -> list[Chunk]:
    """行ベース分割結果を Chunk にする。"""
    chunks: list[Chunk] = []
    cursor = start_offset
    for part in parts:
        if not part.strip():
            continue
        chunks.append(
            Chunk(
                text=part,
                index=start_index + len(chunks),
                start_offset=cursor,
                end_offset=cursor + len(part),
                metadata=dict(metadata),
            )
        )
        cursor += len(part) + 1
    return chunks


def _with_table_continuity_metadata(chunks: list[Chunk]) -> list[Chunk]:
    """同一 table_id が複数ページにまたがる場合、table continuity metadata を付ける。"""
    table_chunks_by_id: dict[str, list[Chunk]] = {}
    for chunk in chunks:
        if chunk.metadata.get("content_kind") != "table":
            continue
        table_id = chunk.metadata.get("table_id")
        if not isinstance(table_id, str) or not table_id.strip():
            continue
        table_chunks_by_id.setdefault(table_id, []).append(chunk)

    replacements: dict[int, Chunk] = {}
    for table_id, table_chunks in table_chunks_by_id.items():
        pages = sorted({page for chunk in table_chunks for page in _chunk_page_range(chunk)})
        if len(pages) <= 1:
            continue
        ordered = sorted(
            table_chunks,
            key=lambda chunk: (
                _metadata_int(chunk.metadata.get("page_start"), chunk.index),
                _metadata_int(chunk.metadata.get("table_data_row_start"), chunk.index),
                chunk.index,
            ),
        )
        group_id = _table_continuity_group_id(table_id, ordered, pages=pages)
        row_offsets = _table_row_offsets_by_page(ordered)
        part_count = len(ordered)
        for part_index, chunk in enumerate(ordered, start=1):
            metadata = dict(chunk.metadata)
            page_start = _metadata_int(metadata.get("page_start"), pages[0])
            row_offset = row_offsets.get(page_start, 0)
            row_start = _metadata_positive_int(metadata.get("table_data_row_start"))
            row_end = _metadata_positive_int(metadata.get("table_data_row_end"))
            inferred_body_rows = _table_body_row_count(chunk.text)
            effective_row_start = row_start or (1 if inferred_body_rows else None)
            effective_row_end = row_end or inferred_body_rows or effective_row_start
            if effective_row_start is not None:
                metadata["table_data_row_start"] = row_offset + effective_row_start
            if effective_row_end is not None:
                metadata["table_data_row_end"] = row_offset + effective_row_end
            metadata.update(
                {
                    "chunk_group_id": group_id,
                    "chunk_group_kind": "table_continuity",
                    "chunk_part_index": part_index,
                    "chunk_part_count": part_count,
                    "table_continuity_group_id": group_id,
                    "table_cross_page": True,
                    "table_page_start": pages[0],
                    "table_page_end": pages[-1],
                    "table_page_count": len(pages),
                    "table_continuation_index": part_index,
                    "table_continuation_count": part_count,
                    "table_header_repeated": bool(part_index > 1)
                    or metadata.get("table_header_repeated") is True,
                }
            )
            replacements[chunk.index] = Chunk(
                text=chunk.text,
                index=chunk.index,
                start_offset=chunk.start_offset,
                end_offset=chunk.end_offset,
                metadata=metadata,
            )
    if not replacements:
        return chunks
    return [replacements.get(chunk.index, chunk) for chunk in chunks]


def _with_table_row_tree_metadata(chunks: list[Chunk]) -> list[Chunk]:
    """表 chunk に row-level key-value lineage metadata を付ける。"""
    annotated: list[Chunk] = []
    for chunk in chunks:
        if chunk.metadata.get("content_kind") != "table":
            annotated.append(chunk)
            continue
        row_tree = _table_row_tree_metadata(chunk)
        if not row_tree:
            annotated.append(chunk)
            continue
        annotated.append(
            Chunk(
                text=chunk.text,
                index=chunk.index,
                start_offset=chunk.start_offset,
                end_offset=chunk.end_offset,
                metadata={**chunk.metadata, **row_tree},
            )
        )
    return annotated


def _table_row_tree_metadata(chunk: Chunk) -> ChunkMetadata:
    rows = _table_rows_without_separator(chunk.text)
    if len(rows) < 2:
        return {}
    column_count = max(
        _metadata_positive_int(chunk.metadata.get("table_column_count")) or 0,
        *(len(row) for row in rows),
    )
    if column_count <= 0:
        return {}
    column_keys = _table_column_keys(rows[0], column_count=column_count)
    data_rows = rows[1:]
    row_blocks = _table_key_value_rows(column_keys, data_rows)
    if not row_blocks:
        return {}
    row_start = _metadata_positive_int(chunk.metadata.get("table_data_row_start")) or 1
    row_end = _metadata_positive_int(chunk.metadata.get("table_data_row_end")) or (
        row_start + len(row_blocks) - 1
    )
    header_json = json.dumps(
        column_keys,
        ensure_ascii=False,
        separators=(",", ":"),
    )
    row_hashes = [
        _stable_sha256({"columns": column_keys, "row": row_block}) for row_block in row_blocks
    ]
    cell_refs = _table_cell_refs_for_row_group(
        row_start=row_start,
        row_count=len(row_blocks),
        column_count=len(column_keys),
    )
    return {
        "table_row_tree_version": "row_tree_v1",
        "table_row_tree_format": "key_value_rows",
        "table_row_tree_column_count": len(column_keys),
        "table_row_tree_row_count": len(row_blocks),
        "table_row_tree_row_start": row_start,
        "table_row_tree_row_end": row_end,
        "table_row_tree_column_keys": header_json,
        "table_row_tree_header_sha256": hashlib.sha256(header_json.encode("utf-8")).hexdigest(),
        "table_row_tree_row_hashes": json.dumps(
            row_hashes,
            separators=(",", ":"),
        ),
        "table_row_tree_kv_sha256": _stable_sha256({"columns": column_keys, "rows": row_blocks}),
        "table_row_tree_dense": all(len(row) == len(column_keys) for row in data_rows),
        "table_cell_ref_format": "a1",
        "table_cell_ref_count": len(cell_refs),
        "table_cell_refs": "\n".join(cell_refs)[:4000],
    }


def _table_cell_refs_for_row_group(
    *,
    row_start: int,
    row_count: int,
    column_count: int,
) -> list[str]:
    """table data row range から A1 形式 cell refs を生成する。"""
    refs: list[str] = []
    for data_row_index in range(row_start, row_start + row_count):
        sheet_row = data_row_index + 1
        for col_index in range(column_count):
            refs.append(f"{_spreadsheet_column_label(col_index)}{sheet_row}")
    return refs


def _spreadsheet_column_label(col_index: int) -> str:
    index = max(0, col_index)
    letters: list[str] = []
    while True:
        index, remainder = divmod(index, 26)
        letters.append(chr(ord("A") + remainder))
        if index == 0:
            break
        index -= 1
    return "".join(reversed(letters))


def _table_rows_without_separator(text: str) -> list[list[str]]:
    rows: list[list[str]] = []
    for line in text.splitlines():
        stripped = line.strip()
        if not TABLE_LINE.match(stripped) or _is_markdown_table_separator(stripped):
            continue
        cells = _table_cells(stripped)
        if cells:
            rows.append(cells)
    return rows


def _table_cells(line: str) -> list[str]:
    body = line.strip().strip("|")
    return [_clean_table_cell(cell.replace("\\|", "|")) for cell in re.split(r"(?<!\\)\|", body)]


def _clean_table_cell(value: str) -> str:
    return re.sub(r"\s+", " ", value).strip()


def _table_column_keys(header_cells: list[str], *, column_count: int) -> list[str]:
    raw_keys = [
        _clean_table_column_key(header_cells[index] if index < len(header_cells) else "")
        for index in range(column_count)
    ]
    keys: list[str] = []
    seen: dict[str, int] = {}
    for index, key in enumerate(raw_keys, start=1):
        base = key or f"column_{index}"
        seen[base] = seen.get(base, 0) + 1
        keys.append(base if seen[base] == 1 else f"{base}_{seen[base]}")
    return keys


def _clean_table_column_key(value: str) -> str:
    cleaned = re.sub(r"\s+", " ", value).strip()
    return cleaned[:80]


def _table_key_value_rows(
    column_keys: list[str],
    data_rows: list[list[str]],
) -> list[dict[str, str]]:
    row_blocks: list[dict[str, str]] = []
    for row in data_rows:
        values = [*row, *([""] * max(0, len(column_keys) - len(row)))]
        row_blocks.append(
            {
                column_key: values[index] if index < len(values) else ""
                for index, column_key in enumerate(column_keys)
            }
        )
    return row_blocks


def _stable_sha256(value: object) -> str:
    encoded = json.dumps(
        value,
        ensure_ascii=False,
        sort_keys=True,
        separators=(",", ":"),
    ).encode("utf-8")
    return hashlib.sha256(encoded).hexdigest()


def _with_chunk_size_compliance_metadata(
    chunks: list[Chunk],
    *,
    chunk_size: int,
    overlap: int,
    table_chunk_size: int | None = None,
) -> list[Chunk]:
    """Adaptive chunking 評価向けに size compliance metadata を付ける。

    表の chunk の目標は ``table_chunk_size``(None は ``chunk_size``)。
    """
    annotated: list[Chunk] = []
    for chunk in chunks:
        target = (
            table_chunk_size
            if table_chunk_size and chunk.metadata.get("content_kind") == "table"
            else chunk_size
        )
        limit = target + max(0, overlap)
        metadata = {
            **chunk.metadata,
            "chunk_size_target": target,
            "chunk_size_limit": limit,
        }
        text_chars = len(chunk.text)
        if text_chars <= limit:
            metadata["chunk_size_compliance"] = "within_limit"
        elif reason := _chunk_size_overflow_reason(chunk):
            metadata["chunk_size_compliance"] = "overflow_justified"
            metadata["chunk_size_overflow_reason"] = reason
        else:
            metadata["chunk_size_compliance"] = "overflow"
        annotated.append(
            Chunk(
                text=chunk.text,
                index=chunk.index,
                start_offset=chunk.start_offset,
                end_offset=chunk.end_offset,
                metadata=metadata,
            )
        )
    return annotated


def _chunk_size_overflow_reason(chunk: Chunk) -> str | None:
    """構造を壊さないために chunk_size を超えることを許容できる理由を返す。"""
    content_kind = chunk.metadata.get("content_kind")
    if content_kind in {"table", "code", "equation", "figure", SHEET_RECORD_CONTENT_KIND}:
        return "atomic_block"
    return None


def _chunk_page_range(chunk: Chunk) -> range:
    page_start = _metadata_positive_int(chunk.metadata.get("page_start"))
    page_end = _metadata_positive_int(chunk.metadata.get("page_end")) or page_start
    if page_start is None or page_end is None or page_end < page_start:
        return range(0)
    return range(page_start, page_end + 1)


def _table_continuity_group_id(
    table_id: str,
    chunks: list[Chunk],
    *,
    pages: list[int],
) -> str:
    payload = {
        "group_kind": "table_continuity",
        "table_id": table_id,
        "pages": pages,
        "element_ids": [
            chunk.metadata.get("element_ids")
            for chunk in chunks
            if chunk.metadata.get("element_ids")
        ],
    }
    encoded = json.dumps(payload, ensure_ascii=False, sort_keys=True).encode("utf-8")
    return hashlib.sha256(encoded).hexdigest()[:32]


def _table_row_offsets_by_page(chunks: list[Chunk]) -> dict[int, int]:
    """各ページの table_data_row_* を table 全体の行番号へ寄せる offset を返す。"""
    row_max_by_page: dict[int, int] = {}
    for chunk in chunks:
        page_start = _metadata_positive_int(chunk.metadata.get("page_start"))
        row_end = _metadata_positive_int(chunk.metadata.get("table_data_row_end")) or (
            _table_body_row_count(chunk.text) or None
        )
        if page_start is None or row_end is None:
            continue
        row_max_by_page[page_start] = max(row_max_by_page.get(page_start, 0), row_end)
    offsets: dict[int, int] = {}
    offset = 0
    for page in sorted(row_max_by_page):
        offsets[page] = offset
        offset += row_max_by_page[page]
    return offsets


def _table_body_row_count(text: str) -> int:
    """Markdown table の body row 数を数える。"""
    lines = [line.strip() for line in text.splitlines() if TABLE_LINE.match(line.strip())]
    if not lines:
        return 0
    body_lines = lines[1:]
    if body_lines and _is_markdown_table_separator(body_lines[0]):
        body_lines = body_lines[1:]
    return len(body_lines)


def _with_chunk_group_metadata(
    chunks: list[Chunk],
    *,
    group_kind: str,
    group_text: str,
) -> list[Chunk]:
    """同一親要素/章節から分割された chunk に lineage metadata を付ける。"""
    if not chunks:
        return []
    group_id = _chunk_group_id(chunks, group_kind=group_kind, group_text=group_text)
    part_count = len(chunks)
    grouped: list[Chunk] = []
    for part_index, chunk in enumerate(chunks, start=1):
        grouped.append(
            Chunk(
                text=chunk.text,
                index=chunk.index,
                start_offset=chunk.start_offset,
                end_offset=chunk.end_offset,
                metadata={
                    **chunk.metadata,
                    "chunk_group_id": group_id,
                    "chunk_group_kind": group_kind,
                    "chunk_part_index": part_index,
                    "chunk_part_count": part_count,
                },
            )
        )
    return grouped


def _split_html_table_rows_by_size(text: str, chunk_size: int) -> list[_TablePart] | None:
    """HTML の表を外側の表の ``tr`` の境目で分け、各部分を表頭の行を繰り返した表にする（#3547）。

    部分は表の開始のタグ・表題（``caption``）・表頭の行・データの行の ``<table>`` で、表の前の本文は
    各部分に、表の後ろの本文（表の中の画像の補足など）は最後の部分に付ける。1 つの表として行の
    境目を決められない本文は None（文字数・行で分ける今までの分け方にする）。
    """
    layout = html_table_layout(text)
    if layout is None:
        return None
    body = layout.rows[layout.header_rows :]
    if not body:
        return None
    groups: list[list[str]] = []
    current: list[str] = []
    for row in body:
        if current and len(layout.part([*current, row])) > chunk_size:
            groups.append(current)
            current = []
        current.append(row)
    if current:
        groups.append(current)
    parts: list[_TablePart] = []
    start = 1
    for index, rows in enumerate(groups):
        parts.append(
            _TablePart(
                text=layout.part(rows, last=index == len(groups) - 1),
                row_start=start,
                row_end=start + len(rows) - 1,
                header_repeated=index > 0 and layout.header_rows > 0,
                header_rows=layout.header_rows,
            )
        )
        start += len(rows)
    return parts


def _project_table_parts(
    value: ProjectedVisionText, parts: list[_TablePart], chunk_size: int
) -> list[_TablePart]:
    """表parserが記録した位置と行番号から、繰り返す表頭も同時に投影する。"""
    layout = html_table_layout(value.text)
    result = []
    if layout is not None and layout.row_ranges:
        for index, part in enumerate(parts):
            ranges = [
                (0, layout.table_start),
                (layout.table_start, layout.table_start + len(layout.table_open)),
            ]
            if layout.caption_range:
                ranges.append(layout.caption_range)
            ranges.extend(layout.row_ranges[: layout.header_rows])
            if part.row_start is None or part.row_end is None:
                raise ValueError("表の画像本文の行位置が未記録です。再解析してください。")
            ranges.extend(
                layout.row_ranges[
                    layout.header_rows + part.row_start - 1 : layout.header_rows + part.row_end
                ]
            )
            pieces = [value.slice(start, end) for start, end in ranges]
            pieces.append(ProjectedVisionText("</table>"))
            if index == len(parts) - 1:
                pieces.append(value.slice(layout.table_end, len(value.text)))
            projected = ProjectedVisionText.join(pieces, "")
            if projected.text != part.text:
                raise ValueError("表の画像本文の組み立てが一致しません。再解析してください。")
            result.append(replace(part, vision_projection=projected))
        return result
    # Markdown行の先頭からの位置を保持し、既存の行番号で表頭/本文を連結する。
    lines = []
    cursor = 0
    for line in value.text.splitlines(keepends=True):
        if line.strip():
            trimmed = line.rstrip()
            lines.append(value.slice(cursor, cursor + len(trimmed)))
        cursor += len(line)
    prefix = 0
    while prefix < len(lines) and not TABLE_LINE.match(lines[prefix].text):
        prefix += 1
    if prefix == len(lines):
        # 非表形式の補足だけは行分割の実操作を再現する（文字列の位置検索をしない）。
        projected_parts = _split_projected_lines(value, chunk_size)
        if [part.text for part in projected_parts] != [part.text for part in parts]:
            raise ValueError("表補足の分割位置が未記録です。再解析してください。")
        return [
            replace(part, vision_projection=projection)
            for part, projection in zip(parts, projected_parts, strict=True)
        ]
    header_count = _table_header_line_count([line.text for line in lines[prefix:]])
    for part in parts:
        if part.row_start is None or part.row_end is None:
            projected = ProjectedVisionText.join(lines, "\n")
        else:
            projected = ProjectedVisionText.join(
                [
                    *lines[: prefix + header_count],
                    *lines[
                        prefix + header_count + part.row_start - 1 : prefix
                        + header_count
                        + part.row_end
                    ],
                ],
                "\n",
            )
        if projected.text != part.text:
            raise ValueError("表補足の行位置が一致しません。再解析してください。")
        result.append(replace(part, vision_projection=projected))
    return result


def _split_projected_lines(
    value: ProjectedVisionText, chunk_size: int
) -> list[ProjectedVisionText]:
    parts = []
    current: list[ProjectedVisionText] = []
    cursor = 0
    for line in value.text.splitlines(keepends=True):
        text = line.rstrip("\r\n")
        item = value.slice(cursor, cursor + len(text))
        cursor += len(line)
        if not text.strip():
            continue
        if len(text) > chunk_size:
            if current:
                parts.append(ProjectedVisionText.join(current, "\n"))
                current = []
            parts.extend(
                item.slice(start, min(start + chunk_size, len(text)))
                for start in range(0, len(text), chunk_size)
            )
            continue
        projected = ProjectedVisionText.join([*current, item], "\n")
        if len(projected.text) <= chunk_size:
            current.append(item)
        else:
            parts.append(ProjectedVisionText.join(current, "\n"))
            current = [item]
    if current:
        parts.append(ProjectedVisionText.join(current, "\n"))
    return parts


def _split_table_rows_by_size(text: str, chunk_size: int) -> list[_TablePart]:
    """表は行を壊さず、分割後の各 chunk に表頭を繰り返す。"""
    if (html_parts := _split_html_table_rows_by_size(text, chunk_size)) is not None:
        return html_parts
    lines = [line.rstrip() for line in text.splitlines() if line.strip()]
    if not lines:
        return []
    prefix_lines: list[str] = []
    while lines and not TABLE_LINE.match(lines[0]):
        prefix_lines.append(lines.pop(0))
    if not lines and prefix_lines:
        return [
            _TablePart(text=part, row_start=None, row_end=None, header_repeated=False)
            for part in _split_lines_by_size(text, chunk_size)
        ]
    if not TABLE_LINE.match(lines[0]):
        return [
            _TablePart(text=part, row_start=None, row_end=None, header_repeated=False)
            for part in _split_lines_by_size(text, chunk_size)
        ]

    header_line_count = _table_header_line_count(lines)
    header_lines = [*prefix_lines, *lines[:header_line_count]]
    body_lines = lines[header_line_count:]
    if not body_lines:
        return [
            _TablePart(
                text="\n".join([*prefix_lines, *lines]),
                row_start=None,
                row_end=None,
                header_repeated=False,
            )
        ]

    parts: list[_TablePart] = []
    current = list(header_lines)
    current_start: int | None = None

    def flush_current() -> None:
        nonlocal current, current_start
        if current_start is None:
            return
        parts.append(
            _TablePart(
                text="\n".join(current),
                row_start=current_start,
                row_end=current_start + len(current) - len(header_lines) - 1,
                header_repeated=bool(parts),
            )
        )
        current = list(header_lines)
        current_start = None

    for row_index, line in enumerate(body_lines, start=1):
        if current_start is None:
            current_start = row_index
        projected = "\n".join([*current, line])
        if len(projected) <= chunk_size or len(current) == len(header_lines):
            current.append(line)
            continue
        flush_current()
        current_start = row_index
        current.append(line)
    flush_current()
    return parts


def _table_header_line_count(lines: list[str]) -> int:
    """Markdown 表の header + separator を検出する。"""
    if len(lines) >= 2 and _is_markdown_table_separator(lines[1]):
        return 2
    return 1


def _is_markdown_table_separator(line: str) -> bool:
    """`| --- | :---: |` のような separator 行かを判定する。"""
    if not TABLE_LINE.match(line):
        return False
    cells = [cell.strip() for cell in line.strip().strip("|").split("|")]
    return bool(cells) and all(re.fullmatch(r":?-{3,}:?", cell or "") for cell in cells)


def _chunk_group_id(
    chunks: list[Chunk],
    *,
    group_kind: str,
    group_text: str,
) -> str:
    """document 内で安定しやすい親 chunk group id を作る。"""
    first = chunks[0]
    last = chunks[-1]
    payload = {
        "group_kind": group_kind,
        "start_offset": first.start_offset,
        "end_offset": last.end_offset,
        "metadata": {
            key: value
            for key, value in sorted(first.metadata.items())
            if key not in {"text_sha256", "text_chars"}
        },
        "text_sha256": hashlib.sha256(group_text.encode("utf-8")).hexdigest(),
    }
    encoded = json.dumps(payload, ensure_ascii=False, sort_keys=True).encode("utf-8")
    return hashlib.sha256(encoded).hexdigest()[:32]


def _split_lines_by_size(text: str, chunk_size: int) -> list[str]:
    """表・リストを行境界優先で分割する。"""
    parts: list[str] = []
    current: list[str] = []
    for line in [line for line in text.splitlines() if line.strip()]:
        if len(line) > chunk_size:
            if current:
                parts.append("\n".join(current))
                current = []
            parts.extend(_split_long_sentence(line, chunk_size, overlap=0))
            continue
        projected = "\n".join([*current, line]) if current else line
        if len(projected) <= chunk_size:
            current.append(line)
        else:
            parts.append("\n".join(current))
            current = [line]
    if current:
        parts.append("\n".join(current))
    return parts


def _span_separator(span: _ElementSpan) -> str:
    """要素の前の区切り。原本で前に空行がある要素は空行にする（#5422）。"""
    return "\n\n" if span.blank_line_before else "\n"


def _join_span_text(group: list[_ElementSpan]) -> str:
    """複数 element のテキストを chunk text として結合する。"""
    parts = [span for span in group if span.text.strip()]
    return "".join(
        (_span_separator(span) if index else "") + span.text for index, span in enumerate(parts)
    ).strip()


def _span_group_metadata(group: list[_ElementSpan]) -> ChunkMetadata:
    """構造化 element group から chunk metadata を作る。"""
    first = group[0]
    pages = sorted({span.page_number for span in group if span.page_number is not None})
    source_parsers = sorted({span.source_parser for span in group if span.source_parser})
    templates = sorted({span.chunk_template for span in group if span.chunk_template})
    link_urls = _ordered_unique([url for span in group for url in span.link_urls])
    link_texts = _ordered_unique([text for span in group for text in span.link_texts])
    bboxes = {span.bbox_json for span in group if span.bbox_json}
    bbox_coords = [coords for span in group if (coords := _parse_bbox_json(span.bbox_json))]
    bbox_modes = {span.bbox_coordinate_mode for span in group if span.bbox_coordinate_mode}
    bbox_units = {span.bbox_unit for span in group if span.bbox_unit}
    page_widths = {span.page_width for span in group if span.page_width is not None}
    page_heights = {span.page_height for span in group if span.page_height is not None}
    page_rotations = {span.page_rotation for span in group if span.page_rotation is not None}
    code_languages = {span.code_language for span in group if span.code_language}
    equation_delimiters = {span.equation_delimiter for span in group if span.equation_delimiter}
    equation_formats = {span.equation_format for span in group if span.equation_format}
    formula_counts = {span.formula_count for span in group if span.formula_count is not None}
    formula_cell_refs = _ordered_unique(
        [cell_ref for span in group for cell_ref in span.formula_cell_refs]
    )
    formula_cells = _ordered_unique([cell for span in group for cell in span.formula_cells])
    formula_cell_rows = {
        span.formula_cell_row for span in group if span.formula_cell_row is not None
    }
    formula_cell_cols = {
        span.formula_cell_col for span in group if span.formula_cell_col is not None
    }
    formula_values = _ordered_unique([span.formula_value for span in group if span.formula_value])
    table_ids = sorted({span.table_id for span in group if span.table_id})
    table_captions = _ordered_unique([span.table_caption for span in group if span.table_caption])
    asset_ids = sorted({span.asset_id for span in group if span.asset_id})
    asset_kinds = sorted({span.asset_kind for span in group if span.asset_kind})
    table_row_counts = {span.table_row_count for span in group if span.table_row_count is not None}
    table_column_counts = {
        span.table_column_count for span in group if span.table_column_count is not None
    }
    parent_ids = sorted({span.parent_id for span in group if span.parent_id})
    dependency_edges = _span_dependency_edges(group)
    metadata: ChunkMetadata = {
        "chunk_profile": STRUCTURE_CHUNK_PROFILE,
        "content_kind": first.content_kind,
        "section_level": first.section_level,
        "element_kinds": ",".join(sorted({span.kind for span in group})),
        "element_ids": ",".join(span.element_id for span in group),
    }
    if parent_ids:
        metadata["parent_element_ids"] = ",".join(parent_ids)
    if dependency_edges:
        metadata["dependency_edges"] = json.dumps(
            dependency_edges,
            ensure_ascii=False,
            sort_keys=True,
            separators=(",", ":"),
        )
        metadata["dependency_edge_count"] = len(dependency_edges)
    if source_parsers:
        metadata["source_parser"] = source_parsers[0]
    if templates:
        metadata["chunk_template"] = templates[0]
    if link_urls:
        metadata["link_count"] = len(link_urls)
        metadata["link_urls"] = "\n".join(link_urls)[:1000]
    if link_texts:
        metadata["link_texts"] = "\n".join(link_texts)[:1000]
    # 同一ページ・同一 unit・xyxy の多要素チャンクは union bbox で領域を表す。
    # 跨頁 / unit 混在 / xywh は union が無意味なので bbox を出さず element_ids+page 範囲に委ねる。
    single_mode = next(iter(bbox_modes)) if len(bbox_modes) == 1 else None
    if bbox_coords and len(pages) == 1 and len(bbox_units) == 1 and single_mode == "xyxy":
        union = _union_bbox(bbox_coords)
        if union is not None:
            metadata["bbox"] = _bbox_json(union)
            metadata["bbox_coordinate_mode"] = "xyxy"
            metadata["bbox_unit"] = next(iter(bbox_units))
            if len(page_widths) == 1:
                metadata["page_width"] = next(iter(page_widths))
            if len(page_heights) == 1:
                metadata["page_height"] = next(iter(page_heights))
            if len(page_rotations) == 1:
                metadata["page_rotation"] = next(iter(page_rotations))
    elif len(bboxes) == 1 and len(pages) <= 1:
        metadata["bbox"] = next(iter(bboxes))
        if len(bbox_modes) == 1:
            metadata["bbox_coordinate_mode"] = next(iter(bbox_modes))
        if len(bbox_units) == 1:
            metadata["bbox_unit"] = next(iter(bbox_units))
        if len(page_widths) == 1:
            metadata["page_width"] = next(iter(page_widths))
        if len(page_heights) == 1:
            metadata["page_height"] = next(iter(page_heights))
        if len(page_rotations) == 1:
            metadata["page_rotation"] = next(iter(page_rotations))
    if len(code_languages) == 1:
        metadata["code_language"] = next(iter(code_languages))
    if len(equation_delimiters) == 1:
        metadata["equation_delimiter"] = next(iter(equation_delimiters))
    if len(equation_formats) == 1:
        metadata["equation_format"] = next(iter(equation_formats))
    if len(formula_counts) == 1:
        metadata["formula_count"] = next(iter(formula_counts))
    elif formula_cell_refs:
        metadata["formula_count"] = len(formula_cell_refs)
    if formula_cell_refs:
        metadata["formula_cell_count"] = len(formula_cell_refs)
        metadata["formula_cell_refs"] = "\n".join(formula_cell_refs)[:1000]
    if formula_cells:
        metadata["formula_cells"] = "\n".join(formula_cells)[:4000]
    if len(formula_cell_rows) == 1:
        metadata["formula_cell_row"] = next(iter(formula_cell_rows))
    if len(formula_cell_cols) == 1:
        metadata["formula_cell_col"] = next(iter(formula_cell_cols))
    if len(formula_values) == 1:
        metadata["formula_value"] = formula_values[0]
    if len(table_ids) == 1:
        metadata["table_id"] = table_ids[0]
    if len(table_captions) == 1:
        metadata["table_caption"] = table_captions[0]
    if len(asset_ids) == 1:
        metadata["asset_id"] = asset_ids[0]
    if len(asset_kinds) == 1:
        metadata["asset_kind"] = asset_kinds[0]
    if len(table_row_counts) == 1:
        metadata["table_row_count"] = next(iter(table_row_counts))
    if len(table_column_counts) == 1:
        metadata["table_column_count"] = next(iter(table_column_counts))
    if first.section_title:
        metadata["section_title"] = first.section_title
    if first.section_path:
        metadata["section_path"] = " > ".join(first.section_path)
    if pages:
        metadata["page_start"] = pages[0]
        metadata["page_end"] = pages[-1]
    if first.content_kind == "figure":
        # 図の本文の出どころ（根拠の種類。vision=VLM の説明 /
        # ocr=解析の OCR・キャプション。#1282）。
        metadata[FIGURE_TEXT_SOURCE_KEY] = (
            FIGURE_TEXT_SOURCE_VISION
            if any(span.vision_described for span in group)
            else FIGURE_TEXT_SOURCE_OCR
        )
    metadata.update(_sheet_location_metadata(group))
    # セルの座標は 1 行の記録の chunk（要素 1 つ）だけが持つ（複数の行をまとめた chunk には
    # 付けない）。
    if len(group) == 1:
        metadata.update(dict(first.table_locator_metadata))
    # 由来の metadata は結合の条件でそろえているので、先頭の要素の値をそのまま引き継ぐ(#2590)。
    if all(span.provenance_metadata == first.provenance_metadata for span in group):
        metadata.update(dict(first.provenance_metadata))
    if first.xml_tree_metadata and all(
        span.xml_tree_citation_label == first.xml_tree_citation_label for span in group
    ):
        metadata.update(dict(first.xml_tree_metadata))
    return metadata


# 検索・embedding の文を載せる chunk の metadata の key（backend の ``ENGINE_SEARCH_TEXT_KEY``）。
ENGINE_SEARCH_TEXT_KEY = "engine_search_text"


def with_xml_tree_search_text(chunks: list[Chunk]) -> list[Chunk]:
    """XML ツリー JSON の段落の chunk（#2024）に、引用ラベルを含む検索の文を付ける。

    全文検索と embedding は ``engine_search_text`` を本文より先に使う。本文が変わった後
    （小さい chunk の吸収の後）にも呼べるよう、毎回 chunk の本文から作り直す。
    """
    for chunk in chunks:
        if not chunk.metadata.get("xml_tree_citation_label"):
            continue
        section_path = [
            part for part in str(chunk.metadata.get("section_path") or "").split(" > ") if part
        ]
        chunk.metadata[ENGINE_SEARCH_TEXT_KEY] = xml_tree_search_text(
            chunk.metadata, chunk.text, section_path=section_path
        )
        # 引用ラベルで段落を読む道具(rag_read_section の citation)が照合する key。
        chunk.metadata[XML_TREE_LOOKUP_KEYS_KEY] = "\n".join(xml_tree_lookup_keys(chunk.metadata))
    return chunks


def _span_dependency_edges(group: list[_ElementSpan]) -> list[dict[str, str]]:
    """同一 chunk 内に閉じた parent-child dependency を citation metadata 化する。"""
    element_ids = {span.element_id for span in group}
    edges: list[dict[str, str]] = []
    seen: set[tuple[str, str]] = set()
    for span in group:
        if not span.parent_id or span.parent_id not in element_ids:
            continue
        key = (span.parent_id, span.element_id)
        if key in seen:
            continue
        seen.add(key)
        edges.append({"parent_id": span.parent_id, "child_id": span.element_id})
    return edges


def _split_sentences(text: str) -> list[str]:
    """句点・疑問符・感嘆符(+閉じ括弧・閉じ引用)を優先して文に分ける。"""
    parts: list[str] = []
    cursor = 0
    for match in sentence_boundary().finditer(text):
        parts.append(text[cursor : match.end()].strip())
        cursor = match.end()
    parts.append(text[cursor:].strip())
    return [part for part in parts if part]


def _split_long_sentence(sentence: str, chunk_size: int, overlap: int) -> list[str]:
    """文単位で収まらない場合だけ文字数で分割する。"""
    parts: list[str] = []
    start = 0
    step = max(1, chunk_size - overlap)
    while start < len(sentence):
        parts.append(sentence[start : start + chunk_size])
        start += step
    return parts


def _apply_overlap(chunks: list[Chunk], overlap: int) -> list[Chunk]:
    """隣接チャンクの前方に前チャンク末尾を重ねる。"""
    overlapped: list[Chunk] = []
    previous_tail = ""
    previous_projection = ProjectedVisionText("")
    for chunk in chunks:
        text = f"{previous_tail} {chunk.text}".strip() if previous_tail else chunk.text
        projection = (
            ProjectedVisionText.join(
                [previous_projection, chunk_projected_text(chunk.text, chunk.metadata)], " "
            ).stripped()
            if previous_tail
            else chunk_projected_text(chunk.text, chunk.metadata)
        )
        overlapped.append(
            Chunk(
                text=text,
                index=chunk.index,
                start_offset=max(0, chunk.start_offset - len(previous_tail)),
                end_offset=chunk.end_offset,
                metadata={**chunk.metadata, **chunk_projection_metadata(projection)},
            )
        )
        previous_tail = chunk.text[-overlap:]
        previous_projection = chunk_projected_text(chunk.text, chunk.metadata).slice(
            max(0, len(chunk.text) - overlap), len(chunk.text)
        )
    return overlapped


def _section_segments(text: str) -> list[_SectionSegment]:
    """見出しらしい行で入力を章節単位に分ける。"""
    segments: list[_SectionSegment] = []
    path_by_level: dict[int, str] = {}
    current_lines: list[str] = []
    current_start = 0
    current_level = 0
    current_title: str | None = None
    current_path: tuple[str, ...] = ()
    offset = 0

    for line in text.splitlines(keepends=True):
        stripped = line.strip()
        heading = _parse_heading(stripped)
        if heading is not None:
            if current_lines:
                segments.append(
                    _SectionSegment(
                        text="".join(current_lines),
                        start_offset=current_start,
                        level=current_level,
                        title=current_title,
                        path=current_path,
                    )
                )
            level, title = heading
            path_by_level = {
                existing_level: existing_title
                for existing_level, existing_title in path_by_level.items()
                if existing_level < level
            }
            path_by_level[level] = title
            current_lines = [line]
            current_start = offset
            current_level = level
            current_title = title
            current_path = tuple(path_by_level[level_key] for level_key in sorted(path_by_level))
        else:
            if not current_lines:
                current_start = offset
            current_lines.append(line)
        offset += len(line)

    if current_lines:
        segments.append(
            _SectionSegment(
                text="".join(current_lines),
                start_offset=current_start,
                level=current_level,
                title=current_title,
                path=current_path,
            )
        )
    return segments


def _parse_heading(line: str) -> tuple[int, str] | None:
    """Markdown / 番号付き / 日本語章節見出しを推定する。"""
    if not line or len(line) > 120:
        return None
    if match := MARKDOWN_HEADING.match(line):
        return len(match.group("marks")), _clean_heading_title(match.group("title"))
    if match := numbered_heading_line(line):
        prefix = match.group("prefix")
        # 参照索引が章・節の番号を照合できるよう、見出しの番号と区切りも保持する。
        title = _clean_heading_title(line)
        return heading_level_from_prefix(prefix), title
    return None


def _clean_heading_title(title: str) -> str:
    """metadata に入れる見出し文字列を短く正規化する。"""
    return re.sub(r"\s+", " ", title).strip()[:80]


def _segment_metadata(segment: _SectionSegment) -> ChunkMetadata:
    """章節断片から chunk 共通 metadata を作る。"""
    metadata: ChunkMetadata = {
        "content_kind": _content_kind(segment.text),
        "section_level": segment.level,
    }
    if segment.title:
        metadata["section_title"] = segment.title
    if segment.path:
        metadata["section_path"] = " > ".join(segment.path)
    return metadata


def _content_kind(text: str) -> str:
    """表・箇条書き・本文の簡易種別。"""
    lines = [line for line in text.splitlines() if line.strip()]
    if any(TABLE_LINE.match(line) for line in lines):
        return "table"
    if sum(1 for line in lines if bullet_line().match(line)) >= 1:
        return "list"
    return "text"


def _with_chunk_metadata(chunk: Chunk) -> Chunk:
    """chunk 固有 metadata を付与する。"""
    metadata = {
        "chunk_profile": TEXT_CHUNK_PROFILE,
        **chunk.metadata,
        "text_sha256": hashlib.sha256(chunk.text.encode("utf-8")).hexdigest(),
        "text_chars": len(chunk.text),
    }
    return Chunk(
        text=chunk.text,
        index=chunk.index,
        start_offset=chunk.start_offset,
        end_offset=chunk.end_offset,
        metadata=metadata,
    )


def without_derived_elements(extraction: StructuredExtraction) -> StructuredExtraction:
    """原文の分割入力。elements から補完された raw_text も原文だけに戻す。"""
    originals = [
        element
        for element in extraction.elements
        if not is_derived_content(element.content_kind, element.metadata)
    ]
    joined = "\n".join(
        element.text for element in extraction.elements if element.kind in SEARCHABLE_ELEMENT_KINDS
    ).strip()
    raw_text = extraction.raw_text
    if raw_text == joined:
        raw_text = "\n".join(
            element.text for element in originals if element.kind in SEARCHABLE_ELEMENT_KINDS
        ).strip()
    return extraction.model_copy(update={"elements": originals, "raw_text": raw_text})


def chunk_derived_elements(
    elements: list[DocumentElement], *, start_index: int, chunk_size: int = 800, strategy: str
) -> list[Chunk]:
    """派生の要素を単独の検索単位へ写す。本文と親グループには混ぜず、由来の印を保つ。"""
    result: list[Chunk] = []
    for element in elements:
        if not is_derived_content(element.content_kind, element.metadata):
            continue
        single = StructuredExtraction.model_construct(elements=[element], raw_text=element.text)
        for chunk in chunk_extraction(single, chunk_size=chunk_size, overlap=0):
            chunk.index = start_index + len(result)
            chunk.metadata["chunk_strategy"] = strategy
            result.append(chunk)
    return result
