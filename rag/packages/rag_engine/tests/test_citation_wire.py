"""整数行範囲の生成契約と、文字列範囲の履歴を分離する合成回帰。"""

from copy import deepcopy
from typing import Any, get_args

import pytest
from pydantic import ValidationError

from rag_engine.generation import grounded
from rag_engine.generation.citation_wire import (
    bind_wire_range,
    canonical_generation_draft,
    generation_draft_wire_model,
    guided_generation_wire_model,
)
from rag_engine.models.llm import GroundedCitation, GroundedDraft, GroundedItem
from tests.test_cite_lines import SHORT


def payload(citations: list[dict[str, Any]] | None = None) -> dict[str, Any]:
    return {
        "items": [
            {
                "kind": "operation",
                "text": "対象を選択して実行します。",
                "citations": citations if citations is not None else [{"evidence_id": "E1", "line_start": 2, "line_end": 3}],
            }
        ],
        "summary": "対象を選択して実行します。",
        "confidence": "low",
    }


def test_wire_has_only_required_nullable_integer_locators() -> None:
    wire = generation_draft_wire_model()
    citation = wire.model_json_schema()["$defs"]["GroundedCitationWire"]
    assert set(citation["properties"]) == set(citation["required"]) == {"evidence_id", "line_start", "line_end"}
    assert citation["additionalProperties"] is False
    for key in ("line_start", "line_end"):
        assert citation["properties"][key]["anyOf"] == [{"type": "integer"}, {"type": "null"}]
    assert wire is generation_draft_wire_model()


@pytest.mark.parametrize("value", ["1", "p.1", "対象を選択", True, 1.5])
def test_wire_does_not_coerce_invalid_types(value: str | float | bool) -> None:
    raw = payload()
    raw["items"][0]["citations"][0]["line_start"] = value
    with pytest.raises(ValidationError):
        generation_draft_wire_model().model_validate(raw)


@pytest.mark.parametrize("key", ["line_start", "line_end"])
def test_missing_key_is_not_implicitly_null(key: str) -> None:
    raw = payload()
    del raw["items"][0]["citations"][0][key]
    with pytest.raises(ValidationError):
        generation_draft_wire_model().model_validate(raw)


@pytest.mark.parametrize("key", ["lines", "quote"])
def test_wire_does_not_allow_free_locator_or_quote(key: str) -> None:
    raw = payload()
    raw["items"][0]["citations"][0][key] = "1"
    with pytest.raises(ValidationError):
        generation_draft_wire_model().model_validate(raw)


def test_factory_preserves_other_fields_and_constraints() -> None:
    wire = generation_draft_wire_model()
    for key, field in GroundedDraft.model_fields.items():
        if key not in {
            "items",
            "request_coverage",
            "guide_coverage",
            "applications",
            "summary_application_indexes",
            "summary",
            "summary_item_indexes",
            "answer_parts",
        }:
            assert wire.model_fields[key].asdict() == field.asdict()
    item_model = get_args(wire.model_fields["items"].annotation)[0]
    for key, field in GroundedItem.model_fields.items():
        if key not in {"citations", "text"}:
            assert item_model.model_fields[key].asdict() == field.asdict()
    raw = payload()
    raw["items"][0]["text"] = ""
    with pytest.raises(ValidationError):
        wire.model_validate(raw)


def test_conversion_preserves_non_locator_fields_and_marks_private_range() -> None:
    raw = payload()
    raw["items"][0].update(request_id="Q1", applies="conditional", condition="対象が選択済み")
    original = deepcopy(raw)
    draft = canonical_generation_draft(generation_draft_wire_model().model_validate(raw))
    assert type(draft) is GroundedDraft and raw == original
    citation = draft.items[0].citations[0]
    assert (citation.lines, citation._wire_range, citation.quote) == ("2-3", (2, 3), "")
    assert draft.items[0].request_id == "Q1" and draft.items[0].condition == "対象が選択済み"
    assert draft.items[0].applies == "conditional" and draft.summary == raw["summary"]
    assert "_wire_range" not in draft.model_dump_json()
    assert "_wire_range" not in str(GroundedCitation.model_json_schema())


