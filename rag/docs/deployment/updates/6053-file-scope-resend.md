# 資料の再検索が「同じ質問の送り直し」になり、外した資料が会話の全体に効く（#6053）

RAG のチャットと RAG 検索の「資料を選んで再検索」は、主ボタンを押すと面を閉じ、同じ質問を通常の送信の経路でもう一度送る。チャットは会話の末尾に質問（検索の範囲の印つき）と回答が足され、RAG 検索は同じ質問を検索し直して結果を置き換える。Agent のチャットは今までの形のまま（#6057）。

- **更新の手順**: 列を足す migration `20261130_6053_chat_file_scope`（`rag_conversations.excluded_documents_json`・`rag_messages.file_scope_json`。どちらも CLOB。データは変えない）がある。再配備（`suite-update.sh`）は RAG の system schema の作成・更新（`init_script.sh` の `initialize_database_schema`）を行うので、手での適用は要らない。再配備の後に `system_schema_cli status` が `ready` であることを確かめる。ADB に届かずに適用できなかったときは、「システム設定 › データベース › RAG システムテーブル」の「作成・更新」か、`rag/backend` で `.venv/bin/python -m app.rag.system_schema_cli initialize` を実行する。適用の前は、チャットの会話の取得と送信が失敗する（列が無い）。
- **方法は 2 つ**: 「選んだ資料だけで回答」（既定。選んだ資料の中だけを探す。1 件以上）と「ほかの資料も探して回答」（選んだ資料は必ず根拠に渡し、外していない残りからも探す。0 件でも押せる）。「選んだ資料に追加して探す」と「別の資料を探す」は、候補の確認が無くなると同じ結果になるので 1 つにまとめた。候補の確認の面・「さらに候補を探す」・同じ場所の「回答 1 / 回答 2」・「この質問を最初から探す」は無い。
- **外した資料**: 一覧に出ていて選ばなかった資料は会話の除外に入り、その会話の送り直しにも、新しく打った質問にも使わない。入力欄の上の「この会話では N 件の資料を外しています」から一覧を開いて戻す（すべて戻すもある）。戻した資料は、次に送る質問から使う。「この資料だけに絞る」「必ず使う」は、その送り直しの 1 回だけ。RAG 検索の画面は会話を持たないので、外した資料は画面で持ち、質問を打ち直して「検索」を押すと無くなる。
- **送り直しの入口の扱い**: 資料を選んだ送り直しは、今までの再回答と同じく、業務ガイドの照合と登録済み Q&A を通さない。新しく打った質問は通常の入口（業務ガイド・登録済み Q&A を含む）を通し、検索の範囲から会話で外している資料だけを除く。
- **保存済みの再回答**: #6053 より前に作った「回答 2」以降の版は、画面に出なくなる（会話の履歴も元の回答を使う）。
- **API の変更**（互換は持たない）:
  - 消した: `GET` / `POST /api/search/answers/{trace_id}/review`。会話のメッセージの `has_file_review`。
  - `POST /api/chat/conversations/{id}/messages/stream` の要求に `file_scope`（`method`: `only` / `mix`、`selected`・`excluded`: 文書 ID とファイル名の配列）が増えた。選んだ資料が上限（`RAG_FILE_REVIEW_MAX_FILES`）を超える要求、`only` で選んだ資料が無い要求は 422。
  - `GET /api/chat/conversations/{id}` の応答に `excluded_documents`、質問のメッセージに `file_scope`（方法・選んだ資料のファイル名・新しく外した数）が増えた。
  - 増えた: `POST /api/chat/conversations/{id}/excluded-documents/restore`（`document_ids`。無ければすべて戻す。残りを返す）、`GET /api/search/file-scope`（`selection_limit`）。
  - `POST /api/search`・`/api/search/stream` は、`filters.include_document_ids` と `required_document_ids` の数が上限を超えると 422。
  - MCP の `file_selection`・`rag_file_review_limits` は変えていない（Agent が使う）。
- **残した列**: `rag_answer_records` の `review_state`・`review_request`・`review_root_id`・`review_version` は書かなくなったが、列とフィードバックの集計（再検索した質問の数）は残している（#6058 で整理した。次の節）。
