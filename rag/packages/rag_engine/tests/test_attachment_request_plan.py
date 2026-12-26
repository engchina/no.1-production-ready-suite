"""会話の添付と資料の規則を組み合わせる説明と、要求の根拠計画（#3228）。

添付の表の行と資料の規則をつないで計算する説明は、両者の関係を明記した原文が根拠に無い。添付を資料の操作と
同じに対象の照合（direct / linked / unrelated）に掛けると、linked の原文が無いとして説明がすべて外れ、根拠が
渡っていても拒答になっていた。添付は利用者が明示した入力なので照合に掛けず、作り直しても計画が決まらない説明は
外さずに印を付けて残す（#2738）。計画がはっきり unrelated とした根拠の説明は今までどおり外す。
"""

from __future__ import annotations

from dataclasses import replace
from typing import Any, Never, TypedDict

from rag_engine.config import get_settings
from rag_engine.dependencies import AnswerDependencies, bind_dependencies
from rag_engine.generation.answer_models import AnswerContext, AnswerRecord, AnswerResponse
from rag_engine.generation.answering import synthesize_grounded_answer
from rag_engine.generation.grounded import _request_plan_errors
from rag_engine.models.llm import GroundedDraft
from rag_engine.retrieval.attachment_evidence import ATTACHMENT_EVIDENCE_KEY
from tests.test_grounded_answer import FakeModel, context, ids, record

QUESTION = "添付の作業表の作業費は合計いくらですか？"
RULE = "作業費は一件あたり三百円とする。"
ROWS = "行 1: 作業: A / 件数: 2\n行 2: 作業: B / 件数: 1"
RULE_ITEM = "作業費は一件あたり三百円です。"
ROWS_ITEM = "作業表は A が 2 件、B が 1 件です。"


def _attachment(index: int, text: str) -> AnswerRecord:
    attached = record(index, text, "作業表", source="作業表.csv")
    attached.metadata[ATTACHMENT_EVIDENCE_KEY] = True
    return attached


def _ctx() -> AnswerContext:
    return context(record(0, RULE, "作業費"), _attachment(1, ROWS))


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


def _spans() -> list[dict[str, Any]]:
    from rag_engine.generation.answering import _grounded_spans

    return _grounded_spans(QUESTION, _ctx(), (), None)


def test_attachment_spans_are_marked_and_skip_the_target_matching() -> None:
    spans = _spans()
    labels = {span["text"]: span["evidence_id"] for span in spans}
    assert [span["conversation_attachment"] for span in spans if span["text"] == ROWS] == [True]
    assert [span["conversation_attachment"] for span in spans if span["text"] == RULE] == [False]
    # 添付を linked（関係の原文なし）にしても、添付には照合を求めない。資料の規則は今までどおり照合が要る。
    draft = GroundedDraft.model_validate(
        _draft(labels, [{"evidence_id": labels[ROWS], "target": "作業表", "relation": "linked", "link_quote": ""}])
    )
    errors = _request_plan_errors(draft, spans)
    assert errors == [f"Q1: {labels[RULE]} の対象の照合は1件必要です。"]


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


def test_attachments_stay_when_only_stored_documents_have_a_head_to_read() -> None:
    """先頭の chunk を読む部品があっても、保存した文書ではない添付は根拠から外さない（#7123）。"""
    from rag_engine.generation.answering import _grounded_spans

    ctx = context(_attachment(1, ROWS))
    label = next(span["evidence_id"] for span in _grounded_spans(QUESTION, ctx, (), None) if span["text"] == ROWS)
    draft = _draft({RULE: label, ROWS: label}, [{"evidence_id": label, "target": "作業表", "relation": "direct", "link_quote": ""}])
    draft["items"] = draft["items"][1:]
    model = FakeModel([draft], [])

    def unused(*args: object, **kwargs: object) -> Never:
        raise AssertionError("外部呼び出しは不要")

    with bind_dependencies(AnswerDependencies(unused, unused, model, unused, unused, document_background=lambda **_kw: [])):
        result = synthesize_grounded_answer(QUESTION, ctx, replace(get_settings()), image_prompt_mode="text_only").response

    assert ROWS_ITEM in result.answer_text
    assert "先頭チャンク" not in result.answer_text
