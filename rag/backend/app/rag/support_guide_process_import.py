"""文章・Excel から業務ガイドの下書きを作る（#2397・#7229）。

1. Excel の読み込み（``read_process_workbook``）: シートと列（1 行目の見出し）を返し、利用者が
   選んだ列（手順の文章・任意で質問の例）で 2 行目からの行を読む。モデルは呼ばない。
2. 構造化（``draft_guides``）: 1 つの文章で LLM を 1 回呼ぶ（共通の上限つき並行の部品。#2004）。
   応答は ``GuideDraftOutput``（Pydantic）で検証し、id を付けて ``SupportGuideContent`` にする。
3. 資料名の解決（``resolve_document_name``）: 文章に書いた資料の名前を、検索・回答プロファイルの
   ナレッジベースの文書の名前と照合して ``document_id`` にする。同じ正本を指す重複のアップロード
   （``duplicate_of_document_id``）は正本にまとめてから決める（#2662）。
4. 資料の位置（``_location``）: PDF などは頁の範囲、表計算の資料はシートの行の範囲にする。書き方が
   資料の種類に合わない・読めない位置は変換しない（行の番号を頁にしない。#2663）。

決まらない資料・位置は下書きから外して ``notes`` に出し、下書きは作る（利用者が編集画面で直す）。
下書きは保存しない（画面で確かめ、選んだものだけを下書きとして作る）。
"""

from __future__ import annotations

import json
import logging
import re
import unicodedata
from collections.abc import Awaitable, Callable, Iterable, Mapping, Sequence
from dataclasses import dataclass
from io import BytesIO
from typing import Any, Protocol

from openpyxl import load_workbook  # type: ignore[import-untyped]
from openpyxl.utils import get_column_letter  # type: ignore[import-untyped]
from pr_backend_core.bounded_calls import Attempt
from pr_backend_core.observability.model_purpose import async_call_with_model_purpose
from pydantic import BaseModel, ConfigDict, Field, ValidationError
from rag_parser_core.language.markers import marker_patterns

from app.rag.cross_references import document_name_match, title_key
from app.rag.parser_source_guard import is_spreadsheet_file
from app.schemas.support_guide import (
    MAX_PAGE_NUMBER,
    MAX_QUESTION_OPTIONS,
    MAX_QUESTIONS,
    MAX_REFERENCE_PAGE_RANGES,
    MAX_SHEET_ROW,
    MAX_STEP_REFERENCES,
    MIN_QUESTION_OPTIONS,
    PROCESS_IMPORT_QUESTION_MAX_CHARS,
    PROCESS_IMPORT_TEXT_MAX_CHARS,
    SupportGuideContent,
    SupportGuidePageRange,
    SupportGuideProcessColumn,
    SupportGuideProcessItem,
    SupportGuideProcessRow,
    SupportGuideProcessSheet,
    SupportGuideProcessWorkbookData,
    SupportGuideSheetRange,
    text_key,
)

logger = logging.getLogger(__name__)

PROCESS_WORKBOOK_MAX_BYTES = 10 * 1024 * 1024
# Excel の読み込みで見る行の上限（上限を超えた分は読まない。行の数の数えすぎを止める）。
_WORKBOOK_SCAN_ROWS = 5000
_MAX_ISSUES = 50


# ---- Excel ----------------------------------------------------------------------------------


def _cell_text(value: object) -> str:
    if value is None:
        return ""
    return str(value).replace("\r\n", "\n").strip()


