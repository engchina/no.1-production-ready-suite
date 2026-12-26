# 既存環境の更新手順（#7274 個人用の資料）

利用者が自分だけの資料を登録し、共通の資料と一緒に検索できるようにした。権限を付けるまで、画面も検索も変わらない。

- **migration**: `20261227_7274_personal_documents` が `RAG_DOCUMENTS` と `RAG_KNOWLEDGE_BASES` に `OWNER_USER_UUID` と索引を、`RAG_CITATION_FEEDBACK` に `PERSONAL_DOCUMENTS` を足す（どの列も空のまま）。破壊的ではなく、承認は要らない。索引の作り直しも要らない。RAG と Agent の画面は、更新（下の「更新」）が済むまで使えない。
- **API**: `/api/personal-documents`（一覧・登録・詳細・取り込みのやり直し・削除）と `/api/personal-documents/usage` を足した。`POST /api/search` とチャットの送信に `include_personal_documents`（既定 `true`）、会話の質問と実行履歴の応答に `personal_documents` を足した。今までの要求は、個人用の資料が無ければ同じ結果になる。
- **MCP**: ツールの引数は変えない。呼び出した利用者に個人用の資料があれば検索に入る。データの範囲（検索・回答プロファイル）を決めた業務 Agent では使わない。
- **権限**: 「AI 活用」に「個人用の資料」（`menu.personal_documents`）を足した。どのロールにも自動で付けない。この権限だけでは、共通の資料を見ることも変えることもできない。
- **見え方**: 本人は自分の資料だけ。system_admin は全員の資料の表示と削除だけで、検索・チャットには使えない。`rag.feedback.manage` の人には、ほかの人が個人用の資料も検索した回答の記録を出さない。一度でも個人用の資料を検索した会話は、その後に切り替えをオフにした回答も同じ（前の回答の内容が、会話の履歴を通して入るため）。Agent と外部のクライアント（MCP）からの回答は、会話が RAG から見えないので、個人用の資料を登録したことのある人の分をすべて同じに扱う。これらの回答は、登録済みQ&A と評価ケースにも反映できない。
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

**旧版へ戻す前に、個人用の資料と、その内容が入った記録を必ず片付ける。** 旧版は持ち主の列も回答の印も読まない。残すと、資料はほかの利用者の一覧と検索に、回答は `rag.feedback.manage` の人の回答の記録に出て、登録済みQ&A にも反映できてしまう。

1. ロールから「個人用の資料」を外し、新しい登録を止める。
2. system_admin で「個人用の資料」を開き、全員の資料を削除する。**画面が起動しないときは**、1 と 2 の代わりに、次の手順 3 の後で「画面を使わずに資料を消す」の SQL を流す。
3. RAG の backend と取り込みの worker を止める。止めないと、片付けの間に新しい記録が増える。
4. 記録を片付ける（SQL*Plus か SQLcl で、DB の `rag_` の表を持つユーザーで流す）。途中で失敗すると、何も変えずに終わる。原因を直して最初から流し直す。`ORA-20001` で止まったときは、個人用の資料を検索した会話が、続きを送れるまま残っている。

   ```sql
   WHENEVER SQLERROR EXIT ROLLBACK
   -- 続きの質問を送れなくする。旧版で続けると、前の回答の内容が印の無い回答の記録に入る。
   UPDATE rag_conversations SET status = 'ARCHIVED'
   WHERE conversation_id IN (
       SELECT conversation_id FROM rag_messages
       WHERE JSON_VALUE(file_scope_json, '$.personal_documents') = 'true');
   -- フィードバック（本文の写しも一緒に消える）と、回答の記録。
   DELETE FROM rag_citation_feedback WHERE personal_documents = 1;
   DELETE FROM rag_answer_records
   WHERE JSON_VALUE(diagnostics_json, '$.personal_documents') = 'true';
   -- この後で会話の印を消す。続きを送れる会話が残っていれば、ここで止める。
   DECLARE
       v_open NUMBER;
   BEGIN
       SELECT COUNT(*) INTO v_open FROM rag_conversations
       WHERE status <> 'ARCHIVED' AND conversation_id IN (
           SELECT conversation_id FROM rag_messages
           WHERE JSON_VALUE(file_scope_json, '$.personal_documents') = 'true');
       IF v_open > 0 THEN
           RAISE_APPLICATION_ERROR(-20001, '続きを送れる会話が残っています。');
       END IF;
   END;
   /
   -- 旧版は印だけの記録を読めず、その会話を開けない。
   UPDATE rag_messages SET file_scope_json = NULL
   WHERE file_scope_json IS NOT NULL AND JSON_VALUE(file_scope_json, '$.method') IS NULL;
   DELETE FROM rag_knowledge_bases WHERE owner_user_uuid IS NOT NULL;
   COMMIT;
   ```

5. 次の件数がすべて 0 になったことを確かめてから、RAG を旧版に戻す。

   ```sql
   SELECT
       (SELECT COUNT(*) FROM rag_documents WHERE owner_user_uuid IS NOT NULL) AS documents,
       (SELECT COUNT(*) FROM rag_knowledge_bases WHERE owner_user_uuid IS NOT NULL) AS bases,
       (SELECT COUNT(*) FROM rag_answer_records
        WHERE JSON_VALUE(diagnostics_json, '$.personal_documents') = 'true') AS answers,
       (SELECT COUNT(*) FROM rag_citation_feedback WHERE personal_documents = 1) AS feedback
   FROM dual;
   ```

### 画面を使わずに資料を消す

新版が起動しない障害で戻すときに使う。原本のファイルは Object Storage に残るので、後で登録し直すなら、先に次の結果を書き出しておく（ファイル名を含む。共有しない）。

```sql
SELECT owner_user_uuid, file_name, object_storage_path
FROM rag_documents WHERE owner_user_uuid IS NOT NULL;
```

次の SQL で資料と chunk を消す。

```sql
WHENEVER SQLERROR EXIT ROLLBACK
DELETE FROM rag_ingestion_segments WHERE document_id IN (
    SELECT document_id FROM rag_documents WHERE owner_user_uuid IS NOT NULL);
DELETE FROM rag_ingestion_jobs WHERE document_id IN (
    SELECT document_id FROM rag_documents WHERE owner_user_uuid IS NOT NULL);
DELETE FROM rag_chunks WHERE document_id IN (
    SELECT document_id FROM rag_documents WHERE owner_user_uuid IS NOT NULL);
DELETE FROM rag_documents WHERE owner_user_uuid IS NOT NULL;
COMMIT;
```

原本が要らなくなったら、書き出した `object_storage_path` のファイルも消す。

### 残るもの

- 会話: 質問と回答は残り、本人と system_admin だけが読める（旧版も同じ）。個人用の資料を検索した会話は「アーカイブ済み」になり、続きを送れない。新しい会話を始める。
- 実行履歴: 本人と system_admin だけが読める（旧版も同じ）。
- Agent の会話: Agent の画面で本人と system_admin だけが読める。**旧版に戻した後は、個人用の資料を使った Agent の会話を続けない**（前の回答の内容が質問に入り、旧版の回答の記録に残る）。新しい会話を始めるよう、利用者に伝える。
- 消える回答の記録: 個人用の資料も検索の範囲に入っていた回答は、共通の資料だけを引用したものも消える。個人用の資料を登録したことのある人の、Agent と外部のクライアント（MCP）からの回答も同じ。
- 足した列と索引: 残っていても旧版の動作に影響しない。
