"""廃止した RAG の古いチャットの保存先（#7354）。

表の定義は、過去の migration が未適用の DB で、その migration の前に表を作るときだけ使う。
"""

from contextlib import closing
from typing import Any

RETIRE_CHAT_MIGRATION = "20261228_7354_retire_rag_chat"

# 子の表（会話を参照するメッセージ）を先に消す。
RETIRED_CHAT_TABLES = ("RAG_MESSAGES", "RAG_CONVERSATIONS")
RETIRED_CHAT_INDEXES = ("RAG_RUN_HISTORY_CONVERSATION_IDX", "RAG_FEEDBACK_DETAILS_MESSAGE_IDX")
# 「運用設定 › チャットの添付」の権限。
RETIRED_CHAT_PERMISSION = "menu.settings_chat_attachments"

RETIRED_CHAT_SCHEMA = """
CREATE TABLE rag_conversations (
    conversation_id    VARCHAR2(64) DEFAULT RAWTOHEX(SYS_GUID()) PRIMARY KEY,
    search_answer_profile_id   VARCHAR2(64) NOT NULL,
    tenant_id_hash     CHAR(64),
    user_id_hash       CHAR(64),
    title              VARCHAR2(400),
    status             VARCHAR2(16) DEFAULT 'ACTIVE' NOT NULL,
    message_count      NUMBER(10) DEFAULT 0 NOT NULL,
    excluded_documents_json CLOB,
    active_message_id  VARCHAR2(64),
    deleted_at         TIMESTAMP WITH TIME ZONE,
    created_at         TIMESTAMP WITH TIME ZONE DEFAULT SYSTIMESTAMP NOT NULL,
    updated_at         TIMESTAMP WITH TIME ZONE DEFAULT SYSTIMESTAMP NOT NULL,
    CONSTRAINT rag_conversations_status_ck
        CHECK (status IN ('ACTIVE', 'ARCHIVED')),
    CONSTRAINT rag_conversations_search_answer_profile_fk
        FOREIGN KEY (search_answer_profile_id)
        REFERENCES rag_search_answer_profiles (search_answer_profile_id)
        ON DELETE CASCADE
);

CREATE INDEX rag_conversations_tenant_profile_updated_idx
    ON rag_conversations (tenant_id_hash, search_answer_profile_id, updated_at DESC);

CREATE INDEX rag_conversations_search_answer_profile_idx
    ON rag_conversations (search_answer_profile_id);

CREATE TABLE rag_messages (
    message_id           VARCHAR2(64) DEFAULT RAWTOHEX(SYS_GUID()) PRIMARY KEY,
    conversation_id      VARCHAR2(64) NOT NULL,
    reply_to_message_id  VARCHAR2(64),
    tenant_id_hash       CHAR(64),
    user_id_hash         CHAR(64),
    role                 VARCHAR2(16) NOT NULL,
    model                VARCHAR2(160),
    content              CLOB,
    citations_json       JSON,
    guardrail_warnings   JSON,
    trace_id             VARCHAR2(64),
    status               VARCHAR2(16) DEFAULT 'COMPLETE' NOT NULL,
    elapsed_ms           NUMBER(12, 3),
    progress_json        JSON,
    lease_owner          VARCHAR2(128),
    heartbeat_at         TIMESTAMP WITH TIME ZONE,
    clarification_json   CLOB,
    answer_notice        CLOB,
    attachments_json     CLOB,
    file_scope_json      CLOB,
    parent_message_id    VARCHAR2(64),
    excluded_documents_json CLOB,
    created_at           TIMESTAMP WITH TIME ZONE DEFAULT SYSTIMESTAMP NOT NULL,
    CONSTRAINT rag_messages_role_ck
        CHECK (role IN ('USER', 'ASSISTANT', 'SYSTEM')),
    CONSTRAINT rag_messages_status_ck
        CHECK (status IN ('STREAMING', 'COMPLETE', 'ERROR', 'CANCELLED')),
    CONSTRAINT rag_messages_conversation_fk
        FOREIGN KEY (conversation_id)
        REFERENCES rag_conversations (conversation_id)
        ON DELETE CASCADE
);

CREATE INDEX rag_messages_conversation_created_idx
    ON rag_messages (conversation_id, created_at);

CREATE INDEX rag_messages_tenant_created_idx
    ON rag_messages (tenant_id_hash, created_at DESC);

CREATE INDEX rag_messages_trace_idx
    ON rag_messages (trace_id);

CREATE INDEX rag_messages_reply_to_idx
    ON rag_messages (reply_to_message_id);
""".strip()

# 実行履歴の、会話の持ち主に見せる条件に使った索引（#1954）。過去の migration だけが使う。
RETIRED_RUN_HISTORY_INDEX_SCHEMA = """
CREATE INDEX rag_run_history_conversation_idx
    ON rag_run_history (conversation_id);
""".strip()


