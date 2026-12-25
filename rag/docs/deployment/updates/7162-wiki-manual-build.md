# 既存環境の更新手順（#7162 Wiki の手動の構築）

Wiki の自動構築をやめ、ナレッジベースの「Wiki を構築」を押したときだけ構築するようにした。

- **migration**: 無い。保存済みの `wiki_build_enabled` は読まれなくなる（消さなくてよい）。
- **API**: `PUT /api/knowledge-bases/{id}/wiki`・`POST …/wiki/retry`・`POST …/wiki/documents/{document_id}/retry` は廃止。`POST …/wiki/build` と `POST …/wiki/documents/{document_id}/build` を使う。`GET …/wiki` の応答から `enabled` と `blocked_reason` を除いた。
- **文書の追加・更新**: 自動では構築しない。原文を更新した文書は「要更新」になり、構築し直すまで Wiki の検索に使わない（通常の検索では見つかる）。
- **チャット**: 自動構築がオフだったナレッジベースの構築済みの案内も、検索・回答プロファイルの「Wiki を使用する」がオンなら使う。使わせないときは、プロファイルでオフにする。

## 更新

[共通の更新手順](../../deployment.md) に従って更新する。更新の時に待機・構築中だった文書は、更新の後に続きから進む。**自動構築をオフにして止めていたナレッジベースの残りの待機も進み、モデルの利用料金がかかる。** 進めたくないときは、旧版を止めた後、新版を起動する前に、残りの待機を失敗にする（後から「Wiki を構築」で作り直せる）。

```sql
UPDATE rag_wiki_documents
   SET status = 'FAILED', failure_code = 'build_failed', lease_token = NULL, lease_until = NULL
 WHERE status IN ('QUEUED', 'RUNNING') OR failure_code = 'interrupted';
COMMIT;
```

## 確認

1. ナレッジベースの詳細の「Wiki ナビゲーション」に「Wiki を構築」がある。
2. 未構築の文書があるナレッジベースで、押すまで「待機」「構築中」が増えない。

## 戻し方

旧版のアプリケーションに戻す。保存済みの `wiki_build_enabled` がオンのナレッジベースは、自動の構築を再開する（モデルの利用料金がかかる）。
