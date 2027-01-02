"""同じ会話の続きが別の接続から届いたとき、質問・回答・順番を再読して検査する。"""

from __future__ import annotations

import os
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from threading import Barrier
from uuid import uuid4

import pytest
import test_runtime_checkpoint_oracle_live as checkpoints
from clock_support import RuntimeClock

from app.features.agent.data_scope import thread_profiles
from app.features.agent.runtime import (
    AgentProfile,
    RunAlreadySubmittedError,
    RunCreateRequest,
    RunState,
    RunStatus,
    ThreadBusyError,
    ThreadKindMismatchError,
    ThreadNotFoundError,
    run_answer_text,
)
from app.features.agent.runtime import AgentRuntimeOracleCheckpointRepository as Repository

live_key = checkpoints.checkpoint_key
pytestmark = pytest.mark.skipif(
    os.getenv("AGENT_RUN_ORACLE_INTEGRATION") != "1", reason="実 Oracle の結合検査のみ"
)


def _finish(repo: Repository, run: RunState, answer: str) -> None:
    assert repo.begin_builtin_run(run.id) is not None
    assert repo.complete_builtin_run(run.id, answer).status == RunStatus.COMPLETED


@dataclass
class Thread:
    key: str
    tid: str
    owner: str
    first: RunState

    def load(self) -> Repository:
        return Repository(checkpoint_key=self.key)

    def history(self) -> list[RunState]:
        return self.load().get_thread(self.tid, user_uuid=self.owner).runs

    def add(
        self,
        repo: Repository,
        goal: str,
        *,
        owner: str | None = None,
        agent_id: str = "default",
        draft: bool = False,
    ) -> RunState:
        return repo.create_builtin_run(
            RunCreateRequest(goal=goal, agent_id=agent_id, thread_id=self.tid, draft=draft),
            created_by_user_uuid=owner or self.owner,
        )

    def pair(self, first: str = "質問A", second: str = "質問B") -> tuple[RunState, RunState]:
        workers = [self.load(), self.load()]
        ready = Barrier(2, timeout=15)

        def submit(idx: int) -> RunState:
            ready.wait()
            return self.add(workers[idx], (first, second)[idx])

        with ThreadPoolExecutor(max_workers=2) as pool:
            runs = list(pool.map(submit, [0, 1]))
        assert [r.goal for r in runs] == [first, second]
        older, newer = sorted(runs, key=lambda r: r.thread_seq or 0)
        assert older.id != newer.id
        assert (older.thread_seq, newer.thread_seq) == (2, 3)
        return older, newer


def _start(key: str, owner: str = "owner", *, draft: bool = False) -> Thread:
    repo = Repository(checkpoint_key=key)
    run = repo.create_builtin_run(
        RunCreateRequest(goal="最初の質問", agent_id="default", draft=draft),
        created_by_user_uuid=owner,
    )
    assert run.thread_id and run.thread_seq == 1
    _finish(repo, run, "最初の回答")
    return Thread(key, run.thread_id, owner, run)


@pytest.fixture
def conversation(live_key: str) -> Thread:
    return _start(live_key)


def test_reverse_completion_keeps_question_answer_pairs(conversation: Thread) -> None:
    older, newer = conversation.pair()
    _finish(conversation.load(), newer, "後の回答")
    _finish(conversation.load(), older, "前の回答")
    assert [(r.thread_seq, r.goal, run_answer_text(r)) for r in conversation.history()] == [
        (1, "最初の質問", "最初の回答"),
        (2, older.goal, "前の回答"),
        (3, newer.goal, "後の回答"),
    ]
    repo = conversation.load()
    last = conversation.add(repo, "続き")
    assert last.thread_seq == 4
    assert [
        (part.text("question"), part.text("answer")) for part in repo.thread_history(last.id)
    ] == [("最初の質問", "最初の回答"), (older.goal, "前の回答"), (newer.goal, "後の回答")]
    assert [r.id for r in repo.thread_previous_runs(older.id)] == [conversation.first.id]


def test_same_text_does_not_merge_distinct_requests(conversation: Thread) -> None:
    older, newer = conversation.pair("同じ質問", "同じ質問")
    _finish(conversation.load(), older, "回答A")
    _finish(conversation.load(), newer, "回答B")
    assert [(r.id, run_answer_text(r)) for r in conversation.history()[1:]] == [
        (older.id, "回答A"),
        (newer.id, "回答B"),
    ]


def test_two_connections_fix_one_profile_for_the_conversation(conversation: Thread) -> None:
    """同じ会話の 2 つの質問が別の接続で同時に固定しても、プロファイルは 1 つ（D-7716）。"""
    runs = conversation.pair()
    workers = [conversation.load(), conversation.load()]
    ready = Barrier(2, timeout=15)

    def bind(idx: int) -> str:
        ready.wait()
        return workers[idx].bind_thread_profile(runs[idx].id, "rag", f"profile-{idx}")

    with ThreadPoolExecutor(max_workers=2) as pool:
        fixed = set(pool.map(bind, [0, 1]))
    assert len(fixed) == 1
    # 続きの質問にも写す。
    last = conversation.add(conversation.load(), "続き")
    assert thread_profiles(last.metadata) == {"rag": fixed.pop()}


