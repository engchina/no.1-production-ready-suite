---
id: D-7167
status: approved
decided: 2026-12-25
issue: 7167
guards:
  - rag/backend/tests/test_graph_delete.py
  - rag/backend/tests/test_graph_delete_oracle.py
  - rag/frontend/e2e/graph-settings.spec.ts
---

# D-7167 Graph の削除は、構築で作った物をすべて物理削除し、履歴を残す

## 決定

- Graph が変わるのは、利用者が「Graph を構築」「Graph を再構築」「Graph を削除」を押したときだけ。文書の増減は画面に件数で示し、Graph には反映しない（D-6494）。
- 削除では、Oracle の Graph とプロパティ・グラフ、原文の写し、アプリのエンティティと関係、その訂正・別名、置き換え済みの版と失敗した構築の残りを物理削除する。
- 構築の履歴、構築設定、文書、過去のチャットは残す。公開していた版は、履歴に「削除済み」と出す。
- 構築では、つながりをたどるためのプロパティ・グラフも、同じボタンの 1 回の操作で作る。画面では「Graph」1 つとして見せる。

## 理由

Graph は KB ごとに費用をかけて作る派生物で、いつ作り直し、いつ消すかは利用者が決める。何にいくらかかったかを後で確かめられるように、記録は残す。

## 採らなかった案

- 公開だけを外し、作った物を残す。
- 構築の履歴も消す。
- プロパティ・グラフを、管理者が別の手順で作る。

## AI への指示

削除した版の行は、履歴のため `PUBLISHED` のまま残り、世代は 1 から数え直す。世代だけで前の版を選ぶ照会には、削除した版を除く条件（`graph_retention.DELETED`）を付ける。

## 守るテスト

- `test_graph_delete.py` で、消すもの・残すものと、構築中は断ることを確かめる。
- `test_graph_delete_oracle.py` で、削除して作り直した後の再照合が、削除した版を前の版に選ばないことを確かめる。
- `graph-settings.spec.ts` で、画面からの削除と、削除の後の構築を確かめる。
