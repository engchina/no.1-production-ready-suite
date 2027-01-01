---
title: "RAG の UI/UX"
version: 3.1.0
status: approved
owner: rag
created: 2026-10-18
updated: 2027-01-02
---

# RAG の UI/UX

> rag/AGENTS.md から移した詳細（#2276）。rag/AGENTS.md の規則と同じ強さで守る。規則を変えるときはこのファイルを直し、AGENTS.md には規則の要約と案内だけを書く。

## UI/UX

- 静かで読み取りやすい情報密度、安定したナビゲーション、明確なフォームの状態を優先する（SaaS / 業務ツール）。
- サイドナビ（折りたたみ可）の主なセクション:
  - **ナレッジ構築**: 文書アップロード、文書インデックス、ナレッジベース、検索・回答プロファイル。
  - **AI 活用**: チャット、RAG 検索、Wiki 検索、Graph 検索、個人用の資料（利用者が自分だけの資料を登録する。#7274）、質問テンプレート（3 製品共通。`menu.question_templates` は `menu.chat` が含む。共通の変更は `ai_use.question_templates.manage`。#7273）、実行履歴（RAG 検索・Wiki 検索などの実行。#1890・#6128。Wiki 検索は検索ボタンの 1 回だけを残し、処理の経過は RAG 検索と同じ部品（`AnswerProcess`）で実行中も終わった後も結果の上に出す（#6247）。）。
  - **取込・検索・回答設定**: ファイル準備、文書解析、文書分割、検索インデックス、実体・別名索引、Graph の構築、検索方法、回答プロンプト、安全チェック、評価の基準。
  - **改善・運用**: 品質評価、フィードバック。
  - **セキュリティ設定**: 権限管理（ロールごとのメニュー権限・検索・回答プロファイル・ナレッジベース）。
  - **ユーザーとロール** / **システム設定**（OCI 認証、アップロード保存先、モデル、データベース、外観と証明書）: 3 製品で共通（platform の共有パッケージ）。
  - **運用設定**: システムテーブル管理（先頭）、Graph Credential（Graph の構築と検索に使う DB の中の OCI 資格証明。#7005）、サービス管理。サービス管理の工程の並び・名前・説明は、取込・検索・回答設定のナビの項目と各設定画面の説明から作る（`frontend/src/components/settings/service-stages.ts`）。
- 「AI 活用」の実行履歴（`/history`。`menu.history`。一覧は 3 製品で共有の API。#7353）は、system_admin は全員の実行（利用者の列つき）、それ以外は自分の実行だけを、一覧・件数・詳細とも backend の SQL の条件で絞る（他人の実行の詳細は 404。#1889 の規則・`pr_system_settings.auth.visibility`。#1890）。
- ナビ・ルート・ページ内の操作は権限（`backend/app/security/permissions.py` のコード）で出し分ける。API は backend の manifest が既定で拒否するため、画面を足したら使う API を manifest にも登録する（完全性テストがある）。「文書の閲覧」だけの利用者は「文書インデックス」と文書の詳細を読み取りだけで開き、使える API は manifest の `DOCUMENT_VIEW_ROUTES` だけ（[D-7272](../decisions/D-7272-document-view-permission.md)）。業務ガイドの資料はプロファイルの画面の権限だけで選べ、原文を開く操作は原文を読む権限がある利用者にだけ出す（[D-7644](../decisions/D-7644-guide-document-candidates.md)）。
- **「AI 活用」の下の機能のデータの見え方（3 製品共通。#1889）**: system_admin は全員のデータ、それ以外の利用者は自分のデータだけ（判定は `pr_system_settings.auth.visibility`。規則は [platform/docs/backend-standard.md](../../../platform/docs/backend-standard.md)「「AI 活用」の下の機能のデータの見え方」）。`rag.feedback.manage` などの管理権限は全員を見る理由にしない。
  - 会話は Agent のチャットが持ち、RAG は保存しない（#7354）。回答の評価（`POST /api/feedback`）は、記録のある回答ならその持ち主だけ（system_admin でも 403。#3244）。
  - RAG 検索: 検索そのものは保存しない。生成した回答の記録（`/api/search/answers*`）は、本人と、system_admin と `rag.feedback.manage`（運用設定の回答の記録の管理と共用の API。#304）。
  - 個人用の資料（#7274）も本人だけ。system_admin は全員の資料の表示と削除だけで、検索・チャットには使えない。見える範囲は API ごとの表で決め、画面で判定しない（[D-7274](../decisions/D-7274-personal-documents.md)）。
  - 実行履歴（#1890）は同じ関数で、system_admin は全員・それ以外は自分の実行だけにする。
- 「改善・運用」の品質評価の過去の評価（`/api/evaluation/jobs*`。#4811）は「AI 活用」の規則の外で、NL2SQL の品質評価と同じく、評価に使った検索・回答プロファイルを今使える利用者が見られる（プロファイルの分からない評価は実行した本人と system_admin だけ。見えない評価は 404）。他の利用者の評価は閲覧と結果の Excel だけで、中止と削除は実行した本人と system_admin（ほかは 403。D-7494）。判定は `app/rag/evaluation_jobs.py` の `EvaluationJobViewer` と、同じ規則の SQL（`app/clients/oracle.py` の `evaluation_job_visibility_sql`）。

- RAG 固有の画面の差分: [docs/frontend-messaging-spec.md](../../docs/frontend-messaging-spec.md)（文書詳細の失敗表示）、[docs/frontend-workspace-state-spec.md](../../docs/frontend-workspace-state-spec.md)（離脱ガードと作業状態の対象・保存 key）、[docs/frontend-page-archetypes-spec.md](../../docs/frontend-page-archetypes-spec.md)（ページの型 A〜D と、対象の操作の `RowActionMenu` / `ObjectActionBar` への割り当て・例外）。
- **文言（i18n）の定義は `frontend/src/lib/i18n/` の下の、名前空間ごとの module に足す（#6140）。Agent でも開く 4 画面（RAG 検索・Wiki 検索・Graph 検索・個人用の資料）の文言は、同じ決め方で `platform/packages/system-settings/src/rag-screens/lib/i18n/` に足す（#7518）。** キーの先頭から 1 語以上を camelCase でつないだ名前の module のうち最も長く一致するもの（`settings.language.x` → `i18n/settingsLanguage.ts`、無ければ `i18n/settings.ts`）に足し、どれにも一致しなければ `i18n/common.ts` に足す。`frontend/src/lib/i18n.ts` は module を展開して `ja` を組み立てるだけで、キーを直接書かない（import する側は今までどおり `@/lib/i18n` の `t` / `ja` / `I18nKey`）。module が 800 行を超えたら、次の語の名前空間を別の module に出して `i18n.ts` に展開を足す（置き場所・重複・展開の足し忘れは `frontend/src/lib/i18n.test.ts` が確かめる）。
- lint は `frontend/eslint.config.mjs` が `../../platform/docs/design-system/adherence.oxlintrc.json` を import する。
- `ToggleChip` をタブとして使っている箇所（ビューの切替）は `Tabs` に置き換え、絞り込みの箇所だけ `ToggleChip` に残す。
- `--font-mono`（ID・ログ・SQL の等幅書体）は共有の tokens が定義し、書体ファイルは `frontend/src/fonts.css` で `@fontsource/google-sans-code` を自前ホストする。
