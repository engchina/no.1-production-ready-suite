"""記録の外で呼んだモデルの呼び出しを集め、回答の記録に残す（#5773）。"""

from typing import Any

import pytest
from pr_backend_core.config.tracing import TracingSettings
from pr_backend_core.observability.call_policy import call_content_policy
from pr_backend_core.observability.tracing import (
    configure_tracing,
    observed_span,
    operation_trace,
    shutdown_tracing,
)

from app.rag.model_call_record import (
    collect_model_calls,
    defer_model_calls,
    record_deferred_model_calls,
    reset_deferred_model_calls,
)


@pytest.fixture(autouse=True)
def tracing() -> Any:
    configure_tracing(TracingSettings(), service_name="synthetic")
    try:
        with call_content_policy(lambda: True):
            yield
    finally:
        shutdown_tracing()


def _call(purpose: str = "query.rewrite") -> None:
    with observed_span(
        "gen_ai.chat", kind="client", attributes={"pr.gen_ai.purpose": purpose}
    ) as span:
        span.set_call_input({"input": "合成の入力"}, restricted=True)
        span.set_call_output({"output_text": "合成の応答"})


def test_collects_only_finished_model_calls_outside_a_trace() -> None:
    with collect_model_calls() as calls:
        _call()
        with observed_span("rag.other"):
            pass
        with operation_trace("rag.answer", operation_id="synthetic"):
            _call("answer.generate")
    assert [call.attributes["pr.gen_ai.purpose"] for call in calls] == ["query.rewrite"]
    assert calls[0].finished_at is not None


async def test_deferred_calls_are_recorded_under_the_answer_root() -> None:
    reset_deferred_model_calls()
    with defer_model_calls():
        _call("guide.select")
    with operation_trace("rag.answer", operation_id="synthetic") as summary:
        record_deferred_model_calls()
    root = next(span for span in summary.spans if span.operation_name == "rag.answer")
    [call] = [span for span in summary.spans if span.operation_name == "gen_ai.chat"]
    assert call.parent_span_id == root.span_id
    assert call.attributes["pr.gen_ai.purpose"] == "guide.select"
    assert call.display is not None and call.display.details is not None
    assert call.display.details.call is not None
    assert "合成の入力" in call.display.details.call.input.text
    reset_deferred_model_calls()
    with operation_trace("rag.answer", operation_id="synthetic-b") as summary:
        record_deferred_model_calls()
    assert not [span for span in summary.spans if span.operation_name == "gen_ai.chat"]
