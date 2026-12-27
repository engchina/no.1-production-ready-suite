"""利用者に合わせた回答の書き方（#7304。D-7304）を、検査を終えた最終の回答の文だけに使う。

ツールの選択・引数・結果と、業務 Agent のモデルへの入力は、書き方を使うか使わないかで変わらない。
"""

from __future__ import annotations

import json
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from typing import Any

import anyio
import pytest
from agents import Usage
from agents.testing import ScriptedModel, assistant_message, function_call
from pr_system_settings.answer_style.records import (
    AnswerStyleProvider,
    InMemoryAnswerStyleStore,
)
from pytest import MonkeyPatch
from test_answer_data_patches import current_with_data_and_source
from test_builtin_runtime import AGENT_ID, LOOKUP, USER_UUID, _Calls, _script
from test_builtin_runtime import calls as calls

from app.features.agent import answer_style, builtin_runtime
from app.features.agent.answer_data import data_index
from app.features.agent.runtime import (
    RunCreateRequest,
    RunState,
    RunStatus,
    RunStep,
    runtime_repository,
)
from app.features.agent.tools import ToolCall

PROFILE = "合成の在庫管理を担当。結論を先に、短く読みたい。"
QUESTION = "今月の売上を教えて"
ANSWER = "今月の売上は 3 件です。詳しくは https://example.com/a を見てください。"
STYLED = "3 件です（今月の売上）。https://example.com/a"


@pytest.fixture(autouse=True)
def store(monkeypatch: MonkeyPatch) -> InMemoryAnswerStyleStore:
    memory = InMemoryAnswerStyleStore()
    service = SimpleNamespace(answer_style=AnswerStyleProvider(memory))
    monkeypatch.setattr(answer_style, "get_security_service", lambda: service)
    return memory


@pytest.fixture(autouse=True)
def notified(monkeypatch: MonkeyPatch) -> list[str]:
    users: list[str] = []
    monkeypatch.setattr(answer_style.answer_style_updater, "notify", users.append)
    return users


@pytest.fixture(autouse=True)
def recorded(request: pytest.FixtureRequest) -> _Calls:
    found: _Calls = request.getfixturevalue("calls")
    return found


def _turn_on(store: InMemoryAnswerStyleStore, user: str = USER_UUID, text: str = PROFILE) -> None:
    now = datetime.now(UTC)
    store.set_feature_enabled(True)
    store.set_enabled(user, True, now)
    if text:
        assert store.save_edited(user, text, expected_version=1, now=now)


def _execute(
    monkeypatch: MonkeyPatch,
    *rewrites: Any,
    answer: str = ANSWER,
) -> tuple[RunState, ScriptedModel]:
    model = _script(
        monkeypatch,
        [function_call(LOOKUP, {"query": "売上"}, call_id="call-1")],
        [assistant_message(answer)],
        *rewrites,
    )
    model.set_default_usage(Usage(requests=1, input_tokens=1, output_tokens=1, total_tokens=2))
    created = runtime_repository.create_builtin_run(
        RunCreateRequest(goal=QUESTION, agent_id=AGENT_ID),
        created_by_user_uuid=USER_UUID,
    )
    anyio.run(builtin_runtime.execute_run, created.id)
    return runtime_repository.get_run(created.id), model


def _rewrite(text: str) -> list[Any]:
    return [assistant_message(json.dumps({"answer": text}, ensure_ascii=False))]


def _answer(run: RunState) -> str:
    from app.features.agent.runtime import run_answer_text

    assert run.status == RunStatus.COMPLETED, run.events[-1]
    return run_answer_text(run) or ""


def _inputs(model: ScriptedModel) -> list[Any]:
    return [
        (call.system_instructions, call.input, [tool.name for tool in call.tools])
        for call in model.calls[:2]
    ]


def _comparable(inputs: list[Any], run: RunState) -> str:
    return repr(inputs).replace(run.id, "RUN")


def test_only_the_final_text_changes(
    monkeypatch: MonkeyPatch,
    recorded: _Calls,
    store: InMemoryAnswerStyleStore,
    notified: list[str],
) -> None:
    plain, before = _execute(monkeypatch)
    _turn_on(store)
    styled, after = _execute(monkeypatch, _rewrite(STYLED))

    assert _answer(plain) == ANSWER and _answer(styled) == STYLED
    # ツールの選択と回答を作る呼び出しの入力は同じで、書き方は入らない。
    assert _comparable(_inputs(after), styled) == _comparable(_inputs(before), plain)
    assert len(before.calls) == 2 and len(after.calls) == 3
    assert [name for name, _arguments, _context in recorded.items] == [LOOKUP, LOOKUP]
    assert recorded.items[0][1] == recorded.items[1][1]
    # 書き直しは、ツールを持たない 1 回だけ。渡すのは質問と回答の文だけ。
    rewrite = after.calls[2]
    assert PROFILE in str(rewrite.system_instructions) and list(rewrite.tools) == []
    assert QUESTION in str(rewrite.input) and "call-1" not in str(rewrite.input)
    assert styled.usage is not None and styled.usage.requests == 3
    # 実行の記録に、書き方の内容を残さない。
    assert PROFILE not in styled.model_dump_json()
    assert notified == [USER_UUID, USER_UUID]


