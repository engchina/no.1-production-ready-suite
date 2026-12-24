"""回答が述べた判定の読み取り（標準回答と期待する判定を渡さない）。"""

from __future__ import annotations

import json
from typing import Any
from unittest.mock import patch

import pytest

from rag_engine.evaluation.answer_eval import InvalidJudgeReference, StatedVerdictOutput, read_stated_verdict

PARSE = "rag_engine.evaluation.answer_eval.parse_text_response"
PAYLOAD: dict[str, Any] = {
    "question": "この申請は認められますか？",
    "standard_answer": "正解の文は渡さない",
    "answer_points": ["要点も渡さない"],
    "actual_responses": [{"question": "この申請は認められますか？", "answer_text": "期限を過ぎています。\nそのため認められません。"}],
}


def _read(output: dict[str, Any], payload: dict[str, Any] = PAYLOAD) -> tuple[dict[str, Any], dict[str, Any]]:
    with patch(PARSE, return_value=StatedVerdictOutput.model_validate(output)) as parse:
        result = read_stated_verdict(payload, ["可", "否"], object())
    assert parse.call_count == 1
    return result, json.loads(parse.call_args.args[1])


def test_input_has_only_the_question_the_choices_and_the_answer() -> None:
    """決定 D-7147 を確かめる。"""
    result, inputs = _read({"answer_ids": ["A2"], "verdict_id": "V2"})
    assert result == {"status": "completed", "verdict": "否", "evidence": "そのため認められません。"}
    assert set(inputs) == {"question", "verdicts", "actual_responses"}
    assert inputs["verdicts"] == [{"id": "V1", "text": "可"}, {"id": "V2", "text": "否"}]
    assert "渡さない" not in json.dumps(inputs, ensure_ascii=False)


def test_empty_id_means_the_answer_states_no_verdict() -> None:
    result, _inputs = _read({"answer_ids": [], "verdict_id": ""})
    assert result == {"status": "completed", "verdict": None, "evidence": ""}


@pytest.mark.parametrize(("answer_ids", "verdict_id"), [(["A9"], "V1"), ([], "V1"), (["A1"], "V3")])
def test_ids_outside_the_input_are_rejected(answer_ids: list[str], verdict_id: str) -> None:
    with pytest.raises(InvalidJudgeReference):
        _read({"answer_ids": answer_ids, "verdict_id": verdict_id})


def test_too_large_input_is_not_sent() -> None:
    long = {**PAYLOAD, "actual_responses": [{"question": "質問", "answer_text": "長い文。" * 8000}]}
    with patch(PARSE) as parse:
        assert read_stated_verdict(long, ["可"], object())["status"] == "input_too_large"
    assert parse.call_count == 0
