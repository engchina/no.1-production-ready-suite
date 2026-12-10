"""質問の検索範囲・結合経路・文字数を合成の公開スナップショットで確かめる。"""

from typing import Any, cast

import pytest

from app.clients.oci_genai import OciGenAiClient
from app.features.nl2sql.ontology_retrieval import RetrievedContext, semantic_context
from app.settings import get_settings


class RecordingClient:
    def __init__(self) -> None:
        self.prompts: list[str] = []

    async def embed(self, texts: list[str], *, input_type: str) -> list[list[float]]:
        assert input_type == "SEARCH_QUERY"
        return [[1.0, 0.0] for _ in texts]

    async def rerank(self, query: str, documents: list[str], top_n: int) -> list[tuple[int, float]]:
        self.prompts.extend(documents)
        return [
            (i, 1.0)
            for i in sorted(range(len(documents)), key=lambda i: "対象" not in documents[i])[:top_n]
        ]


def _layer() -> dict[str, Any]:
    def concept(table: str) -> dict[str, Any]:
        return {
            "table": table,
            "name": "概念",
            "attributes": [
                {
                    "column": "ID",
                    "name": "中間" if table == "S.B" else "対象",
                    "examples": ["合成値"],
                },
                {"column": "PRIVATE", "name": "非公開の列"},
            ],
        }

    def edge(a: str, b: str, verified: bool) -> dict[str, Any]:
        return {"source": [a], "target": [b], "verified": verified, "is_default": verified}

    return {
        "concepts": [concept("S.A"), concept("S.B"), concept("S.C")],
        "joins": [
            edge("S.A.ID", "S.B.ID", True),
            edge("S.B.ID", "S.C.ID", False),
            edge("S.A.PRIVATE", "S.C.ID", True),
        ],
        "business_text": "全範囲の指示",
        "qa_pairs": [
            {"question": "保存した質問", "sql": "SELECT PRIVATE FROM S.A", "embedding": [1, 0]}
        ],
    }


@pytest.mark.asyncio
async def test_rank_only_permitted_columns_and_resolve_join_bridge(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(get_settings(), "oracle_deepsec_enabled", False)
    client = RecordingClient()
    scope = {table: {"ID"} for table in ["S.A", "S.B", "S.C"]}
    text = await semantic_context(
        _layer(),
        scope,
        full_scope=False,
        question="合成の対象",
        client=cast(OciGenAiClient, client),
        max_chars=500,
        top_k=2,
    )
    assert "S.A.ID = S.B.ID" in text and "S.B.ID = S.C.ID（未確認）" in text
    assert "合成値" in text and "全範囲" not in text
    assert all(
        "PRIVATE" not in document and "保存した質問" not in document for document in client.prompts
    )
    assert isinstance(text, RetrievedContext)
    assert "S.B.ID" in text.references and "S.A.PRIVATE" not in text.references


@pytest.mark.asyncio
async def test_deepsec_hides_older_samples_before_rerank_and_applies_budget(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(get_settings(), "oracle_deepsec_enabled", True)
    client = RecordingClient()
    text = await semantic_context(
        _layer(),
        {"S.A": {"ID", "PRIVATE"}},
        full_scope=True,
        question="対象",
        client=cast(OciGenAiClient, client),
        max_chars=70,
        top_k=3,
    )
    assert len(text) <= 70 and "全範囲の指示" in text
    assert any("保存した質問" in document for document in client.prompts)
    assert all("合成値" not in document for document in client.prompts)
