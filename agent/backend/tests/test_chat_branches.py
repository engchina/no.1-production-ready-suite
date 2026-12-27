"""Agent のチャットの質問のやり直しと分岐（#7236）。

決定 D-7236（docs/decisions/D-7236-chat-question-retry-branches.md）を確かめる。
"""

from __future__ import annotations

import asyncio
from typing import Any, Literal

import pytest
import test_admin_operates_others
import test_chat_attachments
from checkpoint_support import CheckpointTable
from pr_system_settings.auth.visibility import OTHERS_CONTENT_FORBIDDEN_MESSAGE
from security_support import client, login
from test_admin_operates_others import People
from test_chat_attachments import Setup, _Principal

from app.features.agent.chat_attachments import thread_attachment_toolset
from app.features.agent.confirmation import (
    RESPONSE_METADATA_KEY,
    ConfirmationRequest,
    item_from_arguments,
)
from app.features.agent.file_scope import run_file_scope
from app.features.agent.runtime import (
    AgentProfile,
    AgentRuntimeOracleCheckpointRepository,
    AgentRuntimeRepository,
    FileScopeError,
    RunCreateRequest,
    RunState,
    ThreadData,
    ThreadNotFoundError,
    ThreadTurnError,
    reserved_run_metadata_keys,
    runtime_repository,
)

# ほかのテストの fixture を使う。
people = test_admin_operates_others.people
setup = test_chat_attachments.setup

AGENT_ID = "agent-branches-7236"
USER = "user-branches"


@pytest.fixture
def repository() -> AgentRuntimeRepository:
    repository = AgentRuntimeRepository()
    repository.create_agent(AgentProfile(id=AGENT_ID, name="Agent A", instructions="合成の指示"))
    return repository


def _ask(
    repository: AgentRuntimeRepository,
    goal: str,
    after: RunState | None = None,
    *,
    answer: bool = True,
    **request: Any,
) -> RunState:
    """`after` の後に質問を付けて答える（無ければ新しい会話）。"""
    if after is not None:
        request = {"thread_id": after.thread_id, "parent_run_id": after.id, **request}
    run = repository.create_builtin_run(
        RunCreateRequest(goal=goal, agent_id=AGENT_ID, **request), created_by_user_uuid=USER
    )
    if answer:
        assert repository.begin_builtin_run(run.id) is not None
        repository.save_support_task(
            run.id,
            {"thread_id": run.thread_id, "owner_user_uuid": USER, "known_facts": [goal]},
        )
        repository.complete_builtin_run(run.id, f"{goal} の回答")
    return repository.get_run(run.id)


def _retry_first(repository: AgentRuntimeRepository, goal: str, run: RunState) -> RunState:
    return _ask(repository, goal, thread_id=run.thread_id, parent_run_id="root")


def _open(
    repository: AgentRuntimeRepository, run: RunState, run_id: str | None = None
) -> ThreadData:
    return repository.get_thread(run.thread_id or "", user_uuid=USER, run_id=run_id)


def _goals(thread: ThreadData) -> list[str]:
    return [run.goal for run in thread.runs]


def _three(repository: AgentRuntimeRepository) -> tuple[RunState, RunState, RunState]:
    first = _ask(repository, "質問 1")
    second = _ask(repository, "質問 2", first)
    return first, second, _ask(repository, "質問 3", second)


