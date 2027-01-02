"""実際の Unstructured で原本の位置を記録する回帰（#4100）。版を上げて前提が変わったら失敗する。"""

import json
from typing import Any

import pytest
from rag_parser_core.extraction import StructuredExtraction
from rag_parser_core.registry import _unstructured_adapter_result
from rag_parser_core.source import SourceModality, SourceProfile


def _parse(
    data: bytes, content_type: str, extension: str, modality: str = "text"
) -> StructuredExtraction:
    profile = SourceProfile.model_construct(
        extension=extension,
        content_type=content_type,
        modality=SourceModality(modality),
        sanitized_file_name=f"synthetic{extension}",
        unsupported_reason=None,
    )
    result = _unstructured_adapter_result(data, source_profile=profile, content_type=content_type)
    assert result.extraction is not None
    return result.extraction


def _source_map(extraction: StructuredExtraction) -> dict[str, Any]:
    value: object = extraction.parser_artifacts["source_map"]
    assert isinstance(value, dict)
    assert all(isinstance(key, str) for key in value)
    return value


def _assert_every_element_recorded(
    extraction: StructuredExtraction, data: bytes, scheme: str
) -> dict[str, Any]:
    source_map = _source_map(extraction)
    assert source_map["scheme"] == scheme
    assert source_map["source_length"] == len(data.decode())
    ids = {element.element_id for element in extraction.elements}
    assert set(source_map["elements"]) == ids
    return source_map


@pytest.mark.parametrize(
    ("source", "expected_line"),
    [
        (
            "\n\n".join(f"段落{i}の一行目です\n段落{i}の二行目です" for i in range(500)),
            "段落0の二行目です",
        ),
        ("\n".join(f"一行 {i} の本文です" for i in range(2000)), "一行 1 の本文です"),
    ],
)
def test_text_records_character_and_line_positions(source: str, expected_line: str) -> None:
    data = source.encode()
    extraction = _parse(data, "text/plain", ".txt")
    source_map = _assert_every_element_recorded(extraction, data, "text_char")
    second = source_map["elements"][extraction.elements[1].element_id][0]
    assert source[second["source_start"] :].startswith(expected_line)
    assert second["locator"].startswith("char=")


@pytest.mark.parametrize(
    ("extension", "source", "scheme"),
    [
        (".txt", "\n\n".join(f"段落 {i} の本文です" for i in range(800)), "text_char"),
        (".md", "\n\n".join(f"# 見出し {i}\n\n本文 {i}" for i in range(800)), "markdown_source"),
        (
            ".html",
            "<html><body>" + "".join(f"<p>本文 {i}</p>" for i in range(800)) + "</body></html>",
            "html_source",
        ),
        (".csv", "列A,列B\n" + "".join(f"{i},値{i}\n" for i in range(1500)), "delimited_row"),
        (".jsonl", "".join(f'{{"a": "本文 {i}"}}\n' for i in range(800)), "jsonl_line"),
        (".json", json.dumps({f"k{i}": f"本文 {i}" for i in range(800)}), "json_pointer"),
        (".xml", "<r>" + "".join(f"<a>本文 {i}</a>" for i in range(800)) + "</r>", "xml_source"),
    ],
)
def test_unknown_content_type_is_detected_from_the_extension(
    extension: str, source: str, scheme: str
) -> None:
    extraction = _parse(source.encode(), "application/octet-stream", extension)
    assert _source_map(extraction)["scheme"] == scheme


