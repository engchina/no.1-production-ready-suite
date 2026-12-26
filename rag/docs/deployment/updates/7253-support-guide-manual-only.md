# 既存環境の更新手順（#7253 業務ガイドのアーカイブと下書きの作成の削除）

業務ガイドの作り方を手入力だけにし、アーカイブを削除に置き換えた（決定は [D-7229](../../decisions/D-7229-simple-support-guide.md)）。#7229 より前の版から更新するときは、[#7229 の手順](./7229-simple-support-guide.md) に従う。

- **migration**: `20261226_7253_unpublish_archived_guides` は、アーカイブしてある業務ガイドを未公開の下書きに戻す。公開の履歴は残る。データは消さないので、承認は要らない。RAG と Agent の画面は、更新（下の「更新」）が済むまで使えない。
- **画面**: 戻したガイドは「下書きのみ」として一覧に出る。回答には使われない。要らなければ、一覧の「操作」から削除する。
- **API**: `support-guides` の `/import/process/workbook`・`/import/process/preview`、ガイドごとの `/archive`・`/restore`、一覧の `include_archived`、応答の `status` を削除し、ガイドごとの `DELETE` を足した。
- **環境変数**: `RAG_SUPPORT_GUIDE_IMPORT_CONCURRENCY`・`RAG_SUPPORT_GUIDE_IMPORT_MAX_ROWS` は読まれなくなる。`.env` から消してよい。
- **変わらないもの**: 公開中のガイド、下書き、公開の履歴、回答の流れ、MCP。再索引は要らない。

## 更新

[共通の更新手順](../../deployment.md) に従い、「作成・更新」を実行する。OCI Compute では `sudo platform/deploy/suite-update.sh` の後に次を実行し、`sudo platform/deploy/suite-restart.sh` で確かめる。

```bash
sudo -u ragsvc HOME=/var/lib/production-ready-rag .venv/bin/python -m app.rag.system_schema_cli initialize
```

## 確認

更新の後、次の件数が 0。

```sql
SELECT COUNT(*) AS archived_guides FROM rag_support_guides WHERE status = 'archived';
```

## 戻し方

旧版のアプリケーションに戻せば動く。表の形は変えていない。戻したガイドは、旧版でもアーカイブではなく未公開のまま出る。**旧版で新しくアーカイブしない。** migration は 2 回実行されないので、もう一度更新した後に「公開中」と出るのに回答に使われないガイドになる。アーカイブしてしまったときは、もう一度更新した後に次を実行する。

```sql
UPDATE rag_support_guides
SET status = 'active', published_revision = NULL, published_sha256 = NULL
WHERE status = 'archived';
COMMIT;
```

削除したガイドは、DB のバックアップからだけ戻せる。
