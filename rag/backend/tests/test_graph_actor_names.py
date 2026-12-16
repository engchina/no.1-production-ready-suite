"""構築履歴の作成者 UUID を公開せず、表示名だけを返す。"""

from datetime import UTC, datetime

import pytest

from app.api.routes import knowledge_graph_builds as api
from app.schemas.graph_jobs import GraphBuild


@pytest.mark.asyncio
async def test_history_names(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(api, "user_display_names", lambda ids: {"actor": "合成の管理者"})
    items = [
        GraphBuild(
            build_id="build",
            state="QUEUED",
            config_revision=1,
            attempt=0,
            actor_uuid=value,
            created_at=datetime.now(UTC),
            started_at=None,
            finished_at=None,
            error_code=None,
            actual_amount=None,
            currency=None,
        )
        for value in ("actor", "deleted")
    ]
    await api._display_names(items)
    assert [row.actor_display_name for row in items] == ["合成の管理者", None]
    assert all("actor_uuid" not in row.model_dump() for row in items)
    assert items[0].actor_uuid == "actor"
