---
title: "NL2SQL の横断的な保守・セキュリティ契約"
version: 2.0.0
status: approved
owner: nl2sql
created: 2026-10-18
updated: 2027-01-03
---

# NL2SQL の横断的な保守・セキュリティ契約

> nl2sql/AGENTS.md から移した詳細（#2276）。nl2sql/AGENTS.md の規則と同じ強さで守る。規則を変えるときはこのファイルを直し、AGENTS.md には規則の要約と案内だけを書く。

## 横断的な保守・セキュリティ契約

3 製品共通の契約（更新 API とデータの所有範囲、認可と状態遷移のサーバー側強制、i18n の変更と E2E の locator、状態保持、未保存変更の離脱ガード）は platform の [UX 契約](../../../platform/docs/ux-contracts/README.md)（[cross-cutting.md](../../../platform/docs/ux-contracts/cross-cutting.md) / [workspace-state.md](../../../platform/docs/ux-contracts/workspace-state.md)）が正本。ここには NL2SQL 固有の規則だけを書く（旧 repo の Issue #168〜#185 の再発防止策）。

### 「AI 活用」の下の機能のデータの見え方（#1889・#1954・#3244）

- **system_admin は全員のデータ、それ以外は自分のデータだけ**（3 製品共通。判定は `pr_system_settings.auth.visibility`）。一覧は backend の条件で絞り、他人のデータの詳細・操作は 404。`nl2sql.feedback.manage` などの管理権限は「AI 活用」で全員を見る理由にしない。
- **system_admin が他の利用者のデータにできるのは、閲覧と運用の操作（停止・削除）だけ**（#3244。#1928 を置き換え）。新しい実行・内容を足す操作（SQL の実行・実行結果の評価、DB 管理チャットの続きの質問・実行・SQL の置き換え・エラーの分析・名前の変更）は持ち主だけで、system_admin でも 403（`OthersContentForbiddenError` → `OTHERS_CONTENT_FORBIDDEN_STATUS` / `OTHERS_CONTENT_FORBIDDEN_MESSAGE`。見えない他人のデータは今どおり 404）。外部の MCP も同じ。system_admin の権限・業務プロファイル・SQL の実行の接続（#904）で作った SQL・結果が持ち主の会話に入るのを防ぐ。DB 管理チャットで #3244 より前に system_admin が送ったターンは消さず、送り手の表示名（`sender_display_name`）を添えて出す（そのターンの後に続け、その SQL を実行できるのも持ち主だけ）。画面は、system_admin が他の利用者の会話を開いているとき、入力欄・「実行」・名前の変更を出さず、入力欄の代わりに閲覧だけの案内（処理中なら「停止」）を出す（3 製品共通の `ChatReadOnlyNotice`。名前の変更は共通の `useChatHistoryActions` の `canRename`）。外部の MCP の `nl2sql_query` で他の利用者の確認を続けると、ツールのエラーの code は `OTHERS_CONTENT_FORBIDDEN`（403。Agent の MCP と同じ）。
- **実行履歴の行は、実行した人に見える**（system_admin は全員。#1954）。画面は「実行者」・絞り込み（すべて / 自分が実行 / 他の人が実行。`executor`）を system_admin にだけ出す。利用量・API キーの上限・監査は実行した人に数える。API ごとの割り当ては [docs/security-rbac-deepsec.md](../../docs/security-rbac-deepsec.md)「「AI 活用」の下の機能のデータの見え方」。

### DB 構造（表・ビュー・列）の読み取りの範囲

