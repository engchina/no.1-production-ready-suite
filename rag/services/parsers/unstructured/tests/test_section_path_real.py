"""実際の Unstructured の要素から section_path を作る回帰（#4741）。版を上げたら確かめる。"""

import io
from email import policy
from email.message import EmailMessage
from importlib import import_module
from unittest.mock import create_autospec

import pytest
from docx import Document
from docx.oxml import parse_xml
from docx.oxml.ns import nsdecls
from pypdf import PdfWriter
from rag_parser_core.extraction import DocumentElement
from rag_parser_core.registry import _unstructured_adapter_result, run_external_adapter
from rag_parser_core.source import SourceModality, SourceProfile

PARAGRAPH = (
    "この段落では合成の処理の流れについて説明する。処理の開始時には構成の読み込みと整合の確認を行い、"
    "確認が終わった単位から順に次の工程へ渡す。工程の途中で中断した場合は、最後に完了した境界から再開する。"
)
CHAPTERS = [
    "第1章 合成の概要",
    "第2章 合成の構成",
    "第3章 合成の領域",
    "第4章 合成の指標",
    "第5章 合成の切替",
]


def _elements(
    data: bytes, content_type: str, extension: str, modality: str = "text"
) -> list[DocumentElement]:
    profile = SourceProfile.model_construct(
        extension=extension,
        content_type=content_type,
        modality=SourceModality(modality),
        sanitized_file_name=f"synthetic{extension}",
        unsupported_reason=None,
    )
    result = _unstructured_adapter_result(data, source_profile=profile, content_type=content_type)
    assert result.extraction is not None
    elements: list[DocumentElement] = result.extraction.elements
    return elements


def test_plain_text_paragraphs_never_enter_section_path() -> None:
    source = "\n".join(line for chapter in CHAPTERS for line in (chapter, *[PARAGRAPH] * 4))
    elements = _elements(source.encode(), "text/plain", ".txt")
    paths = {tuple(element.section_path) for element in elements}
    assert paths == {(chapter,) for chapter in CHAPTERS}
    for element in elements:
        if element.text == PARAGRAPH:
            assert element.kind == "text"


def _assert_hierarchy(elements: list[DocumentElement]) -> None:
    by_text = {element.text: element.section_path for element in elements}
    assert by_text["合成の文書"] == ["合成の文書"]
    assert by_text["第1章 合成の概要"] == ["合成の文書", "第1章 合成の概要"]
    assert by_text["項目 1"] == ["合成の文書", "第1章 合成の概要", "項目 1"]
    assert by_text["項目 2"] == ["合成の文書", "第1章 合成の概要", "項目 2"]
    assert by_text["第2章 合成の構成"] == ["合成の文書", "第2章 合成の構成"]
    body = [element.section_path for element in elements if element.text == PARAGRAPH]
    assert body == [
        ["合成の文書", "第1章 合成の概要", "項目 1"],
        ["合成の文書", "第1章 合成の概要", "項目 2"],
    ]


def test_markdown_headings_build_hierarchy() -> None:
    source = (
        "# 合成の文書\n\n## 第1章 合成の概要\n\n### 項目 1\n\n"
        f"{PARAGRAPH}\n\n### 項目 2\n\n{PARAGRAPH}\n\n## 第2章 合成の構成\n"
    )
    _assert_hierarchy(_elements(source.encode(), "text/markdown", ".md"))


def test_html_headings_build_hierarchy() -> None:
    source = (
        "<html><body><h1>合成の文書</h1><h2>第1章 合成の概要</h2><h3>項目 1</h3>"
        f"<p>{PARAGRAPH}</p><h3>項目 2</h3><p>{PARAGRAPH}</p>"
        "<h2>第2章 合成の構成</h2></body></html>"
    )
    _assert_hierarchy(_elements(source.encode(), "text/html", ".html", "html"))


def test_plain_text_titles_without_body_join_the_preceding_section() -> None:
    """本文の無い見出しが並ぶ一覧は、直前の見出しの本文に入る（#5315）。"""
    items = ["synthetic_alpha_notes.txt", "synthetic_beta_notes.txt", "Synthetic Gamma Overview"]
    source = "\n\n".join(
        ["第1章 合成の概要", PARAGRAPH, "合成の一覧", PARAGRAPH, *items, "合成の次の節", PARAGRAPH]
    )
    elements = _elements(source.encode(), "text/plain", ".txt")
    by_text = {element.text: element for element in elements}
    for item in items:
        assert by_text[item].kind == "text"
        assert by_text[item].section_path == ["合成の一覧"]
    assert by_text["合成の一覧"].kind == "title"
    assert by_text["合成の次の節"].section_path == ["合成の次の節"]
    assert by_text["第1章 合成の概要"].section_path == ["第1章 合成の概要"]


