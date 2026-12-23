"""解析の座標から原本の位置を作る処理の回帰（#4100）。本文の検索で位置を決めない。"""

import ast
import hashlib
import json
from pathlib import Path
from types import SimpleNamespace
from typing import Any
from xml.parsers import expat

import pytest

from rag_parser_core import registry
from rag_parser_core import unstructured_source_map as unstructured_source_map_module
from rag_parser_core.extraction import DocumentElement, StructuredExtraction
from rag_parser_core.registry import _with_structured_records_source_map
from rag_parser_core.source import SourceProfile
from rag_parser_core.source_map import (
    SCHEME_JSONL_LINE,
    SOURCE_UNIT_CODEPOINTS,
    LineIndex,
    SourceRange,
    decode_source_text,
    delimited_element_ranges,
    delimited_record_ranges,
    html_segments,
    iter_text_blocks,
    json_element_ranges,
    jsonl_element_ranges,
    nonblank_line_ranges,
    source_map_artifact,
    structured_record_ranges,
    text_locator,
    xml_element_ranges,
)
from rag_parser_core.unstructured_source_map import source_format, unstructured_source_map


def test_csv_record_ranges_follow_quotes_and_line_ends() -> None:
    text = 'a,"b\nc"\r\n\r\nd,"e""f"\nx"y,z'
    assert [text[a:b] for a, b in delimited_record_ranges(text, delimiter=",")] == [
        'a,"b\nc"',
        'd,"e""f"',
        'x"y,z',
    ]


def test_tsv_quote_only_opens_at_field_start() -> None:
    text = 'a"b\tc\n"d\ne"\tf'
    assert [text[a:b] for a, b in delimited_record_ranges(text, delimiter="\t")] == [
        'a"b\tc',
        '"d\ne"\tf',
    ]


def test_delimited_units_cover_every_record_once_and_map_rows_to_table_lines() -> None:
    rows = [f"{i:03d},値{i}" for i in range(400)]
    text = "\n".join(rows) + "\n"
    element_text = "\n".join(f"| {i} | 値{i} |" for i in range(400))
    units = delimited_element_ranges(text, element_text, delimiter=",")
    assert len(units) > 1
    assert units[0].source_start == 0
    assert units[-1].row_end == 400
    previous_row = 0
    for unit in units:
        assert unit.row_end is not None
        assert unit.row_start == previous_row + 1
        previous_row = unit.row_end
        # 値の表記が原本と違っても、行の番号と文字の範囲で対応する。
        lines = element_text[unit.start : unit.end].split("\n")
        assert len(lines) == unit.row_end - unit.row_start + 1
        assert (
            text[unit.source_start : unit.source_end]
            .split("\n")[0]
            .startswith(f"{unit.row_start - 1:03d},")
        )
        assert unit.locator == f"row={unit.row_start}-{unit.row_end}"
        assert unit.source_end - unit.source_start >= SOURCE_UNIT_CODEPOINTS or unit is units[-1]


def test_delimited_rejects_record_count_mismatch() -> None:
    assert delimited_element_ranges("a,b\nc,d\n", "| a | b |", delimiter=",") == []


def test_jsonl_lines_use_same_split_and_verify_each_value() -> None:
    values = [{"b": i, "a": "値"} for i in range(3)]
    text = "\n".join(json.dumps(v, ensure_ascii=False) for v in values) + "\n\n"
    texts = [json.dumps(v, indent=2, sort_keys=True) for v in values]
    ranges = jsonl_element_ranges(text, texts)
    assert [r.locator for r in ranges] == ["line=1", "line=2", "line=3"]
    assert json.loads(text[ranges[1].source_start : ranges[1].source_end]) == values[1]
    assert jsonl_element_ranges(text, texts[:-1]) == []
    assert jsonl_element_ranges(text, [texts[0], texts[2], texts[1]]) == []