def retire_chat_sql() -> str:
    """古いチャットの会話・回答・添付・共有と、専用の権限の行を消す（冪等。#7354）。

    回答の記録の `surface = 'chat'` には、品質評価の返答の往復の 2 問目以降も入っている。会話の回答
    （`rag_messages`）か、チャットの実行履歴（品質評価は残さない）に同じ trace がある行だけを消す。
    行の削除は 1 つの取引で終え、その後に索引・制約・表を変える（途中で止まってもやり直せる）。
    """
    indexes = ", ".join(f"'{name}'" for name in RETIRED_CHAT_INDEXES)
    drops = "\n".join(
        f"""    IF has_table('{name}') THEN
        EXECUTE IMMEDIATE 'DROP TABLE {name.lower()} CASCADE CONSTRAINTS PURGE';
    END IF;"""
        for name in RETIRED_CHAT_TABLES
    )
    return f"""DECLARE
    v_count NUMBER;
    FUNCTION has_table(p_name VARCHAR2) RETURN BOOLEAN IS
        v_tables NUMBER;
    BEGIN
        SELECT COUNT(*) INTO v_tables FROM user_tables WHERE table_name = p_name;
        RETURN v_tables > 0;
    END;
BEGIN
    IF has_table('RAG_MESSAGES') THEN
        EXECUTE IMMEDIATE q'~DELETE FROM rag_answer_records a WHERE a.surface = 'chat'
            AND EXISTS (SELECT 1 FROM rag_messages m WHERE m.trace_id = a.trace_id)~';
        IF has_table('PLATFORM_TRACE_SPANS') THEN
            EXECUTE IMMEDIATE q'~DELETE FROM PLATFORM_TRACE_SPANS s WHERE s.PRODUCT = 'rag'
                AND EXISTS (SELECT 1 FROM rag_messages m WHERE m.message_id = s.OPERATION_ID)~';
        END IF;
    END IF;
    EXECUTE IMMEDIATE q'~DELETE FROM rag_answer_records a WHERE a.surface = 'chat'
        AND EXISTS (SELECT 1 FROM rag_run_history r
            WHERE r.run_id = a.trace_id AND r.surface = 'chat')~';
    EXECUTE IMMEDIATE q'~DELETE FROM rag_run_history WHERE surface = 'chat'~';
    EXECUTE IMMEDIATE
        'UPDATE rag_feedback_details SET message_id = NULL WHERE message_id IS NOT NULL';
    IF has_table('PLATFORM_CHAT_ATTACHMENTS') THEN
        EXECUTE IMMEDIATE q'~DELETE FROM PLATFORM_CHAT_ATTACHMENTS WHERE PRODUCT = 'rag'~';
    END IF;
    IF has_table('PLATFORM_CHAT_ATTACHMENT_SETTINGS') THEN
        EXECUTE IMMEDIATE
            'DELETE FROM PLATFORM_CHAT_ATTACHMENT_SETTINGS WHERE SETTING_KEY = :1'
            USING 'chat_attachments:rag';
    END IF;
    IF has_table('PLATFORM_CHAT_SHARES') THEN
        EXECUTE IMMEDIATE q'~DELETE FROM PLATFORM_CHAT_SHARES WHERE PRODUCT = 'rag'~';
    END IF;
    IF has_table('RAG_ROLE_PERMISSIONS') THEN
        EXECUTE IMMEDIATE 'DELETE FROM rag_role_permissions WHERE permission_code = :1'
            USING '{RETIRED_CHAT_PERMISSION}';
    END IF;
    COMMIT;
    SELECT COUNT(*) INTO v_count FROM user_constraints
    WHERE table_name = 'RAG_RUN_HISTORY' AND constraint_name = 'RAG_RUN_HISTORY_SURFACE_CK';
    IF v_count > 0 THEN
        EXECUTE IMMEDIATE 'ALTER TABLE rag_run_history DROP CONSTRAINT rag_run_history_surface_ck';
    END IF;
    EXECUTE IMMEDIATE q'~ALTER TABLE rag_run_history ADD CONSTRAINT rag_run_history_surface_ck
        CHECK (surface IN ('search', 'wiki', 'graph'))~';
    FOR retired IN (
        SELECT index_name FROM user_indexes WHERE index_name IN ({indexes})
    ) LOOP
        EXECUTE IMMEDIATE 'DROP INDEX ' || retired.index_name;
    END LOOP;
{drops}
END;
/"""


def release_retired_chat_trace_bodies(connection: Any) -> None:
    """消した会話・実行・回答の記録だけが使っていた、処理の経過の本文を消す（やり直せる）。"""
    from pr_backend_core.observability.trace_bodies import BodyOwner, release_body_owners

    from app.rag.trace_bodies import release_deleted_trace_body_owners

    with closing(connection.cursor()) as cursor:
        cursor.execute(
            "SELECT DISTINCT OWNER_ID FROM PLATFORM_TRACE_BODY_OWNERS "
            "WHERE PRODUCT = 'rag' AND OWNER_KIND = 'message' ORDER BY OWNER_ID"
        )
        owners = [BodyOwner("rag", "message", str(row[0])) for row in cursor.fetchall()]
        release_body_owners(cursor, owners)
    release_deleted_trace_body_owners(connection, "history")
    release_deleted_trace_body_owners(connection, "answer_record")
