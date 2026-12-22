# 既存環境の更新手順（#7005 Graph の資格証明を画面で作る）

Graph の構築・起点の推薦に使う DB の中の OCI 資格証明を、運用設定の「Graph Credential」で作るようにした。名前は `RAG_OCI_CRED` に固定し、環境変数 `RAG_GRAPH_CREDENTIAL_NAME` を廃止した。サイドナビにあった NL2SQL の「Select AI Credential」へのリンクは無くなる（NL2SQL の画面と `NL2SQL_OCI_CRED` は変わらない）。

- **migration**: 無い。#7004 と一緒に更新するときは、[#7004 の手順](./7004-graph-cost-settings.md)の承認が要る。
- **別の名前の資格証明を使っていた環境**: 更新の後は読まれない。**`RAG_OCI_CRED` を作るまで、構築と起点の推薦は始められない**。公開済みの Graph の閲覧と、キーワード・固定 SQL・SQL/PGQ・ベクトルの検索は使える。
- **権限**: `menu.settings_graph_credential` を足した。system_admin は最初から使える。ほかのロールには権限管理で付ける。

## 更新の前（旧版のまま）

実行中の構築が無いことを確かめる（0 件）。

```sql
SELECT COUNT(*) AS active_builds FROM rag_kb_graph_builds
WHERE state IN ('QUEUED', 'RUNNING', 'CANCELLING');
```

## 更新

1. [共通の更新手順](../../deployment.md) に従って更新し、環境設定に `RAG_GRAPH_CREDENTIAL_NAME` があれば行を消す。
2. 運用設定の「Graph Credential」を開き、確認語を入れて作成する。不足の項目が出たら、OCI 認証設定か `platform/.env` の `PLATFORM_OCI_COMPARTMENT_ID` を直す。
3. 同じ名前の資格証明を手作業で作ってあった場合は「作成済み」と出る。`DBMS_CLOUD` で作ったものは埋め込みと抽出に使えないので、再作成する。

## 確認

モデル設定の「Graph の構築」に、認証情報の不足が出ない。合成文書だけの小さな KB を構築し、完了することを確かめる（作成のときに Oracle は鍵の正しさを確かめない）。

## 戻し方

旧版に戻し、環境設定に `RAG_GRAPH_CREDENTIAL_NAME` を戻す（`RAG_OCI_CRED` も指定できる）。旧い資格証明はこの更新では消さない。使わなくなったら、`DBMS_VECTOR_CHAIN` で作ったものは `DBMS_VECTOR_CHAIN.DROP_CREDENTIAL` で消す。
