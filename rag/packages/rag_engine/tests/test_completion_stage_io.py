"""追加検索と画像準備の入力・出力を実際の回答入口で照合する。"""

from collections.abc import Callable, Iterator
from contextlib import contextmanager
from dataclasses import replace
from typing import Any

import pytest

from rag_engine.config import Settings
from rag_engine.generation import answering as a
from rag_engine.generation.answer_models import AnswerContext, AnswerQuestionResult, AnswerResponse, GroundedAnswer
from rag_engine.knowledge.classification import ClassificationFilter
from rag_engine.resources.tracing import bind_trace_observer
from rag_engine.retrieval.guide_steps import GuidePlan
from rag_engine.retrieval.text_search_tokenizer import TextSearchTokenizationResult
from tests.grounded_stub import echo_model
from tests.test_answer_generation import _chunk_run_stub, _rerank_ready_settings
from tests.test_guide_steps import context, parent, plan
from tests.test_query_stage_io import Recorder, _RecordedCall


class PolicyRecorder(Recorder):
    def __init__(self, enabled: bool = True) -> None:
        super().__init__()
        self.enabled = enabled

    @contextmanager
    def observe(self, operation: str, model: str) -> Iterator[_RecordedCall]:
        with super().observe(operation, model) as observation:
            observation.capture_enabled = self.enabled
            yield observation


def run(
    monkeypatch: pytest.MonkeyPatch,
    recorder: Recorder,
    *,
    question: str = "合成の質問",
    guide: GuidePlan | None = None,
    generate: bool = False,
    settings: Settings | None = None,
    search: Callable[..., AnswerContext] | None = None,
    request: str | None = None,
) -> AnswerQuestionResult:
    original = context(parent("old", "合成本文"))
    monkeypatch.setattr(a, "load_latest_or_source_chunk_run", lambda *args, **kwargs: _chunk_run_stub())
    monkeypatch.setattr(a, "check_adb_hybrid_search_ready", lambda *args, **kwargs: None)
    monkeypatch.setattr(a, "build_adb_hybrid_answer_context", search or (lambda *args, **kwargs: original))
    monkeypatch.setattr(a, "parse_text_response", echo_model)
    with bind_trace_observer(recorder.observe):
        result = a.answer_question_result(
            question,
            "synthetic-run",
            ["docling"],
            settings or _rerank_ready_settings(),
            chunk_top_k=20,
            guide_plan=guide,
            generate_answer=generate,
            classification_filter=ClassificationFilter(large_category="synthetic-category"),
            request_question=request,
        )
    assert isinstance(result, AnswerQuestionResult)
    return result


@pytest.mark.parametrize("enabled", [True, False])
@pytest.mark.parametrize("failed", [True, False])
def test_overflow_records_actual_returned_and_adopted_evidence(monkeypatch: pytest.MonkeyPatch, enabled: bool, failed: bool) -> None:
    # 検索用に言い換えた質問と利用者の元の質問が違うときだけ、元の質問は主検索で未検索になり、要求別補完が検索する。
    question = "合成Aの合成手順と合成設定"
    request = "対象は合成A。\n(1) 合成手順を教えてください。\n(2) 合成設定を教えてください。"
    calls = []
    original, extra = context(parent("old", "合成本文")), context(parent("new", "合成追加本文"))

    def search(text: str, *args: object, **kwargs: object) -> AnswerContext:
        calls.append(text)
        if len(calls) > 1:
            assert recorder.calls[("stage", "検索上限の要求別補完")]
            if failed:
                raise ValueError("synthetic")
        return original if len(calls) == 1 else extra

    monkeypatch.setattr(
        a,
        "tokenize_text_search_query_with_trace",
        lambda text, **kwargs: TextSearchTokenizationResult(
            tokens=("合成",), oracle_text_query="{合成}", truncated_count=int(text == request)
        ),
    )
    recorder = PolicyRecorder(enabled)
    result = run(
        monkeypatch,
        recorder,
        question=question,
        request=request,
        search=search,
        settings=replace(_rerank_ready_settings(), extra_retrieval_max_queries=1),
    )
    assert calls[1:] == [request]
    call = recorder.stage("検索上限の要求別補完")
    if enabled:
        assert call["input"]["原質問"] == request
        assert call["input"]["分類条件"]["large_category"] == "synthetic-category"
        assert call["input"]["使用済みの要求別予算"]["queries"] == 0
        assert call["output"]["合わせる根拠ID"] == ([] if failed else ["run:new"])
        assert call["output"]["検索結果"] == result.generation_trace["query_overflow"]
        if failed:
            assert call["output"]["要求ごとの返却根拠"] == []
            assert call["output"]["検索結果"]["requests"][0]["error_type"] == "ValueError"
        else:
            assert call["output"]["要求ごとの返却根拠"][0]["候補"][0]["ID"] == "run:new"
    else:
        assert call["input"] == call["output"] == {}


