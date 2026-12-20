"""会話の再読込後も、同じ会話の過去ターンだけを順にモデルへ渡す。"""

import json
import os

import anyio
import pytest
import test_builtin_runtime as scripted
import test_runtime_checkpoint_oracle_live as checkpoints
from agents.testing import assistant_message
from test_builtin_runtime import AGENT_ID, USER_UUID, _script

from app.features.agent import builtin_runtime
from app.features.agent.runtime import (
    AgentRuntimeOracleCheckpointRepository as Repository,
)
from app.features.agent.runtime import (
    RunCreateRequest,
    RunStatus,
    get_runtime_repository,
    set_runtime_repository,
)

live_key = checkpoints.checkpoint_key
recorded_calls = scripted.calls

pytestmark = pytest.mark.skipif(
    os.getenv("AGENT_RUN_ORACLE_INTEGRATION") != "1",
    reason="実 Oracle の結合テストだけで実行する",
)


def test_follow_up_uses_only_its_persisted_thread_after_each_reload(
    live_key: str, recorded_calls: scripted._Calls, monkeypatch: pytest.MonkeyPatch
) -> None:
    original = get_runtime_repository()
    initial = Repository(checkpoint_key=live_key)
    initial.create_agent(next(agent for agent in original.list_agents() if agent.id == AGENT_ID))
    answers = ["合成回答甲", "別会話の回答", "合成回答乙", "合成回答丙"]
    model = _script(monkeypatch, *([assistant_message(answer)] for answer in answers))

    def turn(question: str, thread: str | None = None) -> tuple[str, str]:
        repo = Repository(checkpoint_key=live_key)
        set_runtime_repository(repo)
        run = repo.create_builtin_run(
            RunCreateRequest(goal=question, agent_id=AGENT_ID, thread_id=thread),
            created_by_user_uuid=USER_UUID,
        )
        anyio.run(builtin_runtime.execute_run, run.id)
        restored = Repository(checkpoint_key=live_key).get_run(run.id)
        assert restored.status == RunStatus.COMPLETED and restored.thread_id
        return restored.id, restored.thread_id

    try:
        first, thread = turn("合成質問甲")
        _, unrelated = turn("別会話の質問")
        second, _ = turn("合成質問乙", thread)
        third, _ = turn("合成質問丙", thread)
        assert unrelated != thread
        assert not recorded_calls.items
        assert len(model.calls) == 4
        assert model.calls[1].input == [{"role": "user", "content": "別会話の質問"}]
        content = json.dumps(model.calls[3].input, ensure_ascii=False)
        assert "別会話" not in content
        expected = ["合成質問甲", "合成回答甲", "合成質問乙", "合成回答乙", "合成質問丙"]
        assert all(content.count(value) == 1 for value in expected)
        assert sorted(expected, key=content.index) == expected
        history = Repository(checkpoint_key=live_key).get_thread(thread, user_uuid=USER_UUID)
        assert [item.id for item in history.runs] == [first, second, third]
    finally:
        set_runtime_repository(original)
