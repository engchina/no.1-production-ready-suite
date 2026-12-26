# 既存環境の更新手順（#7229 業務ガイドの作り直し）

業務ガイドの入力を 9 項目に減らし、使うガイドをモデルが選ぶようにした（決定は [D-7229](../../decisions/D-7229-simple-support-guide.md)）。**今ある業務ガイドは、公開中のものも含めてすべて消える。新しい形へは変換しない。**

- **migration**: `20261226_7229_simple_support_guides` は次を行う。破壊的の印があり、**承認つきの更新が済むまで RAG と Agent の画面は使えない**。
  - 前の形の業務ガイドを、下書き・公開の版・公開の履歴とも削除する（`RAG_SUPPORT_GUIDES`・`RAG_SUPPORT_GUIDE_REVISIONS` の行）。
  - 質問の例の埋め込みの表 `RAG_SUPPORT_GUIDE_EMBEDDINGS` を削除する。
  - 言語資源の公開版・下書き・検索・回答プロファイルの上書きから、読まれなくなった `guide_import_cues` と `answer_labels.guide_approval_template` を除く。
- **変わらないもの**: 登録済み Q&A、用語・同義語、会話、回答の記録、検索・回答プロファイルの「業務ガイドを使用する」の ON / OFF。再索引は要らない。
- **文書解析サービス**: 言語資源の項目が 2 つ減るので、backend と一緒に更新して再起動する（`suite-update.sh` は一緒に更新する）。旧版のままだと、構造化データ（Excel・CSV など）の取込が `language_pack_rejected` で失敗する。
- **環境変数**: 次の 4 つは読まれなくなる。`.env` から消してよい。
  - `RAG_SUPPORT_GUIDE_SEMANTIC_MATCH_ENABLED`
  - `RAG_SUPPORT_GUIDE_SEMANTIC_THRESHOLD`
  - `RAG_SUPPORT_GUIDE_CLOSE_MATCH_CLARIFICATION_ENABLED`
  - `RAG_SUPPORT_GUIDE_CLOSE_MATCH_MARGIN`
- **モデルの呼び出し**: 業務ガイドを使うプロファイルに公開したガイドがあると、質問ごとに 1 回（用途 `guide.select`）呼ぶ。以前の条件の読み取り（`query.conditions`）は無くなる。
- **API**: 検索・回答プロファイルの `support-guides` の `/import`・`/import/preview`・`/export` と、ガイドごとの `/validate` を削除した（文章・Excel から下書きを作る `/import/process` は残る）。
- **MCP**: 出力の形の版（`schema_version`）を 51 に上げた。`rag_chat` の `guide` の条件から状態・扱い・適用範囲を除き、`decision` は `answer` / `clarify` / `branch` の 3 つにした。確認の id（`conditions` のキー）は `guide:<業務ガイドの id>:<確認の id>` になる。固定の id を渡している外部のクライアントは直す。RAG と Agent は一緒に更新する。

## 更新の前（旧版のまま）

1. 消える業務ガイドを確認する。

```sql
SELECT search_answer_profile_id, guide_id, title, published_revision, updated_at
FROM rag_support_guides
ORDER BY search_answer_profile_id, title;
```

2. 使っているガイドは、画面の「書き出し」で JSON に保存する。更新の後に、手順の文章を見ながら登録し直すための控えで、新しい画面へは取り込めない。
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
SELECT COUNT(*) AS retired_tables FROM user_tables
WHERE table_name = 'RAG_SUPPORT_GUIDE_EMBEDDINGS';
```

2. 検索・回答プロファイルの「業務ガイド」で「新しい業務ガイド」を開き、手順の文章から下書きを作る。資料と頁を直して「試す」で回答を確かめ、公開する。
3. そのプロファイルを選んだチャットで質問し、公開したガイドの手順で答える。

## 戻し方

旧版は削除した表と前の形のガイドを必要とするので、アプリケーションだけを戻しても動かない。更新の前の DB のバックアップと旧版のアプリケーションを一緒に戻す。
