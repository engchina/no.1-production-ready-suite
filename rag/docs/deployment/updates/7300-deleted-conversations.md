# 既存環境の更新手順（#7300 削除した会話の記録を残す）

RAG のチャットと NL2SQL の DB 管理チャットで会話を削除しても、会話とメッセージの行が DB に残る。画面と API からは、これまでどおり本人にも管理者にも見えない。

- **migration**: どちらも列を足すだけで、データは変えない。2 回当ててもよい。
  - RAG `20261227_7300_conversation_deleted_at`: `rag_conversations.deleted_at`
  - NL2SQL `032_db_admin_chat_deleted_at.sql`: `NL2SQL_DB_ADMIN_CHATS.DELETED_AT`
- **適用の前に動かないもの**:
  - RAG: システムテーブルが「更新が必要」になり、画面が「作成・更新」の案内で止まる。
  - NL2SQL: DB 管理チャットの会話の履歴・取得・送信・削除・実行が失敗する（列が無い）。ほかの画面は動く。
- **設定**: 新しい設定は無い。RAG の `RAG_ANSWER_RECORD_RETENTION_DAYS`（既定 0 = 無期限）が、削除した会話にも当たるようになる。日数は削除した時刻から数え、削除していない会話は消さない。DB 管理チャットには保存期間の設定が無く、期限なしで残る。
- **保存済みの会話**: 変わらない。更新の前に削除した会話は、行が無いので戻らない。

## 更新

[共通の更新手順](../../deployment.md) に従う。再配備（`suite-update.sh`）が 2 つの製品のシステムテーブルの作成・更新を行うので、手での適用は要らない。適用できなかったときは、「運用設定 › システムテーブル」の「作成・更新」か、次を実行する。

- `rag/backend` で `.venv/bin/python -m app.rag.system_schema_cli initialize`
- `nl2sql/backend` で `.venv/bin/python -m app.cli.nl2sql_system_schema --initialize`

## 確認

1. RAG は `.venv/bin/python -m app.rag.system_schema_cli status`、NL2SQL は `.venv/bin/python -m app.cli.nl2sql_system_schema --status` が `ready` になる。
2. RAG のチャットと DB 管理チャットで会話を 1 つずつ作って削除すると、履歴から消え、会話の URL を開いても出ない。
3. 次の件数が 1 ずつ増える。

   ```sql
   SELECT COUNT(*) FROM rag_conversations WHERE deleted_at IS NOT NULL;
   SELECT COUNT(*) FROM NL2SQL_DB_ADMIN_CHATS WHERE DELETED_AT IS NOT NULL;
   ```

## 戻し方

**旧版は足した列を読まないので、戻すと、利用者が削除した会話が履歴にまた出る。** 旧版の backend を起動する前に、削除した会話の行を消す。

1. RAG と NL2SQL の backend を止める。
2. 記録が必要なら、`rag_conversations`・`rag_messages`・`NL2SQL_DB_ADMIN_CHATS`・`NL2SQL_DB_ADMIN_CHAT_TURNS` の該当の行を書き出す。
3. 次を流す（メッセージとターンは、会話と一緒に消える）。

   ```sql
   WHENEVER SQLERROR EXIT ROLLBACK
   DELETE FROM rag_conversations WHERE deleted_at IS NOT NULL;
   DELETE FROM NL2SQL_DB_ADMIN_CHATS WHERE DELETED_AT IS NOT NULL;
   COMMIT;
   ```

4. 旧版の backend と frontend に同時に戻す。足した列は残してよい。

回答の記録・実行履歴・監査ログは、戻しても残る。