def test_retry_uses_only_the_runs_before_the_question(repository: AgentRuntimeRepository) -> None:
    """1 つ目からやり直すと 2・3 つ目が文脈・支援タスクに入らず、元の分岐は戻って続けられる。"""
    first, _second, third = _three(repository)
    retried = _retry_first(repository, "質問 1 の直し", first)

    assert retried.thread_id == first.thread_id
    assert repository.thread_history(retried.id) == []
    assert repository.thread_previous_runs(retried.id) == []
    assert repository.support_task_context(retried.id)[0] == "質問 1 の直し"
    shown = _open(repository, first)
    assert _goals(shown) == ["質問 1 の直し"]
    assert shown.branches[retried.id].previous_run_id == first.id
    assert shown.branches[retried.id].next_run_id is None

    # 親を指定しない続き（MCP の続きの質問）は、最後に使った分岐に付く。
    follow = _ask(repository, "直しの続き", thread_id=first.thread_id)
    assert [run.id for run in repository.thread_previous_runs(follow.id)] == [retried.id]
    goal, state = repository.support_task_context(follow.id)
    assert goal == "質問 1 の直し"
    assert state is not None and state["known_facts"] == ["質問 1 の直し"]

    # 元の分岐に戻って続けると、その分岐の往復だけが入る。
    back = repository.select_thread_branch(first.thread_id or "", first.id, user_uuid=USER)
    assert _goals(back) == ["質問 1", "質問 2", "質問 3"]
    assert back.branches[first.id].next_run_id == retried.id
    fourth = _ask(repository, "質問 4", thread_id=first.thread_id)
    history = str(repository.thread_history(fourth.id))
    assert all(goal in history for goal in ("質問 1", "質問 2", "質問 3"))
    assert "直し" not in history
    assert fourth.thread_parent_run_id == third.id
    # 会話の一覧は 1 件のまま。名前は会話の最初の質問。
    [summary] = repository.list_threads(user_uuid=USER)
    assert (summary.title, summary.run_count) == ("質問 1", 6)


def test_selected_branch_stays_until_another_question(repository: AgentRuntimeRepository) -> None:
    """選んだ分岐は開き直しても残り、`run_id` で開くだけでは変わらない。"""
    first, second, third = _three(repository)
    _ask(repository, "質問 2 の直し", first)
    thread_id = first.thread_id or ""

    assert _goals(_open(repository, first)) == ["質問 1", "質問 2 の直し"]
    assert _goals(_open(repository, first, second.id)) == ["質問 1", "質問 2", "質問 3"]
    assert _goals(_open(repository, first)) == ["質問 1", "質問 2 の直し"]
    repository.select_thread_branch(thread_id, second.id, user_uuid=USER)
    assert _goals(_open(repository, first)) == ["質問 1", "質問 2", "質問 3"]

    # 別のタブが、選ぶ前に開いた分岐へ送った質問は、その分岐に付く（最後に使った分岐になる）。
    late = _ask(repository, "別のタブの質問", second)
    shown = _open(repository, first)
    assert _goals(shown) == ["質問 1", "質問 2", "別のタブの質問"]
    assert shown.branches[late.id].previous_run_id == third.id


def test_unknown_parent_and_other_users_are_rejected(repository: AgentRuntimeRepository) -> None:
    first, *_ = _three(repository)
    other = _ask(repository, "別の会話の質問")
    thread_id = first.thread_id or ""
    with pytest.raises(ThreadTurnError):
        _ask(repository, "質問", thread_id=thread_id, parent_run_id=other.id)
    with pytest.raises(ThreadTurnError):
        repository.select_thread_branch(thread_id, other.id, user_uuid=USER)
    with pytest.raises(ThreadNotFoundError):
        repository.select_thread_branch(thread_id, first.id, user_uuid="user-other")
    assert len(_open(repository, first).runs) == 3
    assert reserved_run_metadata_keys({"thread_selection": 1, "branch_excluded_documents": 1}) == [
        "branch_excluded_documents",
        "thread_selection",
    ]


def _documents(*ids: str) -> list[dict[str, str]]:
    return [{"document_id": item, "file_name": f"{item}.txt"} for item in ids]


def test_excluded_documents_stay_in_the_branch(repository: AgentRuntimeRepository) -> None:
    """外した資料・戻した資料は、その分岐の続きにだけ引き継ぐ。"""
    first = _ask(repository, "質問 1")
    scope = {
        "method": "only",
        "source_run_id": first.id,
        "selected": _documents("A"),
        "excluded": _documents("B", "C"),
    }
    resent = _ask(repository, "質問 1", first, file_scope=scope)
    assert [item.document_id for item in _open(repository, first).excluded_documents] == ["B", "C"]

    retried = _ask(repository, "質問 2", first)
    assert run_file_scope(retried.metadata) is None
    assert _open(repository, first).excluded_documents == []
    # ほかの分岐の回答の資料は選び直せない。
    with pytest.raises(FileScopeError):
        _ask(repository, "質問", retried, file_scope={**scope, "source_run_id": resent.id})

    remaining = repository.restore_thread_documents(
        first.thread_id or "", user_uuid=USER, document_ids=["B"], run_id=resent.id
    )
    assert [item.document_id for item in remaining] == ["C"]
    follow = _ask(repository, "続き", resent)
    kept = run_file_scope(follow.metadata)
    assert kept is not None and [item.document_id for item in kept.excluded] == ["C"]


