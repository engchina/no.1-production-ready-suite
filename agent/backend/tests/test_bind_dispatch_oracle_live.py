"""添付の確定まで別接続の dispatcher に実行を渡さない。"""

import os
from datetime import timedelta

import pytest
import test_runtime_checkpoint_oracle_live as checkpoints
from clock_support import RuntimeClock
from pr_system_settings.chat_attachments import ChatAttachmentError, ChatAttachmentReference
from pr_system_settings.chat_attachments.errors import attachment_not_found

from app.features.agent.runtime import AgentRuntimeOracleCheckpointRepository as Repository
from app.features.agent.runtime import RunCreateRequest, RunState, RunStatus

live_key = checkpoints.checkpoint_key
pytestmark = pytest.mark.skipif(
    os.getenv("AGENT_RUN_ORACLE_INTEGRATION") != "1", reason="実 Oracle の結合検査のみ"
)


@pytest.mark.parametrize("continued", [False, True], ids=["new", "continued"])
@pytest.mark.parametrize("outcome", ["bound", "missing", "timeout"])
def test_dispatch_waits_for_attachment(
    live_key: str, continued: bool, outcome: str, runtime_clock: RuntimeClock
) -> None:
    def load() -> Repository:
        return Repository(checkpoint_key=live_key)

    initial = load()
    previous = None
    if continued:
        first = initial.create_builtin_run(
            RunCreateRequest(goal="前の質問", agent_id="default"), created_by_user_uuid="reader"
        )
        initial.cancel_run(first.id)
        previous = first.thread_id

    def bind(run: RunState) -> None:
        # 保存後に別の接続が取りに来ても、会話への結び付けが終わるまでは取得できない。
        observer = load()
        assert observer.get_run(run.id).status == RunStatus.QUEUED
        assert observer.claim_control_plane_run("worker", lease_seconds=60) is None
        if outcome == "missing":
            raise attachment_not_found()
        if outcome == "timeout":
            runtime_clock.current += timedelta(seconds=61)
            assert observer.claim_control_plane_run("worker", lease_seconds=60) is None
            assert load().get_run(run.id).status == RunStatus.CANCELLED

    def create() -> RunState:
        return initial.create_builtin_run(
            RunCreateRequest(goal="添付の質問", agent_id="default", thread_id=previous),
            created_by_user_uuid="reader",
            attachments=[
                ChatAttachmentReference(attachment_id="file", kind="csv", file_name="a.csv")
            ],
            bind_attachments=bind,
        )

    if outcome == "missing":
        with pytest.raises(ChatAttachmentError):
            create()
    else:
        created = create()
        if outcome == "bound":
            claimed = load().claim_control_plane_run("worker", lease_seconds=60)
            assert claimed and claimed.id == created.id
            return
        assert created.status == RunStatus.CANCELLED

    assert load().claim_control_plane_run("worker", lease_seconds=60) is None
    [cancelled] = [run for run in load().list_runs() if run.attachments]
    assert cancelled.status == RunStatus.CANCELLED
