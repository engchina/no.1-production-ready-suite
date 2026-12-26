"""既存の PDF の加工（`pdf_edit`。#7198）。

子の process（`pdf_edit_worker`）は実物を動かす。透かしの文字のページは、字体の要らない合成の
ページに差し替える（LibreOffice を使う実物の変換は、LibreOffice と字体がある環境だけで確かめる）。
ページは大きさで見分ける（幅 = 100 + 番号）。値は合成。
"""

from __future__ import annotations

import io
import os
import subprocess
import sys
from pathlib import Path
from typing import Any

import pytest
from pypdf import PdfReader, PdfWriter
from pypdf.annotations import Link
from pypdf.generic import (
    ArrayObject,
    ByteStringObject,
    DictionaryObject,
    FloatObject,
    NameObject,
    NullObject,
    NumberObject,
    StreamObject,
    TextStringObject,
)
from pytest import MonkeyPatch

from app.features.agent import pdf_convert, pdf_edit
from app.features.agent.pdf_edit import EditedPdf, PdfEditError, edit_pdf

REAL_UNAVAILABLE = pdf_convert.unavailable_reason()
REAL_REQUIRED = os.environ.get("AGENT_TEST_REQUIRE_LIBREOFFICE") == "1"
LIMIT = 5_000_000


def save(writer: PdfWriter) -> bytes:
    buffer = io.BytesIO()
    writer.write(buffer)
    return buffer.getvalue()


def numbered_pdf(pages: int, *, start: int = 1) -> PdfWriter:
    writer = PdfWriter()
    for number in range(start, start + pages):
        writer.add_blank_page(width=100 + number, height=400)
    return writer


def with_field(name: str, value: Any, kind: str = "/Tx") -> bytes:
    """入力欄（電子署名の欄を含む）が 1 つある PDF。"""
    writer = numbered_pdf(1)
    entry = DictionaryObject(
        {
            NameObject("/FT"): NameObject(kind),
            NameObject("/T"): TextStringObject(name),
            NameObject("/Subtype"): NameObject("/Widget"),
            NameObject("/Rect"): ArrayObject(FloatObject(v) for v in (10, 10, 90, 30)),
        }
    )
    if value is not None:
        entry[NameObject("/V")] = value
    reference = writer._add_object(entry)
    writer.pages[0][NameObject("/Annots")] = ArrayObject([reference])
    writer.root_object[NameObject("/AcroForm")] = DictionaryObject(
        {NameObject("/Fields"): ArrayObject([reference])}
    )
    return save(writer)


def _part(source: int = 0, pages: Any = None, rotate: int = 0) -> dict[str, Any]:
    return {"source": source, "pages": pages, "rotate": rotate}


def _file(*parts: dict[str, Any], split_every: int | None = None) -> dict[str, Any]:
    return {"parts": list(parts), "split_every": split_every}


def _edit(
    sources: list[bytes], *files: dict[str, Any], watermark: Any = None, **limits: int
) -> EditedPdf:
    limits = {"max_file_bytes": LIMIT, "max_total_bytes": LIMIT, **limits}
    return edit_pdf(sources, files, watermark, **limits)


def _pages(data: bytes) -> list[tuple[int, int]]:
    """ページの番号（幅から）と、表示の向き。"""
    return [
        (round(float(page.mediabox.width)) - 100, page.rotation)
        for page in PdfReader(io.BytesIO(data)).pages
    ]


def _numbers(edited: EditedPdf) -> list[list[int]]:
    return [[number for number, _ in _pages(file.data)] for file in edited.files]


def test_merge_extract_delete_and_reorder() -> None:
    first, second = save(numbered_pdf(3)), save(numbered_pdf(2, start=11))

    edited = _edit(
        [first, second],
        _file(_part(0), _part(1)),
        _file(_part(0, [[3, 3], [1, 2]]), _part(1, [[2, None]]), _part(0, [[1, 1]])),
        # 同じページを 2 回入れる。
        _file(_part(0, [[2, 2], [2, 3]])),
    )

    assert _numbers(edited) == [[1, 2, 3, 11, 12], [3, 1, 2, 12, 1], [2, 2, 3]]
    assert [(file.number, file.page_count) for file in edited.files] == [(0, 5), (1, 5), (2, 3)]
    assert edited.signed == []


