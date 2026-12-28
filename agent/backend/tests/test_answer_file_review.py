"""資料を選んで同じ質問を送り直す（#6057）。面の読み取り・資料の範囲・会話の除外・質問ごとの結果。"""

from __future__ import annotations

import contextlib
from collections.abc import Iterator
from copy import deepcopy
from typing import Any

import anyio
import pytest
from agents import FunctionTool
from agents.testing import ScriptedModel, assistant_message, function_call
from mcp_support import (
    DEFAULT_OUTPUTS,
    RAG_OUTPUT_SCHEMA_VERSION,
    FakeProductMcp,
    McpToolError,
    fake_product_mcp,
)
from pydantic import ValidationError
from pytest import MonkeyPatch

from app.features.agent import builtin_runtime, file_review
from app.features.agent import router as agent_router
from app.features.agent.builtin_runtime import ModelTarget
from app.features.agent.data_scope import AgentDataScope, narrowed_to_profile
from app.features.agent.file_scope import (
    FILE_SCOPE_BLOCKED_CODE,
    DocumentScope,
    RunFileScope,
    RunFileScopeRecord,
    ScopedDocument,
    run_file_scope,
    scoped_arguments,
    scoped_output,
    selected_files,
    visible_schema,
)
from app.features.agent.runtime import (
    AgentProfile,
    FeedbackRating,
    FeedbackReason,
    FileScopeError,
    RunCreateRequest,
    RunFeedback,
    RunState,
    RunStatus,
    RunStep,
    runtime_repository,
)
from app.features.agent.skills import AgentSkillDefinition, SkillMcpRequirement, skill_registry
from app.features.agent.tools import ToolCall, ToolPolicy, ToolResult
from app.settings import get_settings

SKILL_ID = "test6057-skill"
AGENT_ID = "test6057-agent"
USER_UUID = "11111111-2222-3333-4444-666666666057"
QUESTION = "合成の質問"

SEARCH_SCHEMA: dict[str, Any] = {
    "properties": {"query": {}, "file_selection": {}, "approved_faq_id": {}}
}
READ_SCHEMA: dict[str, Any] = {"properties": {"document_id": {}}}
GREP_SCHEMA: dict[str, Any] = {"properties": {"text": {}, "document_ids": {}}}


def _scope(**record: Any) -> DocumentScope:
    scope = DocumentScope.of(RunFileScopeRecord.model_validate(record))
    assert scope is not None
    return scope


def _documents(*ids: str) -> list[dict[str, str]]:
    return [{"document_id": key, "file_name": key + ".txt"} for key in ids]


def test_search_tools_get_the_scope_and_ignore_the_model_value() -> None:
    only = _scope(method="only", selected=_documents("A"), excluded=_documents("B", "C"))
    sent, blocked = scoped_arguments(
        SEARCH_SCHEMA, {"query": "質問", "file_selection": {"include": ["Z"]}}, only
    )
    assert not blocked
    assert sent["file_selection"] == {"include": ["A"], "exclude": ["B", "C"], "required": []}
    mix = _scope(method="mix", selected=_documents("A"), excluded=_documents("B"))
    sent, _ = scoped_arguments(SEARCH_SCHEMA, {"query": "質問"}, mix)
    assert sent["file_selection"] == {"include": [], "exclude": ["B"], "required": ["A"]}
    # 通常の質問は、会話で外した資料だけを除く。
    later = _scope(excluded=_documents("B"))
    sent, _ = scoped_arguments(SEARCH_SCHEMA, {"query": "質問"}, later)
    assert sent["file_selection"] == {"include": [], "exclude": ["B"], "required": []}
    # 範囲の無い実行は、モデルが渡した範囲を送らないだけ。
    sent, blocked = scoped_arguments(SEARCH_SCHEMA, {"query": "質問", "file_selection": {}}, None)
    assert sent == {"query": "質問"} and not blocked
    # 登録済みQ&Aを選んだ呼び出しは、選んだ Q&A で答える（範囲を付けると RAG が選択を外す）。
    sent, _ = scoped_arguments(SEARCH_SCHEMA, {"query": "質問", "approved_faq_id": "faq-1"}, only)
    assert "file_selection" not in sent


