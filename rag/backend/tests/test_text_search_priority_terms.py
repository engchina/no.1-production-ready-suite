"""全文検索の式で、質問に一致した用語・同義語を優先して残すことを確かめる。"""

import pytest

from app.clients.oracle import _oracle_text_query, bind_text_query_keywords
from app.config import Settings
from app.main import app
from tests.support import AsgiTestClient


@pytest.mark.parametrize("method", ["get", "put"])
def test_domain_keyword_api_is_retired(method: str) -> None:
    """ドメインキーワードの機能を持たない（決定 D-7057）。"""
    url = "/api/search-answer-profiles/bv-1/domain-keywords"
    assert getattr(AsgiTestClient(app), method)(url).status_code == 404


def test_oracle_text_query_keeps_priority_term_as_single_term() -> None:
    question = "伝票区分を変更する方法"
    with bind_text_query_keywords({question: ["伝票区分"]}):
        query = _oracle_text_query(question, settings=Settings())

    assert query is not None
    # 足した用語・同義語は 1 語として先頭に置き、重みは主の語と同じ 1（#588・#5157）。
    assert query.startswith("{伝票区分} ACCUM ")
    assert "{伝票区分}*" not in query
    assert " OR " not in query
    plain = _oracle_text_query(question, settings=Settings())
    assert plain is not None and not plain.startswith("{伝票区分} ")


def test_oracle_text_query_uses_text_search_limits_from_settings() -> None:
    """原生方式の全文の式も、語と式の文字数の上限を設定から読む(#5157)。"""
    question = "伝票区分を変更する方法と承認の手順と前提条件の概要"
    with bind_text_query_keywords({question: ["伝票区分"]}):
        limited = _oracle_text_query(question, settings=Settings(rag_text_search_max_tokens=1))
    assert limited == "{伝票区分}"
    wide = _oracle_text_query(question, settings=Settings(rag_text_search_max_tokens=100))
    short = _oracle_text_query(
        question,
        settings=Settings(rag_text_search_max_tokens=100, rag_text_search_max_query_chars=100),
    )
    assert wide is not None and len(wide) > 100
    assert short is not None and len(short) <= 100