def _confirmation(source: Literal["rag"]) -> ConfirmationRequest:
    return ConfirmationRequest(
        source=source,
        call_id="call-1",
        items=[item_from_arguments({"question": "どの期間ですか？", "options": []})],
    )


def test_confirmation_is_answered_and_withdrawn_in_its_branch(
    repository: AgentRuntimeRepository,
) -> None:
    """確認の答えは確認を出した分岐に付き、「やめる」はその往復だけを外す。"""
    first = _ask(repository, "質問 1")
    asked = _ask(repository, "質問 2", first)
    confirmation = _confirmation("rag")
    with repository._lock:
        repository._runs[asked.id].confirmations.append(confirmation)
    retried = _ask(repository, "質問 2 の直し", first)
    # ほかの分岐の質問は、確認を古くしない。
    assert repository.get_run(asked.id).confirmations[0].status == "pending"

    outcome = repository.decide_confirmation(asked.id, confirmation.id, action="skip")
    assert outcome.next_run is not None
    answer = repository.get_run(outcome.next_run.id)
    assert answer.thread_parent_run_id == asked.id
    assert answer.metadata[RESPONSE_METADATA_KEY]["question_run_id"] == asked.id
    assert [run.id for run in repository.thread_previous_runs(answer.id)] == [first.id, asked.id]

    # 答えの往復で出た確認をやめると、質問からの往復だけが外れ、直した分岐は残る。
    assert repository.begin_builtin_run(answer.id) is not None
    repository.complete_builtin_run(answer.id, "確認の回答")
    again = _confirmation("rag")
    with repository._lock:
        repository._runs[answer.id].confirmations.append(again)
    repository.decide_confirmation(answer.id, again.id, action="cancel")
    shown = _open(repository, first)
    assert [run.id for run in shown.runs] == [first.id, retried.id]
    assert shown.branches == {}


def test_runs_before_branches_are_one_line(repository: AgentRuntimeRepository) -> None:
    """親の無い既存の Run は 1 本の並びとして読み、続けることもやり直すこともできる。"""
    runs = _three(repository)
    with repository._lock:
        for run in runs:
            stored = repository._runs[run.id]
            stored.thread_parent_run_id = None
            stored.metadata.pop("branch_excluded_documents", None)
        repository._runs[runs[0].id].metadata["thread_excluded_documents"] = _documents("X")
    shown = _open(repository, runs[0])
    assert _goals(shown) == ["質問 1", "質問 2", "質問 3"]
    assert [item.document_id for item in shown.excluded_documents] == ["X"]
    follow = _ask(repository, "質問 4", thread_id=runs[0].thread_id)
    assert len(repository.thread_previous_runs(follow.id)) == 3
    retried = _ask(repository, "質問 3 の直し", runs[1])
    assert [run.id for run in repository.thread_previous_runs(retried.id)] == [
        run.id for run in runs[:2]
    ]


def test_branch_is_shared_between_processes() -> None:
    """別のプロセスが足した質問をそろえてから、分岐を選ぶ・質問を付ける。"""
    table = CheckpointTable()
    web: Any = AgentRuntimeOracleCheckpointRepository(connect_factory=table.connect)
    web.create_agent(AgentProfile(id=AGENT_ID, name="Agent A", instructions="合成の指示"))
    first = _ask(web, "質問 1", answer=False)
    web.cancel_run(first.id)
    other: Any = AgentRuntimeOracleCheckpointRepository(connect_factory=table.connect)
    second = _ask(
        other, "質問 1 の直し", thread_id=first.thread_id, parent_run_id="root", answer=False
    )
    shown = web.select_thread_branch(first.thread_id, first.id, user_uuid=USER)
    assert _goals(shown) == ["質問 1"]
    assert shown.branches[first.id].next_run_id == second.id
    reopened: Any = AgentRuntimeOracleCheckpointRepository(connect_factory=table.connect)
    assert _goals(_open(reopened, first)) == ["質問 1"]


