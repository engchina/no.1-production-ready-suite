"""引用位置の窓は検索順位に依存せず、版と原要素の範囲を守る。"""

from collections.abc import Mapping
from typing import Any, cast

import pytest
from fastapi import HTTPException

from app.clients.oracle import OracleClient
from app.services.source_reader import reading_window


def fixture(count: int = 40) -> dict[str, Any]:
    return {
        "elements": [
            {
                "element_id": f"e{i}",
                "text": f"段落{i}:" + "文" * 300,
                "metadata": {"section_path": ["章A", "節A" if i < 20 else "節B"]},
            }
            for i in range(count)
        ]
    }


def read(payload: Mapping[str, Any], **kwargs: Any) -> dict[str, Any]:
    return reading_window(payload, revision="v1", anchor_ids=["e35"], quote="段落35:", **kwargs)


def test_anchor_at_end_and_bounded_original_context() -> None:
    result = read(fixture())
    assert any(b["id"] == "e35" and b["cited"] and b["highlights"] for b in result["blocks"])
    assert len(result["blocks"]) <= 9
    assert sum(len(b["text"]) for b in result["blocks"]) <= 8192
    assert result["previous_cursor"]
    previous = read(fixture(), cursor=result["previous_cursor"], direction="before")
    assert previous["blocks"][-1]["id"] == "e33"
    following = read(fixture(), cursor=previous["next_cursor"])
    assert following["blocks"][0]["id"] == result["blocks"][0]["id"]


def test_long_paragraph_centers_quote_and_both_directions_have_no_gap() -> None:
    payload = {
        "elements": [{"element_id": "e35", "text": "前" * 18000 + "引用本文" + "後" * 12000}]
    }
    result = reading_window(payload, revision="v1", anchor_ids=["e35"], quote="引用本文")
    assert result["blocks"][0]["highlights"]
    start = result["blocks"][0]["offset"]
    previous = read(payload, cursor=result["previous_cursor"], direction="before")
    assert previous["blocks"][0]["offset"] + len(previous["blocks"][0]["text"]) == start
    following = read(payload, cursor=result["next_cursor"])
    assert following["blocks"][0]["offset"] == start + len(result["blocks"][0]["text"])


def test_sections_parent_and_outline() -> None:
    payload = fixture()
    result = read(payload, scope="section")
    assert result["blocks"][0]["id"] == "e20"
    assert result["previous_cursor"] is None
    assert all(int(b["id"][1:]) >= 20 for b in result["blocks"])
    assert result["section_path"] == ["章A", "節B"]
    sibling = next(row for row in result["outline"] if row["title"] == "節A")
    result = read(payload, scope="section", section_id=sibling["id"])
    assert all(int(b["id"][1:]) < 20 for b in result["blocks"])
    parent = read(payload, scope="parent")
    assert parent["blocks"][0]["id"] == "e0"
    assert parent["previous_cursor"] is None
    root = next(row for row in parent["outline"] if row["parent_id"] is None)
    assert read(payload, section_id=root["id"])["blocks"][0]["id"] == "e0"
    assert read(payload)["blocks"][0]["id"] == "e34"


def test_legacy_missing_locator_does_not_search_full_text() -> None:
    result = read({"elements": [{"element_id": "other", "text": "段落35:"}]})
    assert result["anchor_status"] == "unresolved"
    assert result["previous_cursor"] is None
    assert result["blocks"][0]["text"] == "段落35:"


def test_version_and_invalid_cursor() -> None:
    result = read(fixture())
    with pytest.raises(HTTPException) as exc:
        reading_window(
            fixture(), revision="v2", anchor_ids=["e35"], quote="", cursor=result["previous_cursor"]
        )
    assert exc.value.status_code == 409
    with pytest.raises(HTTPException) as exc:
        read(fixture(), cursor="invalid")
    assert exc.value.status_code == 422


def test_ambiguous_quote_is_not_highlighted() -> None:
    result = reading_window(
        {"elements": [{"element_id": "e35", "text": "同文。同文。"}]},
        revision="v1",
        anchor_ids=["e35"],
        quote="同文。",
    )
    assert result["anchor_status"] == "element"
    assert not result["blocks"][0]["highlights"]


def test_top_level_section_path_from_saved_extraction() -> None:
    payload = {
        "elements": [{"element_id": "e35", "text": "段落35:", "section_path": ["章 A", "節 A"]}]
    }
    assert read(payload)["section_path"] == ["章 A", "節 A"]


def test_saved_string_element_ids_and_version_pin() -> None:
    import asyncio
    from types import SimpleNamespace
    from unittest.mock import AsyncMock

    from app.services.source_reader import read_source_context

    oracle = SimpleNamespace(
        readable_version_chunk=AsyncMock(
            return_value=SimpleNamespace(
                metadata={"chunk_set_id": "v1", "element_ids": "e35,e36"}, text="段落35:"
            )
        ),
        chunk_set_extraction_recipe_ids=AsyncMock(return_value={"v1": "extraction1"}),
        get_document_extraction_artifact=AsyncMock(return_value={"extraction_json": fixture()}),
    )
    result = asyncio.run(read_source_context(cast(OracleClient, oracle), "d1", "c1"))
    assert result["anchor_status"] == "exact"
    with pytest.raises(HTTPException) as exc:
        asyncio.run(
            read_source_context(cast(OracleClient, oracle), "d1", "c1", expected_revision="v0")
        )
    assert exc.value.status_code == 409