@pytest.mark.parametrize("off", ["feature", "user", "empty", "other_user"])
def test_nothing_is_added_while_it_is_off_or_empty(
    monkeypatch: MonkeyPatch,
    store: InMemoryAnswerStyleStore,
    off: str,
) -> None:
    plain, before = _execute(monkeypatch)
    _turn_on(
        store,
        "other" if off == "other_user" else USER_UUID,
        "" if off == "empty" else PROFILE,
    )
    if off == "feature":
        store.set_feature_enabled(False)
    elif off == "user":
        store.set_enabled(USER_UUID, False, datetime.now(UTC))
    run, model = _execute(monkeypatch)
    assert _answer(run) == ANSWER and len(model.calls) == 2
    assert _comparable(_inputs(model), run) == _comparable(_inputs(before), plain)


@pytest.mark.parametrize(
    "rewrite",
    [
        RuntimeError("合成の失敗"),
        _rewrite("今月の売上は 4 件です。https://example.com/a"),
        _rewrite("今月の売上は 3 件です。"),
        [assistant_message("JSON ではない応答")],
    ],
)
def test_the_original_answer_is_used_when_rewriting_fails(
    monkeypatch: MonkeyPatch,
    store: InMemoryAnswerStyleStore,
    rewrite: Any,
) -> None:
    _turn_on(store)
    run, model = _execute(monkeypatch, rewrite)
    assert _answer(run) == ANSWER and len(model.calls) == 3


@pytest.mark.parametrize(
    ("rewrite", "expected"),
    [
        # 単独の行の表は展開できるが、文の途中へ移すと確定のときに失敗する。
        ("売上の一覧です。\n\n[[table:T1]]", "売上の一覧です。"),
        ("一覧: [[table:T1]]", "今月の売上は次のとおりです。"),
    ],
)
def test_a_rewrite_that_breaks_a_data_reference_is_not_used(
    monkeypatch: MonkeyPatch,
    store: InMemoryAnswerStyleStore,
    rewrite: str,
    expected: str,
) -> None:
    # 合成の表（列 VALUE・1 行）を、この Run の業務データとして扱う。
    data = current_with_data_and_source()
    index = data_index(data.steps, data.metadata)
    monkeypatch.setattr(builtin_runtime, "data_index", lambda *_args, **_options: index)
    _turn_on(store)
    answer = "今月の売上は次のとおりです。\n\n[[table:T1]]"
    run, model = _execute(monkeypatch, _rewrite(rewrite), answer=answer)
    text = _answer(run)
    assert text.startswith(expected) and "VALUE" in text and "[[table:" not in text
    assert len(model.calls) == 3


def test_a_slow_rewrite_is_cut_off(
    monkeypatch: MonkeyPatch, store: InMemoryAnswerStyleStore
) -> None:
    _turn_on(store)
    monkeypatch.setattr(answer_style, "REWRITE_TIMEOUT_SECONDS", 0.0)
    run, _model = _execute(monkeypatch, _rewrite(STYLED))
    assert _answer(run) == ANSWER


@pytest.mark.parametrize(
    "metadata",
    [
        {"source": "mcp"},
        {"automation_id": "a"},
        {"evaluation_job_id": "e"},
        {"replayed_from_run_id": "r"},
        {"agent_version": "draft"},
    ],
)
def test_runs_that_are_not_an_own_chat_question_do_not_use_it(metadata: dict[str, Any]) -> None:
    run = SimpleNamespace(
        thread_id="thread-a",
        created_by_user_uuid=USER_UUID,
        thread_owner_user_uuid=USER_UUID,
        metadata={},
    )
    assert answer_style._asked_by_owner(run)
    run.metadata = metadata
    assert not answer_style._asked_by_owner(run)
    # system_admin が他の利用者の会話で実行した Run。
    run.metadata, run.thread_owner_user_uuid = {}, "other"
    assert not answer_style._asked_by_owner(run)


def test_material_is_only_the_own_questions(monkeypatch: MonkeyPatch) -> None:
    start = datetime.now(UTC) - timedelta(minutes=1)
    kept, _model = _execute(monkeypatch)
    deleted, _model = _execute(monkeypatch)
    documents, _model = _execute(monkeypatch)
    for run in (kept, deleted, documents):
        assert run.thread_id
    runtime_repository.delete_thread(str(deleted.thread_id), user_uuid=USER_UUID)
    repository: Any = runtime_repository
    # 資料のツールを使った会話（個人用の資料が入ったかは Agent から分からない）。
    repository._runs[documents.id].steps.append(
        RunStep(run_id=documents.id, tool_call=ToolCall(name="rag__rag_chat"))
    )

    asked = answer_style.own_thread_questions(USER_UUID, start)
    assert [(item.text, item.asked_at) for item in asked] == [(QUESTION, kept.created_at)]
    assert answer_style.own_thread_questions("other", start) == []
    assert answer_style.own_thread_questions(USER_UUID, datetime.now(UTC)) == []
