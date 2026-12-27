-- D-7300。DB 管理チャットの会話を利用者が削除した時刻。NULL は削除していない会話。
-- 列を足すだけで、行は変えない。2 回目以降の実行は、列があるので何もしない（ORA-01430）。
ALTER TABLE NL2SQL_DB_ADMIN_CHATS ADD (DELETED_AT TIMESTAMP WITH TIME ZONE);
