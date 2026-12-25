# 既存環境の更新手順（#7174 Graph の訂正・公開待ち・Select AI などの廃止）

Graph を「ナレッジベースごとに構築し、質問で検索する」だけの機能にした。次の 6 つを画面・API・表から削除した。

1. Select AI による検索（`strategy=select_ai`）
2. 訂正と審査（名前・種類・非表示・統合・別名・手で足す関係・品質の確認）
3. 公開待ち（構築が成功したら、そのまま検索に使う）
4. 関係の型の提案（構築の後のモデルの呼び出し）
5. 原文の参照図と、起点の推薦
6. ナレッジベースをまたぐ同じエンティティの候補

構築・再構築・削除、質問の検索、「全体を表示」、隣の展開、経路、出力、チャットでの利用は変えない。構築済みの Graph は再構築しなくても使える。

- **migration**: `20261225_7174_retire_graph_extras` は `RAG_KB_GRAPH_EDITS`・`RAG_GLOBAL_GRAPH_PLAN_CALLS`・`RAG_GLOBAL_GRAPH_REC_CALLS` を行ごと削除し、手で足した関係と、モデルが提案した関係（**採用したものも含む**）を削除する。公開待ちの構築は「取り消し」になる。保存済みの構築の設定から `publication`・`map_relations` と、型の「説明と例」（型の提案だけが使っていた）を除き、設定の指紋を計算し直す（再構築は求めない）。破壊的の印があり、**承認つきの更新が済むまで RAG と Agent の画面は使えない**。
- **訂正した内容**: 名前・種類・非表示・統合・別名は、抽出したときの内容に戻る。**非表示にしていた項目は、また表示される。**
- **権限**: `rag.graph.build` だけで、構築した Graph が検索に使われるところまで進む。`rag.graph.publish` は Graph の削除に使う（コードは同じ。画面の名前は「Graph の削除」）。`rag.graph.edit` は抽出の設定に使う。付与は変わらないので、構築だけを任せていた利用者を見直す。
- **環境変数**: `RAG_GRAPH_SELECT_AI_POLICY_JSON`・`RAG_GRAPH_SELECT_AI_HOURLY_CALLS`・`RAG_GRAPH_SELECT_AI_TIMEOUT_SECONDS`・`RAG_GRAPH_CITATION_POLICY_JSON`・`RAG_GRAPH_RECOMMEND_HOURLY_CALLS` は読まれなくなる。`.env` から消してよい。
- **DB の中の物**: 管理者が Select AI 用に作ったプロファイルとプロパティ・グラフは、この更新では消さない。使わなければ手で削除する。
- **MCP**: 出力の形の版（`schema_version`）を 49 に上げ、Graph の関係から `manual`・`same_identity`・`peer_*` を除いた。

## 更新の前（旧版のまま）

1. 実行中の構築が無いことを確認する（0 件）。

```sql
SELECT COUNT(*) AS active_builds FROM rag_kb_graph_builds
WHERE state IN ('QUEUED', 'RUNNING', 'CANCELLING');
```

2. 失われる訂正・手で足した関係・提案の関係と、公開待ちの構築を確認する。公開待ちの結果を使いたいときは、旧版の画面で公開してから更新する。

```sql
SELECT knowledge_base_id, build_id, item_kind, state, COUNT(*) AS edits
FROM rag_kb_graph_edits
GROUP BY knowledge_base_id, build_id, item_kind, state;

SELECT knowledge_base_id, build_id, COUNT(*) AS retired_edges FROM rag_kb_graph_edges
WHERE JSON_VALUE(edge_json, '$.origin') = 'manual' OR JSON_EXISTS(edge_json, '$.suggestion')
GROUP BY knowledge_base_id, build_id;

SELECT knowledge_base_id, build_id, created_at FROM rag_kb_graph_builds WHERE state = 'REVIEW';
```

3. 記録が必要なら `RAG_KB_GRAPH_EDITS` を export する。戻す可能性があるなら DB のバックアップを取る。削除後は復元できない。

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
WHERE table_name IN ('RAG_KB_GRAPH_EDITS', 'RAG_GLOBAL_GRAPH_PLAN_CALLS', 'RAG_GLOBAL_GRAPH_REC_CALLS');
```

2. 構築済みのナレッジベースの Graph を開き、「再構築が必要」の表示が更新の前から増えていない。
3. 検索・回答プロファイルを選んで質問を検索し、原文が出る。

## 戻し方

旧版は削除した表と設定の項目を必要とするので、アプリケーションだけを戻しても動かない。更新の前の DB のバックアップと旧版のアプリケーションを一緒に戻す。