def test_table_continuation_repeats_column_header() -> None:
    text = (
        "<table><tr><th>項目</th><th>値</th></tr>"
        + "".join(f"<tr><td>{i}</td><td>合成</td></tr>" for i in range(100))
        + "</table>"
    )
    payload = {"elements": [{"element_id": "e35", "kind": "table", "text": text}]}
    first = reading_window(payload, revision="v1", anchor_ids=["e35"], quote="", max_chars=200)
    following = reading_window(
        payload,
        revision="v1",
        anchor_ids=["e35"],
        quote="",
        max_chars=200,
        cursor=first["next_cursor"],
    )
    assert "<th>項目</th>" in following["blocks"][0]["text"]
    assert sum(len(block["text"]) for block in following["blocks"]) <= 200


def test_section_start_does_not_apply_anchor_offset_or_escape_scope() -> None:
    payload = fixture()
    payload["elements"][35]["text"] = "前" * 12000 + "段落35:"
    first = read(payload, scope="section", max_chars=1000)
    assert first["blocks"][0]["id"] == "e20"
    assert first["blocks"][0]["offset"] == 0
    assert first["previous_cursor"] is None
    seen: list[tuple[str, int]] = []
    current = first
    for _ in range(30):
        seen.extend((b["id"], b["offset"]) for b in current["blocks"])
        assert all(int(b["id"][1:]) >= 20 for b in current["blocks"])
        if not current["next_cursor"]:
            break
        current = read(payload, cursor=current["next_cursor"], max_chars=1000)
    assert current["next_cursor"] is None
    assert len(seen) == len(set(seen))
    assert seen[-1][0] == "e39"


def test_quote_across_saved_elements_is_projected_without_context_highlights() -> None:
    payload = {
        "elements": [
            {"element_id": "before", "text": "前の文脈"},
            {"element_id": "h", "text": "項目A"},
            {"element_id": "a", "text": "合成😀の値は17です。"},
            {"element_id": "b", "text": "待機時間は31分です。"},
            {"element_id": "after", "text": "後の文脈"},
        ]
    }
    result = reading_window(
        payload,
        revision="v1",
        anchor_ids=["h", "a", "b"],
        quote="項目A\n合成😀の値は17です。 待機時間は31分です。",
    )
    blocks = {b["id"]: b for b in result["blocks"]}
    assert result["anchor_status"] == "exact"
    assert all(blocks[k]["highlights"] == [[0, len(blocks[k]["text"])]] for k in ("h", "a", "b"))
    assert not blocks["before"]["highlights"] and not blocks["after"]["highlights"]


def test_unmatched_quote_marks_known_source_paragraphs_as_approximate() -> None:
    result = reading_window(
        {"elements": [{"element_id": "a", "text": "原文"}]},
        revision="v1",
        anchor_ids=["a"],
        quote="変更された抜粋",
    )
    assert result["anchor_status"] == "element"
    assert result["blocks"][0]["highlights"] == [[0, 2]]


def test_previous_paragraph_requires_unique_structured_target() -> None:
    payload = fixture()
    elements = payload["elements"]
    for index, number in [(23, "1"), (35, "2")]:
        elements[index]["metadata"].update(
            xml_tree_unit_kind="paragraph",
            xml_tree_parent_label="合成の条",
            xml_tree_paragraph_num=number,
        )
    elements[35]["text"] = "😀前項を参照する。"

    def anchor_block() -> dict[str, Any]:
        block: dict[str, Any] = next(row for row in read(payload)["blocks"] if row["id"] == "e35")
        return block

    (ref,) = anchor_block()["references"]
    assert (ref["start"], ref["end"]) == (1, 3)
    assert read(payload, cursor=ref["cursor"])["blocks"][0]["id"] == "e23"
    elements[35]["metadata"]["non_source_text_ranges"] = "[[0,3]]"
    assert "references" not in anchor_block()
    del elements[35]["metadata"]["non_source_text_ranges"]
    elements[24]["metadata"] = elements[23]["metadata"].copy()
    assert "references" not in anchor_block()


def test_quote_outside_extracted_elements_uses_text_of_same_revision() -> None:
    payload = {"raw_text": "表題\r\n番号\r\n" + "本文。" * 3000, "elements": []}
    window = reading_window(payload, revision="v1", anchor_ids=[], quote="表題\n番号")
    assert window["anchor_status"] == "exact"
    cited = [block for block in window["blocks"] if block["cited"]]
    assert [(block["text"], block["highlights"]) for block in cited] == [("表題\n番号", [[0, 5]])]
    assert window["next_cursor"]


def test_repeated_raw_quote_requires_a_choice() -> None:
    payload = {"raw_text": "同文、見出し、同文。"}
    result = reading_window(payload, revision="v1", anchor_ids=[], quote="同文")
    assert result["anchor_status"] == "unresolved" and result["occurrence_count"] == 2
    second = reading_window(payload, revision="v1", anchor_ids=[], quote="同文", occurrence=1)
    assert second["anchor_status"] == "exact"
    assert second["blocks"][0]["text"] == "同文、見出し、"
