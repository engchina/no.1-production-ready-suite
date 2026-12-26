-- #7232。DB 管理の操作の監査を、3 製品共通の監査ログ（PLATFORM_AUDIT_LOGS）へ移してから、
-- 古い表（023）を消す。移っていない行が 1 件でもあれば消さずに止める。
-- 途中で止まった後の再実行と、古い表がもう無い DB では、同じ行を重ねず何もしない。
-- 共通の表は、この migration の前にシステムテーブルの操作が作る（apply_platform_auth_schema）。
DECLARE
    old_table NUMBER;
    not_moved NUMBER;
BEGIN
    SELECT COUNT(*) INTO old_table FROM USER_TABLES WHERE TABLE_NAME = 'NL2SQL_ADMIN_AUDIT_LOG';
    IF old_table = 0 THEN
        RETURN;
    END IF;
    EXECUTE IMMEDIATE q'~
        INSERT INTO PLATFORM_AUDIT_LOGS (
            LOG_ID, OCCURRED_AT, CATEGORY, ACTION, PRODUCT, SCREEN, OPERATION, TARGET_NAME, RESULT,
            USER_UUID, LOGIN_USER_ID, USER_NAME, HTTP_METHOD, ROUTE, DETAIL_JSON, RESTRICTED_JSON
        )
        SELECT
            A.AUDIT_ID,
            SYS_EXTRACT_UTC(A.CREATED_AT),
            'operation',
            'admin_sql',
            'nl2sql',
            CASE
                WHEN A.SOURCE = 'db_admin_chat' THEN 'DB 管理チャット'
                WHEN A.SOURCE = 'admin_sql' THEN '管理 SQL を実行'
                WHEN A.OPERATION LIKE 'sample_data%' OR A.OPERATION LIKE 'synthetic_data%'
                    THEN 'サンプルデータ管理'
                WHEN A.OPERATION LIKE 'comments%' THEN 'コメント管理'
                WHEN A.OPERATION LIKE 'annotations%' THEN 'アノテーション管理'
                WHEN A.OPERATION LIKE 'select_ai%' OR A.OPERATION LIKE 'profile%'
                    THEN '業務プロファイル'
                ELSE 'データ準備'
            END,
            CASE A.OPERATION
                WHEN 'db_admin_chat_execute' THEN 'SQL を実行'
                WHEN 'db_admin_execute' THEN '管理 SQL を実行'
                WHEN 'db_admin_import_tabular' THEN 'データを取り込み'
                WHEN 'db_admin_upload_csv' THEN 'データを取り込み'
                WHEN 'sample_data_import' THEN 'サンプルデータを作成'
                WHEN 'sample_data_delete' THEN 'サンプルデータを削除'
                WHEN 'synthetic_data_generate' THEN '合成データを生成'
                WHEN 'comments_apply' THEN 'コメントを適用'
                WHEN 'annotations_apply' THEN 'アノテーションを適用'
                WHEN 'select_ai_assets_cleanup' THEN 'Select AI の資産を削除'
                WHEN 'select_ai_profile_upsert' THEN 'Select AI Profile を登録'
                WHEN 'select_ai_profile_drop' THEN 'Select AI Profile を削除'
                WHEN 'select_ai_feedback_add' THEN 'Select AI のフィードバックを登録'
                WHEN 'select_ai_feedback_delete' THEN 'Select AI のフィードバックを削除'
                WHEN 'select_ai_feedback_vector_index_update' THEN 'Select AI の索引を更新'
                WHEN 'profile_delete_oracle_assets_cleanup' THEN '業務プロファイルを削除'
                ELSE '定義・データの SQL を実行'
            END,
            CASE WHEN A.TARGET <> 'ADMIN_EXECUTE' THEN A.TARGET END,
            CASE A.OUTCOME WHEN 'success' THEN 'success' ELSE 'failure' END,
            A.ACTOR_USER_UUID,
            U.LOGIN_USER_ID,
            U.DISPLAY_NAME,
            '-',
            '-',
            JSON_OBJECT(
                'statement_types' VALUE CASE WHEN A.STATEMENT_TYPES IS NOT NULL
                    THEN '["' || REPLACE(A.STATEMENT_TYPES, ',', '","') || '"]' END FORMAT JSON,
                'statement_count' VALUE A.STATEMENT_COUNT,
                'success_count' VALUE A.SUCCESS_COUNT,
                'affected_rows' VALUE A.AFFECTED_ROWS,
                'duration_ms' VALUE A.DURATION_MS,
                'outcome' VALUE A.OUTCOME,
                'executed' VALUE DECODE(A.EXECUTED, 1, 'true', 'false') FORMAT JSON,
                'confirmation_given'
                    VALUE DECODE(A.CONFIRMATION_GIVEN, 1, 'true', 'false') FORMAT JSON,
                'committed' VALUE DECODE(A.COMMITTED, 1, 'true', 'false') FORMAT JSON,
                'rolled_back' VALUE DECODE(A.ROLLED_BACK, 1, 'true', 'false') FORMAT JSON
                ABSENT ON NULL RETURNING CLOB
            ),
            JSON_OBJECT(
                'sql' VALUE A.SQL_TEXT,
                'reason' VALUE A.REASON,
                'error_message' VALUE A.ERROR_MESSAGE,
                'source' VALUE A.SOURCE,
                'operation' VALUE A.OPERATION,
                'actor_is_system_admin'
                    VALUE DECODE(A.ACTOR_IS_SYSTEM_ADMIN, 1, 'true', 'false') FORMAT JSON,
                'detail' VALUE A.DETAIL_JSON FORMAT JSON
                ABSENT ON NULL RETURNING CLOB
            )
        FROM NL2SQL_ADMIN_AUDIT_LOG A
        LEFT JOIN PLATFORM_USERS U ON U.USER_UUID = A.ACTOR_USER_UUID
        WHERE NOT EXISTS (SELECT 1 FROM PLATFORM_AUDIT_LOGS P WHERE P.LOG_ID = A.AUDIT_ID)
    ~';
    EXECUTE IMMEDIATE q'~
        SELECT COUNT(*) FROM NL2SQL_ADMIN_AUDIT_LOG A
        WHERE NOT EXISTS (SELECT 1 FROM PLATFORM_AUDIT_LOGS P WHERE P.LOG_ID = A.AUDIT_ID)
    ~' INTO not_moved;
    IF not_moved > 0 THEN
        RAISE_APPLICATION_ERROR(-20001, 'NL2SQL_ADMIN_AUDIT_LOG: ' || not_moved || ' rows not moved');
    END IF;
    COMMIT;
    EXECUTE IMMEDIATE 'DROP TABLE NL2SQL_ADMIN_AUDIT_LOG PURGE';
END;
/
