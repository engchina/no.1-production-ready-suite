"""処理の経過の用語・同義語の工程（#3451）。

検索・回答プロファイルの知識の用語・同義語の検索と回答での使用を別の工程（別の trace の span）に記録し、
登録の数・一致・影響を示すことと、payload に残った登録ルール（pinned でないもの）を使わないことを、
合成の登録と質問で確かめる（外部のサービスには接続しない）。
"""

import json
from collections.abc import Iterator, Mapping
from contextlib import AbstractContextManager, contextmanager
from dataclasses import replace
from pathlib import Path
from typing import Any, Protocol
from unittest.mock import patch

import pytest

from rag_engine.generation import answering
from rag_engine.generation.answer_models import AnswerQuestionResult
from rag_engine.generation.answering import answer_question_result
from rag_engine.models.llm import RerankTextRank
from rag_engine.resources.tracing import CallObservation, bind_trace_observer
from tests.grounded_stub import echo_model
from tests.test_answer_generation import (
    _chunk_run_stub,
    _hybrid_result,
    _rerank_ready_settings,
    _stored_child,
)

TERMS_STEP = answering.TERM_SEARCH_STEP
ANSWER_TERMS_STEP = answering.TERM_ANSWER_STEP

_TERM = {"term": "合成用語A", "aliases": ["合成別名A"], "description": "合成の説明"}
_INACTIVE_TERM = {"term": "合成用語Z", "status": "deprecated"}
_RULE = {"id": "rule-a", "title": "合成回答ルールA", "triggers": ["合成の期限"], "content": "合成のルールの本文"}


class _Observer(Protocol):
    def observe(self, operation: str, model: str) -> AbstractContextManager[CallObservation]: ...


class _SpanRecorder:
    """工程の観測（span）の開いた順と親（開いている span）を記録する。"""

    def __init__(self) -> None:
        self.spans: list[tuple[str, str | None]] = []
        self._stack: list[str] = []

    @contextmanager
    def observe(self, operation: str, model: str) -> Iterator["_SpanRecorder"]:
        name = f"{operation}:{model}"
        self.spans.append((name, self._stack[-1] if self._stack else None))
        self._stack.append(name)
        try:
            yield self
        finally:
            self._stack.pop()

    def request(self, value: object, *, schema: object = None) -> None:
        pass

    def response(self, value: object) -> None:
        pass

    def usage(self, value: object) -> None:
        pass

    def display(self, kind: str | None = None, params: Mapping[str, object] | None = None, details: Any = None) -> None:
        pass


def _write(path: Path, *, terms: list[dict[str, Any]] | None = None, rules: list[dict[str, Any]] | None = None) -> Path:
    path.write_text(json.dumps({"schema_version": 1, "terms": terms or [], "rules": rules or []}, ensure_ascii=False), encoding="utf-8")
    return path


def _run(
    knowledge_path: Path,
    question: str = "合成用語Aの合成の期限は？",
    observer: _Observer | None = None,
    *,
    search: bool = False,
    answer: bool = False,
) -> AnswerQuestionResult:
    settings = replace(
        _rerank_ready_settings(),
        runtime_knowledge_path=knowledge_path,
        runtime_terms_search_enabled=search,
        runtime_terms_answer_enabled=answer,
    )
    search_result = _hybrid_result(_stored_child("chunk-docling-c000001", 1, "合成の本文"))
    with (
        patch("rag_engine.generation.answering.load_latest_or_source_chunk_run", return_value=_chunk_run_stub()),
        patch("rag_engine.generation.answering.check_adb_hybrid_search_ready"),
        patch("rag_engine.generation.answering.search_adb_hybrid_chunks", return_value=search_result),
        patch("rag_engine.generation.answering.rerank_text_with_scores", return_value=[RerankTextRank(0, 0.9)]),
        patch("rag_engine.generation.answering.parse_text_response", side_effect=echo_model),
    ):
        if observer is None:
            return answer_question_result(
                question,
                "abcdef",
                ["docling"],
                settings,
                chunk_top_k=20,
            )
        with bind_trace_observer(observer.observe):
            return answer_question_result(
                question,
                "abcdef",
                ["docling"],
                settings,
                chunk_top_k=20,
            )


def _steps(result: AnswerQuestionResult) -> dict[str, dict[str, Any]]:
    return {step["name"]: step for step in result.execution_steps}


def _fields(step: dict[str, Any]) -> dict[str, str]:
    return {field["label"]: field["value"] for field in step.get("details", {}).get("fields", [])}


