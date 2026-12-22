# 既存環境の更新手順（#7024 Graph の構築の推論の量）

モデル設定の「Graph の構築」に「推論の量」（none / low / medium / high）を足した。全件構築と、選んだ原文からの起点の推薦が使う。環境変数 `RAG_GRAPH_RECOMMEND_LOW_EFFORT_MODEL` は廃止した。

- **migration**: 無い。項目の無い保存済みの設定は `low` として読む。
- **動きの変化**: 更新の前は指定を送らず、モデルの既定で抽出していた。更新の後は `low` を送る。同じ動きを続けるときは「none（送らない）」を選んで保存する。公開済みの Graph は変わらない。
- **推論の量を受け付けないモデル**: 構築と推薦が失敗する。更新の後、最初の構築の前に「none（送らない）」を選んで保存する。
- **API**: `PATCH /api/settings/graph-policy` の `policy` で `reasoning_effort` を省くと `low` になる。

## 更新の前

1. 実行中の全件構築が無いことを確認する（0 件）。更新の再起動で実行中の構築は中断され、引き継がれない。終わるまで待つ。

```sql
SELECT COUNT(*) AS active_builds FROM rag_kb_graph_builds
WHERE state IN ('QUEUED', 'RUNNING', 'CANCELLING');
```

2. 環境設定に `RAG_GRAPH_RECOMMEND_LOW_EFFORT_MODEL` があれば、戻すときのために値を控える。

## 更新

[共通の更新手順](../../deployment.md) に従う。環境設定に `RAG_GRAPH_RECOMMEND_LOW_EFFORT_MODEL` があれば行を消す（残っていても読まない）。更新の前に開いた構築の確認の画面は、条件が変わって受け付けられないので開き直す。

## 確認

`GET /api/settings/graph-policy` の `policy.reasoning_effort` が、使う値になっている。小さい KB を 1 件構築し、検査待ちか公開済みになることを確かめる。

## 戻し方

`RAG_GRAPH_RECOMMEND_LOW_EFFORT_MODEL` を使っていた環境は、控えた値の行を元に戻す。戻さないと、起点の推薦が推論の量の指定なしになり遅くなる。

更新の後に「Graph の構築」の設定を保存していなければ、あとは旧版に戻すだけでよい。保存した後に戻すと、旧版は知らない項目を拒むため Graph の設定を読めない。旧版に戻す前に、次で項目を消す。

```sql
UPDATE rag_global_graph_policy
SET policy_json = JSON_TRANSFORM(policy_json, REMOVE '$.reasoning_effort'),
    revision = revision + 1, updated_at = SYSTIMESTAMP;
COMMIT;
```