@pytest.mark.parametrize("lines", ["2-3", "対象を選択", "p.2", ""])
def test_legacy_draft_is_not_rewritten(lines: str) -> None:
    draft = GroundedDraft(
        items=[GroundedItem(kind="operation", text="対象を選択します。", citations=[GroundedCitation(evidence_id="E1", lines=lines)])],
        summary="",
        confidence="low",
    )
    assert canonical_generation_draft(draft) is draft
    assert draft.items[0].citations[0].lines == lines
    assert draft.items[0].citations[0]._wire_range is None


@pytest.mark.parametrize(
    "start,end,count,numbered,lines,reason,whole",
    [
        (2, 3, 4, True, "2-3", None, False),
        # 番号なしで単位 1 つの (1,1) は null と同じ全文の指定にそろえる（#3778）。
        (1, 1, 1, False, "1", None, True),
        # 番号ありの単位 1 つ、番号なしで単位が 2 つ以上の整数の指定は今どおり範囲として扱う。
        (1, 1, 1, True, "1", None, False),
        (1, 1, 2, False, "1", None, False),
        (0, 0, 1, False, "0", "citation_range_out_of_bounds", False),
        (2, 1, 3, False, "2-1", "citation_range_invalid", False),
        (1, None, 1, False, "", "citation_range_invalid", False),
        (None, None, 1, False, "", None, True),
        (None, None, 4, True, "", "citation_range_missing", False),
        (None, 2, 4, True, "", "citation_range_invalid", False),
        (2, None, 4, True, "", "citation_range_invalid", False),
        (3, 2, 4, True, "3-2", "citation_range_invalid", False),
        (0, 1, 4, True, "0-1", "citation_range_out_of_bounds", False),
        (-2, -1, 4, True, "-2--1", "citation_range_out_of_bounds", False),
        (1, 5, 4, True, "1-5", "citation_range_out_of_bounds", False),
        (1, 1, 0, False, "", "citation_extraction_failed", False),
        # 単位 1 つの番号なしの短い根拠に、範囲外の番号を返した（#3778。1 へ切り詰めない）。
        (3, 3, 1, False, "3", "citation_range_out_of_bounds", False),
        (4, 4, 1, False, "4", "citation_range_out_of_bounds", False),
        (5, 5, 1, False, "5", "citation_range_out_of_bounds", False),
        (3, 5, 1, False, "3-5", "citation_range_out_of_bounds", False),
        (1, 3, 1, False, "1-3", "citation_range_out_of_bounds", False),
        (3, 3, 1, True, "3", "citation_range_out_of_bounds", False),
    ],
)
def test_binding_keeps_each_failure_distinct_without_clamping(
    start: int | None, end: int | None, count: int, numbered: bool, lines: str, reason: str | None, whole: bool
) -> None:
    result = bind_wire_range(start, end, unit_count=count, numbered=numbered)
    assert (result.lines, result.reason_code, result.whole_text) == (lines, reason, whole)


def test_bad_ranges_do_not_discard_other_citations_or_body() -> None:
    raw = payload(
        [
            {"evidence_id": "E1", "line_start": 0, "line_end": 999},
            {"evidence_id": "E2", "line_start": 1, "line_end": 1},
            {"evidence_id": "E3", "line_start": None, "line_end": 2},
        ]
    )
    draft = canonical_generation_draft(generation_draft_wire_model().model_validate(raw))
    item = draft.items[0]
    assert item.text == raw["items"][0]["text"] and len(item.citations) == 3
    ranges = [citation._wire_range for citation in item.citations]
    results = []
    for bounds in ranges:
        assert bounds is not None
        results.append(bind_wire_range(*bounds, unit_count=3, numbered=True))
    assert [result.reason_code for result in results] == ["citation_range_out_of_bounds", None, "citation_range_invalid"]
    assert item.citations[1].evidence_id == "E2" and item.citations[1].lines == "1"


