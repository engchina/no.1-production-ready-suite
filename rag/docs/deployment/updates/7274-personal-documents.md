# 既存環境の更新手順（#7274 個人用の資料）

利用者が自分だけの資料を登録し、共通の資料と一緒に検索できるようにした。権限を付けるまで、画面も検索も変わらない。

- **migration**: `20261227_7274_personal_documents` が `RAG_DOCUMENTS` と `RAG_KNOWLEDGE_BASES` に `OWNER_USER_UUID`（空のまま）と索引を足す。破壊的ではなく、承認は要らない。索引の作り直しも要らない。RAG と Agent の画面は、更新（下の「更新」）が済むまで使えない。
- **API**: `/api/personal-documents`（一覧・登録・詳細・取り込みのやり直し・削除）と `/api/personal-documents/usage` を足した。`POST /api/search` とチャットの送信に `include_personal_documents`（既定 `true`）、会話の質問と実行履歴の応答に `personal_documents` を足した。今までの要求は、個人用の資料が無ければ同じ結果になる。
- **MCP**: ツールの引数は変えない。呼び出した利用者に個人用の資料があれば検索に入る。データの範囲（検索・回答プロファイル）を決めた業務 Agent では使わない。
- **権限**: 「AI 活用」に「個人用の資料」（`menu.personal_documents`）を足した。どのロールにも自動で付けない。この権限だけでは、共通の資料を見ることも変えることもできない。
- **見え方**: 本人は自分の資料だけ。system_admin は全員の資料の表示と削除だけで、検索・チャットには使えない。`rag.feedback.manage` の人には、ほかの人が個人用の資料も検索した回答の記録を出さない。
- **環境変数**: `RAG_PERSONAL_DOCUMENTS_MAX_FILES`（1 人の件数。既定 `200`）と `RAG_PERSONAL_DOCUMENTS_MAX_BYTES`（1 人の合計の大きさ。既定 2 GiB）を足した。一度に送れる件数と大きさは、共通の `RAG_MAX_UPLOAD_FILES`・`RAG_MAX_UPLOAD_BYTES` に従う。

## 更新

[共通の更新手順](../../deployment.md) に従う。「作成・更新」で migration を当てる。使う人のロールに「個人用の資料」を付ける。

## 確認

1. 権限を付けた利用者の「AI 活用」に「個人用の資料」が出る。資料を登録すると、すぐに取り込みが始まる。
2. 取り込みの後、チャットと RAG 検索に「個人用の資料も検索」が出て、自分の資料に「個人用」の印が付く。
3. 別の利用者と system_admin で同じ質問をしても、その資料は出ない。
4. 「監査ログ」の資料の登録に、ファイル名ではなく「個人用の資料」と出る。

## 戻し方

**使うのをやめるだけなら、ロールから「個人用の資料」を外す**。画面と切り替えが出なくなり、検索は共通の資料だけになる。登録した資料は残り、権限を戻すと使える。

**旧版へ戻す前に、個人用の資料を必ず削除する。** 旧版は持ち主の列を読まないので、残した資料がほかの利用者の一覧と検索に出る。

1. ロールから「個人用の資料」を外し、新しい登録を止める。
2. system_admin で「個人用の資料」を開き、全員の資料を削除する。
3. 次の件数が 0 になったことを確かめる。

   ```sql
   SELECT COUNT(*) FROM rag_documents WHERE owner_user_uuid IS NOT NULL;
   ```

4. 空になった個人用のナレッジベースを消し、個人用の記録だけの印を外してから、RAG を旧版に戻す。旧版は印だけの記録を読めず、その会話を開けないため。質問と回答は残る。

   ```sql
   DELETE FROM rag_knowledge_bases WHERE owner_user_uuid IS NOT NULL;
   UPDATE rag_messages SET file_scope_json = NULL
   WHERE file_scope_json IS NOT NULL AND JSON_VALUE(file_scope_json, '$.method') IS NULL;
   COMMIT;
   ```

足した列と索引は残っていても旧版の動作に影響しない。
