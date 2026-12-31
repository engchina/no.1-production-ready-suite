---
id: D-7516
status: approved
decided: 2026-12-31
issue: 7516
guards:
  - agent/frontend/e2e/rag-screens.spec.ts
  - agent/frontend/e2e/sql-screens.spec.ts
  - agent/frontend/e2e/product-switcher.spec.ts
  - agent/frontend/e2e/shared-run-history.spec.ts
  - rag/frontend/e2e/shared-run-history.spec.ts
  - nl2sql/frontend/tests/e2e/shared-run-history.spec.ts
---

# D-7516 製品が変わるのは、サイドバーの最上部の製品名のメニューで選んだときだけにする

[D-7348](./D-7348-ai-use-one-set.md) のうち、画面の開き方（Agent の「AI 活用」で RAG / NL2SQL の項目を押すと、その製品の画面へ移る・実行の詳細は持ち主の製品の画面で開く）を置き換える。

## 決定

- **製品が変わるのは、製品名のメニューで選んだときだけ。** ほかの操作（ナビの項目・ボタン・リンク・実行の詳細）は、開いている製品の中で開く。
- **「AI 活用」の RAG の 4 画面と NL2SQL の 3 画面は、platform の共通の部品にする**（`packages/system-settings/src/rag-screens/`・`sql-screens/`）。Agent は自分の route（`/agent/search` など）で開き、画面はその機能の持ち主の製品の API（`/rag/api` など）を呼ぶ。
- **RAG と NL2SQL の「AI 活用」は、今のまま自分の製品の項目だけ**にする。全部の機能の入口は Agent。`/rag/search` などの URL は残す。
- **権限とデータの見える範囲は変えない。** 持ち主の製品の API が、利用者の権限と対象範囲を判定する。backend の向き（RAG / NL2SQL の backend は Agent を呼ばない）と MCP の契約も変えない。
- 持ち主の製品にしか無い管理の画面（検索・回答プロファイルなど）へのリンクは、ほかの製品では出さず、どの製品のどの画面かを文で案内する。
- 開いている製品のメニューに無い機能を開くボタンは、その製品では出さない。
- RAG 検索の回答の「原文を開く」は、同じ画面の中で原文を表示する。
- 製品を切り替えても、サイドバーの全体の開閉と区画ごとの開閉を保つ。

## 理由

利用者の決定（2026-12-31）。チャット・質問テンプレート・実行履歴は開いている製品の中で開くのに、同じ区画のほかの項目は製品ごと移っていて、押した後にどの製品に居るかを予想できなかった。画面の部品を共通にすれば、同じ機能の画面が 2 つに分かれず、直すのも 1 か所で済む。

## 採らなかった案

- iframe で開く: ダイアログ・サイドパネル・キーボードの移動・URL が枠の中と外に分かれる。
- RAG / NL2SQL の画面のまま、サイドバーの見た目だけを Agent にする: URL と「戻る」で製品が変わり、見た目と実際の製品がずれる。
- RAG と NL2SQL の「AI 活用」にも全部の項目を並べる: 開いている製品に関係の無い項目が並ぶ（D-7348 から引き継ぐ）。

## AI への指示

- 「AI 活用」の画面から、ほかの製品の画面へのリンク（`productLinks` 以外の `/rag/…`・`/nl2sql/…` への移動）を足さない。
- 共通にした画面を製品の `frontend/` に写さない。直すのは platform の部品 1 か所にする。
- 共通の画面に、開いている製品で分かれる動きを足すときは、`isChatHost` で分け、両方の製品で確かめる。

## 守るテスト

- `agent/frontend/e2e/rag-screens.spec.ts`（RAG の 4 画面が Agent の中で開き、製品が変わらないこと）
- `agent/frontend/e2e/sql-screens.spec.ts`（NL2SQL の 3 画面が Agent の中で開き、製品が変わらないこと）
- `agent/frontend/e2e/product-switcher.spec.ts`（Agent のナビに、ほかの製品へのリンクが無いこと）
- 3 製品の `shared-run-history.spec.ts`（どの種類の実行の詳細も開いている製品の中で開き、メニューに無い画面を開くボタンを出さないこと）