def test_oversized_integer_keeps_original_range_without_discarding_valid_citation() -> None:
    huge = 10**30
    raw = payload([{"evidence_id": "E1", "line_start": 1, "line_end": huge}, {"evidence_id": "E2", "line_start": 1, "line_end": 1}])
    draft = canonical_generation_draft(generation_draft_wire_model().model_validate(raw))
    assert len(draft.items[0].citations) == 2
    bad, good = draft.items[0].citations
    assert bad._wire_range == (1, huge) and good.lines == "1"
    assert bind_wire_range(*bad._wire_range, unit_count=2, numbered=True).reason_code == "citation_range_out_of_bounds"
    assert draft.items[0].text == raw["items"][0]["text"]


def test_actual_sdk_request_serializes_the_integer_contract_and_parses_locally() -> None:
    import json

    import httpx
    from openai import OpenAI

    requests = []

    def reply(request: httpx.Request) -> httpx.Response:
        requests.append(json.loads(request.content))
        return httpx.Response(
            200,
            json={
                "id": "response-synthetic",
                "object": "response",
                "created_at": 0,
                "model": "synthetic-model",
                "status": "completed",
                "output": [
                    {
                        "type": "message",
                        "id": "message-synthetic",
                        "role": "assistant",
                        "status": "completed",
                        "content": [{"type": "output_text", "text": json.dumps(payload()), "annotations": []}],
                    }
                ],
            },
        )

    with OpenAI(
        api_key="synthetic-key",
        base_url="https://synthetic.invalid/v1",
        max_retries=0,
        http_client=httpx.Client(transport=httpx.MockTransport(reply)),
    ) as client:
        response = client.responses.parse(model="synthetic-model", input="合成の資料", text_format=generation_draft_wire_model())
    assert len(requests) == 1
    format_ = requests[0]["text"]["format"]
    assert format_["strict"] is True and format_["type"] == "json_schema"
    citation = format_["schema"]["$defs"]["GroundedCitationWire"]
    assert set(citation["properties"]) == set(citation["required"]) == {"evidence_id", "line_start", "line_end"}
    assert citation["properties"]["line_start"]["anyOf"] == [{"type": "integer"}, {"type": "null"}]
    assert response.output_parsed is not None
    draft = canonical_generation_draft(response.output_parsed)
    assert draft.items[0].citations[0]._wire_range == (2, 3)


# 単位 1 つの番号なしの短い根拠への範囲外の番号（#3778）。実際の応答で、番号の無い短い根拠に 3 / 4 / 5 を
# 返した事例を合成の根拠で再現する。


def _short_evidence(*, legacy: bool) -> list[dict[str, object]]:
    spans: list[dict[str, object]] = [
        {
            "evidence_id": "stable-a",
            "label": "E1",
            "source_id": "source-a",
            "source": "synthetic.pdf",
            "page": 1,
            "text": SHORT,
            "function": ("synthetic.pdf", "合成操作"),
            "tags": [],
        }
    ]
    grounded.format_functions(spans)
    # 写した span は生成時の表示の記録に当たらず、番号なしの旧表示（legacy_threshold_v1）で照合する。
    return [dict(span) for span in spans] if legacy else spans


def _single_citation_item(start: int | None, end: int | None) -> GroundedItem:
    raw = payload([{"evidence_id": "E1", "line_start": start, "line_end": end}])
    return canonical_generation_draft(generation_draft_wire_model().model_validate(raw)).items[0]


def test_short_unnumbered_block_is_a_single_unit_without_numbers() -> None:
    legacy = grounded._citation_view(_short_evidence(legacy=True)[0])
    assert (legacy.numbered, len(legacy.units), legacy.contract_version) == (False, 1, "legacy_threshold_v1")
    assert "1|" not in legacy.rendered
    # 今の生成の表示（v5 以降）は、短い根拠にも番号を付け、物理行の少ない根拠は物理行ごとに番号を付ける。
    current = grounded._citation_view(_short_evidence(legacy=False)[0])
    assert (current.numbered, len(current.units)) == (True, SHORT.count("\n") + 1)
    assert "1| " in current.rendered and "2| " in current.rendered


