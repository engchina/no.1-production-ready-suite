"""検索準備の実入力・実出力を工程ごとに記録する合成回帰。"""

from collections import defaultdict
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import replace
from pathlib import Path
from typing import Any, Never, Protocol

import pytest

from rag_engine.generation import answering
from rag_engine.generation.answer_models import AnswerContext
from rag_engine.resources.tracing import CallObservation
from tests.test_runtime_knowledge_steps import _RULE, _TERM, _run, _write


class _RecordedCall(CallObservation, Protocol):
    capture_enabled: bool


class Recorder:
    def __init__(self) -> None:
        self.calls: defaultdict[tuple[str, str], list[dict[str, Any]]] = defaultdict(list)

    @contextmanager
    def observe(self, operation: str, model: str) -> Iterator[_RecordedCall]:
        value: dict[str, object] = {}
        self.calls[(operation, model)].append(value)

        class Observation:
            capture_enabled: bool

            def request(self, payload: object, *, schema: object = None) -> None:
                value["input"] = payload

            def response(self, payload: object) -> None:
                value["output"] = payload

            def usage(self, payload: object) -> None:
                pass

            def display(self, *args: object, **kwargs: object) -> None:
                pass

        yield Observation()

    def stage(self, name: str) -> dict[str, Any]:
        values = self.calls[("stage", name)]
        assert len(values) == 1
        return values[0]


@pytest.mark.parametrize("search,answer", [(False, False), (True, False), (False, True), (True, True)])
def test_stage_io_matches_actual_enabled_inputs_and_queries(tmp_path: Path, search: bool, answer: bool) -> None:
    recorder = Recorder()
    result = _run(_write(tmp_path / "knowledge.json", terms=[_TERM], rules=[_RULE]), observer=recorder, search=search, answer=answer)
    assert result.runtime_knowledge is not None
    for name, enabled in [(answering.TERM_SEARCH_STEP, search), (answering.TERM_ANSWER_STEP, answer)]:
        call = recorder.stage(name)
        assert call["input"]["原質問"] == result.runtime_knowledge.original_question
        assert call["input"]["検索への使用"] is search
        assert call["input"]["回答への使用"] is answer
        assert [term["term"] for term in call["output"]["一致した用語"]] == ([_TERM["term"]] if enabled else [])
        assert call["output"]["状態"] == ("照合完了" if enabled else "設定オフ")
    # payload に残った登録ルールは使わず、その工程も無い。
    assert not result.runtime_knowledge.matched_rules
    merged = recorder.stage("検索文をまとめ、検索語を作る")
    # 主検索は 1 回: ベクトル検索は原質問、全文検索は原質問に語を足した文（#5159）。
    assert [merged["output"]["ベクトル検索の文"]["本文"]] == result.retrieval_query_plan["vector_queries"]
    assert [merged["output"]["全文検索の文"]["本文"]] == result.retrieval_query_plan["text_query_variants"]
    assert merged["output"]["全文検索の入力"]["oracle_text_queries"] == result.text_search_queries
    assert merged["output"]["ベクトル検索の文"]["出どころ"] == ["原質問"]
    assert merged["output"]["全文検索の文"]["出どころ"] == (["原質問 + 用語・同義語"] if search else ["原質問"])


def test_query_sources_are_found_when_question_has_format_characters(tmp_path: Path) -> None:
    """候補検索文は書式文字（U+200B）を除いた形なので、出どころも同じ形で引き、原質問を原質問として記録する（#5148）。"""
    recorder = Recorder()
    _run(
        _write(tmp_path / "knowledge.json", terms=[_TERM]),
        question="合成用語A\u200bの合成の期限は？",
        observer=recorder,
        search=True,
    )
    output = recorder.stage("検索文をまとめ、検索語を作る")["output"]
    adopted = [output["ベクトル検索の文"], output["全文検索の文"]]
    assert [item["出どころ"] for item in adopted] == [["原質問"], ["原質問 + 用語・同義語"]]
    assert all("\u200b" not in item["本文"] for item in adopted)