def test_document_tools_are_refused_outside_the_scope() -> None:
    only = _scope(method="only", selected=_documents("A"), excluded=_documents("B"))
    assert scoped_arguments(READ_SCHEMA, {"document_id": "B"}, only)[1]
    # 選んだ資料の中だけを探す実行は、選んでいない資料も読まない。
    assert scoped_arguments(READ_SCHEMA, {"document_id": "D"}, only)[1]
    assert not scoped_arguments(READ_SCHEMA, {"document_id": "A"}, only)[1]
    later = _scope(excluded=_documents("B"))
    assert not scoped_arguments(READ_SCHEMA, {"document_id": "D"}, later)[1]
    # 文書の一覧は範囲の中だけを残し、すべて範囲の外なら送らない。
    sent, blocked = scoped_arguments(GREP_SCHEMA, {"text": "語", "document_ids": ["B", "D"]}, later)
    assert sent["document_ids"] == ["D"] and not blocked
    assert scoped_arguments(GREP_SCHEMA, {"text": "語", "document_ids": ["B"]}, later)[1]
    # 文書を省略した呼び出しは、選んだ資料の中だけなら選んだ資料を渡す。
    sent, blocked = scoped_arguments(GREP_SCHEMA, {"text": "語"}, only)
    assert sent["document_ids"] == ["A"] and not blocked
    assert "document_ids" not in scoped_arguments(GREP_SCHEMA, {"text": "語"}, later)[0]


def test_results_drop_documents_outside_the_scope_only_for_unscoped_calls() -> None:
    later = _scope(excluded=_documents("B"))
    output = {"matches": [{"document_id": "A"}, {"document_id": "B"}], "truncated": False}
    filtered, removed = scoped_output(GREP_SCHEMA, output, later)
    assert filtered == {"matches": [{"document_id": "A"}], "truncated": False} and removed == 1
    assert output["matches"] == [{"document_id": "A"}, {"document_id": "B"}]
    # 検索のツールは RAG が範囲を掛けて返すので、結果は変えない。
    assert scoped_output(SEARCH_SCHEMA, {"evidence": [{"document_id": "B"}]}, later)[1] == 0


def test_the_scope_argument_is_hidden_from_the_model() -> None:
    schema = {"properties": {"query": {}, "file_selection": {}}, "required": ["query"]}
    assert list(visible_schema(schema)["properties"]) == ["query"]
    assert "file_selection" in schema["properties"]
    assert visible_schema(READ_SCHEMA) is READ_SCHEMA


def test_only_needs_a_selection_and_selection_must_not_overlap_exclusion() -> None:
    with pytest.raises(ValueError, match="回答に使う資料を選んでください"):
        RunFileScope(method="only", source_run_id="run")
    with pytest.raises(ValueError, match="重なっています"):
        RunFileScope.model_validate(
            {
                "method": "mix",
                "source_run_id": "run",
                "selected": _documents("A"),
                "excluded": _documents("A"),
            }
        )
    # 「ほかの資料も探して回答」は 0 件でも送れる（出ている資料をすべて外して探し直す）。
    assert RunFileScope(method="mix", source_run_id="run").selected == []


def _rag_output(documents: str, trace: str) -> dict[str, Any]:
    output: dict[str, Any] = deepcopy(DEFAULT_OUTPUTS["rag_chat"])
    template = deepcopy(output["evidence"][0])
    output["trace_id"] = trace
    output["evidence"] = [
        {
            **deepcopy(template),
            "document_id": doc,
            "chunk_id": doc + ":1",
            "file_name": doc + ".txt",
        }
        for doc in documents
    ]
    return output


def _rag_chat(argument: Any) -> dict[str, Any]:
    selection = argument.file_selection
    if selection is None:
        return _rag_output("ABC", "trace-first")
    if selection.include:
        return _rag_output("".join(selection.include), "trace-only")
    kept = [doc for doc in "ABCD" if doc not in selection.exclude]
    return _rag_output("".join(dict.fromkeys([*selection.required, *kept])), "trace-scoped")


