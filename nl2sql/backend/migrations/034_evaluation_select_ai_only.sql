-- D-7429。SQL の生成を Select AI だけにしたので、SQL 生成評価から方式の区別をなくす。
-- ほかの方式の結果と、ほかの方式だけを測った評価を消す。混ぜて測った評価は Select AI の分だけにする。
-- 2 回目以降は、条件に当たる行が無いので何もしない。

DELETE FROM NL2SQL_EVALUATION_RESULTS
 WHERE JSON_VALUE(PAYLOAD_JSON, '$.engine') <> 'select_ai';

-- 結果と原本の Excel は CASCADE で消える。
DELETE FROM NL2SQL_EVALUATION_JOBS
 WHERE JSON_EXISTS(PAYLOAD_JSON, '$.engines')
   AND NOT JSON_EXISTS(PAYLOAD_JSON, '$.engines[*]?(@ == "select_ai")');

-- 件数は残った結果から数え直す。実行中の試行の記録は外す（worker がもう一度実行する）。
BEGIN
    FOR JOB IN (
        SELECT J.JOB_ID,
               JSON_VALUE(J.PAYLOAD_JSON, '$.total_attempts' RETURNING NUMBER)
                   / JSON_VALUE(J.PAYLOAD_JSON, '$.engines.size()' RETURNING NUMBER) AS TOTAL_COUNT,
               COUNT(R.RESULT_ID) AS COMPLETED_COUNT,
               COUNT(CASE WHEN JSON_EXISTS(
                   R.PAYLOAD_JSON, '$?(@.generated_sql != "" && @.generation_error == "")'
               ) THEN 1 END) AS SUCCESS_COUNT,
               COUNT(CASE WHEN R.RESULT_STATUS = 'error' THEN 1 END) AS ERROR_COUNT
          FROM NL2SQL_EVALUATION_JOBS J
          LEFT JOIN NL2SQL_EVALUATION_RESULTS R ON R.JOB_ID = J.JOB_ID
         WHERE JSON_EXISTS(J.PAYLOAD_JSON, '$.engines')
         GROUP BY J.JOB_ID,
               JSON_VALUE(J.PAYLOAD_JSON, '$.total_attempts' RETURNING NUMBER),
               JSON_VALUE(J.PAYLOAD_JSON, '$.engines.size()' RETURNING NUMBER)
    ) LOOP
        UPDATE NL2SQL_EVALUATION_JOBS
           SET PAYLOAD_JSON = JSON_TRANSFORM(
                   PAYLOAD_JSON,
                   SET '$.total_attempts' = JOB.TOTAL_COUNT,
                   SET '$.completed_attempts' = JOB.COMPLETED_COUNT,
                   SET '$.success_count' = JOB.SUCCESS_COUNT,
                   SET '$.error_count' = JOB.ERROR_COUNT,
                   REMOVE '$.engines',
                   REMOVE '$.engine_summaries',
                   REMOVE '$.running_attempts'
                   RETURNING CLOB
               )
         WHERE JOB_ID = JOB.JOB_ID;
    END LOOP;
END;
/

UPDATE NL2SQL_EVALUATION_RESULTS
   SET PAYLOAD_JSON = JSON_TRANSFORM(PAYLOAD_JSON, REMOVE '$.engine' RETURNING CLOB)
 WHERE JSON_EXISTS(PAYLOAD_JSON, '$.engine');

-- エラーがほかの方式だけにあった評価は、エラーなしの完了にする。
UPDATE NL2SQL_EVALUATION_JOBS
   SET STATUS = 'completed',
       PAYLOAD_JSON = JSON_TRANSFORM(PAYLOAD_JSON, SET '$.status' = 'completed' RETURNING CLOB)
 WHERE STATUS = 'completed_with_errors'
   AND JSON_VALUE(PAYLOAD_JSON, '$.error_count' RETURNING NUMBER) = 0;

-- 業務プロファイルの Oracle 反映の記録に残る、無くなった段階（Agent の資産の作り直し）を読めるようにする。
UPDATE NL2SQL_STATE_DOCUMENTS
   SET PAYLOAD_JSON = JSON_TRANSFORM(
           PAYLOAD_JSON, SET '$.phase' = 'verifying' RETURNING CLOB
       )
 WHERE COLLECTION = 'jobs'
   AND JSON_VALUE(PAYLOAD_JSON, '$.phase') = 'rebuilding_agent_assets';

UPDATE NL2SQL_STATE_DOCUMENTS
   SET PAYLOAD_JSON = JSON_TRANSFORM(
           PAYLOAD_JSON, SET '$.failed_phase' = 'verifying' RETURNING CLOB
       )
 WHERE COLLECTION = 'jobs'
   AND JSON_VALUE(PAYLOAD_JSON, '$.failed_phase') = 'rebuilding_agent_assets';

-- 一意制約 UX_NL2SQL_EVAL_ATTEMPT は ENGINE を含むので、列と一緒に消して作り直す。
BEGIN
    EXECUTE IMMEDIATE
        'ALTER TABLE NL2SQL_EVALUATION_RESULTS DROP COLUMN ENGINE CASCADE CONSTRAINTS';
EXCEPTION
    WHEN OTHERS THEN
        IF SQLCODE != -904 THEN RAISE; END IF;
END;
/

BEGIN
    EXECUTE IMMEDIATE
        'ALTER TABLE NL2SQL_EVALUATION_RESULTS ADD CONSTRAINT UX_NL2SQL_EVAL_ATTEMPT UNIQUE (JOB_ID, CASE_NO, REPETITION_NO)';
EXCEPTION
    WHEN OTHERS THEN
        IF SQLCODE NOT IN (-2261, -2264) THEN RAISE; END IF;
END;
/
