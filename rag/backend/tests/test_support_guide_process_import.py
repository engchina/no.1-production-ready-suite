"""文章・Excel から業務ガイドの下書きを作る（#2397・D-7229）。

内容は合成の例（架空の画面・資料の名前）だけを使う。LLM はスタブ（応答の例の JSON を返す）。
"""

from __future__ import annotations

import json
from io import BytesIO
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest
from openpyxl import Workbook  # type: ignore[import-untyped]
from pytest import MonkeyPatch

from app.api.routes import support_guide_process_import as route
from app.clients import ai_calls
from app.main import app
from app.rag.search_answer_profile_config import SearchAnswerProfileConfig
from app.rag.support_guide import validate_content
from app.rag.support_guide_process_import import (
    GUIDE_DRAFT_RESPONSE_SCHEMA,
    GuideDraftOutput,
    KnowledgeDocument,
    build_item,
    draft_context,
    page_ranges_from_text,
    parse_draft_output,
    read_process_workbook,
    readable_as_pages,
    resolve_document_name,
)
from app.schemas.support_guide import SupportGuideProcessItem, SupportGuideProcessRow
from tests.support import AsgiTestClient

client = AsgiTestClient(app)
BASE = "/api/search-answer-profiles/bv-1/support-guides/import/process"
FIXTURES = Path(__file__).parent / "fixtures" / "support_guide_process_import"
RECORDED = (FIXTURES / "draft_response.json").read_text(encoding="utf-8")
PROCESS_TEXT = """管理者なら、設定画面Aを開いて通知の設定を有効にする。保存を押すまで反映されない。
管理者でなければ窓口へ連絡する。
資料: 01_操作手順書A.pdf p.12-14、未登録の資料B.pdf p.3"""
DOCUMENTS = [
    KnowledgeDocument("doc-a", "操作手順書A.pdf"),
    KnowledgeDocument("doc-c", "別の資料C.xlsx", spreadsheet=True),
]


def _row(**overrides: Any) -> SupportGuideProcessRow:
    return SupportGuideProcessRow(
        **{"row": 2, "question": "画面Aで通知が出ない", "process": PROCESS_TEXT, **overrides}
    )


def _build(**output: Any) -> SupportGuideProcessItem:
    draft = {
        "title": "合成のガイド",
        "when_to_use": "合成の場合。",
        "steps": [{"instruction": "操作する"}],
        **output,
    }
    return build_item(_row(), GuideDraftOutput.model_validate(draft), DOCUMENTS)


# ---- 資料名の解決 ---------------------------------------------------------------------------


def test_options_that_differ_only_in_form_become_one() -> None:
    """文字の形だけが違う選択肢は 1 つにまとめ、「この場合だけ」もその選択肢に付ける。"""
    recorded = json.loads(RECORDED)
    question = recorded["questions"][0]
    first = question["options"][0]
    question["options"].append(f" {first} ")
    question["options"] += ["ＰＣ", "pc"]
    recorded["steps"][0]["cases"] = [{"question_number": 1, "option": "PC"}]
    item = build_item(_row(), GuideDraftOutput.model_validate(recorded), DOCUMENTS)
    assert item.content is not None
    labels = {option.label: option.id for option in item.content.questions[0].options}
    assert "ＰＣ" in labels and "pc" not in labels
    assert [case.option_id for case in item.content.steps[0].cases] == [labels["ＰＣ"]]


@pytest.mark.parametrize(
    ("name", "expected"),
    [
        ("操作手順書A.pdf", "doc-a"),
        ("操作手順書A", "doc-a"),
        ("01_操作手順書A.pdf", "doc-a"),
        ("別の資料C", "doc-c"),
    ],
    ids=["same", "no-extension", "prefixed", "other"],
)
def test_reference_names_resolve_to_knowledge_base_documents(name: str, expected: str) -> None:
    found, candidates = resolve_document_name(name, DOCUMENTS)
    assert found is not None and found.document_id == expected
    assert candidates == []


