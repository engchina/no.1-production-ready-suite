"""検索・回答プロファイルと、その知識の保存先の代わり。"""

from collections.abc import Callable
from datetime import UTC, datetime
from types import SimpleNamespace
from typing import Any

from app.rag.search_answer_profile_config import SearchAnswerProfileConfig
from app.schemas.search_answer_profile import SearchAnswerProfileDetail, SearchAnswerProfileStatus


class FakeKnowledgeOracle:
    def __init__(self, *, support_guide_enabled: bool = False) -> None:
        self.support_guide_enabled = support_guide_enabled
        self.payloads: dict[tuple[str, str], dict[str, object]] = {}
        self.knowledge_base_ids = ["kb-1"]

    async def get_search_answer_profile(
        self, search_answer_profile_id: str
    ) -> SearchAnswerProfileDetail | None:
        if search_answer_profile_id != "bv-1":
            return None
        return SearchAnswerProfileDetail(
            etag="v1",
            id="bv-1",
            name="受注サポート",
            status=SearchAnswerProfileStatus.ACTIVE,
            knowledge_base_count=1,
            config=SearchAnswerProfileConfig.model_validate(
                {
                    "knowledge_base_ids": list(self.knowledge_base_ids),
                    "query": {"support_guide_enabled": self.support_guide_enabled},
                }
            ),
            created_at=datetime(2026, 1, 1, tzinfo=UTC),
            updated_at=datetime(2026, 1, 1, tzinfo=UTC),
        )

    async def list_knowledge_bases(
        self, *, knowledge_base_ids: list[str] | None = None, **_kwargs: object
    ) -> list[SimpleNamespace]:
        return [
            SimpleNamespace(id=kb_id, name=f"ナレッジベース {kb_id}")
            for kb_id in knowledge_base_ids or []
        ]

    async def get_search_answer_profile_knowledge(
        self, search_answer_profile_id: str, kind: str
    ) -> dict[str, object] | None:
        return self.payloads.get((search_answer_profile_id, kind))

    async def update_search_answer_profile_knowledge(
        self, search_answer_profile_id: str, kind: str, edit: Callable[..., Any]
    ) -> Any:
        payload, result = edit(self.payloads.get((search_answer_profile_id, kind)))
        if payload is not None:
            self.payloads[(search_answer_profile_id, kind)] = payload
        return result