def test_word_auto_numbers_make_headings_and_keep_list_items() -> None:
    """Word の番号つきの見出しは番号と階層を持ち、番号つきのリストは見出しにしない（#7030）。"""
    document = Document()
    numbering = document.part.numbering_part.element
    levels = "".join(
        f'<w:lvl w:ilvl="{level}"><w:start w:val="1"/><w:numFmt w:val="decimal"/>'
        f'<w:lvlText w:val="{label}"/></w:lvl>'
        for level, label in enumerate(("%1.", "%1.%2"))
    )
    numbering.insert(
        0,
        parse_xml(f'<w:abstractNum {nsdecls("w")} w:abstractNumId="77">{levels}</w:abstractNum>'),
    )
    numbering.append(
        parse_xml(f'<w:num {nsdecls("w")} w:numId="77"><w:abstractNumId w:val="77"/></w:num>')
    )

    def heading(text: str, level: int) -> None:
        paragraph = document.add_heading(text, level + 1)
        number = paragraph._p.get_or_add_pPr().get_or_add_numPr()
        number.get_or_add_ilvl().val = level
        number.get_or_add_numId().val = 77

    heading("合成の総則", 0)
    heading("合成の範囲", 1)
    for text in ("合成の申請", "合成の承認"):
        document.add_paragraph(text, style="List Number")
    document.add_paragraph("続く本文です。")
    buffer = io.BytesIO()
    document.save(buffer)
    elements = _elements(
        buffer.getvalue(),
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        ".docx",
        "office",
    )
    path = ["1. 合成の総則", "1.1 合成の範囲"]
    assert [(element.kind, element.text, element.section_path) for element in elements] == [
        ("title", "1. 合成の総則", path[:1]),
        ("title", "1.1 合成の範囲", path),
        ("list", "1. 合成の申請", path),
        ("list", "2. 合成の承認", path),
        ("text", "続く本文です。", path),
    ]


SPACED_BODY = "備品の貸出は 月曜日 に 受け付けます 担当は 青空係 です"
SPACED_TEXT = (
    f"第1章 総則\n合成の本文です。\n\n第2章 貸出の手続\n{SPACED_BODY}\n\n"
    "第3章 返却\n合成の返却の本文です。"
)


def _eml(body: str) -> bytes:
    message = EmailMessage()
    message["From"] = "sender@example.test"
    message["Subject"] = "synthetic"
    message.set_content(body)
    return message.as_bytes()


@pytest.mark.parametrize(
    ("data", "content_type", "extension", "modality"),
    [
        (SPACED_TEXT.encode(), "text/plain", ".txt", "text"),
        (SPACED_TEXT.encode("cp932"), "text/plain", ".txt", "text"),
        (SPACED_TEXT.replace("\n", "\r").encode(), "text/plain", ".txt", "text"),
        (SPACED_TEXT.encode(), "text/x-rst", ".rst", "text"),
        (_eml(SPACED_TEXT), "message/rfc822", ".eml", "email"),
    ],
)
def test_japanese_lines_with_spaces_keep_the_heading_apart_from_the_body(
    data: bytes, content_type: str, extension: str, modality: str
) -> None:
    """半角空白の多い日本語の行があっても、見出しの行を次の本文とつながない（#7662）。"""
    elements = _elements(data, content_type, extension, modality)
    assert [(element.kind, element.text, element.section_path) for element in elements[2:4]] == [
        ("title", "第2章 貸出の手続", ["第2章 貸出の手続"]),
        ("text", SPACED_BODY, ["第2章 貸出の手続"]),
    ]
    assert [element.text for element in elements if element.kind == "title"] == [
        "第1章 総則",
        "第2章 貸出の手続",
        "第3章 返却",
    ]


def test_english_wrapped_lines_are_still_joined() -> None:
    """英語だけの段落は、今までどおり折り返しを 1 つの文に戻す。"""
    source = (
        "The big red fox is walking\ndown the lane to the river.\n\n"
        "At the end of the lane\nthe fox met a friendly bear today.\n\n"
        "• The first synthetic item is\nwrapped here\n• second item"
    )
    assert [element.text for element in _elements(source.encode(), "text/plain", ".txt")] == [
        "The big red fox is walking down the lane to the river.",
        "At the end of the lane the fox met a friendly bear today.",
        "The first synthetic item is wrapped here",
        "second item",
    ]