@pytest.fixture
def mcp(monkeypatch: MonkeyPatch) -> Iterator[FakeProductMcp]:
    fake = fake_product_mcp(
        monkeypatch,
        outputs={
            "rag_chat": _rag_chat,
            "rag_file_review_limits": {
                "schema_version": RAG_OUTPUT_SCHEMA_VERSION,
                "selection_limit": 2,
            },
        },
    )
    monkeypatch.setattr(get_settings(), "agent_tool_grounding_required", False)
    monkeypatch.setattr(builtin_runtime, "_active_policy", lambda: ToolPolicy())
    skill_registry.upsert_custom(
        AgentSkillDefinition(
            id=SKILL_ID,
            name=SKILL_ID,
            instructions="資料は rag_chat で調べる。",
            mcp_requirements=[
                SkillMcpRequirement(server_id="rag", tool_names=["rag_chat", "rag_read_document"])
            ],
        )
    )
    runtime_repository.create_agent(AgentProfile(id=AGENT_ID, name=AGENT_ID, skill_ids=[SKILL_ID]))
    try:
        yield fake
    finally:
        repository: Any = runtime_repository
        with repository._lock:  # noqa: SLF001 - テストの後始末
            for run_id in [
                run_id for run_id, run in repository._runs.items() if run.agent_id == AGENT_ID
            ]:
                repository._runs.pop(run_id)
        with contextlib.suppress(KeyError, ValueError):
            runtime_repository.delete_agent(AGENT_ID)
        with contextlib.suppress(KeyError, ValueError):
            skill_registry.remove(SKILL_ID)


def _script(monkeypatch: MonkeyPatch, *steps: Any) -> ScriptedModel:
    model = ScriptedModel(list(steps))
    monkeypatch.setattr(
        builtin_runtime,
        "resolve_model_target",
        lambda model_id="": ModelTarget(
            model_id=model_id or "test-model",
            endpoint="https://oci.example",
            project_ocid="",
            api_key="k",
        ),
    )
    monkeypatch.setattr(builtin_runtime, "model_factory", lambda _target: model)
    return model


def _ask(monkeypatch: MonkeyPatch, *steps: Any, **request: Any) -> tuple[RunState, ScriptedModel]:
    model = _script(monkeypatch, *steps)
    run = runtime_repository.create_builtin_run(
        RunCreateRequest(goal=QUESTION, agent_id=AGENT_ID, **request),
        created_by_user_uuid=USER_UUID,
    )
    anyio.run(builtin_runtime.execute_run, run.id)
    return runtime_repository.get_run(run.id), model


def _chat(call_id: str, **arguments: Any) -> list[Any]:
    return [function_call("rag__rag_chat", {"query": QUESTION, **arguments}, call_id=call_id)]


def _answer() -> list[Any]:
    return [assistant_message("合成の回答です。")]


def _resend(source: RunState, method: str, selected: str, excluded: str) -> dict[str, Any]:
    return {
        "thread_id": source.thread_id,
        "file_scope": {
            "method": method,
            "source_run_id": source.id,
            "selected": _documents(*selected),
            "excluded": _documents(*excluded),
        },
    }


