# 既存環境の更新手順（#7354 RAG と NL2SQL の前のチャットを消す）

**この版の更新は、前のチャットの会話を消す。消した会話は戻せない。** 管理者が承認して更新するまで、RAG と NL2SQL の画面は設定のページを除いて止まる（「システムテーブルの作成・更新が必要です」と出る）。止まるのは画面だけで、Agent と外部のクライアントからの MCP の呼び出しは受け付ける。利用者の少ない時間に、続けて最後まで行う。

RAG と NL2SQL の「前のチャット」（`/previous-chat`）が無くなり、チャットは 3 製品で共通の「チャット」だけになる。

## 消えるもの

- 前のチャットの会話・回答・会話に添付したファイル・共有リンク。共通の「チャット」へは移さない。
- 前のチャットの実行履歴と、その処理の経過。
- RAG と NL2SQL の「運用設定 › チャットの添付」の画面・設定・権限（添付は共通の「チャット」の機能で、設定は Agent にある）。
- 「回答の書き方」の自動の更新。本人が書いた文と過去の版は残り、今までどおり回答に使う。

## 残るもの

- 共通の「チャット」の会話・添付・共有。
- RAG 検索・Wiki 検索・Graph 検索・SQL 生成・品質評価の実行履歴と、Agent・外部の MCP クライアントが使った回答と SQL の記録。
- 評価（役に立った・立たなかった）。前のチャットの回答への評価も残るが、元の会話は開けない。
- 「DB 管理チャット」（NL2SQL）の会話。
- MCP のツール（`rag_chat`・`rag_search`・`nl2sql_query` など）と、外部の API キー。使い方も結果の形も変わらない。

## 更新の前に

1. 残したい会話がある利用者に、更新の前の画面で「ダウンロード」から保存するよう伝える。
2. 実行中の質問が終わるのを待つ。
3. Autonomous AI Database の自動バックアップが有効で、保持期間の中にあることを確かめる（[共通の注意](../../deployment.md) の「データを削除する migration」）。

## 更新

[共通の更新手順](../../deployment.md) に従い、3 製品を一緒に更新する（`suite-update.sh`）。データを消す migration は、再配備では実行されない。RAG と NL2SQL のそれぞれで、system_admin が「運用設定 › システムテーブル」の「作成・更新」を押し、確認ダイアログで消えるデータを確かめて「削除して更新」を押す（コマンドなら `initialize --allow-destructive`）。

- RAG: `20261228_7354_retire_rag_chat`
- NL2SQL: `033_remove_sql_chat_data.sql`

どちらも、途中で止まったらもう一度実行してよい。Agent に migration は無く、画面も止まらない。

`platform/.env`・製品の `.env` に次の変数があれば消す（読まれなくなる）: `NL2SQL_CHAT_RESULT_MAX_ROWS`・`NL2SQL_CHAT_RESULT_MAX_CELL_CHARS`・`NL2SQL_CHAT_RESULT_MAX_BYTES`・`NL2SQL_CHAT_RESULT_RETENTION_SECONDS`・`RAG_CHAT_MAX_COMPARE_MODELS`・`RAG_CHAT_MAX_ACTIVE_ANSWERS_PER_USER`。

## 確認

1. RAG と NL2SQL の「AI 活用」の「チャット」で質問し、資料と SQL を使う回答が返る。
2. RAG と NL2SQL のサイドナビに「チャットの添付」が無い。
3. RAG と NL2SQL の「実行履歴」に、更新の前の検索・SQL 生成の実行が残っている。
4. 外部の MCP クライアントを使っているなら、同じ API キーで `rag_search` か `nl2sql_query` を 1 回呼ぶ。

## 戻し方

**migration を実行する前**なら、3 製品を同時に前の版へ戻せる。データは変わっていない。

**migration を実行した後**は、プログラムだけを前の版へ戻せない（前の版は、消した表を読む）。不具合は新しい版の修正で直す。前のチャットの会話が要るときは、[共通の注意](../../deployment.md) の「書き出す前に消えたデータを、DB のバックアップから取り出す」に従い、バックアップから作った別のデータベースから取り出す。元のデータベースを過去の時点へ戻さない（3 製品のその後のデータも消える）。

取り出す表: RAG は `RAG_CONVERSATIONS`・`RAG_MESSAGES`、NL2SQL は `NL2SQL_STATE_DOCUMENTS` の `COLLECTION` が `history` と `jobs` の行、添付は `PLATFORM_CHAT_ATTACHMENTS`。
