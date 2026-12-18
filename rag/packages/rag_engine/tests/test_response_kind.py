"""回答の種類は同じ生成の宣言であり、意味の検査や本文の公開の門ではない。"""

from typing import get_args

import pytest
from pydantic import ValidationError

from rag_engine.generation.answer_envelope import AnswerOutcome
from rag_engine.generation.citation_wire import canonical_generation_draft
from rag_engine.models.llm import GroundedDraft
from tests.test_answer_flow_single_generation import ROW, _run, context, record
from tests.test_answer_parts_wire import case


@pytest.mark.parametrize("kind", get_args(AnswerOutcome))
def test_declared_kind_preserves_reference_answer_and_does_not_repeat_generation(kind: str) -> None:
    question = "項目Aの保存年数を教えてください。"
    response, calls = _run(
        question,
        context(record(0, ROW, "合成資料", source="synthetic.md")),
        lambda units: {
            "response_kind": kind,
            "answer_body": ROW + f"[{units[ROW]}]",
            "confidence": "high",
        },
    )
    assert response.envelope["outcome"] == kind
    assert ROW in response.answer_text
    assert calls == ["FullAnswerWire"]


def test_new_generation_requires_an_explicit_existing_kind() -> None:
    raw, schema, catalog = case()
    assert "response_kind" in schema.model_json_schema()["required"]
    raw.pop("response_kind")
    with pytest.raises(ValidationError):
        schema.model_validate(raw)
    raw["response_kind"] = "invented-kind"
    with pytest.raises(ValidationError):
        schema.model_validate(raw)
    raw["response_kind"] = "insufficient_evidence"
    draft = canonical_generation_draft(schema.model_validate(raw), unit_catalog=catalog)
    assert draft._response_kind == "insufficient_evidence"
    assert "response_kind" not in draft.model_dump()
    assert GroundedDraft.model_validate({"items": [], "summary": "", "confidence": "low"})._response_kind is None
