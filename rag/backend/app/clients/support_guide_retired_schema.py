"""廃止した業務ガイドの保存先（質問の例の埋め込み #2398）と、旧い形のガイドの削除（#7229）。"""

# 表の定義は、過去の migration だけが使う。
RETIRED_SUPPORT_GUIDE_EMBEDDING_SCHEMA = """
CREATE TABLE rag_support_guide_embeddings (
    guide_id         VARCHAR2(64) NOT NULL,
    revision         NUMBER(19) NOT NULL,
    model_id         VARCHAR2(256) NOT NULL,
    dimension        NUMBER(10) NOT NULL,
    examples_sha256  CHAR(64) NOT NULL,
    vectors_json     CLOB NOT NULL,
    created_at       TIMESTAMP WITH TIME ZONE DEFAULT SYSTIMESTAMP NOT NULL,
    CONSTRAINT rag_support_guide_embeddings_pk PRIMARY KEY (guide_id, revision),
    CONSTRAINT rag_support_guide_embeddings_rev_fk FOREIGN KEY (guide_id, revision)
        REFERENCES rag_support_guide_revisions (guide_id, revision) ON DELETE CASCADE
);
""".strip()


def retire_support_guide_v2_sql(retired_fields: str) -> str:
    """埋め込みの表を消し、版 3 より前の形の業務ガイドを公開の版ごと消す（冪等）。

    公開の版（``rag_support_guide_revisions``）は FK の ON DELETE CASCADE で消える。
    ``retired_fields`` は data_step で消す言語資源の項目（変えると checksum も変わるように書く）。
    """
    return f"""DECLARE
    v_count NUMBER;
BEGIN
    -- {retired_fields}
    SELECT COUNT(*) INTO v_count FROM user_tables
    WHERE table_name = 'RAG_SUPPORT_GUIDE_EMBEDDINGS';
    IF v_count > 0 THEN
        EXECUTE IMMEDIATE 'DROP TABLE rag_support_guide_embeddings PURGE';
    END IF;
    DELETE FROM rag_support_guides
    WHERE NVL(JSON_VALUE(draft_json, '$.schema_version' RETURNING NUMBER), 0) < 3;
    COMMIT;
END;
/"""
