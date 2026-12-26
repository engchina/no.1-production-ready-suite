"""業務ガイドの公開の履歴の上限（#2356）を、実 Oracle AI Database で確かめる。

公開・前の版に戻すと同じ transaction で、直近の 5 版
（``RAG_SUPPORT_GUIDE_MAX_PUBLISHED_REVISIONS``）を超えた古い版を消し、版の番号は振り直さない。
未到達なら oracle_db fixture が skip する。作ったガイドはテストの中で削除する（版は FK の
ON DELETE CASCADE で消える）。
"""

from __future__ import annotations

from typing import Any
from uuid import uuid4

import pytest

from app.clients.oracle import OracleClient
from app.clients.support_guide_store import (
    SupportGuideNotFoundError,
    SupportGuideStore,
    unpublish_archived_guides_sql,
)
from app.schemas.support_guide import SupportGuideContent
from tests import _oracle_test_db


def _content(title: str) -> SupportGuideContent:
    return SupportGuideContent.model_validate(
        {
            "title": title,
            "when_to_use": "手順 A を知りたいとき。",
            "steps": [{"id": "s1", "instruction": "手順 1"}],
        }
    )


def _delete_guide(guide_id: str) -> None:
    with _oracle_test_db._schema_connection() as connection:
        cursor = connection.cursor()
        cursor.execute("DELETE FROM rag_support_guides WHERE guide_id = :g", {"g": guide_id})
        connection.commit()


@pytest.mark.usefixtures("oracle_db")
async def test_publish_keeps_only_latest_revisions_on_real_oracle() -> None:
    oracle = OracleClient()
    profile = await oracle.ensure_default_search_answer_profile()
    store = SupportGuideStore(oracle)
    guide_id = await store.create_guide(profile.id, _content("ガイド A"), user=None)
    try:
        for index in range(1, 7):
            revision = await store.publish(
                profile.id, guide_id, _content(f"ガイド A の版 {index}"), base_revision=1, user=None
            )
            assert revision == index
        revisions = [item.revision for item in await store.list_revisions(guide_id)]
        assert revisions == [6, 5, 4, 3, 2]
        with pytest.raises(SupportGuideNotFoundError):
            await store.get_revision(guide_id, 1)

        # 前の版に戻すのも新しい版の公開。戻した元の版の番号は記録に残り、古い版から消す。
        target = await store.get_revision(guide_id, 2)
        rolled = await store.publish(
            profile.id, guide_id, target.content, base_revision=1, user=None, rollback_from=2
        )
        assert rolled == 7
        summary, _ = await store.get_guide(profile.id, guide_id)
        assert summary.published_revision == 7
        listed = await store.list_revisions(guide_id)
        assert [item.revision for item in listed] == [7, 6, 5, 4, 3]
        assert listed[0].rollback_from == 2
    finally:
        _delete_guide(guide_id)


@pytest.mark.usefixtures("oracle_db")
async def test_list_guides_is_in_natural_title_order_on_real_oracle() -> None:
    """業務ガイドの一覧は題名の自然順（更新日時の順にしない。#2765）。"""
    oracle = OracleClient()
    profile = await oracle.ensure_default_search_answer_profile()
    store = SupportGuideStore(oracle)
    tag = uuid4().hex[:8]
    titles = [f"並び {tag} 1", f"並び {tag} 2", f"並び {tag} 10"]
    # 名前と逆の順で作り、最後に作ったものが先頭に来ないことを確かめる。
    guide_ids = [
        await store.create_guide(profile.id, _content(title), user=None)
        for title in reversed(titles)
    ]
    try:
        listed = [item.title for item in await store.list_guides(profile.id) if tag in item.title]
        assert listed == titles
    finally:
        for guide_id in guide_ids:
            _delete_guide(guide_id)


@pytest.mark.usefixtures("oracle_db")
async def test_archived_guide_is_unpublished_and_delete_removes_history_on_real_oracle() -> None:
    """アーカイブしたガイドは履歴を残して未公開に戻り、削除は履歴ごと消す（#7253）。"""
    oracle = OracleClient()
    profile = await oracle.ensure_default_search_answer_profile()
    store = SupportGuideStore(oracle)
    guide_ids = []
    try:
        for title in ("アーカイブ済み", "使用中"):
            content = _content(title)
            guide_id = await store.create_guide(profile.id, content, user=None)
            guide_ids.append(guide_id)
            await store.publish(profile.id, guide_id, content, base_revision=1, user=None)
        archived, active = guide_ids

        async def execute(sql: str, binds: dict[str, Any]) -> None:
            def work(connection: Any) -> None:
                with connection.cursor() as cursor:
                    cursor.execute(sql, binds)

            await oracle._run_transaction(work)

        await execute(
            "UPDATE rag_support_guides SET status = 'archived' WHERE guide_id = :id",
            {"id": archived},
        )
        # migration の前でも後でも、アーカイブしていたガイドで答えない。
        for sql in (None, unpublish_archived_guides_sql()):
            if sql:
                await execute(sql, {})
            used = {guide_id for guide_id, _, _ in await store.published_contents(profile.id)}
            assert active in used and archived not in used
        summary, _ = await store.get_guide(profile.id, archived)
        assert summary.published_revision is None and summary.has_unpublished_changes
        assert [item.revision for item in await store.list_revisions(archived)] == [1]

        await store.delete_guide(profile.id, active)
        with pytest.raises(SupportGuideNotFoundError):
            await store.get_guide(profile.id, active)
        assert await store.list_revisions(active) == []
    finally:
        for guide_id in guide_ids:
            _delete_guide(guide_id)