@pytest.mark.parametrize(
    "value,expected",
    [
        ("check the KPI\nKPI target", "check the KPI KPI target"),
        ("a\tb", "a b"),
        ("a\r\n\n\t b", "a b"),
        ("a\u3000b", "a b"),
        ("合成用語A\u200bの\x00期限", "合成用語Aの期限"),
        ("a \u200b b", "a b"),
        ("\n Ａ１ \t", "A1"),
    ],
    ids=["newline", "tab", "whitespace-run", "ideographic-space", "format-and-control", "format-between-spaces", "nfkc-strip"],
)
def test_normalized_query_text_turns_whitespace_into_single_space(value: str, expected: str) -> None:
    """改行・タブなどの空白は 1 つの空白にし、残りの制御文字・書式文字は除く（#5160）。"""
    from rag_engine.generation.query_prompts import _merge_retrieval_queries, _normalized_query_text

    assert _normalized_query_text(value) == expected
    assert _merge_retrieval_queries(value) == (expected,)


@pytest.mark.parametrize("backend", ["oracle_hybrid_index", "oracle_separate_sql"])
def test_text_search_query_keeps_boundary_between_question_and_added_terms(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, backend: str
) -> None:
    """原質問と足した語は改行で区切られる。改行・タブを空白にし、原質問の末尾の語と足した語を別の語にする（#5160）。

    出どころ・足した語・全文検索の文の対応は、検索に渡す検索文と同じ形の key で引ける。
    """
    from tests import test_runtime_knowledge_steps
    from tests.test_answer_generation import _rerank_ready_settings as ready

    monkeypatch.setattr(test_runtime_knowledge_steps, "_rerank_ready_settings", lambda: replace(ready(), hybrid_search_backend=backend))
    searches = []
    original_search = answering.build_adb_hybrid_answer_context

    def spy(*args: Any, **kwargs: Any) -> AnswerContext:
        searches.append((args, kwargs))
        return original_search(*args, **kwargs)

    monkeypatch.setattr(answering, "build_adb_hybrid_answer_context", spy)
    recorder = Recorder()
    term = {"term": "SynthTermA", "aliases": ["SynthAliasB"]}
    result = _run(_write(tmp_path / "knowledge.json", terms=[term]), question="SynthTermA\tの確認 KPI", observer=recorder, search=True)
    assert result.runtime_knowledge is not None
    assert result.runtime_knowledge.expanded_question.endswith("KPI\nSynthTermA SynthAliasB")
    output = recorder.stage("検索文をまとめ、検索語を作る")["output"]
    vector, text = "SynthTermA の確認 KPI", "SynthTermA の確認 KPI SynthTermA SynthAliasB"
    assert (output["ベクトル検索の文"]["本文"], output["全文検索の文"]["本文"]) == (vector, text)
    assert output["全文検索の文"]["出どころ"] == ["原質問 + 用語・同義語"]
    (trace,) = output["全文検索の入力"]["tokenization_traces"]
    if backend == "oracle_hybrid_index":
        assert trace["native_search_text"] == text
    else:
        assert "kpi" in trace["tokens"]
        assert not any(token.startswith("kpisynth") for token in trace["tokens"])
    args, kwargs = searches[0]
    settings = args[3]
    assert kwargs["retrieval_queries"] == (vector,)
    assert kwargs["text_queries"] == {vector: text}
    assert settings.retrieval_query_sources == {vector: ("原質問",), text: ("原質問 + 用語・同義語",)}
    assert set(settings.retrieval_query_keywords) == {text}


def test_no_term_match_is_completed_with_empty_output(tmp_path: Path) -> None:
    recorder = Recorder()
    _run(_write(tmp_path / "knowledge.json", terms=[_TERM]), question="合成の別の質問", observer=recorder, search=True)
    output = recorder.stage(answering.TERM_SEARCH_STEP)["output"]
    assert output == {"状態": "照合完了", "読込エラー": "", "一致した用語": [], "全文検索の文": []}


def test_term_load_failure_is_recorded_without_inventing_a_match(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    from rag_engine.knowledge import runtime_knowledge

    def fail(*args: object) -> Never:
        raise ValueError("synthetic")

    monkeypatch.setattr(runtime_knowledge, "_matched_terms", fail)
    recorder = Recorder()
    _run(_write(tmp_path / "knowledge.json", terms=[_TERM]), observer=recorder, search=True)
    call = recorder.stage(answering.TERM_SEARCH_STEP)
    assert call["input"]["原質問"]
    assert call["output"]["状態"] == "読込失敗"
    assert call["output"]["読込エラー"]
    assert call["output"]["一致した用語"] == []


def test_payload_factory_is_not_called_without_an_observer() -> None:
    from rag_engine.generation.execution_record import _execution_step

    def unexpected() -> Never:
        raise AssertionError("unexpected payload evaluation")

    with _execution_step("合成の工程") as step:
        step.input(unexpected)
        step.output(unexpected)
