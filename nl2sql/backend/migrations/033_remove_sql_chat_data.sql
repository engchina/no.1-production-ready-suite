-- D-7348（#7354）。Agent のチャット 1 つにしたので、NL2SQL の前の SQL チャットのデータを消す。
-- 前のチャットのジョブは conversation_id を必ず持ち、SQL 生成・MCP・品質評価のジョブは持たない。
-- 実行履歴の行は session_id に会話の ID を持つ（オントロジーの確認の行は query_session_ で始まる）。
-- 評価の付いた行は残し、会話へのリンクだけを外す。DB 管理チャットは別の表なので触らない。
-- 2 回目以降は、条件に当たる行が無いので何もしない。

DELETE FROM NL2SQL_STATE_DOCUMENTS
 WHERE COLLECTION = 'history'
   AND JSON_VALUE(PAYLOAD_JSON, '$.run_source') IS NULL
   AND JSON_VALUE(PAYLOAD_JSON, '$.feedback_rating') IS NULL
   AND JSON_VALUE(PAYLOAD_JSON, '$.admin_feedback_rating') IS NULL
   AND JSON_VALUE(PAYLOAD_JSON, '$.session_id') NOT LIKE 'query\_session\_%' ESCAPE '\';

UPDATE NL2SQL_STATE_DOCUMENTS
   SET PAYLOAD_JSON = JSON_TRANSFORM(
           PAYLOAD_JSON,
           REMOVE '$.session_id',
           REMOVE '$.chat_job_id',
           REMOVE '$.conversation_owner_user_uuid'
           RETURNING CLOB
       )
 WHERE COLLECTION = 'history'
   AND JSON_VALUE(PAYLOAD_JSON, '$.run_source') IS NULL
   AND JSON_VALUE(PAYLOAD_JSON, '$.session_id') NOT LIKE 'query\_session\_%' ESCAPE '\';

DELETE FROM NL2SQL_STATE_DOCUMENTS
 WHERE COLLECTION = 'job_cancel_requests'
   AND ENTITY_ID IN (
       SELECT J.ENTITY_ID
         FROM NL2SQL_STATE_DOCUMENTS J
        WHERE J.COLLECTION = 'jobs'
          AND JSON_VALUE(J.PAYLOAD_JSON, '$.conversation_id') IS NOT NULL
          AND JSON_VALUE(J.PAYLOAD_JSON, '$.origin_run_source') IS NULL
   );

DELETE FROM NL2SQL_STATE_DOCUMENTS
 WHERE COLLECTION = 'jobs'
   AND JSON_VALUE(PAYLOAD_JSON, '$.conversation_id') IS NOT NULL
   AND JSON_VALUE(PAYLOAD_JSON, '$.origin_run_source') IS NULL;

-- 前のチャットだけが使った、実行結果の行の一時の置き場。
DELETE FROM NL2SQL_STATE_DOCUMENTS WHERE COLLECTION = 'chat_results';

-- 前のチャットの回答前の確認（質問と会話の履歴を持つ）。
DELETE FROM NL2SQL_ONTOLOGY_IDEMPOTENCY
 WHERE RESOURCE_ID IN (
       SELECT S.SESSION_ID
         FROM NL2SQL_ONTOLOGY_QUERY_SESSIONS S
        WHERE JSON_VALUE(S.PAYLOAD_JSON, '$.payload.chat') = 'true'
   );

DELETE FROM NL2SQL_ONTOLOGY_QUERY_SESSIONS
 WHERE JSON_VALUE(PAYLOAD_JSON, '$.payload.chat') = 'true';

-- 消したジョブと実行履歴だけが持っていた、モデルの入力と出力の全文（断片と所属は CASCADE）。
DELETE FROM PLATFORM_TRACE_BODIES
 WHERE BODY_ID IN (
       SELECT O.BODY_ID
         FROM PLATFORM_TRACE_BODY_OWNERS O
        WHERE O.PRODUCT = 'nl2sql'
          AND O.OWNER_KIND IN ('jobs', 'history')
          AND NOT EXISTS (
              SELECT 1
                FROM NL2SQL_STATE_DOCUMENTS D
               WHERE D.COLLECTION = O.OWNER_KIND AND D.ENTITY_ID = O.OWNER_ID
          )
   )
   AND BODY_ID NOT IN (
       SELECT K.BODY_ID
         FROM PLATFORM_TRACE_BODY_OWNERS K
        WHERE K.PRODUCT <> 'nl2sql'
           OR K.OWNER_KIND NOT IN ('jobs', 'history')
           OR EXISTS (
              SELECT 1
                FROM NL2SQL_STATE_DOCUMENTS D
               WHERE D.COLLECTION = K.OWNER_KIND AND D.ENTITY_ID = K.OWNER_ID
          )
   );

DELETE FROM PLATFORM_TRACE_BODY_OWNERS
 WHERE PRODUCT = 'nl2sql'
   AND OWNER_KIND IN ('jobs', 'history')
   AND NOT EXISTS (
       SELECT 1
         FROM NL2SQL_STATE_DOCUMENTS D
        WHERE D.COLLECTION = PLATFORM_TRACE_BODY_OWNERS.OWNER_KIND
          AND D.ENTITY_ID = PLATFORM_TRACE_BODY_OWNERS.OWNER_ID
   );

-- 会話の共有（共有の相手の行は CASCADE）と添付。どちらも DB 管理チャットは使わない。
DELETE FROM PLATFORM_CHAT_SHARES WHERE PRODUCT = 'nl2sql';

DELETE FROM PLATFORM_CHAT_ATTACHMENTS WHERE PRODUCT = 'nl2sql';

-- 「チャットの添付」の設定と、その画面の権限。NL2SQL に添付を使う画面が無くなった。
DELETE FROM PLATFORM_CHAT_ATTACHMENT_SETTINGS WHERE SETTING_KEY = 'chat_attachments:nl2sql';

DELETE FROM NL2SQL_APP_ROLE_PERMISSIONS WHERE PERMISSION_CODE = 'menu.settings_chat_attachments';