def test_attachments_of_other_branches_are_not_read(setup: Setup) -> None:
    principal = _Principal(setup.alice)

    def send(name: str, **request: Any) -> RunState:
        item = asyncio.run(
            setup.service.upload(principal, file_name=name, data=b"code,value\nA,1\n")
        )
        references = setup.service.prepare_attachments(
            principal, [item.attachment_id], conversation_id=request.get("thread_id")
        )
        run = runtime_repository.create_builtin_run(
            RunCreateRequest(goal="合成の質問", agent_id=setup.agent_id, **request),
            created_by_user_uuid=setup.alice,
            attachments=references,
        )
        setup.service.bind_references(
            references, conversation_id=run.thread_id or "", owner_user_uuid=setup.alice
        )
        return run

    first = send("a.csv")
    retried = send("b.csv", thread_id=first.thread_id, parent_run_id="root")
    follow = send("c.csv", thread_id=first.thread_id, parent_run_id=retried.id)
    only = runtime_repository.thread_attachment_ids(follow.id)
    assert only == {item.attachment_id for run in (retried, follow) for item in run.attachments}
    toolset = thread_attachment_toolset(first.thread_id, only=only)
    assert toolset is not None
    index = "\n".join(toolset.index_lines())
    assert "b.csv" in index and "c.csv" in index and "a.csv" not in index


def test_only_the_owner_retries_and_selects_branches(people: People) -> None:
    """持ち主でない利用者（404）・system_admin（403）は、やり直しも分岐の選択もできない。"""
    alice, bob = login(people.alice_login), login(people.bob_login)
    admin = login(people.admin_login)

    def send(headers: dict[str, str], goal: str, **body: Any) -> Any:
        return client.post(
            "/api/runs", json={"goal": goal, "agent_id": people.agent_id, **body}, headers=headers
        )

    first = send(alice, "質問 1").json()["data"]
    thread_id = first["thread_id"]
    retry = {"thread_id": thread_id, "parent_run_id": "root"}
    denied = send(admin, "横取り", **retry)
    assert denied.status_code == 403 and OTHERS_CONTENT_FORBIDDEN_MESSAGE in denied.text
    assert send(bob, "横取り", **retry).status_code == 404
    unknown = send(alice, "質問", thread_id=thread_id, parent_run_id="run_unknown")
    assert unknown.status_code == 409, unknown.text
    assert "thread_turn_not_found" in unknown.text

    second = send(alice, "質問 1 の直し", **retry)
    assert second.status_code == 200, second.text
    url, body = f"/api/threads/{thread_id}/branch", {"run_id": first["id"]}
    assert client.post(url, json=body, headers=admin).status_code == 403
    assert client.post(url, json=body, headers=bob).status_code == 404

    # system_admin は、保存を変えずにほかの分岐を見られる。
    seen = client.get(f"/api/threads/{thread_id}", params=body, headers=admin).json()["data"]
    assert [run["goal"] for run in seen["runs"]] == ["質問 1"]
    own = client.get(f"/api/threads/{thread_id}", headers=alice).json()["data"]
    assert [run["goal"] for run in own["runs"]] == ["質問 1 の直し"]
    assert own["branches"] == {
        second.json()["data"]["id"]: {"previous_run_id": first["id"], "next_run_id": None}
    }
    selected = client.post(url, json=body, headers=alice)
    assert selected.status_code == 200, selected.text
    assert [run["goal"] for run in selected.json()["data"]["runs"]] == ["質問 1"]
    missing = client.post(url, json={"run_id": "run_unknown"}, headers=alice)
    assert missing.status_code == 409
