---
id: D-1316
status: approved
decided: 2026-10-08
issue: 1316
guards:
  - platform/deploy/tests/suite-init.test.sh
---

# D-1316 3 製品は 1 台の Compute にセットで配備し、単独では配備しない

> [D-7348](./D-7348-ai-use-one-set.md) が強めた。3 製品は必ず全部配備し、製品を選ぶ設定も持たない（#7351）。

## 決定

RAG・NL2SQL・Agent は 1 台の Compute にセットで配備する。製品を単独で配備する経路（製品ごとの Nginx の site・製品ごとの配備の mode）は持たない。Nginx の site は 1 つだけで、location は `platform/deploy/suite-nginx.sh` の 1 か所に書き、製品は path の prefix（`/rag/` `/nl2sql/` `/agent/`。`/platform/` は共通の内容用）で分ける。HTTPS は既定で有効にする。ローカルの開発の起動の方法は変えない。

## 理由

製品ごとに Compute を持つと費用と運用が製品の数だけ増え、URL も製品ごとに分かれる（#1316）。単独の配備の経路を持たないことは、利用者が決めた。

## 採らなかった案

- 製品ごとに 1 台の Compute（#1316 より前の構成）。
- セットの配備と単独の配備の両方を残す: 同じ設定を 2 通りに保つことになる。

## AI への指示

- 製品の `init_script.sh` に Nginx の site・`proxy_pass`・単独の配備の mode を足さない。配備の変更は `platform/deploy/` に入れる（`docs/agents/deploy.md`）。
- 単独の配備の要求が出たら、この決定を変える Issue（影響度 HIGH）を先に作る。

## 守るテスト

- `platform/deploy/tests/suite-init.test.sh`（D-1316。製品の `init_script.sh` に単独の配備の設定が残っていないこと）