def test_split_every_puts_the_rest_in_the_last_file() -> None:
    edited = _edit([save(numbered_pdf(5))], _file(_part(), split_every=2))
    assert _numbers(edited) == [[1, 2], [3, 4], [5]]
    assert [file.number for file in edited.files] == [0, 0, 0]


def test_rotation_adds_to_the_current_direction_only_on_the_chosen_pages() -> None:
    writer = numbered_pdf(3)
    writer.pages[1].rotate(270)

    edited = _edit([save(writer)], _file(_part(0, [[1, 1]]), _part(0, [[2, 3]], 180)))

    assert _pages(edited.files[0].data) == [(1, 0), (2, 90), (3, 180)]


def _linked(start: int, *, named: str = "") -> bytes:
    """目次（1 ページ目）から 3 ページ目へのリンクとしおり、4 ページ目から目次へのリンクがある PDF。

    `named` があれば、3 ページ目への行き先をその名前で書く。
    """
    writer = numbered_pdf(4, start=start)
    writer.add_annotation(0, Link(rect=(10, 10, 50, 50), url="https://example.com"))
    writer.add_annotation(3, Link(rect=(10, 10, 50, 50), target_page_index=0))
    target: Any = ArrayObject([writer.pages[2].indirect_reference, NameObject("/Fit")])
    if named:
        writer.add_named_destination(named, 2)
        target = TextStringObject(named)
    action = DictionaryObject({NameObject("/S"): NameObject("/GoTo"), NameObject("/D"): target})
    link = DictionaryObject(
        {
            NameObject("/Type"): NameObject("/Annot"),
            NameObject("/Subtype"): NameObject("/Link"),
            NameObject("/Rect"): ArrayObject(FloatObject(v) for v in (10, 60, 50, 90)),
            NameObject("/A"): action,
        }
    )
    annotations: Any = writer.pages[0]["/Annots"]
    annotations.append(writer._add_object(link))
    bookmark: Any = writer.add_outline_item(title="chapter", page_number=2).get_object()
    bookmark.pop("/Dest", None)
    bookmark[NameObject("/A")] = action
    return save(writer)


def _jumps(data: bytes) -> tuple[list[tuple[int, int]], list[int], int]:
    """文書の中のリンク（出るページと行き先のページの位置）・しおりの行き先・Web のリンクの数。"""
    reader = PdfReader(io.BytesIO(data))
    places = {
        page.indirect_reference.idnum: index
        for index, page in enumerate(reader.pages)
        if page.indirect_reference is not None
    }
    links, web = [], 0
    for index, page in enumerate(reader.pages):
        annotations: Any = page.get("/Annots", [])
        for item in annotations:
            annotation = item.get_object()
            if "/Dest" in annotation:
                links.append((index, places[annotation["/Dest"][0].idnum]))
            else:
                web += annotation["/A"]["/S"] == "/URI"
    outline: Any = reader.outline
    return links, [reader.get_destination_page_number(item) or 0 for item in outline], web


@pytest.mark.parametrize("named", ["", "section.1"], ids=["page", "named"])
@pytest.mark.parametrize(
    ("parts", "links", "outline", "web"),
    [
        # 途中のページを回す。
        (
            [_part(0, [[1, 2]]), _part(0, [[3, 3]], 90), _part(0, [[4, 4]])],
            [(0, 2), (3, 0)],
            [2],
            1,
        ),
        # 並べ替える。
        ([_part(0, [[4, 4], [3, 3], [1, 1]])], [(0, 2), (2, 1)], [1], 1),
        # 間に別のファイルを挟む。
        ([_part(0, [[1, 2]]), _part(2), _part(0, [[3, 4]])], [(0, 3), (4, 0)], [3], 1),
        # 同じファイルを 2 部。
        ([_part(0), _part(0)], [(0, 2), (3, 0), (4, 6), (7, 4)], [2, 6], 2),
        # 2 回目の回に行き先が無ければ、最初のページ。
        ([_part(0, [[1, 1], [1, 3]])], [(0, 3), (1, 3)], [3], 2),
        # 同じ名前の行き先を持つ、別のファイル。
        ([_part(0), _part(1)], [(0, 2), (3, 0), (4, 6), (7, 4)], [2, 6], 2),
        # 行き先のページが無い。
        ([_part(0, [[1, 2]])], [], [], 1),
    ],
    ids=["rotated", "reordered", "between", "twice", "first-copy", "two-files", "no-target"],
)
def test_links_and_bookmarks_go_to_the_moved_page(
    named: str,
    parts: list[dict[str, Any]],
    links: list[tuple[int, int]],
    outline: list[int],
    web: int,
) -> None:
    sources = [_linked(1, named=named), _linked(11, named=named), save(numbered_pdf(1, start=50))]
    data = _edit(sources, _file(*parts)).files[0].data
    assert _jumps(data) == (links, outline, web)