@pytest.mark.parametrize("encoding", ["cp932", "euc_jp"])
@pytest.mark.parametrize(
    ("extension", "content_type", "source"),
    [
        (".txt", "text/plain", "\n\n".join(f"第{i}段落の合成の値" for i in range(900))),
        (
            ".md",
            "text/markdown",
            "\n\n".join(f"# 見出し{i}\n\n合成の値{i}" for i in range(500)),
        ),
        (".csv", "text/csv", "番号,値\n" + "".join(f"{i},合成の値{i}\n" for i in range(800))),
        (
            ".tsv",
            "text/tab-separated-values",
            "番号\t値\n" + "".join(f"{i}\t合成の値{i}\n" for i in range(800)),
        ),
        (
            ".json",
            "application/json",
            json.dumps({f"k{i}": f"合成の値{i}" for i in range(500)}, ensure_ascii=False),
        ),
        (
            ".jsonl",
            "application/x-ndjson",
            "".join(
                json.dumps({"a": f"合成の値{i}"}, ensure_ascii=False) + "\n" for i in range(500)
            ),
        ),
    ],
)
def test_japanese_legacy_encoding_keeps_text_and_positions(
    encoding: str, extension: str, content_type: str, source: str
) -> None:
    data = source.encode(encoding)
    extraction = _parse(data, content_type, extension)
    assert "合成の値" in "\n".join(element.text for element in extraction.elements)
    source_map = _source_map(extraction)
    assert source_map["source_length"] == len(source)
    assert set(source_map["elements"]) == {element.element_id for element in extraction.elements}


def test_broken_paragraph_lines_join_to_one_element_at_paragraph_start() -> None:
    source = "\n\n".join(
        f"Paragraph {i} of the synthetic note\ncontinues on the second line" for i in range(500)
    )
    extraction = _parse(source.encode(), "text/plain", ".txt")
    assert len(extraction.elements) == 500
    source_map = _assert_every_element_recorded(extraction, source.encode(), "text_char")
    last = source_map["elements"][extraction.elements[-1].element_id][0]
    assert source[last["source_start"] :].startswith("Paragraph 499 of")


def test_japanese_lines_with_spaces_record_each_line_position() -> None:
    """日本語の段落の行を残しても、要素と原本の位置が 1 対 1 で対応する（#7662）。"""
    source = "\n\n".join(
        f"段落 {i} の 1 行目 です よ と\n段落 {i} の 2 行目 です よ" for i in range(500)
    )
    extraction = _parse(source.encode(), "text/plain", ".txt")
    assert len(extraction.elements) == 1000
    source_map = _assert_every_element_recorded(extraction, source.encode(), "text_char")
    last = source_map["elements"][extraction.elements[-1].element_id][0]
    assert source[last["source_start"] :] == "段落 499 の 2 行目 です よ"


def test_markdown_records_block_lines_without_blank_separated_lists() -> None:
    body = "".join(
        f"## 節 {i}\n\n段落 {i} **強調** [参照][r]。\n- 空行なしの項目 {i}\n\n続きの段落 {i}\n\n"
        f"- 項目 {i}\n- 項目 {i}b\n\n| 列1 | 列2 |\n|---|---|\n| a{i} | b{i} |\n\n"
        for i in range(120)
    )
    source = f"# 見出し\n\n{body}[r]: http://example.invalid/a\n"
    extraction = _parse(source.encode(), "text/markdown", ".md")
    source_map = _assert_every_element_recorded(extraction, source.encode(), "markdown_source")
    lines = source.split("\n")

    def first_line(prefix: str) -> str:
        element = next(e for e in extraction.elements if e.text.startswith(prefix))
        locator = source_map["elements"][element.element_id][0]["locator"]
        return lines[int(locator.removeprefix("line=").split(",")[0])]

    # リストの項目は項目の行、空行の無いブロックは段落の行を指す（python-markdown と同じ単位）。
    assert first_line("項目 3b") == "- 項目 3b"
    assert first_line("段落 3 ") == "段落 3 **強調** [参照][r]。"
    assert first_line("続きの段落 3") == "続きの段落 3"


def test_html_segments_match_whole_parse_and_point_to_source() -> None:
    source = (
        "<!doctype html>\n<html><head><title>題</title></head><body><main><h1>見出し</h1>\n"
        + "".join(
            f"<p data-page-number='9'>段落 <b>{i}</b> です</p>\n<div>囲み<p>内側 {i}</p></div>\n"
            for i in range(400)
        )
        + "<table><tr><th>列</th></tr><tr><td>値</td></tr></table>\n"
        + "<ul><li>項目 a</li><li>項目 b</li></ul></main>\n<footer>版</footer></body></html>"
    )
    data = source.encode()
    extraction = _parse(data, "text/html", ".html", "html")
    source_map = _assert_every_element_recorded(extraction, data, "html_source")
    # main の置換の後の位置ではなく、原本の位置を指す。範囲の中にその要素の文字がある。
    for element in extraction.elements[:40]:
        span = source_map["elements"][element.element_id][0]
        assert source[span["source_start"]] == "<"
        assert element.text.split(" ")[0] in source[span["source_start"] : span["source_end"]]
    # 後ろの要素ほど後ろの位置になり、表示範囲に分かれる。
    starts = [source_map["elements"][e.element_id][0]["source_start"] for e in extraction.elements]
    assert starts == sorted(starts)
    assert len(set(starts)) > 10
    assert max(starts) > 8192


