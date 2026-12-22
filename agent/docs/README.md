---
title: "Agent の文書の一覧"
version: 1.1.0
status: approved
owner: agent
created: 2026-12-06
updated: 2026-12-07
---

# Agent の文書の一覧

> `agent/docs/` の下の文書を、観点ごとに「何の文書か・いつ読むか」で挙げる（観点の定義は [docs/agents/knowledge.md](../../docs/agents/knowledge.md)「7 つの観点と文書の対応」）。どの作業でも守る規則と作業の前に読む文書は [AGENTS.md](../AGENTS.md) の表にある。
> 文書を足す・移す・保管するときは、この一覧も同じ PR で直す（今の仕様は観点の節へ。古くなった記述・終わった移行の記録は [archive/](./archive/README.md) へ移す。基準と手順は [docs/agents/knowledge.md](../../docs/agents/knowledge.md)「文書の大きさと保管」）。

## 業務（機能の要求・用語・業務の規則と例外）

| 文書 | 何の文書か | いつ読むか |
|---|---|---|
| [report-output-contract.md](./report-output-contract.md) | 参照付きレポート（output_contract）の設定・確認状況・回答案の確定・文字数の数え方の契約 | output_contract・回答案・文字数の予算を変える前 |
| [security-rbac.md](./security-rbac.md) | Agent のログイン（認証の mode）・権限カタログ・API の manifest・対象範囲・Run と会話の見え方・既存環境の更新手順 | 権限・API の認可・Run の見え方を変える前 |

## 構成（構成・技術の選定・責務の境界）

| 文書 | 何の文書か | いつ読むか |
|---|---|---|
| [agent-control-plane-design.md](./agent-control-plane-design.md) | Agent の全体の設計の親の文書（業務 Agent・Skill・組み込み Runtime・ツールとポリシー・画面の構成・認証。§4〜§6 は概要と下の 3 つへのリンク） | Agent の構成・業務 Agent・スキル・Runtime を変える前 |
| [agent-mcp-design.md](./agent-mcp-design.md) | 設計 §4: MCP 接続（ツール権限・再試行・回答前の確認・回答の根拠）・外部の MCP クライアントへの公開・外部の Agent（A2A） | MCP 接続・ツール権限・回答前の確認・外部への公開・A2A を変える前 |
| [agent-persistence-design.md](./agent-persistence-design.md) | 設計 §5: dispatcher（claim と実行の世代）・保存先・読み込みと再試行・Run の事実と集計・品質評価の job | 保存先・dispatcher・集計・品質評価の job を変える前 |
| [agent-chat-answer-flow.md](./agent-chat-answer-flow.md) | 設計 §6: チャットの会話・処理の経過・支援タスクの状態と予算・RAG の結果に足す案内・回答の確定と差し戻し | チャット・支援タスクの状態・実行補助・回答の確定を変える前 |
| [agents/mcp.md](./agents/mcp.md) | 外部への MCP 公開・MCP 接続・サービストークン・再試行・A2A・書き込みの重複の規則 | MCP の公開・接続・A2A・再試行を変える前 |
| [agents/runtime.md](./agents/runtime.md) | 組み込み Runtime・ツール実行・版・保存先・スキルの不変条件と五つの不変条件の正本 | Runtime・ツール・版・保存先・スキルを変える前 |
| [agents/structure.md](./agents/structure.md) | Agent の backend・frontend の主要なディレクトリとファイルの役割の一覧 | Agent のコードの置き場所を探すとき |

## 書き方（実装の規約・頻出の型・避ける型）

| 文書 | 何の文書か | いつ読むか |
|---|---|---|
| [agents/api-security.md](./agents/api-security.md) | Agent の API（Snapshot・Run・Skill）・認可と RBAC・固有の技術スタックの規則 | Agent の API・権限の判定を足す・変える前 |
| [agents/ui.md](./agents/ui.md) | Agent のナビの構成・画面の用語・「AI 活用」のデータの見え方・権限・Playwright の規則 | Agent の画面・ナビ・文言・見え方を変える前 |
| [frontend-page-archetypes-spec.md](./frontend-page-archetypes-spec.md) | Agent の各画面のページの型の割り当て・離脱ガード・作業状態の field・e2e の対応 | Agent の画面の型・URL・作業状態を変える前 |

## 確かめ方（何が正しいか・テストと評価の方法）

| 文書 | 何の文書か | いつ読むか |
|---|---|---|
| [agent-aid-ablation.md](./agent-aid-ablation.md) | 実行補助（根拠の差し戻し・文脈の縮小）を 1 つずつ外した品質評価で寄与を測る手順と表の読み方 | 実行補助の要否を評価で比べるとき |
| [agent-judge-calibration.md](./agent-judge-calibration.md) | 品質評価の LLM の評価者を人手の判定の校正セットで校正する手順と結果の読み方 | 品質評価の判定の指示・モデルを変える前 |
| [agent-run-replay.md](./agent-run-replay.md) | Run の実行構成の指紋（run_config）と、合成の記録でモデル・MCP を呼ばずに制御を再生する CLI の手順 | ツール権限・承認・Runtime の制御を変えた後 |
| [agents/development.md](./agents/development.md) | Agent の検証の command・E2E smoke の範囲・Runtime のテスト・worktree での起動 | Agent の変更を検証する前、worktree で起動する前 |
| [security-dependency-exceptions.md](./security-dependency-exceptions.md) | Agent の backend の pip-audit で無視する脆弱性の例外の台帳（例外の理由と解除条件・解除済みの 1 件） | pip-audit の例外を足す・外すとき |

## 運用（配備・監視・復旧・更新手順）

| 文書 | 何の文書か | いつ読むか |
|---|---|---|
| [agent-rag-ship-preflight.md](./agent-rag-ship-preflight.md) | Agent と RAG の連携の出荷前点検（ship_preflight）・障害注入のテストの対応表・停止と復帰の手順 | 出荷前の点検と、障害時の停止・復帰のとき |

## 保管した文書

古くなった記述・終わった移行の記録は [archive/README.md](./archive/README.md) に 1 行ずつ挙げる（今の仕様ではない。経緯をたどるときだけ読む）。