@pytest.mark.parametrize(
    ("target", "kept"),
    [
        (ArrayObject([NullObject(), NameObject("/Fit")]), False),
        (ArrayObject([NumberObject(99), NameObject("/Fit")]), False),
        (ArrayObject(), False),
        (NullObject(), False),
        (TextStringObject("missing"), False),
        (ByteStringObject(b"\xe6\xa5\xad"), True),
    ],
    ids=["null-page", "no-page", "empty", "null", "missing-name", "byte-name"],
)
def test_broken_or_byte_destinations(target: Any, kept: bool) -> None:
    """切れた行き先は、そのリンクとしおりだけを外す。バイト列の名前は、名前として引く。"""
    writer = numbered_pdf(2)
    writer.root_object[NameObject("/Names")] = DictionaryObject(
        {
            NameObject("/Dests"): DictionaryObject(
                {
                    NameObject("/Names"): ArrayObject(
                        [
                            ByteStringObject(b"\xe6\xa5\xad"),
                            ArrayObject([writer.pages[1].indirect_reference, NameObject("/Fit")]),
                        ]
                    )
                }
            )
        }
    )
    action = DictionaryObject({NameObject("/S"): NameObject("/GoTo"), NameObject("/D"): target})
    annotations = ArrayObject()
    for name, value in (("/Dest", target), ("/A", action)):
        annotations.append(
            writer._add_object(
                DictionaryObject(
                    {
                        NameObject("/Subtype"): NameObject("/Link"),
                        NameObject("/Rect"): ArrayObject(FloatObject(v) for v in (1, 1, 9, 9)),
                        NameObject(name): value,
                    }
                )
            )
        )
    writer.pages[0][NameObject("/Annots")] = annotations
    bookmark: Any = writer.add_outline_item(title="chapter", page_number=1).get_object()
    bookmark.pop("/A", None)
    bookmark[NameObject("/Dest")] = target
    data = _edit([save(writer)], _file(_part())).files[0].data
    links, outline, _ = _jumps(data)
    assert links == ([(0, 1), (0, 1)] if kept else [])
    assert outline == ([1] if kept else [])


def test_link_with_a_broken_appearance_names_the_file() -> None:
    """リンクが指す先が壊れているときも、どのファイルが読めないかを返す。"""
    writer = PdfWriter(clone_from=io.BytesIO(_linked(1)))
    appearance = StreamObject()
    appearance.set_data(b"appearance")
    annotations: Any = writer.pages[0]["/Annots"]
    annotations[-1].get_object()[NameObject("/AP")] = DictionaryObject(
        {NameObject("/N"): writer._add_object(appearance)}
    )
    broken = save(writer).replace(b"appearance\nendstream", b"appearance\nbrokenxxx")
    with pytest.raises(PdfEditError) as error:
        _edit([save(numbered_pdf(1)), broken], _file(_part(0), _part(1)))
    assert (error.value.code, error.value.detail["source"]) == ("unreadable", 1)


