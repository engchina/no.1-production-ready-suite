# 既存環境の更新手順（#7232 RAG の古い監査の表の廃止）

RAG だけの監査の表 `RAG_SEARCH_AUDIT`・`RAG_INGESTION_AUDIT` を廃止した。**保存済みの行は、3 製品共通の「監査ログ」へ移さずに削除する。**

- **migration**: `20261226_7232_retire_rag_audit_tables` が 2 つの表を行ごと削除する。破壊的の印があり、**承認つきの更新が済むまで RAG と Agent の画面は使えない**。監査ログの新しい列は、承認を待たずに CLI の `initialize` が先に足す（待つ間の監査の行を失わないため。データは消さない）。
- **消える行**: 検索と取り込みの計測の記録（日時・結果・件数・処理時間・エラーの種類など）。質問・文書の本文は入っていない。既定の設定（`RAG_AUDIT_PERSISTENCE=log`）では書かれないので、多くの環境では 0 件。
- **残るもの**: 計測は今までどおりアプリケーションのログ（logger `app.audit`）に出る。文書・会話・実行履歴・フィードバックは変えない。
- **環境変数**: `RAG_AUDIT_PERSISTENCE` は読まれなくなる。`.env` から消してよい。
- **フィードバックの詳細**: 「実行情報」の実行結果・処理時間・AI に渡した件数は、実行履歴から出す（保持期間を過ぎて消えた実行は「—」。処理時間は会話の回答があればその値）。検索方法・検索件数・リランク件数・安全チェック・設定 fingerprint は、API（`execution`）と画面から削除した。

## 更新の前（旧版のまま）

消える行の件数を確かめ、必要なら書き出す。

```sql
SELECT 'RAG_SEARCH_AUDIT' AS table_name, COUNT(*) AS row_count FROM rag_search_audit
UNION ALL
SELECT 'RAG_INGESTION_AUDIT', COUNT(*) FROM rag_ingestion_audit;
```

## 更新

[共通の更新手順](../../deployment.md) に従い、「作成・更新」で破壊的な変更を承認する。OCI Compute では `sudo platform/deploy/suite-update.sh` の後に次を実行し、`sudo platform/deploy/suite-restart.sh` で確かめる。

```bash
sudo -u ragsvc HOME=/var/lib/production-ready-rag .venv/bin/python -m app.rag.system_schema_cli initialize --allow-destructive
```

途中で止まったときは、同じ操作を繰り返す。

## 確認

システムテーブルの状態が正常で、次の件数が 0。

```sql
SELECT COUNT(*) AS retired_tables FROM user_tables
WHERE table_name IN ('RAG_SEARCH_AUDIT', 'RAG_INGESTION_AUDIT');
```

## 戻し方

旧版は削除した表を必要とするので、更新の前の DB のバックアップと旧版のアプリケーションを一緒に戻す。