def test_resend_scopes_every_rag_call_and_exclusions_stay_until_restored(
    monkeypatch: MonkeyPatch, mcp: FakeProductMcp
) -> None:
    first, model = _ask(monkeypatch, _chat("call-1"), _answer())
    assert first.status == RunStatus.COMPLETED
    # 範囲の引数はモデルに見せず、範囲の無い実行では送らない。
    tool = next(
        tool
        for tool in model.calls[0].tools
        if isinstance(tool, FunctionTool) and tool.name == "rag__rag_chat"
    )
    assert "file_selection" not in tool.params_json_schema["properties"]
    assert "file_selection" not in mcp.calls_of("rag_chat")[0]["arguments"]

    # 送り直し: 同じ質問の新しい実行。選んだ資料の中だけを探し、選ばなかった資料は会話で外す。
    resent, _ = _ask(
        monkeypatch,
        # モデルが範囲を渡しても使わない。外した資料・選んでいない資料は読ませない。
        _chat("call-2", file_selection={"include": ["C"]}),
        [function_call("rag__rag_read_document", {"document_id": "B"}, call_id="call-3")],
        [function_call("rag__rag_read_document", {"document_id": "A"}, call_id="call-4")],
        _answer(),
        **_resend(first, "only", "A", "BC"),
    )
    assert resent.status == RunStatus.COMPLETED
    assert (resent.goal, resent.thread_id, resent.thread_seq) == (QUESTION, first.thread_id, 2)
    assert mcp.calls_of("rag_chat")[1]["arguments"]["file_selection"] == {
        "include": ["A"],
        "exclude": ["B", "C"],
        "required": [],
    }
    [read] = mcp.calls_of("rag_read_document")
    assert read["arguments"]["document_id"] == "A"
    refused = next(
        step for step in resent.steps if step.tool_call and step.tool_call.trace_id == "call-3"
    )
    assert refused.tool_result is not None
    assert refused.tool_result.error_code == FILE_SCOPE_BLOCKED_CODE
    record = run_file_scope(resent.metadata)
    assert record is not None
    assert (record.method, record.excluded_count, record.root_run_id) == ("only", 2, first.id)
    assert [item.file_name for item in record.selected] == ["A.txt"]
    thread = runtime_repository.get_thread(first.thread_id or "", user_uuid=USER_UUID)
    assert [item.document_id for item in thread.excluded_documents] == ["B", "C"]

    # 同じ会話の次の質問にも、外した資料は使わない（選んだ資料の絞り込みは持ち越さない）。
    later, _ = _ask(monkeypatch, _chat("call-5"), _answer(), thread_id=first.thread_id)
    assert mcp.calls_of("rag_chat")[2]["arguments"]["file_selection"] == {
        "include": [],
        "exclude": ["B", "C"],
        "required": [],
    }
    later_scope = run_file_scope(later.metadata)
    assert later_scope is not None and later_scope.method is None

    # 戻した資料は、次に送る質問から使う（送った実行の範囲の写しは変えない）。
    remaining = runtime_repository.restore_thread_documents(
        first.thread_id or "", user_uuid=USER_UUID, document_ids=["B"]
    )
    assert [item.document_id for item in remaining] == ["C"]
    again, _ = _ask(monkeypatch, _chat("call-6"), _answer(), **_resend(later, "mix", "A", ""))
    assert mcp.calls_of("rag_chat")[3]["arguments"]["file_selection"] == {
        "include": [],
        "exclude": ["C"],
        "required": ["A"],
    }
    stored = run_file_scope(runtime_repository.get_run(later.id).metadata)
    assert stored is not None and [item.document_id for item in stored.excluded] == ["B", "C"]
    # すべて戻すと、次の質問は範囲なしに戻る。
    runtime_repository.restore_thread_documents(
        first.thread_id or "", user_uuid=USER_UUID, document_ids=["C"]
    )
    plain, _ = _ask(monkeypatch, _chat("call-7"), _answer(), thread_id=first.thread_id)
    assert "file_selection" not in mcp.calls_of("rag_chat")[4]["arguments"]
    assert run_file_scope(plain.metadata) is None
    # 送り直しの連なりは、最初の質問の実行にまとまる。
    again_scope = run_file_scope(again.metadata)
    assert again_scope is not None and again_scope.root_run_id == later.id


