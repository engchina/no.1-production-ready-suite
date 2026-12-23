"""ドメインキーワードの保存値と種別を消す一度限りの migration（#7057）。

検索・回答プロファイルのドメインキーワードは廃止した（決定 D-7057）。
``RAG_SEARCH_ANSWER_PROFILE_KNOWLEDGE`` の ``KIND = 'domain_keywords'`` の行を消し、
種別の CHECK 制約からも外す。登録済み Q&A と用語・同義語の行は変えない（読み替えはしない）。
"""

from __future__ import annotations


def retired_domain_keywords_sql() -> str:
    """途中で止まっても流し直せる。適用済みの checksum を変えないよう、値はここに固定で書く。"""
    return """DECLARE
    v_count NUMBER;
BEGIN
    DELETE FROM rag_search_answer_profile_knowledge WHERE kind = 'domain_keywords';
    SELECT COUNT(*) INTO v_count
    FROM user_constraints
    WHERE table_name = 'RAG_SEARCH_ANSWER_PROFILE_KNOWLEDGE'
      AND constraint_name = 'RAG_SEARCH_ANSWER_PROFILE_KNOWLEDGE_KIND_CK';
    IF v_count > 0 THEN
        EXECUTE IMMEDIATE 'ALTER TABLE rag_search_answer_profile_knowledge '
            || 'DROP CONSTRAINT rag_search_answer_profile_knowledge_kind_ck';
    END IF;
    EXECUTE IMMEDIATE 'ALTER TABLE rag_search_answer_profile_knowledge '
        || 'ADD CONSTRAINT rag_search_answer_profile_knowledge_kind_ck '
        || 'CHECK (kind IN (''approved_faq'', ''runtime_knowledge''))';
END;
/"""
