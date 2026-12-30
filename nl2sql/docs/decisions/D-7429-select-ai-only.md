---
id: D-7429
status: approved
decided: 2026-12-30
issue: 7429
guards:
  - nl2sql/backend/tests/test_evaluation_select_ai_only_oracle_live.py
  - nl2sql/frontend/tests/e2e/quality-evaluation.spec.ts
  - agent/backend/tests/test_answer_feedback.py
---

# D-7429 質問からの SQL の生成は、Select AI だけで行う

## 決定

- 質問からの SQL の生成（SQL 生成の画面・MCP の `nl2sql_query`・チャット・SQL 生成評価）は Select AI（`DBMS_CLOUD_AI.GENERATE`）だけで行う。方式を選ぶ画面・API・設定は持たない。モデルは業務プロファイルの「LLM Model」。
- Select AI Agent と、SQL の生成の方式としての Enterprise AI Direct は提供しない。
- DB 管理チャット・SQL の解析・コメントの生成・回答前の確認・SQL の論理構造からの再生成・評価の判定は、今までどおり OCI Enterprise AI で行う。
- Select AI が生成した SQL に、アプリの安全確認と範囲の検査は足さない（#1523）。列・行の単位で守るときは、DB 側の DeepSec の Data Grant を使う。
- チャットの「回答するモデル」（[D-7234](../../../docs/decisions/D-7234-chat-model-choice.md)）は残す。SQL の生成に使わないことの知らせは出さない。
- 「参考履歴」（似た過去の質問の検索と専用の索引）は持たない。管理者レビューと、Select AI へのフィードバックの登録は残す。
- 実行履歴は残し、方式の欄だけ消す。SQL 生成評価の、やめた方式の結果は migration で消す。
- DB に作成済みの Select AI Agent の資産を片付けるコードと手順は持たない。

## 理由

利用者の決定。方式が 3 つあると、選ぶ手間と、方式ごとに違う安全確認・モデル・設定の説明が要る。参考履歴を生成に使っていたのは Enterprise AI Direct だけだった。

## 採らなかった案

- 方式を残して既定だけ Select AI にする: 選択と説明が残る。
- Select AI の SQL にも列の範囲の検査を足す: 誤って止める害があり、守る場所は DB 側にする。
- 作成済みの Select AI Agent の資産を移行で消す: 新しい環境には無い。

## AI への指示

- SQL の生成の方式の選択・別の方式への切り替え（fallback）を足す提案をしない。
- Select AI の SQL への、アプリ側の安全確認・範囲の検査を再提案しない。

## 守るテスト

- 先頭の `guards`