def test_resend_must_come_from_an_answer_of_the_same_conversation(
    monkeypatch: MonkeyPatch, mcp: FakeProductMcp
) -> None:
    first, _ = _ask(monkeypatch, _chat("call-1"), _answer())
    other, _ = _ask(monkeypatch, _chat("call-2"), _answer())
    scope = {
        "method": "only",
        "source_run_id": other.id,
        "selected": _documents("A"),
    }
    with pytest.raises(FileScopeError, match="資料を選んだ回答が見つかりません"):
        runtime_repository.create_builtin_run(
            RunCreateRequest(
                goal=QUESTION, agent_id=AGENT_ID, thread_id=first.thread_id, file_scope=scope
            ),
            created_by_user_uuid=USER_UUID,
        )
    with pytest.raises(FileScopeError):
        runtime_repository.create_builtin_run(
            RunCreateRequest(goal=QUESTION, agent_id=AGENT_ID, file_scope=scope),
            created_by_user_uuid=USER_UUID,
        )
    # 選んだ資料が、もう会話で外している資料だけなら送らない。
    _ask(monkeypatch, _chat("call-3"), _answer(), **_resend(first, "only", "A", "B"))
    stale = _resend(first, "only", "B", "")
    with pytest.raises(FileScopeError, match="回答に使う資料を選んでください"):
        runtime_repository.create_builtin_run(
            RunCreateRequest(goal=QUESTION, agent_id=AGENT_ID, **stale),
            created_by_user_uuid=USER_UUID,
        )
    assert len(runtime_repository.get_thread(first.thread_id or "", user_uuid=USER_UUID).runs) == 2


def test_question_outcome_follows_the_latest_rating_across_resends(
    monkeypatch: MonkeyPatch, mcp: FakeProductMcp
) -> None:
    first, _ = _ask(monkeypatch, _chat("call-1"), _answer())

    def outcome() -> str | None:
        return runtime_repository.get_run(first.id).file_review_outcome

    def rate(run: RunState, rating: FeedbackRating, reason: FeedbackReason | None = None) -> None:
        runtime_repository.set_run_feedback(
            run.id, RunFeedback(rating=rating, reason=reason, comment="合成のコメント")
        )

    assert outcome() is None
    rate(first, FeedbackRating.NOT_HELPFUL, FeedbackReason.INCOMPLETE)
    assert outcome() == "unresolved"
    # 理由とコメントは評価と一緒に残る。
    saved = runtime_repository.get_run(first.id).feedback
    assert saved is not None
    assert (saved.reason, saved.comment) == (FeedbackReason.INCOMPLETE, "合成のコメント")
    resent, _ = _ask(monkeypatch, _chat("call-2"), _answer(), **_resend(first, "only", "A", "B"))
    assert outcome() == "retried_unresolved"
    rate(resent, FeedbackRating.HELPFUL)
    assert outcome() == "retried_resolved"
    # 送り直した実行そのものには付けない（質問ごとに 1 つ）。
    assert runtime_repository.get_run(resent.id).file_review_outcome is None


def _review_run(documents: tuple[str, ...]) -> RunState:
    steps = [
        RunStep(
            id=f"task-{index}",
            run_id="run",
            status="completed",
            tool_call=ToolCall(name="rag__rag_chat", arguments={"query": "質問"}),
            tool_result=ToolResult(
                name="rag__rag_chat", success=True, output=_rag_output(ids, f"trace-{index}")
            ),
        )
        for index, ids in enumerate(documents)
    ]
    return RunState(id="run", agent_id="agent", goal="質問", status="completed", steps=steps)


@pytest.mark.asyncio
async def test_sheet_lists_the_documents_of_every_rag_call_that_the_viewer_can_read(
    monkeypatch: MonkeyPatch,
) -> None:
    run = _review_run(("AB", "BC"))
    monkeypatch.setattr(file_review, "unreadable_documents", lambda *args: {"C"})
    monkeypatch.setattr(file_review, "selection_limit", lambda *args: 5)
    view = await file_review.read_review(run, "owner")
    # 複数の検索の資料を 1 つの一覧にし（同じ根拠は 1 つ）、見られない資料は出さない。
    assert [hit["document_id"] for hit in view.citations] == ["A", "B"]
    assert all(hit["cited"] is False for hit in view.citations)
    assert view.selection_limit == 5
    # RAG から上限を読めないときは None（画面は予備の値で選ばせる）。
    monkeypatch.setattr(file_review, "selection_limit", lambda *args: None)
    assert (await file_review.read_review(run, "owner")).selection_limit is None


