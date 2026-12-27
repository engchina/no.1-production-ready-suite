---
id: D-7300
status: approved
decided: 2026-12-27
issue: 7300
guards:
  - platform/packages/ui/tests/chat-history-actions.test.tsx
  - rag/backend/tests/test_deleted_conversations_oracle.py
  - nl2sql/backend/tests/test_nl2sql_db_admin_chat_history.py
  - nl2sql/backend/tests/test_nl2sql_db_admin_chat_history_oracle_live.py
---

# D-7300 利用者が削除した会話は、どこからも見えなくし、記録は DB に残す

## 決定

- 会話の削除は、RAG のチャット・NL2SQL のチャット・DB 管理チャット・Agent の 4 つとも、行を消さずに見えなくする。RAG は `rag_conversations.deleted_at`、DB 管理チャットは `NL2SQL_DB_ADMIN_CHATS.DELETED_AT` に削除した時刻を書く。NL2SQL のチャットと Agent は、前からの残し方（ジョブの `chat_deleted`・Run の `deleted_thread_id`）のまま。
- 削除した会話は、本人にも system_admin にも出さない。一覧・件数・取得・続きの質問・作成中の回答の購読・停止・分岐の切り替え・名前の変更・添付・回答の評価は、どれも無い会話と同じ（404 か 0 件）。
- 管理者が見る場所は、今の実行履歴だけにする。削除した会話の一覧・復元・まとめての削除は作らない。
- 会話の添付は、削除のときに今までどおり消す。
- RAG の残した会話は、回答の記録と同じ保存期間（`RAG_ANSWER_RECORD_RETENTION_DAYS`）で消す。日数は削除した時刻から数える。設定が 0 なら期限なし。削除していない会話は、保存期間で消さない。DB 管理チャットには保存期間の設定が無いので、期限なしで残す。
- 個人用の資料を使った会話かの判定（D-7274）は、削除した会話のメッセージも見る。
- 削除の確認の文は 4 つの画面で同じにし、管理者が見る記録に残ることを書く。

## 理由

会話を物理的に消すと、後から「何を質問し、何を答えたか」を会話の単位で確かめられない（#7300）。一方で、利用者が消したつもりの会話がどこかに出ると、削除の意味が無くなる。

## 採らなかった案

- `status` に「削除」を足す: 使用中・アーカイブの状態と混ざり、CHECK 制約の作り直しと、状態を見るすべての所の直しが要る。
- 削除した会話を system_admin の一覧に出す: 会話の履歴に、利用者が消した会話が並ぶ。見る場所は実行履歴で足りる。
- 会話を別の表へ写してから消す: メッセージ・分岐・引用の形を 2 か所で保つことになる。

## AI への指示

- 会話の表を読む SQL を足すときは、RAG は `_oracle_conversation_access_predicate_sql`、DB 管理チャットは `DbAdminChatStore` を通す。直接 join するときは `deleted_at IS NULL` を付ける。
- 例外は、個人用の資料の判定（D-7274）、削除した会話の回答かの確認、安全チェックの伏せ字の CLI、保存期間の削除。
- 復元の画面・削除した会話の一覧を足す提案をしない。

## 守るテスト

- 先頭の `guards`（RAG は、会話の ID を受け取る API を OpenAPI から集めて、すべて 404 になることを確かめる）