def read_process_workbook(
    data: bytes,
    file_name: str,
    *,
    max_rows: int,
    sheet: str | None = None,
    question_column: int | None = None,
    process_column: int | None = None,
    start_row: int = 2,
) -> SupportGuideProcessWorkbookData:
    """シートと列を返し、列を選んでいれば ``start_row`` から ``max_rows`` 行を読む。

    1 行目は見出し。手順の文章が空の行は飛ばす（質問だけの行は読めない行として ``issues`` に出す）。
    形式の誤り（.xlsx でない・大きすぎる）は ``ValueError``（利用者向けの文）。
    """
    if len(data) > PROCESS_WORKBOOK_MAX_BYTES:
        raise ValueError(
            f"ファイルが大きすぎます（上限 {PROCESS_WORKBOOK_MAX_BYTES // (1024 * 1024)}MB）。"
        )
    try:
        book = load_workbook(BytesIO(data), read_only=True, data_only=True)
    except Exception as exc:  # noqa: BLE001 - 形式の誤りは利用者へ返す
        raise ValueError(
            "Excel（.xlsx）として読めません。.xlsx の形式で保存してください。"
        ) from exc
    try:
        sheets: list[SupportGuideProcessSheet] = []
        selected: Any = None
        for worksheet in book.worksheets:
            rows = worksheet.iter_rows(values_only=True, max_row=_WORKBOOK_SCAN_ROWS)
            header = list(next(rows, None) or ())
            count = sum(1 for values in rows if any(_cell_text(value) for value in values))
            sheets.append(
                SupportGuideProcessSheet(
                    name=str(worksheet.title),
                    columns=[
                        SupportGuideProcessColumn(
                            index=index,
                            letter=get_column_letter(index + 1),
                            header=_cell_text(value)[:100],
                        )
                        for index, value in enumerate(header)
                    ],
                    row_count=count,
                )
            )
            if sheet is not None and str(worksheet.title) == sheet:
                selected = worksheet
        result = SupportGuideProcessWorkbookData(
            file_name=file_name, sheets=sheets, max_rows=max_rows
        )
        if process_column is None:
            return result
        if selected is None:
            raise ValueError("選んだシートがありません。シートを選び直してください。")
        result.sheet = str(selected.title)
        _read_rows(
            selected,
            result,
            question_column=question_column,
            process_column=process_column,
            start_row=max(2, start_row),
            max_rows=max_rows,
        )
        return result
    finally:
        book.close()


def _read_rows(
    worksheet: Any,
    result: SupportGuideProcessWorkbookData,
    *,
    question_column: int | None,
    process_column: int,
    start_row: int,
    max_rows: int,
) -> None:
    def at(values: Sequence[object], index: int | None) -> str:
        if index is None or index < 0 or index >= len(values):
            return ""
        return _cell_text(values[index])

    for number, values in enumerate(
        worksheet.iter_rows(min_row=start_row, max_row=_WORKBOOK_SCAN_ROWS, values_only=True),
        start=start_row,
    ):
        question = at(values, question_column)
        process = at(values, process_column)
        if not question and not process:
            continue
        if len(result.rows) >= max_rows:
            result.truncated = True
            result.next_start_row = number
            return
        problem = _row_problem(question, process)
        if problem:
            if len(result.issues) < _MAX_ISSUES:
                result.issues.append(f"{number} 行目: {problem}")
            continue
        result.rows.append(SupportGuideProcessRow(row=number, question=question, process=process))


def _row_problem(question: str, process: str) -> str:
    if not process:
        return "手順の文章が空です。"
    if len(question) > PROCESS_IMPORT_QUESTION_MAX_CHARS:
        return f"質問が長すぎます（{PROCESS_IMPORT_QUESTION_MAX_CHARS} 字まで）。"
    if len(process) > PROCESS_IMPORT_TEXT_MAX_CHARS:
        return f"手順の文章が長すぎます（{PROCESS_IMPORT_TEXT_MAX_CHARS} 字まで）。"
    return ""


# ---- LLM の応答の形 -------------------------------------------------------------------------


class _Out(BaseModel):
    model_config = ConfigDict(extra="ignore", str_strip_whitespace=True)


# 項目の書き方・値の定義は Field の説明にだけ書き、GUIDE_DRAFT_PROMPT（入力の節と項目の対応・
# 項目をまたぐ判断）に重ねない（#5250）。
class DraftReference(_Out):
    document_name: str = Field(description="資料の名前（文章に書いたまま）。")
    pages: str = Field(
        default="", description="頁（書いたまま。例: 12-14）。表計算の行・セルは入れない。"
    )
    sheet_name: str = Field(default="", description="表計算の資料のシート名（書いたまま）。")
    rows: str = Field(
        default="",
        description="表計算の資料の行の番号（例: 42-45）。セルの範囲なら、その行の番号。",
    )


class DraftCase(_Out):
    question_number: int = Field(description="questions の何番目か（1 始まり）。")
    option: str = Field(description="その確認の options の 1 つ（同じ文字）。")


class DraftStep(_Out):
    instruction: str = Field(
        description="手順の内容。1 行目に何をするかを短く、続きの行に操作・注意を書く。"
    )
    references: list[DraftReference] = Field(
        default_factory=list, description="この手順で見る資料。書いていなければ空。"
    )
    cases: list[DraftCase] = Field(
        default_factory=list,
        description="ある場合だけに行う手順なら、その場合。どの場合にも行うなら空。",
    )


