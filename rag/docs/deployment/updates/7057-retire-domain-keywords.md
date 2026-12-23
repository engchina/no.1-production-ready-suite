# 既存環境の更新手順（#7057 ドメインキーワードの廃止）

検索・回答プロファイルの「プロファイルの知識」から「ドメインキーワード」のタブ・Excel 取込・API（`/api/search-answer-profiles/{id}/domain-keywords*`）を削除した。登録済み Q&A・用語・同義語・業務ガイドは変えない。文書の再取込は要らない。

- **migration**: `20261223_7057_retire_domain_keywords` は、`RAG_SEARCH_ANSWER_PROFILE_KNOWLEDGE` の `KIND = 'domain_keywords'` の行を消し、`KIND` の CHECK 制約からこの種別を外す。破壊的の印があり、**承認つきの更新が済むまで RAG と Agent の画面は使えない**（保存した語が 0 件の環境も同じ）。
- **検索**: 登録した語があったプロファイルでは、長い質問（全文検索の語が `RAG_TEXT_SEARCH_MAX_TOKENS` を超える質問）で、その語が全文検索から落ちることがある。

## 更新の前（旧版のまま）

保存した語の件数を確かめ、残す必要があれば書き出す。削除後は復元できない。

```sql
SELECT search_answer_profile_id, JSON_SERIALIZE(payload_json RETURNING CLOB PRETTY) AS keywords
FROM rag_search_answer_profile_knowledge
WHERE kind = 'domain_keywords' AND JSON_EXISTS(payload_json, '$.keywords[0]');
```

全文検索で守る必要のある語は「用語・同義語」に登録し、`RAG_RUNTIME_TERMS_SEARCH_ENABLED=true` にする。この設定は、用語・同義語を登録したすべてのプロファイルの検索に効く。

## 更新

[共通の更新手順](../../deployment.md) に従い、「作成・更新」で破壊的な変更を承認する。OCI Compute では `sudo platform/deploy/suite-update.sh` の後に次を実行し、`sudo platform/deploy/suite-restart.sh` で確かめる。

```bash
sudo -u ragsvc HOME=/var/lib/production-ready-rag .venv/bin/python -m app.rag.system_schema_cli initialize --allow-destructive
```

## 確認

次が 0 になる。

```sql
SELECT COUNT(*) FROM rag_search_answer_profile_knowledge WHERE kind = 'domain_keywords';
```

## 戻し方

migration の適用前なら、旧版のアプリケーションに戻すだけでよい。適用後に旧版へ戻すときは、制約を元に戻し、適用の記録からこの migration の行を消す（消さないと、次の更新で適用済みと判定され、種別が残る）。消した語は、書き出した内容を画面から登録し直す。

```sql
ALTER TABLE rag_search_answer_profile_knowledge DROP CONSTRAINT rag_search_answer_profile_knowledge_kind_ck;
ALTER TABLE rag_search_answer_profile_knowledge ADD CONSTRAINT rag_search_answer_profile_knowledge_kind_ck
  CHECK (kind IN ('domain_keywords', 'approved_faq', 'runtime_knowledge'));
DELETE FROM rag_schema_migrations WHERE migration_name = '20261223_7057_retire_domain_keywords';
COMMIT;
```
