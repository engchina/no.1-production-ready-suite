# 既存環境の更新手順（#7674 言語資源の公開版と草稿の hash を同じ計算にする）

中身が同じ草稿と公開版を比べても、「取込設定に差分があります」と出ていた。公開版は保存していた項目だけ、草稿は全項目から hash を計算していたため。どちらも全項目から計算し、項目の欠けた保存済みのデータは migration で直す（リリース前なので、欠けたまま読む互換は残さない）。

- **migration**: `20270102_7674_language_pack_all_fields`。言語資源の公開版（`RAG_LANGUAGE_PACK_RELEASES`）と下書き（`RAG_LANGUAGE_PACK_STATE`）に、後から足した項目を組み込みの値で入れ、公開版の `CONTENT_HASH`・`INGEST_HASH` を計算し直す。利用者が変えた値・版の番号・公開の履歴は変えない。データは消さないので承認は要らず、**通常の更新（`suite-update.sh`）の中で当たる**。
- **当たるまでの見え方**: 未適用の間は、RAG と Agent の画面がデータベースの更新の案内になる。手元の開発環境など `suite-update.sh` を使わない環境では、「システム設定 › データベース › RAG システムテーブル」の「作成・更新」を押すか、`python -m app.rag.system_schema_cli initialize` を実行する。
- **「再処理を推奨」**: 今の公開版に、取込の項目（`entity_cues.organization_suffix_min_chars`。#7091）が欠けていた環境では、その版で作った文書が「再処理を推奨」になる。文書と索引は消えず、そのまま検索できる。今の言語資源で作り直すときだけ再処理する。前の抽出・Chunk は再利用されないので、途中の工程からではなく、画面が示す工程から始める。
- **直らない公開版**: 値が今の検証に通らない公開版は、変えずに残す（ログに `language_pack_retired_fields_release_unreadable`）。今の公開版がそうなら、配備の確認が NG になる（[保存契約](../../language-pack-current-contract.md)）。
- **環境変数・API**: 変更は無い。

## 更新の前（確認だけ。読み取り）

項目の欠けた公開版と、「再処理を推奨」になる文書の範囲を確かめる。

```sql
SELECT release_id, version, ingest_hash
FROM rag_language_pack_releases
WHERE NOT JSON_EXISTS(effective_json, '$.entity_cues.organization_suffix_min_chars')
ORDER BY version;

SELECT language_pack_release_id, language_pack_ingest_hash, COUNT(DISTINCT document_id) AS documents
FROM rag_chunk_sets
WHERE is_active = 1
GROUP BY language_pack_release_id, language_pack_ingest_hash;
```

## 更新

[共通の更新手順](../../deployment.md) に従い、3 製品を一緒に更新する（`suite-update.sh`）。

## 確認

1. `python -m app.rag.system_schema_cli check` が `status=ready` を返す。
2. 「言語資源」で、変更していない草稿の「差分と影響を確認する」を押し、差分も「取込設定に差分があります」の警告も出ない。
3. 取込の項目を 1 つ変えて保存し、もう一度確認すると、差分と警告の両方が出る。

## 戻し方

3 製品を同時に前の版へ戻す。直したデータは全項目がそろっているので、前の版でもそのまま読める。「再処理を推奨」の表示は、戻しても消えない。