def test_password_protected_pdf_is_not_reported_as_broken(monkeypatch: pytest.MonkeyPatch) -> None:
    """パスワードで保護された PDF は、破損と別の code にする（#7661）。

    レイアウトのモデルは PDF を開く前に取得する。CI にモデルは無いので、取得だけを差し替え、PDF は
    本番と同じ経路で実際の PDFium に開かせる（モデルは、開いた後のページにしか使わない）。
    """
    layout = import_module("unstructured_inference.inference.layout")
    model = create_autospec(layout.UnstructuredObjectDetectionModel, instance=True)
    monkeypatch.setattr(layout, "get_model", lambda *_args, **_kwargs: model)
    writer = PdfWriter()
    writer.add_blank_page(width=200, height=200)
    writer.encrypt("synthetic", algorithm="RC4-128")
    data = io.BytesIO()
    writer.write(data)
    result = run_external_adapter("unstructured", data.getvalue(), None, "application/pdf")
    assert result.extraction is None
    assert result.warnings == ("unstructured_adapter_password_protected",)


ATTACHED_TEXT = "合成の添付の本文です。\r\n備品の貸出の手順をまとめました。"


def _eml_with_attachment(data: bytes, content_type: str, *, nested: bool = False) -> bytes:
    """添付の ``Content-Type`` を指定どおりに書いたメール（文字コードの指定のある添付つき）。"""
    message = EmailMessage()
    message["From"] = "sender@example.test"
    message["Subject"] = "合成の件名"
    message.set_content("合成のメールの本文です。")
    message.add_attachment("別の資料の1行目\n別の資料の2行目\n", cte="8bit", filename="b.txt")
    message.add_attachment(data, "application", "octet-stream", filename="添付の資料.txt")
    list(message.iter_attachments())[-1].replace_header("Content-Type", content_type)
    if nested:
        outer = EmailMessage()
        outer["From"] = "sender@example.test"
        outer.set_content("転送します。")
        outer.add_attachment(message)
        message = outer
    return message.as_bytes(policy=policy.SMTP)


@pytest.mark.parametrize("nested", [False, True])
@pytest.mark.parametrize("encoding", ["utf-8", "utf-8-sig", "cp932"])
@pytest.mark.parametrize("name", ["a.txt", "a.csv"])
def test_attachment_without_charset_keeps_japanese(name: str, encoding: str, nested: bool) -> None:
    """文字コードの指定が無いテキストの添付も、指定があるときと同じ本文になる（#7724）。"""
    subtype = "csv" if name.endswith(".csv") else "plain"
    data = ATTACHED_TEXT.encode(encoding)
    content_type = f'text/{subtype}; name="{name}"'
    texts = [
        [element.text for element in _elements(eml, "message/rfc822", ".eml", "email")]
        for eml in (
            _eml_with_attachment(data, content_type, nested=nested),
            _eml_with_attachment(data, f'{content_type}; charset="{encoding}"', nested=nested),
        )
    ]
    assert texts[0] == texts[1]
    assert "合成の添付の本文です。" in "".join(texts[0])
    assert "\ufffd" not in "".join(texts[0])


# 保護した OOXML の形: OLE の複合文書で、目録に EncryptedPackage がある（合成。中身は無い）。
ENCRYPTED_OFFICE = (
    bytes.fromhex("d0cf11e0a1b11ae1").ljust(512, b"\0")
    + "EncryptedPackage\0".encode("utf-16-le").ljust(64, b"\0")
    + (34).to_bytes(2, "little")
)


@pytest.mark.parametrize(
    ("extension", "kind"),
    [
        (".docx", "wordprocessingml.document"),
        (".xlsx", "spreadsheetml.sheet"),
        (".pptx", "presentationml.presentation"),
    ],
)
def test_password_protected_office_is_reported(extension: str, kind: str) -> None:
    """パスワード付きの Office は、破損や内部の失敗ではなく保護が原因だと返す（#7725）。"""
    content_type = f"application/vnd.openxmlformats-officedocument.{kind}"
    warnings = []
    for data in (ENCRYPTED_OFFICE, b"PK\x03\x04broken"):
        profile = SourceProfile.model_construct(
            extension=extension,
            content_type=content_type,
            modality=SourceModality.OFFICE,
            content_sha256="0" * 64,
            sanitized_file_name=f"synthetic{extension}",
            unsupported_reason=None,
        )
        result = run_external_adapter(
            "unstructured", data, source_profile=profile, content_type=content_type
        )
        assert result.extraction is None
        warnings.append(result.warnings)
    assert warnings[0] == ("unstructured_adapter_password_protected",)
    assert warnings[1] != warnings[0]
