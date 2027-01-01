"""Approved FAQ の embedding 意味照合(rag_poc semantic index)。"""

from app.rag.search_answer_profile_knowledge import (
    FAQ_SEMANTIC_CACHE_KEY,
    FaqEmbedder,
    add_approved_faq,
    load_approved_faq,
    save_approved_faq_settings,
    suggest_approved_faq,
)
from tests.search_answer_profile_support import FakeKnowledgeOracle

# 意味照合の比較には低い下限で全候補を見る。
MIN_SCORE = 0.1
LIMIT = 3


class StubEmbedder:
    def __init__(self) -> None:
        self.calls: list[tuple[list[str], str]] = []

    async def __call__(self, texts: list[str], input_type: str) -> list[list[float]]:
        self.calls.append((list(texts), input_type))
        return [
            (
                [1.0, 0.0, 0.0, 0.0]
                if ("取り消" in text or "キャンセル" in text)
                else [0.0, 1.0, 0.0, 0.0]
            )
            for text in texts
        ]


async def test_semantic_match_finds_paraphrased_question_and_reuses_cache() -> None:
    store = FakeKnowledgeOracle()
    await add_approved_faq(
        store, "bv-1", question="受注を取り消すには？", answer="受注一覧で取消を押します。"
    )
    embed = StubEmbedder()

    text_only = await suggest_approved_faq(
        store, "bv-1", "注文のキャンセル方法", min_score=MIN_SCORE, limit=LIMIT
    )
    semantic = await suggest_approved_faq(
        store,
        "bv-1",
        "注文のキャンセル方法",
        embed=embed,
        embedding_dimensions=4,
        min_score=MIN_SCORE,
        limit=LIMIT,
    )

    assert not any(item.match_method == "semantic" for item in text_only)
    assert semantic and semantic[0].record.question == "受注を取り消すには？"
    assert semantic[0].semantic_score is not None and semantic[0].semantic_score > 0.9
    assert FAQ_SEMANTIC_CACHE_KEY in (store.payloads[("bv-1", "approved_faq")] or {})
    assert [input_type for _, input_type in embed.calls] == ["SEARCH_DOCUMENT", "SEARCH_QUERY"]

    await suggest_approved_faq(
        store,
        "bv-1",
        "注文のキャンセル方法",
        embed=embed,
        embedding_dimensions=4,
        min_score=MIN_SCORE,
        limit=LIMIT,
    )
    # FAQ が変わらなければ index を再利用し、質問だけを embedding する。
    assert [input_type for _, input_type in embed.calls][2:] == ["SEARCH_QUERY"]


async def test_faq_saved_while_a_question_builds_the_index_is_kept() -> None:
    """質問の処理が索引を作る間に保存した FAQ と設定を、索引の書き戻しで消さない(#7592)。"""
    store = FakeKnowledgeOracle()
    await add_approved_faq(store, "bv-1", question="受注を取り消すには？", answer="取消します。")
    stub = StubEmbedder()

    async def suggest(embed: FaqEmbedder) -> None:
        await suggest_approved_faq(
            store,
            "bv-1",
            "注文のキャンセル方法",
            embed=embed,
            embedding_dimensions=4,
            min_score=MIN_SCORE,
            limit=LIMIT,
        )

    async def add_while_embedding(texts: list[str], input_type: str) -> list[list[float]]:
        if input_type == "SEARCH_DOCUMENT":
            await add_approved_faq(store, "bv-1", question="納期は？", answer="翌日です。")
        return await stub(texts, input_type)

    await suggest(add_while_embedding)
    payload, records = await load_approved_faq(store, "bv-1")
    assert [record.question for record in records] == ["受注を取り消すには？", "納期は？"]
    # 古い FAQ の索引は書かない（次の質問で作り直す）。
    assert payload is not None and FAQ_SEMANTIC_CACHE_KEY not in payload

    async def turn_off_while_embedding(texts: list[str], input_type: str) -> list[list[float]]:
        if input_type == "SEARCH_DOCUMENT":
            await save_approved_faq_settings(store, "bv-1", enabled=False)
        return await stub(texts, input_type)

    await suggest(turn_off_while_embedding)
    payload, _ = await load_approved_faq(store, "bv-1")
    assert payload is not None and payload["enabled"] is False
    assert FAQ_SEMANTIC_CACHE_KEY in payload


async def test_semantic_failure_falls_back_to_text_match() -> None:
    store = FakeKnowledgeOracle()
    await add_approved_faq(store, "bv-1", question="受注を取り消すには？", answer="取消します。")

    async def broken(texts: list[str], input_type: str) -> list[list[float]]:
        raise RuntimeError("embedding unavailable")

    result = await suggest_approved_faq(
        store,
        "bv-1",
        "受注を取り消すには？",
        embed=broken,
        embedding_dimensions=4,
        min_score=MIN_SCORE,
        limit=LIMIT,
    )

    assert result and result[0].score >= 0.92
