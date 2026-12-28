---
id: D-1283
status: superseded
decided: 2026-10-08
issue: 1283
guards: []
---

# D-1283 RAG は Agent を呼ばない（向きは Agent → RAG だけ）

> この決定は [D-7348](./D-7348-ai-use-one-set.md) に置き換えた（backend の規則は D-7348 が引き継ぎ、画面だけは、共通のチャットなどのためにほかの製品へのリンクと API の呼び出しを許した）。

## 決定

Agent は RAG を公開の MCP の契約で呼べるが、RAG から Agent へは逆向きにアクセスしない。RAG の backend は Agent の API を呼ばず、RAG の画面は Agent へのリンク・案内を持たず、RAG の設定に Agent の URL を置かない。RAG は「資料だけでは確定できない」などの判断を自分の回答の記録に出すだけにし、それを読んで次の動きを決めるのは Agent の側にする。

## 理由

利用者の判断（2026-10-08。PR #1296）。製品の依存を一方向（外部のクライアント → Agent → RAG / NL2SQL）に保つ（root の `AGENTS.md`「依存の向き」）。

## 採らなかった案

- RAG の回答に Agent のチャットへ続ける導線を出す: #1283 の最初の案。利用者の判断で外した（PR #1296）。
- 質問ごとにモデルが RAG と Agent を自動で振り分ける: Agent の効果を評価で測れるまで置かない（#1283）。

## AI への指示

- `rag/` の下に、Agent の API の呼び出し・Agent の URL の設定・Agent へのリンクや案内の文言・Agent の表の参照を足さない。NL2SQL も同じ（root の `AGENTS.md`「依存の向き」）。
- RAG から Agent へ渡したい情報が出たら、RAG の応答（MCP の結果・回答の記録）に項目を足し、Agent の側で読む。

## 守るテスト

- `rag/backend/tests/test_product_boundaries.py`（D-1283。import・ファイル・DB・HTTP・依存を静的に確かめる）