def test_selection_limit_is_read_from_rag_as_the_viewer(monkeypatch: MonkeyPatch) -> None:
    """上限は RAG の内部のツールから、画面を見ている利用者として読む（Agent は設定を持たない）。"""
    rag = fake_product_mcp(
        monkeypatch,
        outputs={
            "rag_file_review_limits": {
                "schema_version": RAG_OUTPUT_SCHEMA_VERSION,
                "selection_limit": 7,
            }
        },
    )
    run = RunState(id="run", agent_id="agent", goal="質問", status="completed")
    assert file_review.selection_limit(run, "viewer-1") == 7
    (call,) = rag.calls_of("rag_file_review_limits")
    assert call["arguments"] == {}
    assert (call["claims"]["sub"], call["claims"]["purpose"]) == ("viewer-1", "file_review")
    # 読めない・形の違う値は None（別の値で補わない）。
    rag.outputs["rag_file_review_limits"] = McpToolError("unavailable", "失敗", status=503)
    assert file_review.selection_limit(run, "viewer-1") is None
    rag.outputs["rag_file_review_limits"] = {
        "schema_version": RAG_OUTPUT_SCHEMA_VERSION,
        "selection_limit": 0,
    }
    assert file_review.selection_limit(run, "viewer-1") is None


THREAD_ID = "thread_" + "6057" * 8


@pytest.fixture
def rag_thread() -> Iterator[RunState]:
    """ローカルの利用者の会話に、RAG を使って答えた実行を直接置く（API のテスト用）。"""
    from app.features.agent.runtime import Artifact
    from app.security.domain import LOCAL_DEBUG_USER_UUID

    run = _review_run(("AB",)).model_copy(
        update={
            "id": "run-6057-api",
            "agent_id": "default",
            "runtime_id": "builtin",
            "thread_id": THREAD_ID,
            "thread_seq": 1,
            "created_by_user_uuid": LOCAL_DEBUG_USER_UUID,
            "thread_owner_user_uuid": LOCAL_DEBUG_USER_UUID,
            "artifacts": [Artifact(name="回答", kind="answer", content={"text": "合成の回答"})],
            "metadata": {"thread_excluded_documents": _documents("X", "Y")},
        }
    )
    repository: Any = runtime_repository
    with repository._lock:  # noqa: SLF001 - テスト用に Run を直接置く
        repository._runs[run.id] = run
    try:
        yield run
    finally:
        with repository._lock:  # noqa: SLF001
            repository._runs.pop(run.id, None)


def test_rag_answers_are_rated_first_and_keep_the_reason_added_later(rag_thread: RunState) -> None:
    from security_support import client

    url = f"/api/runs/{rag_thread.id}/feedback"
    # RAG を使った回答は、評価だけを先に保存できる（理由は面と同じ場所で後から足す）。
    voted = client.put(url, json={"rating": "not_helpful"})
    assert voted.status_code == 200, voted.text
    assert voted.json()["data"]["file_review_outcome"] == "unresolved"
    detailed = client.put(
        url, json={"rating": "not_helpful", "reason": "incomplete", "comment": " 合成のコメント "}
    )
    assert detailed.status_code == 200, detailed.text
    stored = runtime_repository.get_run(rag_thread.id).feedback
    assert stored is not None
    assert (stored.reason, stored.comment) == (FeedbackReason.INCOMPLETE, "合成のコメント")


def test_thread_shows_excluded_documents_and_the_owner_restores_them(
    rag_thread: RunState, monkeypatch: MonkeyPatch
) -> None:
    from security_support import client

    fake_product_mcp(monkeypatch)
    thread = client.get(f"/api/threads/{THREAD_ID}")
    assert thread.status_code == 200, thread.text
    assert thread.json()["data"]["excluded_documents"] == _documents("X", "Y")
    url = f"/api/threads/{THREAD_ID}/excluded-documents/restore"
    restored = client.post(url, json={"document_ids": ["X"]})
    assert restored.status_code == 200, restored.text
    assert restored.json()["data"] == _documents("Y")
    assert client.post(url, json={"document_ids": []}).status_code == 422
    missing = client.post(
        "/api/threads/thread_" + "0" * 32 + "/excluded-documents/restore",
        json={"document_ids": ["X"]},
    )
    assert missing.status_code == 404