@pytest.mark.parametrize("legacy", [True, False], ids=["unnumbered", "numbered-single-unit"])
@pytest.mark.parametrize("start,end,lines", [(3, 3, "3"), (4, 4, "4"), (5, 5, "5"), (3, 5, "3-5")])
def test_out_of_bounds_range_on_a_single_unit_block_is_not_clamped(legacy: bool, start: int | None, end: int | None, lines: str) -> None:
    item = _single_citation_item(start, end)
    cited, error = grounded.cited_quote(item, _short_evidence(legacy=legacy))
    extraction = grounded._citation_extraction(cited)
    assert error and not cited.quote
    assert extraction["reason_code"] == "citation_range_out_of_bounds"
    assert extraction["requested_range_status"] == "out_of_bounds"
    # 指定した番号をそのまま残し、1 や全文へ読み替えない。説明の本文は変えない。
    assert (extraction["requested_lines"], cited.citations[0].lines) == (lines, lines)
    assert cited.citations[0]._wire_range == (start, end)
    assert cited.text == item.text


def test_out_of_bounds_ranges_on_an_unnumbered_block_keep_other_citations_and_body() -> None:
    raw = payload(
        [
            {"evidence_id": "E1", "line_start": 3, "line_end": 3},
            {"evidence_id": "E1", "line_start": 3, "line_end": 5},
            {"evidence_id": "E2", "line_start": None, "line_end": None},
        ]
    )
    draft = canonical_generation_draft(generation_draft_wire_model().model_validate(raw))
    item = draft.items[0]
    assert item.text == raw["items"][0]["text"] and draft.summary == raw["summary"]
    assert [citation.lines for citation in item.citations] == ["3", "3-5", ""]
    ranges = [citation._wire_range for citation in item.citations]
    results = []
    for bounds in ranges:
        assert bounds is not None
        results.append(bind_wire_range(*bounds, unit_count=1, numbered=False))
    assert [(result.reason_code, result.whole_text) for result in results] == [
        ("citation_range_out_of_bounds", False),
        ("citation_range_out_of_bounds", False),
        (None, True),
    ]


@pytest.mark.parametrize("start,end", [(1, 1), (None, None)], ids=["one", "null"])
def test_unnumbered_single_unit_block_extracts_the_whole_text_for_one_and_null(start: int | None, end: int | None) -> None:
    """番号なしの単位 1 つの根拠では、(1,1) も null も同じ全文の指定として照合する（#3778）。

    範囲の修復（citation_range_repair）も同じ判定を使う（tests/test_citation_range_repair.py）。
    """
    cited, error = grounded.cited_quote(_single_citation_item(start, end), _short_evidence(legacy=True))
    extraction = grounded._citation_extraction(cited)
    assert not error and cited.quote == SHORT
    assert extraction["status"] == "extracted" and extraction.get("reason_code") is None
    assert (extraction["quote_origin"], extraction["requested_range_status"]) == ("whole_text", "not_required")


def test_guide_coverage_is_in_the_output_schema_only_when_guide_requirements_are_given() -> None:
    """#4236: 用途の無い欄を見せない。業務ガイドの要件を渡す生成だけ、計画の後・items の前に欄がある。"""
    assert "guide_coverage" not in generation_draft_wire_model().model_json_schema()["properties"]
    guided = list(guided_generation_wire_model().model_json_schema()["properties"])
    assert guided.index("request_coverage") < guided.index("guide_coverage") < guided.index("items")


def test_guided_output_keeps_guide_coverage_in_the_canonical_draft() -> None:
    row = {"requirement_id": "s1:0", "evidence_ids": ["E1"], "gap": ""}
    draft = canonical_generation_draft(guided_generation_wire_model().model_validate({**payload(), "guide_coverage": [row]}))
    assert [plan.requirement_id for plan in draft.guide_coverage] == ["s1:0"]
    assert canonical_generation_draft(generation_draft_wire_model().model_validate(payload())).guide_coverage == []