@pytest.mark.parametrize("search,answer", [(False, False), (True, False), (False, True), (True, True)])
def test_independent_steps_and_rules(tmp_path: Path, search: bool, answer: bool) -> None:
    """実行経路でも用途を分け、payload に残った登録ルールの工程は無い。"""
    recorder = _SpanRecorder()
    result = _run(_write(tmp_path / "rk.json", terms=[_TERM], rules=[_RULE]), observer=recorder, search=search, answer=answer)
    steps = _steps(result)
    for name, enabled in ((TERMS_STEP, search), (ANSWER_TERMS_STEP, answer)):
        assert steps[name]["status"] == ("complete" if enabled else "skipped")
        fields = _fields(steps[name])
        if enabled:
            assert fields["用語"] == _TERM["term"]
            assert fields["別名"] == _TERM["aliases"][0]
            assert ("説明" in fields) is (name == ANSWER_TERMS_STEP)
        else:
            assert "設定がオフ" in fields["結果"]
            assert "用語" not in fields
    assert not any("登録ルール" in name for name in steps)
    assert "用語・同義語の確認" not in steps
    for name in (TERMS_STEP, ANSWER_TERMS_STEP):
        assert any(span == f"stage:{name}" for span, _ in recorder.spans)
    if search:
        assert any("合成別名A" in line for line in steps[TERMS_STEP]["details"].get("lines", []))


@pytest.mark.parametrize("terms", [[], [_INACTIVE_TERM], [_TERM]])
def test_enabled_without_match_explains_no_usage(tmp_path: Path, terms: list[dict[str, Any]]) -> None:
    steps = _steps(_run(_write(tmp_path / "rk.json", terms=terms), question="合成の別の質問は？", search=True, answer=True))
    for name in (TERMS_STEP, ANSWER_TERMS_STEP):
        assert steps[name]["status"] == "complete"
        assert "一致しなかった" in _fields(steps[name])["結果"]
        assert "用語" not in _fields(steps[name])


@pytest.mark.parametrize("answer", [False, True])
def test_answer_term_step_is_recorded_once_per_answer(tmp_path: Path, answer: bool) -> None:
    """プロンプトを何度組み立てても、回答生成の用語の工程は 1 件だけ（#4095）。"""
    knowledge = _write(tmp_path / "knowledge.json", terms=[_TERM])
    observer = _SpanRecorder()
    result = _run(knowledge, observer=observer, answer=answer)
    steps = [step for step in result.execution_steps if step["name"] == ANSWER_TERMS_STEP]
    assert len(steps) == 1
    assert ("説明" in _fields(steps[0])) is answer


def test_load_error_is_reported_once(tmp_path: Path) -> None:
    path = tmp_path / "rk.json"
    path.write_text("{broken", encoding="utf-8")
    reported: list[str] = []
    with patch.object(answering, "report_degraded", side_effect=lambda kind, exc: reported.append(kind)):
        _run(path)
    assert reported.count("runtime_knowledge") == 1


@pytest.mark.parametrize("scope", [("合成の条件 A", ())], ids=["scope"])
def test_chosen_conditions_are_kept_out_of_the_terms_step(tmp_path: Path, scope: tuple[str, tuple[str, ...]]) -> None:
    """確認で選んだ条件（業務ガイドの確認の答え）は回答の前提に入り、用語の工程には出さない。"""
    settings = replace(_rerank_ready_settings(), runtime_knowledge_path=_write(tmp_path / "rk.json", rules=[_RULE]))
    with (
        patch("rag_engine.generation.answering.load_latest_or_source_chunk_run", return_value=_chunk_run_stub()),
        patch("rag_engine.generation.answering.check_adb_hybrid_search_ready"),
        patch(
            "rag_engine.generation.answering.search_adb_hybrid_chunks",
            return_value=_hybrid_result(_stored_child("chunk-docling-c000001", 1, "合成の本文")),
        ),
        patch("rag_engine.generation.answering.rerank_text_with_scores", return_value=[RerankTextRank(0, 0.9)]),
        patch("rag_engine.generation.answering.parse_text_response", side_effect=echo_model),
    ):
        result = answer_question_result(
            "合成の期限は？",
            "abcdef",
            ["docling"],
            settings,
            chunk_top_k=20,
            scope=scope,
        )
    steps = _steps(result)
    assert result.runtime_knowledge is not None
    assert result.runtime_knowledge.scope_context == "合成の条件 A"
    assert not any("確認で選んだ条件" in line for line in steps[TERMS_STEP].get("details", {}).get("lines", []))


@pytest.mark.parametrize("search,answer", [(False, False), (True, False), (False, True), (True, True)])
def test_model_receives_only_enabled_terms_and_no_registered_rules(tmp_path: Path, search: bool, answer: bool) -> None:
    path = _write(tmp_path / "rk.json", terms=[_TERM], rules=[_RULE])
    prompts = []
    original_model = echo_model

    def model(*args: Any, **kwargs: Any) -> Any:
        prompts.append(" ".join(str(arg) for arg in args[:2]))
        return original_model(*args, **kwargs)

    with patch.dict(_run.__globals__, {"echo_model": model}):
        result = _run(path, search=search, answer=answer)
    joined = "\n".join(prompts)
    assert ("合成の説明" in joined) is answer
    assert "合成のルールの本文" not in joined
    assert result.runtime_knowledge is not None
    assert result.runtime_knowledge.original_question in joined