def test_links_do_not_bring_removed_pages() -> None:
    """リンクの注釈が取り除いたページを指していても、そのページの内容は入らない。"""
    writer = PdfWriter(clone_from=io.BytesIO(_linked(1)))
    secret = StreamObject()
    secret.set_data(b"% removed-page-content")
    writer.pages[1][NameObject("/Contents")] = writer._add_object(secret)
    annotations: Any = writer.pages[0]["/Annots"]
    annotations[-1].get_object()[NameObject("/Popup")] = writer._add_object(
        DictionaryObject({NameObject("/P"): writer.pages[1].indirect_reference})
    )
    data = _edit([save(writer)], _file(_part(0, [[1, 1], [3, 3]]))).files[0].data
    assert _jumps(data)[0] == [(0, 1)]
    streams = [
        item.get_data()
        for item in PdfWriter(clone_from=io.BytesIO(data))._objects
        if isinstance(item, StreamObject)
    ]
    assert not any(b"removed-page-content" in stream for stream in streams)


def test_links_do_not_leak_between_split_files() -> None:
    """分けたファイルごとに、その中に行き先があるリンクだけが残る。"""
    edited = _edit([_linked(1)], _file(_part(0, [[1, 1], [3, 4], [1, 1]]), split_every=2))
    assert [_jumps(file.data)[0] for file in edited.files] == [[(0, 1)], [(0, 1)]]


def test_fields_with_the_same_name_keep_their_values() -> None:
    sources = [with_field("name", TextStringObject(value)) for value in ("A", "B")]
    edited = _edit(sources, _file(_part(0), _part(1)))
    fields = PdfReader(io.BytesIO(edited.files[0].data)).get_fields() or {}
    assert sorted(str(item["/V"]) for item in fields.values() if item.get("/V")) == ["A", "B"]


def test_only_a_filled_signature_is_reported() -> None:
    signature = DictionaryObject({NameObject("/Type"): NameObject("/Sig")})
    signed = with_field("s", signature, "/Sig")
    unsigned = with_field("s", None, "/Sig")
    assert _edit([unsigned, signed], _file(_part(0), _part(1))).signed == [1]


def _layered(text: str, *, base_state: str, listed: str) -> bytes:
    """既定で隠すレイヤーの文字と、見せるレイヤーの文字がある PDF（`listed` は設定の書き方）。"""
    writer = PdfWriter(clone_from=io.BytesIO(_text_page()))
    layers = {
        name: writer._add_object(
            DictionaryObject(
                {
                    NameObject("/Type"): NameObject("/OCG"),
                    NameObject("/Name"): TextStringObject(name),
                }
            )
        )
        for name in ("hidden", "shown")
    }
    resources: Any = writer.pages[0]["/Resources"]
    resources[NameObject("/Properties")] = DictionaryObject(
        {NameObject(f"/{name}"): layer for name, layer in layers.items()}
    )
    content = StreamObject()
    content.set_data(
        "".join(
            f"/OC /{name} BDC BT /F1 12 Tf 20 {y} Td ({text}-{name}) Tj ET EMC\n"
            for name, y in (("hidden", 20), ("shown", 60))
        ).encode()
    )
    writer.pages[0][NameObject("/Contents")] = writer._add_object(content)
    writer.root_object[NameObject("/OCProperties")] = DictionaryObject(
        {
            NameObject("/OCGs"): ArrayObject(layers.values()),
            NameObject("/D"): DictionaryObject(
                {
                    NameObject("/BaseState"): NameObject(base_state),
                    NameObject(listed): ArrayObject(
                        [layers["hidden" if listed == "/OFF" else "shown"]]
                    ),
                }
            ),
        }
    )
    return save(writer)


def test_hidden_layers_stay_hidden() -> None:
    """隠したレイヤーは、設定の書き方が違うファイルをつないでも隠れたまま。"""
    sources = [
        _layered("a", base_state="/ON", listed="/OFF"),
        _layered("b", base_state="/OFF", listed="/ON"),
        save(numbered_pdf(1)),
    ]
    data = _edit(sources, _file(_part(0), _part(1), _part(2), _part(0))).files[0].data
    reader = PdfReader(io.BytesIO(data))
    properties: Any = reader.root_object["/OCProperties"]
    hidden = set(properties["/D"]["/OFF"])
    assert len(hidden) == 2 and len(properties["/OCGs"]) == 4
    # ページが使うレイヤーと、設定のレイヤーが同じもの。
    for number in (0, 1, 3):
        used: Any = reader.pages[number]["/Resources"]
        assert used["/Properties"].raw_get("/hidden") in hidden
        assert used["/Properties"].raw_get("/shown") not in hidden
        assert used["/Properties"].raw_get("/shown") in properties["/OCGs"]