class DraftQuestion(_Out):
    question: str = Field(description="利用者にそのまま見せる質問の文（問いかけの形）。")
    options: list[str] = Field(
        description=f"答えの選択肢（{MIN_QUESTION_OPTIONS}〜{MAX_QUESTION_OPTIONS} 個の短い語）。"
    )


class GuideDraftOutput(_Out):
    """LLM の応答（業務ガイドの下書き）。"""

    title: str = Field(description="業務ガイドの名前（利用者がしたいことを表す短い名前）。")
    when_to_use: str = Field(
        description="どんなときに使うか。質問する人の状況と知りたいことを 1〜2 文で書く。"
    )
    questions: list[DraftQuestion] = Field(
        default_factory=list,
        description="答えによって使う手順が変わる確認。手順が変わらなければ空。",
    )
    steps: list[DraftStep] = Field(description="行う順に並べた手順。")
    handoff: str = Field(default="", description="人へ引き継ぐ場合とその窓口。書いていなければ空。")


GUIDE_DRAFT_RESPONSE_SCHEMA = GuideDraftOutput.model_json_schema()

GUIDE_DRAFT_SYSTEM_PROMPT = (
    "## Step 1: 業務ガイドの下書きを作る\n"
    "あなたは、問い合わせ対応の手順の文章を、質問に答えるときに使う業務ガイドの下書きに直す担当です。\n"
    "\n"
    "## Step 2: 入力の範囲を守る\n"
    "- 文章に書いてあることだけを使い、書いていない手順・確認・資料・頁を足さないでください。\n"
)

GUIDE_DRAFT_PROMPT = (
    "## Step 1: 入力を確認する\n"
    "text は手順の文章、question はその文章で答える質問の例（空のこともある）です。\n"
    "\n"
    "## Step 2: 場合分けを手順に対応付ける\n"
    "- 場合によって行うことが違うときは、その場合を questions の選択肢にし、場合ごとに別の手順に"
    "分けて cases に入れてください。\n"
    "- 場合に関わらず同じことを行う手順は、1 つにまとめてください。\n"
)


class GuideDraftLlm(Protocol):
    async def generate(
        self,
        prompt: str,
        context: str,
        *,
        system_prompt: str,
        instruction: str = ...,
        response_schema: Mapping[str, Any] | None = None,
        response_schema_name: str = ...,
    ) -> str: ...


_JSON_OBJECT = re.compile(r"\{.*\}", re.DOTALL)


def parse_draft_output(raw: str) -> GuideDraftOutput:
    """LLM の応答を検証する（JSON の前後の文は外す）。形が合わなければ ``ValueError``。"""
    match = _JSON_OBJECT.search(str(raw or ""))
    if match is None:
        raise ValueError("応答に JSON がありません。")
    try:
        return GuideDraftOutput.model_validate(json.loads(match.group(0)))
    except (json.JSONDecodeError, ValidationError) as exc:
        raise ValueError("応答の JSON が業務ガイドの下書きの形ではありません。") from exc


def draft_context(row: SupportGuideProcessRow) -> str:
    """LLM に渡す 1 つの文章の入力。"""
    return json.dumps({"question": row.question, "text": row.process}, ensure_ascii=False)


# ---- 資料名の解決 ---------------------------------------------------------------------------


@dataclass(frozen=True)
class KnowledgeDocument:
    """検索・回答プロファイルのナレッジベースの文書（照合に使う名前）。"""

    document_id: str
    file_name: str
    # 同じ内容の重複のアップロードなら正本の文書の id（``duplicate_of_document_id``。#2662）。
    duplicate_of: str = ""
    # 表計算の資料か（頁ではなくシート・行で位置を書く。#2663）。
    spreadsheet: bool = False

    @property
    def identity(self) -> str:
        """同じ内容の文書をまとめる id（重複なら正本の id）。"""
        return self.duplicate_of or self.document_id


async def list_knowledge_documents(
    oracle: Any, knowledge_base_ids: Sequence[str]
) -> list[KnowledgeDocument]:
    """ナレッジベースの文書（利用者が見られるもの。新しい版に置き換えた文書は除く）。

    重複のアップロードは正本の id（``duplicate_of_document_id``）を持たせ、資料名の解決で正本に
    まとめる（#2662）。表計算の資料かは、頁ではなくシート・行で位置を書く資料かの判定に使う（#2663）。
    """
    documents: dict[str, KnowledgeDocument] = {}
    for knowledge_base_id in knowledge_base_ids:
        for summary in await oracle.list_documents(knowledge_base_id=knowledge_base_id):
            if summary.is_superseded:
                continue
            documents[summary.id] = KnowledgeDocument(
                summary.id,
                summary.file_name,
                duplicate_of=summary.duplicate_of_document_id or "",
                spreadsheet=is_spreadsheet_file(summary.file_name, summary.content_type),
            )
    return list(documents.values())


