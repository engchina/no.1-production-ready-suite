"""実際の履歴確認の参照を、追加モデルなしで生成と最終照合へ束縛する。"""

import json
from typing import Any, cast

import pytest

from app.config import Settings
from app.rag.answer_engine import AnswerScope
from app.rag.history_question import HistoryConfirmation
from app.rag.pipeline import (
    ChatTurn,
    RagPipeline,
    history_confirmation_facts,
    scope_with_history_confirmations,
)


class Model:
    def __init__(self, selected: list[str], question: str = "合成 A の手順は？") -> None:
        self.selected = selected
        self.question = question
        self.calls: list[tuple[str, str]] = []

    async def generate(self, query: str, context: str, **kwargs: Any) -> str:
        self.calls.append((query, context))
        return json.dumps({"question": self.question, "confirmed_fact_ids": self.selected})


def fact(identity: str = "user-a:0", answer: str = "合成 A") -> HistoryConfirmation:
    return HistoryConfirmation(id=identity, question="対象は？", answer=answer)


@pytest.mark.parametrize("selected", [["user-a:0"], [], ["invented"]])
async def test_rewrite_only_selects_actual_saved_confirmations(selected: list[str]) -> None:
    model = Model(selected)
    pipeline = RagPipeline(settings=Settings(), llm=cast(Any, model))
    history = [ChatTurn(role="USER", content="対象の確認", confirmed_facts=(fact(),))]
    rewritten = await pipeline._safe_rewritten_query("その手順は？", history)
    assert len(model.calls) == 1
    assert "confirmed_facts" in model.calls[0][1]
    assert pipeline._selected_history_facts == ((fact(),) if selected == ["user-a:0"] else ())
    assert bool(rewritten) is (selected != ["invented"])
    scope = scope_with_history_confirmations(None, pipeline._selected_history_facts)
    assert (
        (scope.confirmed_premises if scope else ()) == (("対象は？", "合成 A"),)
        if selected == ["user-a:0"]
        else scope is None
    )


def test_latest_confirmation_and_skip_retire_older_values() -> None:
    history = [
        ChatTurn(role="USER", content="以前", confirmed_facts=(fact("old", "合成 A"),)),
        ChatTurn(role="USER", content="更新", confirmed_facts=(fact("new", "合成 B"),)),
    ]
    assert list(history_confirmation_facts(history)) == ["new"]
    history.append(ChatTurn(role="USER", content="確認を飛ばす", confirmation_resets=("対象は？",)))
    assert history_confirmation_facts(history) == {}


async def test_current_change_and_ambiguity_do_not_reuse_old_fact() -> None:
    for query in ("対象を合成 B に変更する。その手順は？", "合成 A か合成 B か未定。その手順は？"):
        pipeline = RagPipeline(settings=Settings(), llm=cast(Any, Model([], question=query)))
        await pipeline._safe_rewritten_query(
            query, [ChatTurn(role="USER", content="前の確認", confirmed_facts=(fact(),))]
        )
        assert pipeline._selected_history_facts == ()
    current = AnswerScope(context="本輪", confirmed_premises=(("対象は？", "合成 B"),))
    assert scope_with_history_confirmations(current, [fact()]) == current


async def test_retired_confirmation_id_is_not_revived_by_model() -> None:
    model = Model(["old"])
    pipeline = RagPipeline(settings=Settings(), llm=cast(Any, model))
    history = [
        ChatTurn(role="USER", content="以前", confirmed_facts=(fact("old", "合成 A"),)),
        ChatTurn(role="USER", content="更新", confirmed_facts=(fact("new", "合成 B"),)),
    ]
    assert await pipeline._safe_rewritten_query("その手順は？", history) == ""
    assert pipeline._selected_history_facts == ()


async def test_structured_confirmation_input_uses_existing_history_budget() -> None:
    model = Model([])
    pipeline = RagPipeline(
        settings=Settings(chat_history_max_chars=1000, chat_history_max_turns=1),
        llm=cast(Any, model),
    )
    history = [
        ChatTurn(role="USER", content="古い履歴", confirmed_facts=(fact("old", "旧値"),)),
        ChatTurn(role="USER", content="新しい履歴" * 300, confirmed_facts=(fact("new", "新値"),)),
    ]
    await pipeline._safe_rewritten_query("その手順は？", history)
    context = model.calls[0][1]
    assert len(context) <= 1000
    assert '"id": "old"' not in context
    assert '"id": "new"' in context


async def test_run_preserves_history_facts_and_language_scope(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from rag_parser_core.language import current_pack

    from app.schemas.search import SearchRequest, SearchResponse

    settings = Settings().model_copy(
        update={
            "rag_language_pack_overrides": {
                "question_cues": {"subquestion_reference_followers": ["理屈"]}
            }
        }
    )
    pipeline = RagPipeline(
        settings=settings,
        scope=AnswerScope(context="履歴の条件", confirmed_premises=(("対象は？", "合成 A"),)),
    )
    request = SearchRequest(query="対象 A の理屈は？")

    async def run(_self: Any, *_args: Any, **_kwargs: Any) -> SearchResponse:
        assert _self._scope.confirmed_premises == (("対象は？", "合成 A"),)
        assert _self._scope.context == "履歴の条件"
        assert current_pack().words("question_cues", "subquestion_reference_followers") == ("理屈",)
        return SearchResponse(
            query=request.query, answer="合成回答", citations=[], trace_id="trace-a", elapsed_ms=0
        )

    monkeypatch.setattr(RagPipeline, "_run", run)
    await pipeline.run(request)
    assert current_pack().words("question_cues", "subquestion_reference_followers") != ("理屈",)