def test_file_scope_rechecks_documents_missing_from_search_results(
    rag_thread: RunState, monkeypatch: MonkeyPatch
) -> None:
    from security_support import client

    rag = fake_product_mcp(monkeypatch)
    rag_thread.metadata["file_scope"] = {
        "method": "mix",
        "selected": _documents("selected", "visible"),
        "excluded": _documents("X", "Y"),
        "excluded_count": 2,
    }
    rag.unreadable_documents = {"selected", "Y"}
    url = f"/api/runs/{rag_thread.id}"
    for reply in (client.get(url), client.put(url + "/feedback", json={"rating": "helpful"})):
        assert reply.status_code == 200, reply.text
        metadata = reply.json()["data"]["metadata"]
        assert metadata["file_scope"]["selected"] == _documents("visible")
        assert metadata["file_scope"]["excluded"] == _documents("X")
        assert metadata["thread_excluded_documents"] == _documents("X")
        assert "selected.txt" not in reply.text and "Y.txt" not in reply.text

    # 応答だけを絞る。権限が戻れば当時の範囲をもう一度確認できる。
    rag.unreadable_documents = set()
    restored = client.get(url).json()["data"]["metadata"]
    assert restored["file_scope"]["selected"] == _documents("selected", "visible")
    assert restored["file_scope"]["excluded"] == _documents("X", "Y")


def test_restore_does_not_disclose_or_remove_hidden_exclusions(
    rag_thread: RunState, monkeypatch: MonkeyPatch
) -> None:
    from security_support import client

    rag = fake_product_mcp(monkeypatch)
    rag.unreadable_documents = {"Y"}
    url = f"/api/threads/{THREAD_ID}"
    thread = client.get(url)
    assert thread.status_code == 200 and "Y.txt" not in thread.text
    assert thread.json()["data"]["excluded_documents"] == _documents("X")
    assert len(rag.calls_of("rag_readable_documents")) == 1
    restored = client.post(url + "/excluded-documents/restore", json={"document_ids": ["X"]})
    assert restored.status_code == 200 and restored.json()["data"] == []
    rag.unreadable_documents = set()
    assert client.get(url).json()["data"]["excluded_documents"] == _documents("Y")


def test_resend_checks_the_selection_against_the_rag_limit(
    rag_thread: RunState, monkeypatch: MonkeyPatch
) -> None:
    from security_support import client

    body = {
        "goal": rag_thread.goal,
        "agent_id": "default",
        "thread_id": THREAD_ID,
        "file_scope": {
            "method": "only",
            "source_run_id": rag_thread.id,
            "selected": _documents("A", "B"),
        },
    }
    monkeypatch.setattr(file_review, "selection_limit", lambda *args: 1)
    over = client.post("/api/runs", json=body)
    assert over.status_code == 422, over.text
    assert "一度に選べる資料は 1 件までです。" in over.text
    # RAG から上限を読めないまま、選んだ資料を検索へ持ち越さない。
    monkeypatch.setattr(file_review, "selection_limit", lambda *args: None)
    unknown = client.post("/api/runs", json=body)
    assert unknown.status_code == 502, unknown.text
    # 利用者は予約の metadata で範囲を書けない。
    forged = client.post(
        "/api/runs",
        json={"goal": "質問", "agent_id": "default", "metadata": {"file_scope": {"excluded": []}}},
    )
    assert forged.status_code == 422, forged.text
    assert len(runtime_repository.get_thread(THREAD_ID, user_uuid=None, all_users=True).runs) == 1


def _selected(*document_ids: str, profile: str | None = "bv-a") -> dict[str, Any]:
    return {
        "file_scope": {
            "method": "only",
            "selected": _documents(*document_ids),
            "search_answer_profile_id": profile,
        }
    }