_EXTENSION = re.compile(r"\.[A-Za-z0-9]{1,5}$")


def _stem_key(file_name: str) -> str:
    return title_key(_EXTENSION.sub("", unicodedata.normalize("NFKC", file_name).strip()))


def _settle(
    candidates: Sequence[KnowledgeDocument], documents: Sequence[KnowledgeDocument]
) -> tuple[KnowledgeDocument | None, list[KnowledgeDocument]]:
    """候補を同じ内容の文書（正本と、その正本を指す重複）ごとにまとめて決める（#2662）。

    正本が候補の文書の中に見えるとき（このプロファイルのナレッジベースにあり、利用者が見られる）だけ、
    その正本と重複を 1 つにまとめ、正本の文書にする。正本が見えない（範囲の外・見られない・無い）
    重複は、まとめずにそれぞれの文書のまま扱う（見えない正本の id を参照にしない）。
    """
    visible = {item.document_id: item for item in documents}
    groups: dict[str, KnowledgeDocument] = {}
    for item in candidates:
        canonical = visible.get(item.identity)
        key = item.identity if canonical is not None else item.document_id
        groups.setdefault(key, canonical or item)
    settled = list(groups.values())
    return (settled[0], []) if len(settled) == 1 else (None, settled)


def resolve_document_name(
    name: str, documents: Sequence[KnowledgeDocument]
) -> tuple[KnowledgeDocument | None, list[KnowledgeDocument]]:
    """資料の名前に当たる文書（1 つに決まれば文書、決まらなければ None と当たった文書）。

    確かな順に照合し、最初に当たった順位の文書だけを候補にする。
    1. ファイル名（拡張子を除く形を含む）が同じ。
    2. 文書のタイトル・ファイル名の別名と同じ、またはファイル名が資料の名前を含む
       （``document_name_match``。他の文書への参照の解決と同じ規則）。
    3. 資料の名前がファイル名（拡張子を除く）を含む（利用者のファイル名の接頭辞・接尾辞）。最も
       長いファイル名だけを候補にする。
    候補は同じ正本の重複をまとめてから数える（``_settle``）。
    """
    key = title_key(name)
    stem = _stem_key(name)
    if len(key) < 2:
        return None, []
    exact = [
        item
        for item in documents
        if title_key(item.file_name) == key or (stem and _stem_key(item.file_name) == stem)
    ]
    if exact:
        return _settle(exact, documents)
    ranked: dict[int, list[KnowledgeDocument]] = {}
    for item in documents:
        rank = document_name_match(name, item.file_name)
        if rank is not None:
            ranked.setdefault(rank, []).append(item)
    if ranked:
        return _settle(ranked[min(ranked)], documents)
    contained = [
        (len(_stem_key(item.file_name)), item)
        for item in documents
        if len(_stem_key(item.file_name)) >= 2 and _stem_key(item.file_name) in key
    ]
    if not contained:
        return None, []
    longest = max(length for length, _ in contained)
    return _settle([item for length, item in contained if length == longest], documents)


# ---- 下書きにする ---------------------------------------------------------------------------


# 頁の書き方（「12-14」「p.12〜14、20」）から頁の範囲を読む（数字と範囲の記号だけを見る。#2395）。
_PAGE_RANGE = re.compile(r"(\d+)\s*[-~〜–—]\s*(\d+)|(\d+)")
# 頁の書き方の略記（p. / pp.）。頁の語そのもの（「頁」「ページ」）は言語資源の markers.page_words。
_PAGE_ABBREVIATION = re.compile(r"(?<![A-Za-z])pp?(?![A-Za-z])", re.IGNORECASE)


def _numbered_ranges(text: str, limit: int) -> list[tuple[int, int]]:
    ranges: list[tuple[int, int]] = []
    for match in _PAGE_RANGE.finditer(unicodedata.normalize("NFKC", text)):
        start = int(match.group(1) or match.group(3))
        end = int(match.group(2) or start)
        if 1 <= start <= end <= limit and (start, end) not in ranges:
            ranges.append((start, end))
    return ranges[:MAX_REFERENCE_PAGE_RANGES]