def test_json_units_follow_pointer_with_sorted_output_and_source_positions() -> None:
    value = {"z": "先頭", "a": [{"k": i, "v": "値" * 8} for i in range(300)], "m": {"x": 1}}
    text = json.dumps(value, ensure_ascii=False, indent=1)
    element_text = "\n".join(
        line.strip() for line in json.dumps(value, indent=2, sort_keys=True).splitlines()
    )
    units = json_element_ranges(text, element_text)
    assert len(units) > 2
    # 本文の範囲は隙間なく全体を覆う（括弧の行は最初と最後の単位に入る）。
    assert units[0].start == 0
    assert units[-1].end == len(element_text)
    for current, following in zip(units, units[1:], strict=False):
        assert current.end is not None
        assert following.start == current.end + 1
    # 原本の範囲は、その JSON Pointer の値を指す。
    for unit in units:
        assert unit.locator is not None
        pointer = unit.locator.split("..")[0]
        node: object = value
        for part in pointer.lstrip("/").split("/") if pointer else []:
            assert isinstance(node, (list, dict))
            node = node[int(part)] if isinstance(node, list) else node[part]
        raw = text[unit.source_start : unit.source_end]
        if ".." not in unit.locator:
            assert json.loads(raw) == node


def test_json_duplicate_keys_have_no_unique_position() -> None:
    text = '{"a": 1, "a": 2, "b": "' + "x" * 3000 + '"}'
    element_text = json.dumps(json.loads(text), indent=2, sort_keys=True)
    with pytest.raises(ValueError):
        json_element_ranges(text, element_text)


def test_json_trailing_content_is_rejected() -> None:
    with pytest.raises(ValueError):
        json_element_ranges('{"a": 1} trailing', '{\n"a": 1\n}')


def test_json_rejects_text_that_differs_from_formatted_source() -> None:
    text = json.dumps({"a": 1})
    assert json_element_ranges(text, '{\n"a": 2\n}') == []


def test_html_segments_split_containers_and_keep_blocks_whole() -> None:
    rows = "".join(f"<tr><td>{i}</td></tr>" for i in range(200))
    paragraphs = "".join(f"<p>本文 {i} の段落です</p>\n" for i in range(200))
    text = (
        "<!doctype html>\n<!-- <p>注釈</p> --><html><head><title>題</title></head>\n"
        f'<body><div id="a">{paragraphs}</div>\n<table>{rows}</table>\n'
        f"<div>囲み<p>内側</p>{paragraphs}</div>\n<img src=a><script>'<p>x</p>'</script>"
        "</body></html>"
    )
    segments = html_segments(text)
    assert len(segments) > 3
    slices = [text[node.start : node.end] for node in segments]
    # 順番どおりで重ならない。
    assert all(a.end <= b.start for a, b in zip(segments, segments[1:], strict=False))
    # 文字のある入れ物と表は分けない。段落は分けて目安の文字数にまとめる。
    tables = [value for value in slices if value.startswith("<table>")]
    assert len(tables) == 1 and tables[0].endswith("</table>")
    assert sum(1 for value in slices if value.startswith("<div>囲み")) == 1
    assert sum(1 for value in slices if value.startswith("<p>")) > 1
    assert all(text[node.start] == "<" for node in segments)
    assert all(value.count("<p>") == value.count("</p>") for value in slices)


def test_html_text_outside_tags_keeps_one_segment() -> None:
    text = "地の文<p>本文</p>" * 1000
    segments = html_segments(text)
    assert [(node.start, node.end) for node in segments] == [(0, len(text))]


def test_xml_ranges_use_the_innermost_element_that_holds_the_text() -> None:
    text = (
        '<?xml version="1.0" encoding="Shift_JIS"?>\n<!-- 注釈 -->\n<root>\n'
        '  <item id="1">前の文字<sub>内側 &amp; 値</sub>後ろの文字</item>\n'
        "  <note>コメントの前<!-- x -->コメントの後</note>\n"
        "  <rec>\n    <a><b>値</b></a>\n    <a>値</a>\n  </rec>\n"
        "  <空></空>\n"
        "</root>"
    )
    outputs = ["前の文字内側 & 値後ろの文字", "コメントの前コメントの後", "値", "値"]
    ranges = xml_element_ranges(text, outputs)
    assert ranges is not None
    assert [text[item.source_start :].split(">")[0] for item in ranges] == [
        '<item id="1"',
        "<note",
        "<b",
        "<a",
    ]
    assert text[: ranges[0].source_end].endswith("後ろの文字")
    assert [item.locator for item in ranges[:2]] == [
        "line=4;col=2;tag=item",
        "line=5;col=2;tag=note",
    ]


