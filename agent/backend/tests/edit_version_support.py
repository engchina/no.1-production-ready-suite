"""編集・公開の要求に付ける版（#7584・#7588）。"""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any

from app.features.agent import router
from app.features.agent.runtime import AgentRuntimeRepositoryContract

MCP_CONNECTIONS = "/api/settings/mcp-connections"


def edit_headers(agent_id: str, headers: Mapping[str, str] | None = None) -> dict[str, str]:
    """今の下書きの版を `If-Match` に付ける（画面が最新を読んでから送るのと同じ）。"""
    # テストは router の repository を差し替えることがあるので、要求のたびに router から読む。
    repository: AgentRuntimeRepositoryContract = vars(router)["runtime_repository"]
    agent = next((item for item in repository.list_agents() if item.id == agent_id), None)
    etag = agent.etag if agent is not None else "missing"
    return {**(headers or {}), "If-Match": f'"{etag}"'}


def share_headers(agent_id: str, headers: Mapping[str, str] | None = None) -> dict[str, str]:
    """今の共有の申請の版を `If-Match` に付ける（承認・却下の画面と同じ）。"""
    repository: AgentRuntimeRepositoryContract = vars(router)["runtime_repository"]
    agent = next(item for item in repository.list_agents() if item.id == agent_id)
    return {**(headers or {}), "If-Match": f'"{agent.sharing_etag()}"'}


def latest_version(client: Any, url: str) -> dict[str, str]:
    """`url` の対象の今の版を付けたヘッダー（対象が無ければ、どの版とも合わない値）。"""
    listed = url.startswith(f"{MCP_CONNECTIONS}/")
    data = client.get(MCP_CONNECTIONS if listed else url).json()["data"] or {}
    if listed:
        server_id = url.rsplit("/", 1)[1]
        rows = data["connections"]
        data = next((row for row in rows if row["server_id"] == server_id), {})
    data = data.get("automation", data)
    return {"If-Match": f'"{data.get("etag", "missing")}"'}
