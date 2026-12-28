"""要求の根拠計画の対象の照合（direct / linked / unrelated）は、引用した根拠の説明を外さない（#3228）。"""

from __future__ import annotations

from dataclasses import replace
from typing import Never, TypedDict

from rag_engine.config import get_settings
from rag_engine.dependencies import AnswerDependencies, bind_dependencies
from rag_engine.generation.answer_models import AnswerContext, AnswerResponse
from rag_engine.generation.answering import synthesize_grounded_answer
from tests.test_grounded_answer import FakeModel, context, ids, record

QUESTION = "作業表の作業費は合計いくらですか？"
RULE = "作業費は一件あたり三百円とする。"
ROWS = "行 1: 作業: A / 件数: 2\n行 2: 作業: B / 件数: 1"
RULE_ITEM = "作業費は一件あたり三百円です。"
ROWS_ITEM = "作業表は A が 2 件、B が 1 件です。"


def _ctx() -> AnswerContext:
    return context(record(0, RULE, "作業費"), record(1, ROWS, "作業表", source="作業表.csv"))


class _Draft(TypedDict):
    request_coverage: list[dict[str, object]]
    items: list[dict[str, object]]
    summary: str
    confidence: str


def _draft(labels: dict[str, str], scope: list[dict[str, str]]) -> _Draft:
    rule, rows = labels[RULE], labels[ROWS]
    return {
        "request_coverage": [{"request_id": "Q1", "evidence_ids": [rows, rule], "evidence_scope": scope}],
        "items": [
            {"kind": "rule", "request_id": "Q1", "text": RULE_ITEM, "citations": [{"quote": RULE, "evidence_id": rule}]},
            {"kind": "rule", "request_id": "Q1", "text": ROWS_ITEM, "citations": [{"quote": "作業: A / 件数: 2", "evidence_id": rows}]},
        ],
        "summary": "作業費の合計は九百円です。",
        "confidence": "high",
    }


def _run(drafts: list[_Draft]) -> tuple[AnswerResponse, FakeModel]:
    model = FakeModel(drafts, [])

    def unused(*args: object, **kwargs: object) -> Never:
        raise AssertionError("外部呼び出しは不要")

    with bind_dependencies(AnswerDependencies(unused, unused, model, unused, unused)):
        result = synthesize_grounded_answer(QUESTION, _ctx(), replace(get_settings()), image_prompt_mode="text_only").response
    return result, model


def test_unrelated_prediction_keeps_original_source() -> None:
    labels = ids(_ctx(), QUESTION)
    scope = [
        {"evidence_id": labels[ROWS], "target": "作業表", "relation": "direct", "link_quote": ""},
        {"evidence_id": labels[RULE], "target": "別の作業", "relation": "unrelated", "link_quote": ""},
        {"evidence_id": labels[RULE], "target": "別の作業の費用", "relation": "linked", "link_quote": ""},
    ]
    # 同じ根拠への判断が食い違う（unrelated と linked）計画は作り直しても決まらない。unrelated の判断は守る。
    unsettled = _draft(labels, scope)
    result, _model = _run([unsettled, unsettled])

    assert ROWS_ITEM in result.answer_text
    assert RULE_ITEM in result.answer_text


def test_plan_selection_does_not_exclude_cited_source() -> None:
    labels = ids(_ctx(), QUESTION)
    settled = _draft(
        labels,
        [
            {"evidence_id": labels[ROWS], "target": "作業表", "relation": "direct", "link_quote": ""},
            {"evidence_id": labels[RULE], "target": "別の作業", "relation": "unrelated", "link_quote": ""},
        ],
    )
    settled["request_coverage"][0]["evidence_ids"] = [labels[ROWS]]
    result, model = _run([settled])

    assert len([schema for schema, _prompt in model.prompts if schema == "FullAnswerWire"]) == 1
    assert ROWS_ITEM in result.answer_text
    assert RULE_ITEM in result.answer_text