def test_xml_ranges_do_not_depend_on_how_the_parser_splits_the_text() -> None:
    text = "<r><p>前<b>中</b>後</p></r>"
    split = xml_element_ranges(text, ["前", "中", "後"])
    assert split is not None
    assert [item.locator for item in split] == [
        "line=1;col=3;tag=p",
        "line=1;col=7;tag=b",
        "line=1;col=3;tag=p",
    ]


@pytest.mark.parametrize(
    "outputs",
    [["前"], ["前", "後"], ["中", "前", "後"], ["前", "中", "後", "余り"], ["前", "", "中後"], []],
)
def test_xml_ranges_need_every_character_in_order(outputs: list[str]) -> None:
    """原本の文字が抜ける・順番が違う・原本に無い出力なら、位置を記録しない。"""
    assert xml_element_ranges("<r><p>前<b>中</b>後</p></r>", outputs) is None


def test_xml_ranges_allow_only_marks_that_the_parser_cleans() -> None:
    text = "<r><a>● 項目</a><a>本文</a></r>"
    assert xml_element_ranges(text, ["項目", "本文"]) is None
    cleaned = xml_element_ranges(
        text, ["項目", "本文"], clean=lambda value: value.strip().removeprefix("●").strip()
    )
    assert cleaned is not None and len(cleaned) == 2


def test_xml_ranges_record_values_that_the_parser_cleans_to_empty() -> None:
    text = "<r><a>-</a><a>本文</a><b>○</b><b> - </b><a>末尾</a><c>-</c></r>"
    outputs = ["", "本文", "", "", "末尾", ""]
    ranges = xml_element_ranges(text, outputs, clean=lambda value: value.strip().strip("-○"))
    assert ranges is not None
    assert [text[item.source_start : item.source_start + 5] for item in ranges] == [
        "<a>-<",
        "<a>本文",
        "<b>○<",
        "<b> -",
        "<a>末尾",
        "<c>-<",
    ]
    assert xml_element_ranges(text, outputs) is None


def test_xml_rejects_broken_source() -> None:
    with pytest.raises(expat.ExpatError):
        xml_element_ranges("<a><b></a>", [])


def test_text_blocks_and_locator_use_character_and_line_coordinates() -> None:
    text = "一行目\n  二行目  \n\n\n三行目\n"
    index = LineIndex(text)
    import re

    blocks = list(iter_text_blocks(text, re.compile(r"\n\s*\n")))
    assert [text[a:b].strip() for a, b in blocks] == ["一行目\n  二行目", "三行目"]
    lines = nonblank_line_ranges(text, *blocks[0])
    assert [text[a:b] for a, b in lines] == ["一行目", "二行目"]
    a, b = lines[1]
    assert text_locator(index, a, b) == f"char={a},{b};line=1,2"


def test_source_format_prefers_extension() -> None:
    assert source_format(".rst", "text/plain") == "text"
    assert source_format(".md", "text/plain") == "markdown"
    assert source_format(".json", "text/plain") == "json"
    assert source_format("", "text/html; charset=utf-8") == "html"
    assert source_format("", "application/x-ndjson") == "jsonl"
    assert source_format(".xml", "text/plain") == "xml"
    assert source_format("", "text/xml") == "xml"
    assert source_format(".pdf", "application/pdf") is None


