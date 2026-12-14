-- #6455。業務プロファイルの確認の上限（往復）から「システムの既定」（値 0）をなくし、1〜6 回にした。
-- 0（と値の無い行）は、それが表していた既定の 3 回にする。構造の変更は無い。
UPDATE NL2SQL_PROFILES
   SET PAYLOAD_JSON = JSON_TRANSFORM(
           PAYLOAD_JSON,
           SET '$.clarification_max_rounds' = 3
           RETURNING CLOB
       )
 WHERE NVL(JSON_VALUE(PAYLOAD_JSON, '$.clarification_max_rounds' RETURNING NUMBER), 0) = 0;