def page_ranges_from_text(text: str) -> list[dict[str, int]]:
    """文章に書いた頁を、業務ガイドの資料の頁の範囲にする（読めない・逆の範囲は除く）。"""
    return [
        {"page_start": start, "page_end": end}
        for start, end in _numbered_ranges(text, MAX_PAGE_NUMBER)
    ]


def readable_as_pages(text: str) -> bool:
    """頁の書き方として読めるか（数字・範囲・区切りと、頁の語・略記だけ）。

    「行42」「A1:C3」のように、頁の語でない文字（行・セル・シートの名前など）を含む書き方は頁として
    読まない（行の番号を頁にしない。#2663）。頁の語は言語資源（``markers.page_words``）。
    """
    normalized = unicodedata.normalize("NFKC", text)
    stripped = re.sub(marker_patterns().page_words, " ", normalized, flags=re.IGNORECASE)
    stripped = _PAGE_ABBREVIATION.sub(" ", stripped)
    return not any(unicodedata.category(char)[0] == "L" for char in stripped)


def _location(
    item: DraftReference, document: KnowledgeDocument
) -> tuple[list[SupportGuidePageRange], list[SupportGuideSheetRange], str]:
    """資料の位置（頁の範囲・シートの行の範囲）と、読めなかった理由（#2663）。

    表計算の資料はシートと行で、それ以外の資料は頁で位置を書く。書き方が資料の種類に合わない・
    読めない位置は変換しない（行の番号を頁の範囲にしない）。
    """
    pages, sheet, rows = item.pages.strip(), item.sheet_name.strip()[:200], item.rows.strip()
    if document.spreadsheet:
        if not (pages or sheet or rows):
            return [], [], ""
        ranges = _numbered_ranges(rows, MAX_SHEET_ROW)
        if not sheet or (rows and not ranges):
            return [], [], "シートと行を読めませんでした。編集画面で入れてください。"
        if not ranges:
            return [], [SupportGuideSheetRange(sheet_name=sheet)], ""
        return (
            [],
            [
                SupportGuideSheetRange(sheet_name=sheet, row_start=start, row_end=end)
                for start, end in ranges
            ],
            "",
        )
    if not (pages or sheet or rows):
        return [], [], ""
    found = page_ranges_from_text(pages) if readable_as_pages(pages) else []
    if not found:
        return [], [], "頁を読めませんでした。編集画面で入れてください。"
    return [SupportGuidePageRange.model_validate(page) for page in found], [], ""


def _references(
    items: Sequence[DraftReference], documents: Sequence[KnowledgeDocument], notes: list[str]
) -> list[dict[str, Any]]:
    references: dict[str, dict[str, Any]] = {}
    for item in items:
        name = item.document_name.strip()
        if not name:
            continue
        found, candidates = resolve_document_name(name, documents)
        if found is None:
            notes.append(
                f"資料「{name}」に当たる文書が複数あります。編集画面で選んでください。"
                if candidates
                else f"資料「{name}」がナレッジベースにありません。"
            )
            continue
        page_ranges, sheet_ranges, problem = _location(item, found)
        if problem:
            notes.append(f"資料「{name}」の{problem}")
        reference = references.setdefault(
            found.document_id,
            {
                "document_id": found.document_id,
                "title": found.file_name[:200],
                "page_ranges": [],
                "sheet_ranges": [],
            },
        )
        reference["page_ranges"] += [page.model_dump() for page in page_ranges]
        reference["sheet_ranges"] += [sheet.model_dump() for sheet in sheet_ranges]
    for reference in references.values():
        for key in ("page_ranges", "sheet_ranges"):
            reference[key] = reference[key][:MAX_REFERENCE_PAGE_RANGES]
    return list(references.values())[:MAX_STEP_REFERENCES]


def _unique(values: Iterable[str]) -> list[str]:
    return list(dict.fromkeys(value for value in values if value))


