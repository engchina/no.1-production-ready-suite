"""Wiki の案内の埋め込みを置く細い表の DDL と移行（#6093）。"""

from app.clients.wiki_store import wiki_schema_sql
from app.rag.oracle_schema import split_sql_statements, wiki_page_embeddings_migration_sql


def _table(name: str) -> str:
    return next(
        statement
        for statement in split_sql_statements(wiki_schema_sql())
        if statement.startswith(f"CREATE TABLE {name} ")
    )


def test_embedding_lives_in_a_thin_uncompressed_table() -> None:
    """埋め込みは案内の行に置かない。1 行が 1 block に収まる表に、圧縮なしで置く。"""
    assert "embedding" not in _table("rag_wiki_pages").lower()
    thin = _table("rag_wiki_page_embeddings")
    assert "embedding VECTOR(1536, FLOAT32) NOT NULL" in thin
    assert "REFERENCES rag_wiki_pages(page_id) ON DELETE CASCADE" in thin
    assert thin.rstrip().endswith("NOCOMPRESS")


def test_migration_copies_by_primary_key_before_dropping_the_column() -> None:
    """既存の埋め込みは主キーで 1 行ずつ写す（全表走査で埋め込みを読まない）。流し直せる。"""
    sql = wiki_page_embeddings_migration_sql()
    assert "WHERE p.page_id = page.page_id AND p.embedding IS NOT NULL" in sql
    assert "NOT EXISTS" in sql
    copy, drop = (
        sql.index("INSERT INTO rag_wiki_page_embeddings"),
        sql.index("DROP COLUMN embedding"),
    )
    assert copy < drop
    # 列が無い環境（新規・適用済み）では、写しも列の削除もしない。
    assert "column_name = 'EMBEDDING'" in sql and "IF v_count = 1 THEN" in sql
