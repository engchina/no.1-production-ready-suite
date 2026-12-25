# 既存環境の更新手順（#7184 Graph の関係型・名寄せ・「厳密」の廃止）

Graph の構築設定から、結果に効かない項目を削除した。

1. 抽出方法の「厳密」。「型を指定」が、指定した型以外のエンティティを残さない動きになる
2. 関係型（名前・向き・始点・終点）
3. 「同じエンティティをまとめる」

**構築済みの Graph は、再構築するまで変わらない。** ただし、同じ名前のエンティティをまとめて経路や隣を探す処理は、更新した時点でなくなる。

- **migration**: `20261225_7184_retire_graph_relation_types` は、保存済みの構築の設定から `relation_types`・`relation_mappings`・`normalize_entities` を除き、`mode` の `guided`・`strict` を `typed` に変え、設定の指紋を計算し直す（再構築は求めない）。破壊的の印があり、**承認つきの更新が済むまで RAG と Agent の画面は使えない**。
- **次の構築から変わること**: 「型を指定」（旧 `guided`）では、一覧に無い型のエンティティと、それにつながる関係が Graph に入らなくなる。旧「厳密」では、関係型を設定していなかったために 0 件だった関係が入るようになる。
- **MCP**: 出力の形の版（`schema_version`）を 50 に上げ、Graph の関係から `directed` を除いた。

## 更新の前（旧版のまま）

1. 実行中の構築が無いことを確認する（0 件）。

```sql
SELECT COUNT(*) AS active_builds FROM rag_kb_graph_builds
WHERE state IN ('QUEUED', 'RUNNING', 'CANCELLING');
```

2. 失われる設定を確認する。記録が必要なら `config_json` を export する。

```sql
SELECT knowledge_base_id, revision, JSON_VALUE(config_json, '$.config.mode') AS extraction_mode,
       JSON_QUERY(config_json, '$.config.relation_types') AS relation_types
FROM rag_kb_graph_configs
WHERE JSON_EXISTS(config_json, '$.config.relation_types[0]')
   OR JSON_VALUE(config_json, '$.config.mode') IN ('guided', 'strict');
```

3. 戻す可能性があるなら DB のバックアップを取る。削除後は復元できない。

## 更新

[共通の更新手順](../../deployment.md) に従い、「作成・更新」で破壊的な変更を承認する。OCI Compute では `sudo platform/deploy/suite-update.sh` の後に次を実行し、`sudo platform/deploy/suite-restart.sh` で確かめる。

```bash
sudo -u ragsvc HOME=/var/lib/production-ready-rag .venv/bin/python -m app.rag.system_schema_cli initialize --allow-destructive
```

途中で止まったときは、同じ操作を繰り返す。

## 確認

1. システムテーブルの状態が正常で、次の件数が 0。

```sql
SELECT COUNT(*) AS retired_settings FROM rag_kb_graph_configs
WHERE JSON_EXISTS(config_json, '$.config.normalize_entities')
   OR JSON_VALUE(config_json, '$.config.mode') IN ('guided', 'strict');
```

2. 構築済みのナレッジベースの Graph を開き、「再構築が必要」の表示が更新の前から増えていない。
3. 検索・回答プロファイルを選んで質問を検索し、原文が出る。

## 戻し方

旧版は削除した設定の項目を必要とするので、アプリケーションだけを戻しても動かない。更新の前の DB のバックアップと旧版のアプリケーションを一緒に戻す。
