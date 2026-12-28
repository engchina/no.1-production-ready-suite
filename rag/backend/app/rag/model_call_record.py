"""実行の記録（trace）の外で呼んだモデルの呼び出しを、後で回答の記録に残す（#5773）。

業務ガイドを選ぶモデルは、回答の ``operation_trace`` が始まる前に呼ぶ。その ``gen_ai.chat`` の
span は記録の外なので捨てられていた。ここで終わった span（時刻・属性・入力と応答の詳細）を
``defer_model_calls`` で集めて置き、``RagPipeline.run`` が記録の始めに、実際の時刻のまま
``record_span`` で残し直す。
"""

from __future__ import annotations

from collections.abc import Iterator, Sequence
from contextlib import contextmanager
from contextvars import ContextVar

from pr_backend_core.observability.tracing import (
    SpanUpdate,
    observe_spans,
    operation_trace_active,
    record_span,
)

MODEL_CALL_SPANS = frozenset({"gen_ai.chat", "gen_ai.embeddings", "gen_ai.rerank"})
# 業務ガイドの条件の読み取りなど、送信の入口で記録の外で呼んだモデルの呼び出し（要求ごと）。
_DEFERRED: ContextVar[tuple[SpanUpdate, ...]] = ContextVar("rag_deferred_model_calls", default=())


@contextmanager
def collect_model_calls() -> Iterator[list[SpanUpdate]]:
    """範囲の中で、実行の記録の外で終わったモデルの呼び出しを集める（記録の中のものは重ねない）。"""
    calls: list[SpanUpdate] = []

    def listen(update: SpanUpdate) -> None:
        if (
            update.operation_name in MODEL_CALL_SPANS
            and update.finished_at is not None
            and update.status != "running"
            and not operation_trace_active()
        ):
            calls.append(update)

    with observe_spans(listen):
        yield calls


def record_model_calls(calls: Sequence[SpanUpdate]) -> None:
    """集めた呼び出しを、今の span の子として実際の時刻のまま残す。"""
    for call in calls:
        record_span(
            call.operation_name,
            started_at=call.started_at,
            finished_at=call.finished_at or call.started_at,
            status="done" if call.status == "running" else call.status,
            kind=call.span_kind,
            attributes=call.attributes,
            display=call.display,
        )


def reset_deferred_model_calls() -> None:
    """置いた呼び出しを空にする（質問の文脈を解き直す前。前の質問のものを持ち越さない）。"""
    _DEFERRED.set(())


@contextmanager
def defer_model_calls() -> Iterator[None]:
    """範囲の中の記録の外の呼び出しを、この要求の後の回答の記録に残すように置く。"""
    with collect_model_calls() as calls:
        yield
    _DEFERRED.set((*_DEFERRED.get(), *calls))


def record_deferred_model_calls() -> None:
    """置いた呼び出しを今の span（回答の記録の root）の子として残す。"""
    record_model_calls(_DEFERRED.get())