def build_item(
    row: SupportGuideProcessRow,
    output: GuideDraftOutput,
    documents: Sequence[KnowledgeDocument],
) -> SupportGuideProcessItem:
    """LLM の応答を業務ガイドの下書きにする（id はここで付ける）。"""
    notes: list[str] = []
    questions: list[dict[str, Any]] = []
    # 確認の番号 → (確認の id, 選択肢の表示名（text_key）→ 選択肢の id)。
    choices: dict[int, tuple[str, dict[str, str]]] = {}
    for number, question in enumerate(output.questions, start=1):
        # 文字の形だけが違う選択肢は 1 つにまとめる（保存の検証と同じ基準）。
        labels: dict[str, str] = {}
        for label in question.options:
            if text := label.strip()[:80]:
                labels.setdefault(text_key(text), text)
        if (
            not question.question
            or not MIN_QUESTION_OPTIONS <= len(labels) <= MAX_QUESTION_OPTIONS
            or len(questions) == MAX_QUESTIONS
        ):
            notes.append(f"確認「{question.question}」は、選択肢の数が合わないため外しました。")
            continue
        question_id = f"q{len(questions) + 1}"
        options = {key: f"{question_id}o{i}" for i, key in enumerate(labels, start=1)}
        choices[number] = (question_id, options)
        questions.append(
            {
                "id": question_id,
                "question": question.question[:200],
                "options": [
                    {"id": option_id, "label": labels[key]} for key, option_id in options.items()
                ],
            }
        )
    steps = []
    for index, step in enumerate(output.steps, start=1):
        cases = []
        for case in step.cases:
            question_id, options = choices.get(case.question_number, ("", {}))
            option_id = options.get(text_key(case.option.strip()[:80]))
            if option_id is None:
                notes.append(
                    f"手順 {index} の「この場合だけ」を読めませんでした。編集画面で選んでください。"
                )
                continue
            cases.append({"question_id": question_id, "option_id": option_id})
        steps.append(
            {
                "id": f"s{index}",
                "instruction": step.instruction[:2000],
                "references": _references(step.references, documents, notes),
                "cases": cases,
            }
        )
    try:
        content = SupportGuideContent.model_validate(
            {
                "title": output.title[:200],
                "when_to_use": output.when_to_use[:2000],
                "questions": questions,
                "steps": steps,
                "handoff": output.handoff[:2000],
            }
        )
    except ValidationError:
        logger.warning("support guide draft invalid", extra={"row": row.row})
        return failed_item(
            row, "下書きを作れませんでした。文章を短く分けて、もう一度試してください。"
        )
    return SupportGuideProcessItem(row=row.row, content=content, notes=_unique(notes))


def failed_item(row: SupportGuideProcessRow, message: str) -> SupportGuideProcessItem:
    """下書きを作れなかった文章（LLM の失敗・応答の形の誤り）。"""
    return SupportGuideProcessItem(row=row.row, notes=[message])


DraftCaller = Callable[
    [Sequence[SupportGuideProcessRow], Callable[[SupportGuideProcessRow, Attempt], Awaitable[str]]],
    Awaitable[list[tuple[str | None, str | None]]],
]


async def draft_guides(
    rows: Sequence[SupportGuideProcessRow],
    documents: Sequence[KnowledgeDocument],
    *,
    llm: GuideDraftLlm,
    run: DraftCaller,
) -> list[SupportGuideProcessItem]:
    """行ごとに LLM で下書きを作る。

    ``run`` は上限つき並行で呼び、行の順に (応答, 失敗の文) を返す。
    """

    async def once(row: SupportGuideProcessRow, _: Attempt) -> str:
        return await async_call_with_model_purpose(
            "guide.draft",
            llm.generate,
            "",
            draft_context(row),
            instruction=GUIDE_DRAFT_PROMPT,
            system_prompt=GUIDE_DRAFT_SYSTEM_PROMPT,
            response_schema=GUIDE_DRAFT_RESPONSE_SCHEMA,
            response_schema_name="support_guide_draft",
        )

    outcomes = await run(rows, once)
    items: list[SupportGuideProcessItem] = []
    for row, (raw, error) in zip(rows, outcomes, strict=True):
        if error is not None or raw is None:
            items.append(failed_item(row, error or "下書きを作れませんでした。"))
            continue
        try:
            output = parse_draft_output(raw)
        except ValueError as exc:
            logger.warning("support guide draft invalid", extra={"row": row.row})
            items.append(failed_item(row, f"下書きを作れませんでした（{exc}）。"))
            continue
        items.append(build_item(row, output, documents))
    return items


__all__ = [
    "GUIDE_DRAFT_PROMPT",
    "GUIDE_DRAFT_RESPONSE_SCHEMA",
    "GUIDE_DRAFT_SYSTEM_PROMPT",
    "PROCESS_WORKBOOK_MAX_BYTES",
    "GuideDraftOutput",
    "KnowledgeDocument",
    "build_item",
    "draft_context",
    "draft_guides",
    "failed_item",
    "list_knowledge_documents",
    "parse_draft_output",
    "read_process_workbook",
    "readable_as_pages",
    "resolve_document_name",
]