def test_artifact_records_version_and_source_digest() -> None:
    data = "﻿本文".encode()
    text = decode_source_text(data)
    artifact = source_map_artifact(data, text, "text_char", {"e": [SourceRange(0, 2, "char=0,2")]})
    assert artifact == {
        "version": 2,
        "coordinate_unit": "unicode_codepoint",
        "sha256": hashlib.sha256(data).hexdigest(),
        "source_length": 2,
        "scheme": "text_char",
        "elements": {
            "e": [
                {
                    "source_start": 0,
                    "source_end": 2,
                    "locator": "char=0,2",
                    "line_start": 1,
                    "line_end": 1,
                }
            ]
        },
    }
    assert source_map_artifact(data, text, "text_char", {}) is None


def test_artifact_records_one_based_source_lines_of_each_range() -> None:
    """範囲ごとの原本の行（1 始まりの閉区間。末尾の改行は次の行に数えない。#5450）。"""
    text = "見出し\n\n一行目\n二行目\n\n最後"
    data = text.encode()
    second = text.index("一行目")
    artifact = source_map_artifact(
        data,
        text,
        "text_char",
        {
            "a": [SourceRange(0, 4, "a")],
            "b": [SourceRange(second, text.index("\n\n最後") + 1, "b")],
            "c": [SourceRange(text.index("最後"), len(text), "c")],
        },
    )
    assert artifact is not None
    lines = {
        key: [(item["line_start"], item["line_end"]) for item in ranges]
        for key, ranges in artifact["elements"].items()
    }
    assert lines == {"a": [(1, 1)], "b": [(3, 4)], "c": [(6, 6)]}


def test_no_private_unstructured_names_are_imported() -> None:
    """Unstructured の private な名前に依存しない（版を上げても位置の記録を保つ）。"""
    source = Path(unstructured_source_map_module.__file__).read_text(encoding="utf-8")
    imported = [
        alias.name
        for node in ast.walk(ast.parse(source))
        if isinstance(node, ast.ImportFrom) and (node.module or "").startswith("unstructured")
        for alias in node.names
    ]
    assert imported
    assert [name for name in imported if name.startswith("_")] == []


def test_json_format_follows_escape_and_key_order_of_the_element_text() -> None:
    value = {"z": "先頭", "a": [{"k": i, "v": "値" * 8} for i in range(300)]}
    text = json.dumps(value, ensure_ascii=False, indent=1)
    for ensure_ascii in (True, False):
        for sort_keys in (True, False):
            element_text = json.dumps(
                value, indent=2, ensure_ascii=ensure_ascii, sort_keys=sort_keys
            )
            units = json_element_ranges(text, element_text)
            assert units[0].start == 0
            assert units[-1].end == len(element_text)
            if not sort_keys:
                assert units[0].locator is not None
                assert units[0].locator.startswith("/z")


def test_short_sources_and_unsupported_formats_record_nothing() -> None:
    assert (
        unstructured_source_map(
            b"a" * 8192, extension=".csv", content_type="", items=[], ids=[], element_texts={}
        )
        is None
    )
    assert (
        unstructured_source_map(
            b"a" * 9000, extension=".pdf", content_type="", items=[], ids=[], element_texts={}
        )
        is None
    )


def test_recording_failure_does_not_stop_parsing() -> None:
    # 壊れた JSON は記録の処理で例外になるが、解析の結果には影響しない。
    assert (
        unstructured_source_map(
            ("{" + "x" * 9000).encode(),
            extension=".json",
            content_type="application/json",
            items=[object()],
            ids=["e"],
            element_texts={"e": "本文"},
        )
        is None
    )


def test_structured_records_map_lines_by_record_id() -> None:
    lines = [json.dumps({"record_id": f"r{i}", "text": "値" * 20}) for i in range(400)]
    data = ("\n".join(lines) + "\n").encode()
    extraction = StructuredExtraction(
        elements=[
            DocumentElement(kind="text", text=f"本文 {i}", order=i, element_id=f"r{i}")
            for i in range(400)
        ]
    )
    mapped = _with_structured_records_source_map(extraction, data).parser_artifacts["source_map"]
    assert isinstance(mapped, dict)
    assert mapped["scheme"] == SCHEME_JSONL_LINE
    by_id = mapped["elements"]
    assert isinstance(by_id, dict)
    spans = by_id["r2"]
    assert isinstance(spans, list) and isinstance(spans[0], dict)
    assert spans[0]["locator"] == "line=3"
    assert structured_record_ranges(data.decode())["r2"].locator == "line=3"