- **DB 構造の参照 API（`/schema/*`）は、使える業務プロファイルの対象の和だけを返す。** DB 構造を扱う管理の権限（`SCHEMA_MANAGE_PERMISSIONS`: データ準備の各メニュー・DB 管理チャット・業務プロファイルの管理・DB の設定）を持つ人は全体を読む。範囲は「SQL を直接実行」で実行できる範囲と同じ関数（`Nl2SqlService.profile_object_scope`）で決める。判定は `profile_access.schema_scope_for_request`。
- 一覧・件数・続きのカーソル・owner の一覧は SQL で絞る。範囲の外の object は無い object と同じ 404 にし、外部キーの参照先・ビューの定義・再取得の job の対象にも範囲の外の名前を出さない（D-7707）。範囲の外を指定した再取得は、無い対象と同じく 409 にする。ETag は範囲で変える。
- SQL の説明（`/nl2sql/reverse`・`/reverse/deep`）と SQL の解析（`/nl2sql/analyze`）の応答とモデルへ渡す文脈も、同じ範囲の構造だけを使う。範囲の外の表は、無い表と同じに扱う。SQL の解析に既定の業務プロファイルの用語・ルールを添えるのは、その業務プロファイルを使える人だけ。
- DB 構造を返す route・ツールを足すときは、同じ範囲に絞り、`tests/test_schema_read_scope.py` に確かめるテストを足す。管理のメニューを足すときは `SCHEMA_MANAGE_PERMISSIONS` に含めるかを決める。

### role の権限昇格の防止

- `SYSTEM_ADMIN` 以外が role を更新するとき、追加される実効権限 `expand_permissions(new) - expand_permissions(current)` は actor 自身の実効権限の部分集合でなければならず、違反は `403` で拒否する。暗黙 permission と `grants_all_profile_access` 相当の profile 管理権限も展開後に評価し、自分・他人いずれの role 経由でも権限昇格を許可しない。未保持の既存権限を削除する操作は妨げない。
- role 作成は未割当のため現行どおり許可できるが、user への role 割当では既存の実効権限部分集合 check を必須とする。role/assignment 変更が次 request から再計算される前提で、変更直後の許可・拒否まで API 回帰テストに含める。
- **安全チェック（OCI Guardrails。#5063）**: 3 製品で共通の設定（`PLATFORM_GUARDRAILS_INPUT_ENABLED` / `PLATFORM_GUARDRAILS_OUTPUT_ENABLED`、画面は「セキュリティ設定 › 安全チェック」）。判定は `pr_system_settings.guardrails`、NL2SQL の入口は `app/features/nl2sql/guardrails.py`。自然言語を受け取るすべての入口（質問・確認への自由入力・Select AI への追加の指示・書き直し・プレビュー・フィードバック・MCP のツール・評価セットの質問・合成データの指示など。一覧は #5110）で、安全チェックを利用者の文を使う最初の処理にする（`checked_fields`。権限の確認・設定の読み込みは前でよい）。止めた文は後段（LLM・embedding・SQL の生成・検索・保存）に渡さず、画面は 422（app の exception handler。code `GUARDRAIL_BLOCKED`・`retryable: false`。route で文字列の detail に写し直さない。画面は送信の失敗と分け、再送信・確認の省略を出さない。#5191）、MCP はツールのエラー（同じ code）、評価セットは止めた行を入力の誤りにする。個人情報を伏せて質問に文字も数字も残らない場合は停止する。確認への回答、追加の指示、出力は伏せて続ける（#6462）。入口で検査した文は `start_job` / `create_session` / `answer_clarification` で検査し直さない（`input_checked`）。文書と設定に相当する知識（オントロジーの Markdown・学習素材・用語・業務プロファイルの設定）は対象外。SQL と一緒に生成した説明の文（`explanation`）も検査し、警告は `guardrail_warnings`（DB 管理チャットは `warnings`）に出す。結果の表の値（DB の実データ）は OCI へ送らない（DB の権限と接続の分離で守る）。会話の履歴の前の質問は、保存時に検査・マスク済みのものを使い、再検査はしない。

### 状態保持の実装範囲

- 保存の namespace・期限・対象画面・検証の spec は [docs/frontend-workspace-state-spec.md](../../docs/frontend-workspace-state-spec.md) に書く。SQL・生成 SQL・`ADMIN_EXECUTE` などの確認語は共通契約の「入力」「生成した結果」「確認語」として扱う。