def test_unresolved_and_ambiguous_reference_names() -> None:
    assert resolve_document_name("未登録の資料B.pdf", DOCUMENTS) == (None, [])
    twins = [KnowledgeDocument("d1", "手順書A.pdf"), KnowledgeDocument("d2", "手順書A.docx")]
    found, candidates = resolve_document_name("手順書A", twins)
    assert found is None
    assert [item.document_id for item in candidates] == ["d1", "d2"]


# ---- 下書きにする ---------------------------------------------------------------------------


def test_response_becomes_a_publishable_draft_with_notes() -> None:
    item = build_item(_row(), parse_draft_output(RECORDED), DOCUMENTS)
    assert item.content is not None
    content = item.content
    assert validate_content(content) == []
    assert [(o.id, o.label) for o in content.questions[0].options] == [
        ("q1o1", "管理者"),
        ("q1o2", "一般の利用者"),
    ]
    first, second = content.steps
    assert [case.model_dump() for case in first.cases] == [
        {"question_id": "q1", "option_id": "q1o1"}
    ]
    assert [(r.document_id, r.title) for r in first.references] == [("doc-a", "操作手順書A.pdf")]
    assert first.references[0].page_ranges[0].model_dump() == {"page_start": 12, "page_end": 14}
    assert second.references == []
    # 見つからない資料は下書きを止めず、直すところとして示す。
    assert item.notes == ["資料「未登録の資料B.pdf」がナレッジベースにありません。"]
    assert json.loads(draft_context(_row())) == {
        "question": "画面Aで通知が出ない",
        "text": PROCESS_TEXT,
    }


def test_unusable_questions_and_cases_are_dropped_with_notes() -> None:
    item = _build(
        questions=[
            {"question": "選択肢が 1 つ", "options": ["はい", " はい "]},
            {"question": "種類は？", "options": ["甲", "乙"]},
        ],
        steps=[
            {
                "instruction": "操作する",
                "cases": [
                    {"question_number": 1, "option": "はい"},
                    {"question_number": 2, "option": "乙"},
                    {"question_number": 2, "option": "丙"},
                ],
            }
        ],
    )
    assert item.content is not None
    assert [question.question for question in item.content.questions] == ["種類は？"]
    # 外した確認の後ろも、応答の番号どおりに対応させる。
    assert [case.option_id for case in item.content.steps[0].cases] == ["q1o2"]
    assert item.notes == [
        "確認「選択肢が 1 つ」は、選択肢の数が合わないため外しました。",
        "手順 1 の「この場合だけ」を読めませんでした。編集画面で選んでください。",
    ]


@pytest.mark.parametrize(
    ("reference", "pages", "sheets", "note"),
    [
        ({"document_name": "操作手順書A.pdf"}, [], [], ""),
        ({"document_name": "操作手順書A.pdf", "pages": "p.3〜5、8"}, [(3, 5), (8, 8)], [], ""),
        ({"document_name": "操作手順書A.pdf", "pages": "行42"}, [], [], "頁を読めません"),
        ({"document_name": "操作手順書A.pdf", "rows": "42"}, [], [], "頁を読めません"),
        (
            {"document_name": "別の資料C.xlsx", "sheet_name": "一覧", "rows": "42-45"},
            [],
            [("一覧", 42, 45)],
            "",
        ),
        (
            {"document_name": "別の資料C.xlsx", "sheet_name": "一覧"},
            [],
            [("一覧", None, None)],
            "",
        ),
        ({"document_name": "別の資料C.xlsx", "rows": "42"}, [], [], "シートと行を読めません"),
        ({"document_name": "別の資料C.xlsx", "pages": "42"}, [], [], "シートと行を読めません"),
    ],
)
def test_location_follows_the_kind_of_document(
    reference: dict[str, str], pages: list[Any], sheets: list[Any], note: str
) -> None:
    """読めない位置は変換せず、資料の全体を見る手順にして直すところを示す（#2663）。"""
    item = _build(steps=[{"instruction": "操作する", "references": [reference]}])
    assert item.content is not None
    [found] = item.content.steps[0].references
    assert [(page.page_start, page.page_end) for page in found.page_ranges] == pages
    assert [(s.sheet_name, s.row_start, s.row_end) for s in found.sheet_ranges] == sheets
    assert len(item.notes) == (1 if note else 0)
    assert note in "".join(item.notes)