def test_selected_files_scope_the_first_question_and_its_profile(
    monkeypatch: MonkeyPatch, mcp: FakeProductMcp
) -> None:
    """Wiki 検索・Graph 検索で選んだファイルの質問（D-7188・#7352）。会話の最初の質問でも、選んだ
    ファイルと、選んだ画面のプロファイルの中だけを探す。"""
    run, model = _ask(
        monkeypatch,
        _chat("call-1", search_answer_profile_id="bv-other"),
        _answer(),
        **_selected("A", "B"),
    )
    assert run.status == RunStatus.COMPLETED
    [call] = mcp.calls_of("rag_chat")
    assert call["arguments"]["file_selection"] == {
        "include": ["A", "B"],
        "exclude": [],
        "required": [],
    }
    assert call["arguments"]["search_answer_profile_id"] == "bv-a"
    tool = next(
        tool
        for tool in model.calls[0].tools
        if isinstance(tool, FunctionTool) and tool.name == "rag__rag_chat"
    )
    assert "search_answer_profile_id" not in tool.params_json_schema["properties"]
    # 送り直しではないので、元の質問にまとめない。何も外さない。
    record = run_file_scope(run.metadata)
    assert record is not None and (record.root_run_id, record.excluded) == (None, [])
    # 続きの Run・再実行にも同じ範囲を掛ける。
    assert selected_files(run.metadata) == RunFileScope(
        method="only",
        selected=[ScopedDocument(document_id=key, file_name=f"{key}.txt") for key in "AB"],
        search_answer_profile_id="bv-a",
    )
    # 選ばない次の質問は、業務 Agent の範囲に戻る。
    _ask(monkeypatch, _chat("call-2"), _answer(), thread_id=run.thread_id)
    assert "file_selection" not in mcp.calls_of("rag_chat")[1]["arguments"]


def test_selected_files_do_not_widen_the_agent_scope() -> None:
    scopes = {"rag": AgentDataScope(profile_ids=["bv-a", "bv-b"], default_profile_id="bv-b")}
    assert narrowed_to_profile(scopes, "rag", "bv-a")["rag"].profile_ids == ["bv-a"]
    assert narrowed_to_profile(scopes, "rag", "bv-other") == scopes
    assert narrowed_to_profile({}, "rag", "bv-a")["rag"].profile_ids == ["bv-a"]


@pytest.mark.parametrize(
    "scope",
    [
        {"method": "mix", "selected": [{"document_id": "A"}]},
        {"method": "only", "selected": []},
        {
            "method": "only",
            "selected": [{"document_id": "A"}],
            "excluded": [{"document_id": "B"}],
        },
        {
            "method": "only",
            "selected": [{"document_id": "A"}],
            "source_run_id": "run_1",
            "search_answer_profile_id": "bv-a",
        },
    ],
)
def test_selected_files_reject_other_forms(scope: dict[str, Any]) -> None:
    with pytest.raises(ValidationError):
        RunFileScope.model_validate(scope)


def test_selected_files_are_checked_against_the_agent_scope_and_kept_on_replay(
    monkeypatch: MonkeyPatch, mcp: FakeProductMcp
) -> None:
    from security_support import client

    monkeypatch.setattr(file_review, "selection_limit", lambda *args: 5)
    monkeypatch.setattr(agent_router, "_schedule_builtin_run", lambda _run: None)
    body = {"goal": QUESTION, "agent_id": AGENT_ID, "draft": True, **_selected("A")}
    created = client.post("/api/runs", json=body)
    assert created.status_code == 200, created.text
    replayed = client.post(f"/api/runs/{created.json()['data']['id']}/replay")
    assert replayed.status_code == 200, replayed.text
    kept = selected_files(replayed.json()["data"]["metadata"])
    assert kept is not None and kept.search_answer_profile_id == "bv-a"

    agent = agent_router._control_plane_agent(AGENT_ID)
    scoped = {"rag": AgentDataScope(profile_ids=["bv-b"], default_profile_id="bv-b")}
    monkeypatch.setattr(
        agent_router,
        "_control_plane_agent",
        lambda _id: agent.model_copy(update={"data_scopes": scoped}),
    )
    refused = client.post("/api/runs", json=body)
    assert refused.status_code == 422, refused.text
    assert "この業務 Agent では使えません" in refused.text