def test_html_position_does_not_add_page_numbers() -> None:
    source = "<html><body>" + "<p>段落の本文です</p>\n" * 800 + "</body></html>"
    extraction = _parse(source.encode(), "text/html", ".html", "html")
    assert "source_map" in extraction.parser_artifacts
    assert all(element.page_number is None for element in extraction.elements)


@pytest.mark.parametrize(
    ("delimiter", "content_type", "extension"),
    [(",", "text/csv", ".csv"), ("\t", "text/tab-separated-values", ".tsv")],
)
def test_delimited_rows_become_units_with_converted_values(
    delimiter: str, content_type: str, extension: str
) -> None:
    # セルの中の改行を含む記録も 1 行として、行の番号で対応する。
    rows = [f"列1{delimiter}列2"] + [f'{i:03d}{delimiter}"値{i}\nつづき"' for i in range(900)]
    source = "\n".join(rows) + "\n"
    data = source.encode()
    extraction = _parse(data, content_type, extension)
    assert len(extraction.elements) == 1
    source_map = _assert_every_element_recorded(extraction, data, "delimited_row")
    units = source_map["elements"][extraction.elements[0].element_id]
    assert len(units) > 1
    assert units[-1]["row_end"] == 901
    text = extraction.elements[0].text
    assert text[units[1]["start"] :].startswith(f"| {units[1]['row_start'] - 2:03d} |")


def test_json_text_keeps_source_characters_and_key_order() -> None:
    value = {"z": "先頭の値", "a": {"c": "日本語", "b": [1, 2.5, None, True]}}
    extraction = _parse(json.dumps(value, ensure_ascii=True).encode(), "application/json", ".json")
    text = extraction.elements[0].text
    assert "先頭の値" in text and "日本語" in text and "\\u" not in text
    assert text.index('"z"') < text.index('"a"') and text.index('"c"') < text.index('"b"')
    assert json.loads(text) == value


def test_jsonl_text_keeps_source_characters_for_each_line() -> None:
    lines = [{"k": 2, "a": "値 1"}, {"k": 3, "a": "値 2"}]
    data = "\n".join(json.dumps(line, ensure_ascii=True) for line in lines).encode()
    extraction = _parse(data, "application/x-ndjson", ".jsonl")
    texts = [element.text for element in extraction.elements]
    assert [json.loads(text) for text in texts] == lines
    assert "値 1" in texts[0] and "値 2" in texts[1]
    assert all(text.index('"k"') < text.index('"a"') for text in texts)


def test_element_shaped_jsonl_text_is_left_as_parsed() -> None:
    lines = [json.dumps({"type": "Title", "text": f"見出し {i}"}) for i in range(3)]
    extraction = _parse("\n".join(lines).encode(), "application/x-ndjson", ".jsonl")
    assert [element.text for element in extraction.elements] == ["見出し 0", "見出し 1", "見出し 2"]


@pytest.mark.parametrize(
    "values",
    [
        [f"値{i}" for i in range(3000)],
        ["abc", "abd", "abe"],
        [f"合成 値 {i}" if i % 7 else f"合成{i}" for i in range(400)],
    ],
)
def test_single_column_csv_keeps_one_line_per_record(values: list[str]) -> None:
    source = "\n".join(values) + "\n"
    extraction = _parse(source.encode(), "text/csv", ".csv")
    assert len(extraction.elements) == 1
    assert extraction.elements[0].kind == "table"
    lines = extraction.elements[0].text.split("\n")
    assert len(lines) == len(values)
    assert values[-1] in lines[-1]