def test_adapter_rewrites_json_text_only_for_the_same_value() -> None:
    profile = SourceProfile.model_construct(extension=".json", content_type="application/json")
    data = json.dumps({"z": "値", "a": 1}).encode()
    same = SimpleNamespace(text=json.dumps({"a": 1, "z": "値"}, indent=2, sort_keys=True))
    registry._with_source_json_text([same], data, profile, "application/json")
    assert same.text == json.dumps({"z": "値", "a": 1}, indent=2, ensure_ascii=False)
    other = SimpleNamespace(text="要素の形から戻した本文")
    registry._with_source_json_text([other], data, profile, "application/json")
    assert other.text == "要素の形から戻した本文"


def _upstream_table(html: str) -> list[object]:
    return [SimpleNamespace(text="つながった本文", metadata={"text_as_html": html})]


ONE_COLUMN = "<table><tr><td>値</td></tr><tr><td>値</td></tr></table>"


@pytest.mark.parametrize(
    ("data", "expected"),
    [
        ("値0\n値1\n\n値2\n".encode(), "値0\n値1\n値2"),
        ('"値\n続き"\n値1\n'.encode(), "値 続き\n値1"),
        ("値 0\n値 1 a\n".encode(), "値 0\n値 1 a"),
        ("値0\r値1\r".encode(), "値0\n値1"),
        ('項目\n"甲,乙"\n'.encode(), "項目\n甲,乙"),
        ("題\n名;値\n甲;1\n".encode(), "題\n名;値\n甲;1"),
    ],
)
def test_single_column_csv_has_one_line_per_record(data: bytes, expected: str) -> None:
    profile = SourceProfile.model_construct(extension=".csv", content_type="text/csv")
    rebuilt: Any = registry._with_unsplit_csv_rows(
        _upstream_table(ONE_COLUMN), data, profile, "text/csv"
    )
    (table,) = rebuilt
    assert table.text == expected
    assert table.metadata is None


@pytest.mark.parametrize("line_break", ["\n", "\r\n", "\r"])
def test_csv_under_a_title_line_is_split_by_comma(line_break: str) -> None:
    """表題の行から区切りを決められず 1 列になった CSV も、表の行と列を失わない（#7030）。"""
    profile = SourceProfile.model_construct(extension=".csv", content_type="text/csv")
    data = '題\n\n名,値\n甲,"1,<0>"\n'.replace("\n", line_break).encode()
    rebuilt: Any = registry._with_unsplit_csv_rows(
        _upstream_table(ONE_COLUMN), data, profile, "text/csv"
    )
    (table,) = rebuilt
    assert table.metadata["text_as_html"] == (
        "<table><tr><td>題</td><td></td></tr><tr><td>名</td><td>値</td></tr>"
        "<tr><td>甲</td><td>1,&lt;0&gt;</td></tr></table>"
    )


def test_other_tables_stay_as_unstructured_made_them() -> None:
    csv_profile = SourceProfile.model_construct(extension=".csv", content_type="text/csv")
    tsv_profile = SourceProfile.model_construct(extension=".tsv", content_type="text/tsv")
    split = _upstream_table("<table><tr><td>a</td><td>b</td></tr></table>")
    single = _upstream_table(ONE_COLUMN)
    assert registry._with_unsplit_csv_rows(split, b"a,b\n", csv_profile, "text/csv") is split
    assert registry._with_unsplit_csv_rows(single, b"\n", csv_profile, "text/csv") is single
    assert registry._with_unsplit_csv_rows(single, b"a\nb\n", tsv_profile, "text/tsv") is single