def test_same_document_in_one_step_is_one_reference() -> None:
    reference = {"document_name": "操作手順書A.pdf"}
    item = _build(
        steps=[
            {
                "instruction": "操作する",
                "references": [{**reference, "pages": "3"}, {**reference, "pages": "8"}],
            }
        ]
    )
    assert item.content is not None
    [found] = item.content.steps[0].references
    assert [page.page_start for page in found.page_ranges] == [3, 8]


def test_unparsable_or_empty_response_is_not_a_draft() -> None:
    with pytest.raises(ValueError, match="JSON"):
        parse_draft_output("下書きを作れません")
    with pytest.raises(ValueError, match="形ではありません"):
        parse_draft_output('{"steps": "x"}')
    failed = _build(title="")
    assert failed.content is None and len(failed.notes) == 1


def test_page_ranges_from_text_reads_numbers_and_ranges_only() -> None:
    assert page_ranges_from_text("12-14") == [{"page_start": 12, "page_end": 14}]
    assert page_ranges_from_text("ｐ．３～５, 3-5, 9") == [
        {"page_start": 3, "page_end": 5},
        {"page_start": 9, "page_end": 9},
    ]
    assert page_ranges_from_text("") == []
    assert page_ranges_from_text("14-12") == []


def test_readable_as_pages_uses_page_words_only() -> None:
    for text in ("12-14", "p.12〜14、20", "ｐ．３～５", "12頁", "12〜14ページ", "pp. 3-5", ""):
        assert readable_as_pages(text), text
    for text in ("行42", "42行目", "A1:C3", "シートA 3"):
        assert not readable_as_pages(text), text


# ---- Excel ----------------------------------------------------------------------------------


def _workbook(rows: list[list[Any]]) -> bytes:
    book = Workbook()
    sheet = book.active
    sheet.title = "問い合わせ"
    for values in rows:
        sheet.append(values)
    book.create_sheet("説明").append(["メモ"])
    buffer = BytesIO()
    book.save(buffer)
    return buffer.getvalue()


WORKBOOK = _workbook(
    [
        ["番号", "質問", "手順"],
        [1, "画面Aで通知が出ない", PROCESS_TEXT],
        [2, "", ""],
        [3, "質問だけの行", ""],
        [4, None, "画面Bを開く"],
    ]
)


def test_workbook_columns_then_rows_with_the_chosen_columns() -> None:
    columns = read_process_workbook(WORKBOOK, "a.xlsx", max_rows=30)
    assert [sheet.name for sheet in columns.sheets] == ["問い合わせ", "説明"]
    first = columns.sheets[0]
    assert [(column.letter, column.header) for column in first.columns] == [
        ("A", "番号"),
        ("B", "質問"),
        ("C", "手順"),
    ]
    assert (first.row_count, columns.rows) == (4, [])

    def read(**options: Any) -> Any:
        return read_process_workbook(
            WORKBOOK, "a.xlsx", sheet="問い合わせ", process_column=2, **{"max_rows": 30, **options}
        )

    both = read(question_column=1)
    assert [(row.row, row.question) for row in both.rows] == [
        (2, "画面Aで通知が出ない"),
        (5, ""),
    ]
    assert both.issues == ["4 行目: 手順の文章が空です。"]
    # 質問の列は選ばなくてよい（手順の無い行は飛ばす）。
    only = read()
    assert [(row.row, row.question) for row in only.rows] == [(2, ""), (5, "")]
    assert only.issues == []

    limited = read(max_rows=1)
    assert [row.row for row in limited.rows] == [2]
    assert (limited.truncated, limited.next_start_row) == (True, 5)
    assert [row.row for row in read(max_rows=1, start_row=5).rows] == [5]