def test_long_single_column_csv_records_row_units() -> None:
    source = "\n".join(f"値{i}" for i in range(3000))
    data = source.encode()
    extraction = _parse(data, "text/csv", ".csv")
    source_map = _assert_every_element_recorded(extraction, data, "delimited_row")
    units = source_map["elements"][extraction.elements[0].element_id]
    assert units[-1]["row_end"] == 3000


def test_csv_under_a_title_line_becomes_a_table() -> None:
    data = "合成の一覧\n名,値\n甲,1\n乙,N/A\n".encode()
    extraction = _parse(data, "text/csv", ".csv")
    cells = {(cell.row, cell.col): cell.text for cell in extraction.tables[0].cells}
    assert (cells[0, 0], cells[1, 1], cells[3, 1]) == ("合成の一覧", "値", "N/A")
    assert len(extraction.elements[0].text.split("\n")) == 4
    _assert_every_element_recorded(extraction, data, "delimited_row")


def test_multi_column_csv_still_uses_unstructured_table() -> None:
    extraction = _parse("列1,列2\na,b\nc,d\n".encode(), "text/csv", ".csv")
    assert {cell.col for cell in extraction.tables[0].cells} == {0, 1}


def test_jsonl_records_line_numbers() -> None:
    lines = [json.dumps({"k": i, "v": "値" * 5}, ensure_ascii=False) for i in range(500)]
    data = ("\n".join(lines) + "\n").encode()
    extraction = _parse(data, "application/x-ndjson", ".jsonl")
    source_map = _assert_every_element_recorded(extraction, data, "jsonl_line")
    assert source_map["elements"][extraction.elements[3].element_id][0]["locator"] == "line=4"


def test_xml_with_text_around_tags_records_the_element() -> None:
    source = (
        '<?xml version="1.0" encoding="UTF-8"?>\n<root>\n'
        + "".join(
            f'<item id="{i}">\n  前の文字 {i}<name>名前 {i}</name>\n'
            f"  <note>注記 {i} &amp; 本文</note>\n</item>\n"
            for i in range(300)
        )
        + "</root>\n"
    )
    data = source.encode()
    for content_type in ("application/xml", "text/xml"):
        extraction = _parse(data, content_type, ".xml")
        source_map = _assert_every_element_recorded(extraction, data, "xml_source")
        assert len(extraction.elements) == 300
        element = extraction.elements[7]
        assert element.text.split() == ["前の文字", "7名前", "7", "注記", "7", "&", "本文"]
        span = source_map["elements"][element.element_id][0]
        assert source[span["source_start"] :].startswith('<item id="7">')
        assert span["locator"].startswith("line=")


def test_xml_records_values_that_are_only_marks() -> None:
    """記号だけの値は本文が空になる。ほかの要素の位置まで失わない。"""
    source = (
        "<root>"
        + "".join(f"<rec><a>-</a><name>名前 {i}</name><b>○</b><c>●</c></rec>" for i in range(300))
        + "</root>"
    )
    data = source.encode()
    extraction = _parse(data, "application/xml", ".xml")
    elements = _source_map(extraction)["elements"]
    for element in extraction.elements:
        if element.text.startswith("名前"):
            span = elements[element.element_id][0]
            assert source[span["source_start"] :].startswith(f"<name>{element.text}</name>")


def test_xml_records_fields_and_inline_tags() -> None:
    source = (
        "<root>\n"
        + "".join(
            f"<rec><name>名前 {i}</name><note>前<b>中 {i}</b>後</note></rec>\n" for i in range(300)
        )
        + "</root>\n"
    )
    data = source.encode()
    extraction = _parse(data, "application/xml", ".xml")
    source_map = _assert_every_element_recorded(extraction, data, "xml_source")
    by_text = {element.text: element for element in extraction.elements}
    for text, opening in (("名前 7", "<name>名前 7"), ("前中 7後", "<note>前<b>中 7")):
        span = source_map["elements"][by_text[text].element_id][0]
        assert source[span["source_start"] :].startswith(opening)