def test_original_query_only_setting_stops_overflow_split(monkeypatch: pytest.MonkeyPatch) -> None:
    # 上の検索と同じ入力（元の質問が語数の上限を超える）で、設定だけを変える。呼び出し側が設定を読めていることを確かめる（#6178）。
    question = "合成Aの合成手順と合成設定"
    request = "対象は合成A。\n(1) 合成手順を教えてください。\n(2) 合成設定を教えてください。"
    calls = []

    def search(text: str, *args: object, **kwargs: object) -> AnswerContext:
        calls.append(text)
        return context(parent("old", "合成本文"))

    monkeypatch.setattr(
        a,
        "tokenize_text_search_query_with_trace",
        lambda text, **kwargs: TextSearchTokenizationResult(
            tokens=("合成",), oracle_text_query="{合成}", truncated_count=int(text == request)
        ),
    )
    recorder = Recorder()
    result = run(
        monkeypatch,
        recorder,
        question=question,
        request=request,
        search=search,
        settings=replace(_rerank_ready_settings(), extra_retrieval_max_queries=1, original_query_only=True),
    )
    assert len(calls) == 1
    call = recorder.stage("検索上限の要求別補完")
    assert call["input"]["原質問のみ"] is True
    assert call["output"]["検索結果"]["skipped"] == "original_query_only"
    step = next(item for item in result.execution_steps if item["name"] == "検索上限の要求別補完")
    assert step["status"] == "skipped"


def test_no_overflow_has_real_skip_and_retains_context(monkeypatch: pytest.MonkeyPatch) -> None:
    recorder = Recorder()
    result = run(monkeypatch, recorder)
    call = recorder.stage("検索上限の要求別補完")
    assert call["output"]["検索結果"]["triggered"] is False
    assert call["output"]["合わせる根拠ID"] == []
    step = next(item for item in result.execution_steps if item["name"] == "検索上限の要求別補完")
    assert step["status"] == "skipped"
    assert [item["chunk_uid"] for item in result.evidence_items] == ["run:old"]


@pytest.mark.parametrize("enabled", [True, False])
def test_guide_actual_plan_settings_and_result_are_associated(monkeypatch: pytest.MonkeyPatch, enabled: bool) -> None:
    guide = plan({"id": "s1", "title": "合成の手順", "retrieval_hints": ["合成の検索語"]})
    recorder = Recorder()
    result = run(monkeypatch, recorder, guide=guide, settings=replace(_rerank_ready_settings(), guide_step_retrieval_enabled=enabled))
    call = recorder.stage("業務ガイドの手順ごとの検索")
    assert call["input"]["手順計画"]["guide_id"] == guide.guide_id
    assert call["input"]["設定"]["guide_step_retrieval_enabled"] is enabled
    assert call["output"]["検索と取得の記録"]["guide_id"] == result.generation_trace["guide_steps"]["guide_id"]
    if enabled:
        assert result.generation_trace["guide_steps"]["steps"][0]["id"] == "s1"
    step = next(item for item in result.execution_steps if item["name"] == "業務ガイドの手順ごとの検索")
    assert (step["status"] == "skipped") is (not enabled)
    assert call["input"]["既存根拠"][0]["ID"] == "run:old"


@pytest.mark.parametrize(
    "has_images,reads_images,available,reason",
    [
        (False, True, False, "no_image_evidence"),
        (True, False, False, "model_without_vision"),
        (True, True, False, "no_attachable_image"),
        (True, True, True, "attached"),
    ],
)
def test_image_preparation_records_identifiers_without_media_or_paths(
    monkeypatch: pytest.MonkeyPatch, has_images: bool, reads_images: bool, available: bool, reason: str | None
) -> None:
    images = (
        (
            {
                "image_id": "img-a",
                "page": 2,
                "visual_kind": "diagram",
                "prompt_path": "private/image.png",
                "media": "private-media",
                "source": "private/source.pdf",
            },
        )
        if available
        else ()
    )
    prepared = []
    generated = []
    monkeypatch.setattr(a, "record_has_image_evidence", lambda record: has_images)
    monkeypatch.setattr(a, "answer_model_reads_images", lambda *args: reads_images)

    def prepare(*args: object, **kwargs: object) -> tuple[dict[str, Any], ...]:
        prepared.append(True)
        return images

    monkeypatch.setattr(a, "answer_image_evidence", prepare)
    monkeypatch.setattr(a, "_image_prompt_mode", lambda *args: "vision_attachments")

    def generate(question: str, ctx: AnswerContext, settings: Settings, **kwargs: Any) -> GroundedAnswer:
        generated.append(kwargs["image_evidence"])
        return GroundedAnswer(AnswerResponse(answer_text="合成回答"), ctx, tuple(kwargs["image_evidence"]), kwargs["image_prompt_mode"])

    monkeypatch.setattr(a, "synthesize_grounded_answer", generate)
    recorder = Recorder()
    run(monkeypatch, recorder, generate=True)
    call = recorder.stage("回答に添付する画像")
    assert call["input"]["画像を読める"] is reads_images
    assert call["output"]["理由"] == reason
    assert call["output"]["添付画像数"] == int(available)
    assert len(prepared) == int(has_images and reads_images)
    assert generated == [images]
    assert "private" not in str(call)
    if available:
        assert call["output"]["画像"] == [{"image_id": "img-a", "page": 2, "visual_kind": "diagram", "添付": True}]
