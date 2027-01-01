"""業務 Agent の編集・公開の要求に付ける版（#7584）。"""

from __future__ import annotations

from collections.abc import Mapping

from app.features.agent import router
from app.features.agent.runtime import AgentRuntimeRepositoryContract


def edit_headers(agent_id: str, headers: Mapping[str, str] | None = None) -> dict[str, str]:
    """今の下書きの版を `If-Match` に付ける（画面が最新を読んでから送るのと同じ）。"""
    # テストは router の repository を差し替えることがあるので、要求のたびに router から読む。
    repository: AgentRuntimeRepositoryContract = vars(router)["runtime_repository"]
    agent = next((item for item in repository.list_agents() if item.id == agent_id), None)
    etag = agent.etag if agent is not None else "missing"
    return {**(headers or {}), "If-Match": f'"{etag}"'}