def test_same_submission_from_two_connections_creates_one_run(conversation: Thread) -> None:
    """同じ送信が別の接続から同時に届いても、Run は 1 つ（#7603）。"""
    request = RunCreateRequest(
        goal="続き", agent_id="default", thread_id=conversation.tid, client_request_id=uuid4()
    )
    workers = [conversation.load(), conversation.load()]
    ready = Barrier(2, timeout=15)

    def submit(repo: Repository) -> tuple[bool, str]:
        ready.wait()
        try:
            run = repo.create_builtin_run(request, created_by_user_uuid=conversation.owner)
        except RunAlreadySubmittedError as exc:
            return False, exc.run.id
        return True, run.id

    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(submit, workers))
    assert sorted(created for created, _ in results) == [False, True]
    assert results[0][1] == results[1][1]
    assert [r.id for r in conversation.history()] == [conversation.first.id, results[0][1]]


@pytest.mark.parametrize("state", ["queued", "cancelled", "failed"])
def test_unanswered_turn_never_becomes_model_input(conversation: Thread, state: str) -> None:
    older, newer = conversation.pair()
    repo = conversation.load()
    if state == "cancelled":
        repo.cancel_run(older.id)
    elif state == "failed":
        assert repo.begin_builtin_run(older.id)
        repo.fail_builtin_run(older.id, code="synthetic", detail="処理の失敗")
    _finish(conversation.load(), newer, "残る回答")
    repo = conversation.load()
    last = conversation.add(repo, "確認")
    assert last.thread_seq == 4
    assert repo.get_run(older.id).status.value == state
    assert [t.text("question") for t in repo.thread_history(last.id)] == ["最初の質問", newer.goal]
    assert [r.id for r in repo.thread_previous_runs(last.id)] == [conversation.first.id, newer.id]


@pytest.mark.parametrize("invalid", ["peer", "other-agent", "draft", "published"])
def test_rejected_parallel_request_does_not_consume_sequence(live_key: str, invalid: str) -> None:
    draft = invalid == "published"
    conversation = _start(live_key, draft=draft)
    if invalid == "other-agent":
        conversation.load().create_agent(AgentProfile(id="other", name="別の業務"))
    ready = Barrier(2, timeout=15)
    valid, other = conversation.load(), conversation.load()

    def rejected() -> None:
        ready.wait()
        expected = (
            ThreadKindMismatchError if invalid in {"published", "draft"} else ThreadNotFoundError
        )
        with pytest.raises(expected):
            conversation.add(
                other,
                "不許可",
                owner="peer" if invalid == "peer" else None,
                agent_id="other" if invalid == "other-agent" else "default",
                draft=invalid == "draft",
            )

    with ThreadPoolExecutor(max_workers=1) as pool:
        future = pool.submit(rejected)
        ready.wait()
        accepted = conversation.add(valid, "許可", draft=draft)
        future.result()
    following = conversation.add(other, "続き", draft=draft)
    assert [(r.id, r.thread_seq) for r in conversation.history()] == [
        (conversation.first.id, 1),
        (accepted.id, 2),
        (following.id, 3),
    ]


def test_backward_clock_preserves_thread_sequence(
    conversation: Thread, runtime_clock: RuntimeClock
) -> None:
    stale = conversation.load()
    older, newer = conversation.pair()
    runtime_clock.rewind(60)
    last = conversation.add(stale, "時計の巻き戻り後")
    assert last.created_at < older.created_at
    assert [r.id for r in conversation.history()] == [
        conversation.first.id,
        older.id,
        newer.id,
        last.id,
    ]


def test_crossed_followups_do_not_leak_to_other_thread(conversation: Thread) -> None:
    other = _start(conversation.key)
    left, right = conversation.load(), conversation.load()
    a = conversation.add(left, "会話A")
    b = other.add(right, "会話B")
    _finish(conversation.load(), a, "回答A")
    _finish(other.load(), b, "回答B")
    next_a = conversation.add(right, "続きA")
    next_b = other.add(left, "続きB")
    assert [run.id for run in right.thread_previous_runs(next_a.id)] == [
        conversation.first.id,
        a.id,
    ]
    assert [run.id for run in left.thread_previous_runs(next_b.id)] == [other.first.id, b.id]


def test_renamed_thread_keeps_title_after_stale_followup(conversation: Thread) -> None:
    stale = conversation.load()
    conversation.load().rename_thread(
        conversation.tid, user_uuid=conversation.owner, title="変更後の名前"
    )
    conversation.add(stale, "続き")
    [summary] = conversation.load().list_threads(user_uuid=conversation.owner)
    assert summary.title == "変更後の名前"


def test_deleted_thread_refuses_stale_followup(conversation: Thread) -> None:
    stale = conversation.load()
    conversation.load().delete_thread(conversation.tid, user_uuid=conversation.owner)
    with pytest.raises(ThreadNotFoundError):
        conversation.add(stale, "続き")
    assert conversation.load().list_threads(user_uuid=conversation.owner) == []
    assert conversation.load().get_run(conversation.first.id).thread_id is None


def test_stale_deleter_rechecks_new_pending_run(conversation: Thread) -> None:
    stale = conversation.load()
    pending = conversation.add(conversation.load(), "処理中")
    with pytest.raises(ThreadBusyError):
        stale.delete_thread(conversation.tid, user_uuid=conversation.owner)
    assert [run.id for run in conversation.history()] == [conversation.first.id, pending.id]


def test_stale_deleter_detaches_all_completed_followups(conversation: Thread) -> None:
    stale = conversation.load()
    pending = conversation.add(conversation.load(), "続き")
    _finish(conversation.load(), pending, "回答")
    stale.delete_thread(conversation.tid, user_uuid=conversation.owner)
    saved = conversation.load()
    assert saved.list_threads(user_uuid=conversation.owner) == []
    assert saved.get_run(pending.id).thread_id is None
    assert run_answer_text(saved.get_run(pending.id)) == "回答"