def test_workbook_format_errors() -> None:
    with pytest.raises(ValueError, match="Excel"):
        read_process_workbook(b"not a workbook", "a.xlsx", max_rows=30)
    with pytest.raises(ValueError, match="シート"):
        read_process_workbook(
            WORKBOOK, "a.xlsx", max_rows=30, sheet="無い", question_column=1, process_column=2
        )


# ---- API ------------------------------------------------------------------------------------


class _FakeOracle:
    async def get_search_answer_profile(self, profile_id: str) -> Any:
        if profile_id != "bv-1":
            return None
        return SimpleNamespace(
            id="bv-1", config=SearchAnswerProfileConfig(knowledge_base_ids=["kb-1"])
        )

    async def list_documents(self, *, knowledge_base_id: str) -> list[Any]:
        assert knowledge_base_id == "kb-1"
        return [
            _summary("doc-a", "操作手順書A.pdf"),
            _summary("doc-old", "未登録の資料B.pdf", is_superseded=True),
            # 同じ正本を指す、同じ名前の重複のアップロード（#2662）。
            _summary("doc-a-dup", "操作手順書A.pdf", duplicate_of_document_id="doc-a"),
            _summary("doc-sheet", "設定一覧D.xlsx"),
        ]


def _summary(document_id: str, file_name: str, **values: Any) -> SimpleNamespace:
    return SimpleNamespace(
        **{
            "id": document_id,
            "file_name": file_name,
            "is_superseded": False,
            "duplicate_of_document_id": None,
            "content_type": None,
            **values,
        }
    )


class _Llm:
    def __init__(self, responses: dict[str, str | Exception]) -> None:
        self.responses = responses
        self.calls: list[dict[str, Any]] = []

    async def generate(self, prompt: str, context: str, **kwargs: Any) -> str:
        question = json.loads(context)["question"]
        self.calls.append({"question": question, **kwargs})
        response = self.responses[question]
        if isinstance(response, Exception):
            raise response
        return response


@pytest.fixture
def fake_oracle(monkeypatch: MonkeyPatch) -> _FakeOracle:
    oracle = _FakeOracle()
    monkeypatch.setattr(route, "OracleClient", lambda: oracle)
    return oracle


@pytest.mark.usefixtures("fake_oracle")
def test_workbook_endpoint_reads_sheets_and_rows() -> None:
    files = {"file": ("process.xlsx", WORKBOOK, "application/octet-stream")}
    body = client.post(f"{BASE}/workbook", files=files).json()["data"]
    assert body["sheets"][0]["name"] == "問い合わせ"
    assert body["max_rows"] == 30
    chosen = client.post(
        f"{BASE}/workbook",
        files=files,
        data={"sheet": "問い合わせ", "question_column": "1", "process_column": "2"},
    ).json()["data"]
    assert [row["row"] for row in chosen["rows"]] == [2, 5]
    wrong = client.post(f"{BASE}/workbook", files={"file": ("process.csv", b"a,b", "text/csv")})
    assert wrong.status_code == 422
    missing = client.post(
        "/api/search-answer-profiles/other/support-guides/import/process/workbook", files=files
    )
    assert missing.status_code == 404


