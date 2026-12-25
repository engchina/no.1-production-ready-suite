# 既存環境の更新手順（#7177 Wiki の図の件数）

Wiki の図を 300 件から始め、100 件ずつ、1,000 件まで足せるようにした。Wiki 検索は、原文を選ばなくても図を出す。

- **migration**: 無い。
- **設定**: 図の件数は、3 製品共通の `PLATFORM_GRAPH_DISPLAY_INITIAL_NODES`・`PLATFORM_GRAPH_DISPLAY_EXPAND_NODES`・`PLATFORM_GRAPH_DISPLAY_MAX_NODES`（`platform/.env`）。書かなければ 300・100・1,000 で動く。
- **API**: `GET …/connections?ids=` は廃止。`POST …/connections`（`unit_ids`・`document_ids`）を使う。`POST …/neighborhood` を足した。`scope` の応答に `graph_display`、検索の応答に `hit_ids` と `candidate_limit` を足した。

## 更新

[共通の更新手順](../../deployment.md) に従って、backend と frontend を同時に更新する。

## 確認

1. Wiki 検索で検索すると、原文を選ばなくても「関係図」に当たった原文が出る。
2. ナレッジベース詳細の「Wiki の図」を開くと、文書が参照の多い順に出る。300 件を超える文書があれば「さらに表示」がある。

## 戻し方

旧版の backend と frontend に同時に戻す。保存したデータは変わらない。
