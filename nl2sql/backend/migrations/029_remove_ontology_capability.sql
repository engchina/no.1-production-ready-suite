-- #6467。呼び出し元の無いオントロジーの関数・アクション型の照会・実行（capability）を消した。
-- 022 が作った package と、付与済みの capability の権限を消す。無ければ何もしない（再実行してよい）。
BEGIN EXECUTE IMMEDIATE 'DROP PACKAGE NL2SQL_ONT_ACTION_TX'; EXCEPTION WHEN OTHERS THEN IF SQLCODE != -4043 THEN RAISE; END IF; END;

DELETE FROM NL2SQL_APP_ROLE_PERMISSIONS
 WHERE PERMISSION_CODE IN ('nl2sql.ontology.capabilities.manage', 'nl2sql.ontology.actions.execute');