def _encrypted(user: str) -> bytes:
    writer = numbered_pdf(1)
    writer.encrypt(user, "synthetic-owner")
    return save(writer)


@pytest.mark.parametrize(
    ("data", "code"),
    [
        (_encrypted("synthetic-user"), "encrypted"),
        # 開けるが、操作の制限が付いている。
        (_encrypted(""), "encrypted"),
        (save(numbered_pdf(1))[:200], "unreadable"),
        (b"%PDF-1.7 synthetic", "unreadable"),
        (save(PdfWriter()), "unreadable"),
    ],
    ids=["password", "restricted", "truncated", "garbage", "no-pages"],
)
def test_unusable_sources_are_refused_with_the_source(data: bytes, code: str) -> None:
    with pytest.raises(PdfEditError) as error:
        _edit([save(numbered_pdf(1)), data], _file(_part(0)))
    assert (error.value.code, error.value.detail["source"]) == (code, 1)


@pytest.mark.parametrize("pages", [[[2, 4]], [[3, 2]], [[4, None]]])
def test_pages_outside_the_document_are_refused(pages: list[list[int | None]]) -> None:
    with pytest.raises(PdfEditError) as error:
        _edit([save(numbered_pdf(3))], _file(_part()), _file(_part(), _part(0, pages)))
    assert error.value.code == "page_out_of_range"
    assert {key: error.value.detail[key] for key in ("file", "part", "page_count")} == {
        "file": 1,
        "part": 1,
        "page_count": 3,
    }


