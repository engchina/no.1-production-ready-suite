"""全文検索の語の上限を超えた質問を、要求ごとの断片の番号に分けるモデルの呼び出し(#3667)。

決定 D-3667（rag/docs/decisions/D-3667-split-overflowed-question-by-model.md）を確かめる。
fixture はすべて合成の内容。
"""

from __future__ import annotations

import asyncio
import json
from typing import Any

import pytest
from pr_backend_core.observability.model_purpose import model_purpose_attributes
from pydantic import ValidationError
from rag_engine.resources.deadline import Deadline

from app.rag.answer_engine import _SearchState
from app.rag.question_requests import QUESTION_REQUESTS_PROMPT
from app.schemas.search import SearchRequest
from tests.test_cross_references import FakeGenAi, ReferenceOracle, _engine

PARTS = ["対象は合成 A です。", "合成手順と、", "合成設定を教えてください。"]


class _Llm:
    def __init__(self, text: str) -> None:
        self.text = text
        self.calls: list[dict[str, Any]] = []

    async def generate(self, prompt: str, context: str, **kwargs: Any) -> str:
        assert model_purpose_attributes() == {"pr.gen_ai.purpose": "query.split"}
        self.calls.append({"prompt": prompt, "context": context, **kwargs})
        return self.text


def _split(llm: _Llm, *, seconds: float | None = None) -> list[list[int]]:
    engine = _engine(ReferenceOracle([], []), FakeGenAi())
    engine._reference_llm = llm
    state = _SearchState()
    state.deadline = Deadline(seconds) if seconds is not None else None
    return asyncio.run(engine._split_question(state, PARTS))


def test_model_receives_numbered_parts_and_returns_only_numbers() -> None:
    llm = _Llm(json.dumps({"requests": [{"parts": [1, 2]}, {"parts": [1, 3]}]}))
    assert _split(llm) == [[1, 2], [1, 3]]
    (call,) = llm.calls
    assert call["prompt"] == (
        "[1] 対象は合成 A です。\n[2] 合成手順と、\n[3] 合成設定を教えてください。"
    )
    assert call["system_prompt"] == QUESTION_REQUESTS_PROMPT
    assert call["response_schema_name"] == "question_requests"


def test_text_written_by_the_model_is_rejected() -> None:
    with pytest.raises(ValidationError):
        _split(_Llm(json.dumps({"requests": [{"parts": [1], "query": "書き換えた質問"}]})))


def test_model_is_not_called_inside_the_generation_reserve() -> None:
    llm = _Llm("{}")
    with pytest.raises(TimeoutError):
        _split(llm, seconds=1)
    assert llm.calls == []


async def test_answer_flow_receives_the_split(monkeypatch: pytest.MonkeyPatch) -> None:
    """回答の流れに渡す依存から、質問を分けるモデルの呼び出しに届く。"""
    import rag_engine.generation.answering as answering
    from rag_engine.dependencies import injected_question_split

    split: list[Any] = []
    original = answering.answer_question_result

    def spy(*args: Any, **kwargs: Any) -> Any:
        call = injected_question_split()
        assert call is not None
        split.append(call(PARTS))
        return original(*args, **kwargs)

    monkeypatch.setattr(answering, "answer_question_result", spy)
    engine = _engine(ReferenceOracle([], []), FakeGenAi())
    engine._reference_llm = _Llm(json.dumps({"requests": [{"parts": [1, 2]}]}))
    await engine.run(SearchRequest(query="合成手順は？", generate_answer=False))
    assert split == [[[1, 2]]]
