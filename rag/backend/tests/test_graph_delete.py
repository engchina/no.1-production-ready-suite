"""Graph の削除で消すものと残すもの、断る条件を確かめる（#7167）。

決定 D-7167（rag/docs/decisions/D-7167-graph-delete.md）を守る。
"""

import re
from unittest.mock import AsyncMock, MagicMock, Mock

import pytest

from app.api.routes import knowledge_graph_builds as api
from app.clients import graph_delete
from app.clients.graph_candidate_cleanup import CandidateUnconfirmed
from app.clients.graph_job_store import BuildConflict, GraphJobs
from app.clients.graph_retention import Retired
from app.rag import graph_retention
from app.security.permissions import GRAPH_PUBLISH, permission_for_route


def _build(
    key: str, state: str, name: str | None = "g", *, reclaimed: int = 0, deleted: int = 0
) -> dict[str, object]:
    return {
        "build_id": key,
        "state": state,
        "graph_name": name,
        "tenant_id_hash": None,
        "reclaimed": reclaimed,
        "deleted": deleted,
    }


def _jobs() -> MagicMock:
    jobs = MagicMock(spec=GraphJobs)
    jobs.conn, jobs.kb_id = Mock(), "A"
    return jobs


@pytest.mark.parametrize("state", ["QUEUED", "RUNNING", "CANCELLING"])
def test_running_build_blocks_deletion(monkeypatch: pytest.MonkeyPatch, state: str) -> None:
    execute = Mock()
    monkeypatch.setattr(graph_delete, "_execute", execute)
    monkeypatch.setattr(
        graph_delete,
        "_fetch_all",
        Mock(return_value=[_build("1", "PUBLISHED"), _build("2", state)]),
    )
    with pytest.raises(BuildConflict):
        graph_delete.delete_graph(_jobs())
    execute.assert_not_called()


def test_deletes_generated_data_and_keeps_history(monkeypatch: pytest.MonkeyPatch) -> None:
    execute = Mock()
    monkeypatch.setattr(graph_delete, "_execute", execute)
    monkeypatch.setattr(
        graph_delete,
        "_fetch_all",
        Mock(
            return_value=[
                _build("current", "PUBLISHED"),
                _build("deleted", "PUBLISHED", reclaimed=1, deleted=1),
                _build("failed", "FAILED"),
                _build("never", "FAILED", None),
                _build("review", "REVIEW"),
            ]
        ),
    )
    jobs = _jobs()
    targets = graph_delete.delete_graph(jobs)
    assert targets == [
        Retired("A", key, None, True, False) for key in ("current", "failed", "review")
    ]
    jobs._event.assert_called_once_with("current", "GRAPH_DELETED")
    jobs.cancel.assert_called_once_with("review")
    sql = [call.args[1] for call in execute.call_args_list]
    assert {m[1] for s in sql if (m := re.match(r"DELETE FROM (\w+)", s))} == {
        "rag_kb_graph_heads",
        "rag_kb_graph_nodes",
        "rag_kb_graph_edits",
    }
    assert all("knowledge_base_id=:kb" in s for s in sql)
    assert all(call.args[2] == {"kb": "A"} for call in execute.call_args_list)


async def test_route_reports_what_is_left(monkeypatch: pytest.MonkeyPatch) -> None:
    targets = [Retired("A", key, None, True, False) for key in ("1", "2")]
    client = Mock()
    client.return_value._run_transaction = AsyncMock(return_value=targets)
    monkeypatch.setattr(api, "OracleClient", client)
    run = Mock(side_effect=[CandidateUnconfirmed, None])
    monkeypatch.setattr(graph_retention, "_run", run)
    result = await api.delete_knowledge_graph("A")
    assert result.data is not None and result.data.remaining == 1
    assert run.call_count == 2


def test_deletion_needs_the_publish_permission() -> None:
    assert permission_for_route("DELETE", "/knowledge-bases/{knowledge_base_id}/graph") == (
        frozenset({GRAPH_PUBLISH})
    )