def test_broken_xml_keeps_parser_behaviour() -> None:
    from rag_parser_core.unstructured_source_map import unstructured_source_map

    class Item:
        text = "本文"

    assert (
        unstructured_source_map(
            ("<a>" + "本文" * 5000).encode(),
            extension=".xml",
            content_type="application/xml",
            items=[Item()],
            ids=["e"],
            element_texts={},
        )
        is None
    )


def test_element_shaped_jsonl_is_not_recorded_when_output_differs() -> None:
    # 要素の形の行は Unstructured が要素に戻す（本文が整形した JSON にならない）ので記録しない。
    lines = [json.dumps({"type": "Title", "text": f"見出し {i}" + "値" * 20}) for i in range(400)]
    data = ("\n".join(lines) + "\n").encode()
    extraction = _parse(data, "application/x-ndjson", ".jsonl")
    assert extraction.elements
    assert "source_map" not in extraction.parser_artifacts


def test_blank_lines_in_jsonl_keep_physical_line_numbers() -> None:
    lines: list[str] = []
    for i in range(500):
        lines.extend([json.dumps({"k": i, "v": "値" * 20}, ensure_ascii=False), ""])
    data = "\n".join(lines).encode()
    extraction = _parse(data, "application/x-ndjson", ".jsonl")
    source_map = _assert_every_element_recorded(extraction, data, "jsonl_line")
    assert source_map["elements"][extraction.elements[2].element_id][0]["locator"] == "line=5"


def test_json_records_pointer_units_with_sorted_output() -> None:
    value = {"z": "先頭", "a": [{"k": i, "v": "値" * 5} for i in range(600)], "m": {"x": 1}}
    data = json.dumps(value, ensure_ascii=False, indent=1).encode()
    extraction = _parse(data, "application/json", ".json")
    assert len(extraction.elements) == 1
    source_map = _assert_every_element_recorded(extraction, data, "json_pointer")
    units = source_map["elements"][extraction.elements[0].element_id]
    assert len(units) > 1
    # 本文は原本の文字とキーの順（#4101）。
    assert units[0]["locator"].startswith("/z")
    assert units[0]["start"] == 0
    assert "先頭" in extraction.elements[0].text
    assert "\\u" not in extraction.elements[0].text
    assert units[-1]["end"] == len(extraction.elements[0].text)


@pytest.mark.parametrize(
    ("extension", "content_type", "source", "scheme"),
    [
        (".txt", "text/plain", "合成😀\n\n短い本文", "text_char"),
        (".md", "text/markdown", "# 合成😀\n\n短い本文", "markdown_source"),
        (".markdown", "text/markdown", "# 合成😀\n\n短い本文", "markdown_source"),
    ],
)
def test_short_sources_record_positions(
    extension: str, content_type: str, source: str, scheme: str
) -> None:
    data = source.encode()
    extraction = _parse(data, content_type, extension)
    _assert_every_element_recorded(extraction, data, scheme)


def test_unverified_order_records_nothing_and_keeps_parsing() -> None:
    from rag_parser_core.unstructured_source_map import unstructured_source_map

    source = "\n\n".join(f"段落{i}の本文です" for i in range(1500))
    data = source.encode()
    extraction = _parse(data, "text/plain", ".txt")
    assert "source_map" in extraction.parser_artifacts

    class Item:
        def __init__(self, text: str) -> None:
            self.text = text

    texts = [element.text for element in extraction.elements]
    texts[1], texts[2] = texts[2], texts[1]

    assert (
        unstructured_source_map(
            data,
            extension=".txt",
            content_type="text/plain",
            items=[Item(text) for text in texts],
            ids=[str(index) for index in range(len(texts))],
            element_texts={},
        )
        is None
    )


def test_table_keeps_words_that_look_like_missing_values() -> None:
    """版を上げた理由の一つ（#7030）。「N/A」などの文字を空のセルにしない。"""
    for data, content_type, extension in (
        (b"a,b\n007,N/A\n008,NULL\n", "text/csv", ".csv"),
        (b"a\tb\n007\tN/A\n008\tNULL\n", "text/tab-separated-values", ".tsv"),
    ):
        cells = _parse(data, content_type, extension).tables[0].cells
        assert [cell.text for cell in cells] == ["a", "b", "007", "N/A", "008", "NULL"]