@pytest.mark.usefixtures("fake_oracle")
def test_preview_endpoint_drafts_each_text(monkeypatch: MonkeyPatch) -> None:
    async def no_sleep(_seconds: float) -> None:
        return None

    monkeypatch.setattr(ai_calls, "_sleep", no_sleep)
    llm = _Llm(
        {"画面Aで通知が出ない": RECORDED, "画面Bの出力": ValueError("回答 text がありません")}
    )
    monkeypatch.setattr(route, "guide_draft_llm", lambda _settings: llm)
    rows = [
        _row().model_dump(),
        _row(row=5, question="画面Bの出力", process="画面Bを開く").model_dump(),
    ]
    first, second = client.post(f"{BASE}/preview", json={"rows": rows}).json()["data"]["items"]
    assert (first["row"], first["content"]["title"]) == (2, "画面Aの通知を表示する")
    # 同じ正本の重複は正本にまとめる（#2662）。置き換えた旧版の文書には当てない。
    references = first["content"]["steps"][0]["references"]
    assert [reference["document_id"] for reference in references] == ["doc-a"]
    assert first["notes"] == ["資料「未登録の資料B.pdf」がナレッジベースにありません。"]
    assert (second["row"], second["content"]) == (5, None)
    assert second["notes"][0].startswith("下書きを作れませんでした")
    # 構造化出力の schema と system prompt を渡す。
    assert llm.calls[0]["response_schema"] == GUIDE_DRAFT_RESPONSE_SCHEMA
    assert llm.calls[0]["response_schema_name"] == "support_guide_draft"
    assert llm.calls[0]["system_prompt"]


@pytest.mark.usefixtures("fake_oracle")
def test_preview_endpoint_limits_rows(monkeypatch: MonkeyPatch) -> None:
    monkeypatch.setattr(route, "guide_draft_llm", lambda _settings: _Llm({}))
    rows = [_row(row=index).model_dump() for index in range(2, 34)]
    response = client.post(f"{BASE}/preview", json={"rows": rows})
    assert response.status_code == 422
    assert "30 行まで" in response.json()["error_messages"][0]


# ---- 同じ正本の重複のアップロード（#2662）----------------------------------------------------


def test_duplicate_uploads_of_one_canonical_resolve_to_the_canonical() -> None:
    canonical = KnowledgeDocument("doc-a", "手順書A.pdf")
    duplicate = KnowledgeDocument("doc-b", "手順書A.pdf", duplicate_of="doc-a")
    for documents in ([canonical, duplicate], [duplicate, canonical]):
        found, candidates = resolve_document_name("01_手順書A.pdf", documents)
        assert found == canonical
        assert candidates == []
    # 名前が重複のファイル名にだけ当たっても、見える正本の文書にする（chunk は正本にある）。
    renamed = KnowledgeDocument("doc-b", "手順書A_写し.pdf", duplicate_of="doc-a")
    assert resolve_document_name("手順書A_写し", [canonical, renamed]) == (canonical, [])


def test_same_name_with_other_content_or_invisible_canonical_stays_ambiguous() -> None:
    # 同じ名前でも別の内容（重複でない）の文書は、どちらかに決めない。
    other = [KnowledgeDocument("doc-a", "手順書A.pdf"), KnowledgeDocument("doc-c", "手順書A.pdf")]
    found, candidates = resolve_document_name("手順書A.pdf", other)
    assert found is None
    assert [item.document_id for item in candidates] == ["doc-a", "doc-c"]
    # 正本がこのプロファイルの文書に無い（範囲の外・見られない・無い）重複は、まとめない。
    hidden = [
        KnowledgeDocument("doc-b", "手順書A.pdf", duplicate_of="doc-x"),
        KnowledgeDocument("doc-d", "手順書A.pdf", duplicate_of="doc-x"),
    ]
    found, candidates = resolve_document_name("手順書A.pdf", hidden)
    assert found is None
    assert [item.document_id for item in candidates] == ["doc-b", "doc-d"]
    # 1 件だけなら、その文書のまま（見えない正本の id を参照にしない）。
    found, _ = resolve_document_name("手順書A.pdf", hidden[:1])
    assert found is not None and found.document_id == "doc-b"