def test_limits(monkeypatch: MonkeyPatch) -> None:
    source = save(numbered_pdf(3))
    size = len(_edit([source], _file(_part())).files[0].data)
    # 1 つのファイルの上限と、合計の上限。
    for limits in ({"max_file_bytes": size // 2}, {"max_total_bytes": size}):
        with pytest.raises(PdfEditError) as error:
            _edit([source], _file(_part()), _file(_part()), **limits)
        assert error.value.code == "too_large"
    monkeypatch.setattr(pdf_edit, "MAX_PAGES", 5)
    with pytest.raises(PdfEditError) as error:
        _edit([source], _file(_part()), _file(_part()))
    assert error.value.code == "too_many_pages"


def test_timeout_and_crash_are_errors(monkeypatch: MonkeyPatch, tmp_path: Path) -> None:
    source = save(numbered_pdf(1))
    worker = tmp_path / "worker.py"
    monkeypatch.setattr(pdf_edit, "_WORKER", worker)
    worker.write_text("raise SystemExit(3)")
    with pytest.raises(PdfEditError) as error:
        _edit([source], _file(_part()))
    assert error.value.code == "failed"
    worker.write_text("import time; time.sleep(60)")
    monkeypatch.setattr(pdf_edit, "EDIT_TIMEOUT_SECONDS", 0.3)
    with pytest.raises(PdfEditError) as error:
        _edit([source], _file(_part()))
    assert error.value.code == "timeout"


def test_worker_does_not_load_the_app() -> None:
    """外から来た PDF を開く process は、設定・接続情報を読む `app` を持たない。"""
    code = (
        "import runpy, sys; runpy.run_path(sys.argv[1], run_name='worker');"
        "names = {name.split('.')[0] for name in sys.modules};"
        "print(sorted(names & {'app', 'pr_system_settings'}))"
    )
    result = subprocess.run(
        [sys.executable, "-I", "-c", code, str(pdf_edit._WORKER)],
        capture_output=True,
        text=True,
        check=True,
    )
    assert result.stdout.strip() == "[]"


# ---- 透かし ---------------------------------------------------------------------------------


def _text_page(_text: str = "") -> bytes:
    """中央寄せの 1 行の代わり（字体の要らない標準の字体）。"""
    writer = PdfWriter()
    page = writer.add_blank_page(width=600, height=100)
    font = DictionaryObject(
        {
            NameObject("/Type"): NameObject("/Font"),
            NameObject("/Subtype"): NameObject("/Type1"),
            NameObject("/BaseFont"): NameObject("/Helvetica"),
        }
    )
    page[NameObject("/Resources")] = DictionaryObject(
        {NameObject("/Font"): DictionaryObject({NameObject("/F1"): font})}
    )
    content = StreamObject()
    content.set_data(b"BT /F1 24 Tf 1 0 0 1 250 40 Tm (SYNTHETIC) Tj ET")
    page[NameObject("/Contents")] = writer._add_object(content)
    return save(writer)


def _page_resources(data: bytes) -> list[Any]:
    return [page.get("/Resources", {}) for page in PdfReader(io.BytesIO(data)).pages]


def _marks(data: bytes) -> list[int]:
    """ページごとの、透かしの数。"""
    counts = []
    for resources in _page_resources(data):
        objects = resources.get("/XObject", {})
        counts.append(sum(1 for name in objects if name.startswith("/PrWatermark")))
    return counts


def test_watermark_is_put_on_the_chosen_pages_before_splitting(monkeypatch: MonkeyPatch) -> None:
    monkeypatch.setattr(pdf_edit, "_watermark_page", _text_page)
    source = save(numbered_pdf(3))

    edited = _edit(
        [source], _file(_part(), split_every=2), watermark={"text": "x", "pages": [[2, 3]]}
    )
    assert [_marks(file.data) for file in edited.files] == [[0, 1], [1]]

    # 透かしの入った PDF にもう 1 度入れても、前の透かしが残る。
    again = _edit([edited.files[0].data], _file(_part()), watermark={"text": "x", "pages": None})
    assert _marks(again.files[0].data) == [1, 2]

    with pytest.raises(PdfEditError) as error:
        _edit([source], _file(_part()), watermark={"text": "x", "pages": [[4, 4]]})
    assert (error.value.code, error.value.detail["page_count"]) == ("watermark_out_of_range", 3)


@pytest.mark.parametrize("rotate", [0, 90, 180, 270])
def test_watermark_goes_up_to_the_right_through_the_center(
    monkeypatch: MonkeyPatch, rotate: int
) -> None:
    """見えている向きで、ページの中央を通り、右上がりになる。"""
    monkeypatch.setattr(pdf_edit, "_watermark_page", _text_page)
    edited = _edit(
        [save(numbered_pdf(1))],
        _file(_part(0, None, rotate)),
        watermark={"text": "x", "pages": None},
    )
    page = PdfReader(io.BytesIO(edited.files[0].data)).pages[0]
    contents = page.get_contents()
    assert contents is not None
    command = contents.get_data().decode().split(" gs ")[1].split(" cm")[0]
    a, b, c, d, e, f = (float(value) for value in command.split())
    # 元のページの中央（x=300、文字の中央の高さ）が、できたページの中央に来る。
    x, y = 300.0, 40 + 24 * 0.36
    width, height = float(page.mediabox.width), float(page.mediabox.height)
    assert a * x + c * y + e == pytest.approx(width / 2, abs=0.5)
    assert b * x + d * y + f == pytest.approx(height / 2, abs=0.5)
    # 文字の進む向き（a, b）を、表示の向き（時計回り）に回すと右上を向く。
    for _ in range(rotate // 90):
        a, b = b, -a
    assert a > 0 and b > 0


@pytest.mark.skipif(
    REAL_UNAVAILABLE is not None and not REAL_REQUIRED, reason="LibreOffice か字体が無い"
)
def test_real_japanese_watermark_is_embedded() -> None:
    assert REAL_UNAVAILABLE is None, REAL_UNAVAILABLE
    edited = _edit(
        [save(numbered_pdf(1))], _file(_part()), watermark={"text": "合成の透かし", "pages": None}
    )
    data = edited.files[0].data
    assert _marks(data) == [1]
    assert "合成の透かし" in PdfReader(io.BytesIO(data)).pages[0].extract_text()
    form = next(iter(_page_resources(data)[0]["/XObject"].values()))
    fonts = form.get_object()["/Resources"]["/Font"].values()
    assert fonts and all(pdf_convert._is_embedded(font.get_object()) for font in fonts)
