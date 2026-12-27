# 既存環境の更新手順（#7236 チャットの質問の編集とやり直し）

チャットの過去の質問を編集してやり直せる。元のやり取りは分岐として残る。

- **migration**: `20261226_7236_chat_branches`。`rag_messages.parent_message_id`・`rag_messages.excluded_documents_json`・`rag_conversations.active_message_id` を足す。列を足すだけで、データは変えない。適用の前は、チャットの会話の取得と送信が失敗する（列が無い）。
- **設定**: 変更なし。
- **保存済みの会話**: 足した列が空の会話は、今までどおり 1 本の並びで開く。
- **API**: `POST /api/chat/conversations/{id}/messages/stream` と、登録済み Q&A・回答前の確認の候補の要求に `parent_message_id`、`GET /api/chat/conversations/{id}` に `message_id`、質問のメッセージに `previous_branch_id`・`next_branch_id` が増えた。`POST /api/chat/conversations/{id}/branch` が増えた。どれも省略でき、省略すると最後に使った分岐を使う。

## 更新

[共通の更新手順](../../deployment.md) に従う。再配備（`suite-update.sh`）が RAG の system schema の作成・更新を行うので、手での適用は要らない。適用できなかったときは、「システム設定 › データベース › RAG システムテーブル」の「作成・更新」か、`rag/backend` で `.venv/bin/python -m app.rag.system_schema_cli initialize` を実行する。

## 確認

1. `rag/backend` で `.venv/bin/python -m app.rag.system_schema_cli status` が `ready` になる。
2. チャットで 2 回質問し、1 つ目の質問の「編集してやり直す」から言い換えて送ると、言い換えた質問だけが出る。
3. 矢印のボタンで前の質問に切り替えると、元の 2 つの往復が出る。

## 戻し方

旧版の backend と frontend に同時に戻す。足した列は残してよい。旧版では、やり直した質問も同じ会話に作った順で並ぶ。
