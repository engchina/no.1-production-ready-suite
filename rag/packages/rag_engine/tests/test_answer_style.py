"""利用者に合わせた回答の書き方（#7304。D-7354）は、最後の生成の system にだけ入り、根拠を減らさない。"""

from __future__ import annotations

from dataclasses import replace
from pathlib import Path
from typing import Any

import pytest

from rag_engine.generation import grounded, input_budget
from tests.test_answer_generation import _rerank_ready_settings
from tests.test_profile_extra_instructions import _run

PROFILE = "合成の業務を担当。短い説明を好む。"


def test_style_reaches_only_the_generation_system_and_is_not_recorded(tmp_path: Path) -> None:
    _plain, plain_search, plain_rerank, plain = _run(tmp_path)
    result, search, rerank, styled = _run(tmp_path, answer_style=PROFILE)

    assert search.call_args.kwargs["retrieval_queries"] == plain_search.call_args.kwargs["retrieval_queries"]
    assert rerank.call_args.args[:2] == plain_rerank.call_args.args[:2]
    assert [prompt for _system, prompt in styled] == [prompt for _system, prompt in plain]
    assert plain[-1][0] == grounded.generation_system_prompt()
    assert styled[-1][0] == grounded.generation_system_prompt(answer_style=PROFILE)
    assert PROFILE in styled[-1][0]
    assert PROFILE not in repr(result)
    assert PROFILE not in repr(replace(_rerank_ready_settings(), answer_style=PROFILE))


def test_style_is_dropped_when_it_would_exceed_the_input_limit(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """入力の上限を超えるときは、根拠ではなく書き方を外す。"""
    measure = input_budget.model_input_measurement

    def measured(settings: Any, system: str, *args: Any, **options: Any) -> dict[str, Any]:
        found = measure(settings, system, *args, **options)
        return {**found, "fits": False} if PROFILE in system else found

    monkeypatch.setattr(input_budget, "model_input_measurement", measured)
    result, _search, _rerank, generated = _run(tmp_path, answer_style=PROFILE)
    assert generated[-1][0] == grounded.generation_system_prompt()
    assert result.answer
