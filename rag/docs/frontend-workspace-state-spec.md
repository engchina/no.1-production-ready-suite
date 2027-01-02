---
title: "ページ遷移と作業状態の仕様（RAG）"
version: 1.3.1
status: approved
owner: rag
created: 2026-09-26
updated: 2026-12-30
---

# ページ遷移と作業状態の仕様（RAG）

正本の原則は platform の [UX 契約 workspace-state.md](../../platform/docs/ux-contracts/workspace-state.md)。ここには RAG での割り当て（どの画面・どの field を保存するか、namespace・期限、検証の spec）だけを書く（Issue #132）。

## 未保存変更の離脱ガード

共有パッケージ `@production-ready/system-settings` の `useSettingsDraftGuard` / `useUnsavedChangesGuard` を、`src/lib/leave-guard.ts` の `useLeaveGuard` / `useCustomLeaveGuard` 経由で使う。dirty のときだけ、内部リンク（サイドナビを含む）・再読込・タブを閉じる操作を確認する。`navigate()` で移動するログアウトは、先に `confirmPendingLeave()` で同じ確認を通す。保存に成功したら、サーバーの値（または保存後の入力）を基準に dirty を判定し直す。

| 画面 | dirty の判定 |
|---|---|
| 取込・検索・回答設定（設定の概要の「取込の流れと全体の既定」（工程の自動進行）/ 言語資源 / ファイル準備 / 文書解析 / 文書分割 / 形式別の既定 / 検索インデックス / 実体・別名索引 / Graph の構築 / 検索方法 / 回答プロンプト / 評価の基準） | フォームとサーバーの設定値の差分 |
| 共有パッケージの設定の画面（アップロード保存先 / モデル / データベース / 安全チェック / 回答の注意書き / 軌跡の記録。OCI 認証は共有の画面の既定の文言） | 共有パッケージの画面が持つ判定。RAG は `draftGuardMessages` で文言を渡す |
| 検索・回答プロファイル（作成・編集のエディタ） | 名前・説明・設定の差分（KB は集合として比べる）。下書きはこのタブに残るため、確認は「移動する」。パンくず・サイドナビに加え、エディタの `一覧へ戻る` も同じ確認を通す |
| 検索・回答プロファイル（登録済みQ&Aの追加入力・Excel 取込で選んだファイル / 用語・同義語の追加・編集） | 空の入力、または読み込んだ行との差分。シートを閉じる前にも同じ確認を出し、追加・取込・保存・削除の実行中は閉じない（#7066） |
| 検索・回答プロファイル（業務ガイドの編集・業務ガイドの追加。#1237・#7229） | 読み込んだ下書きとの差分（内容に変えた形で比べる）。一覧へ戻る・知識のタブを離れる前も同じ確認を出す |
| ナレッジベース（作成の画面 `?id=new`・詳細の基本情報） | 名前・説明の差分（前後の空白は除いて比べる）。検索・回答プロファイルと同じ部品（`useEntityEditorDraft`）で、下書きはこのタブに残るため確認は「移動する」。パンくず・サイドナビに加え、`一覧へ戻る` も同じ確認を通す（#555） |
| 文書詳細（KB 所属 / 分類と有効期間 / 版（#1248） / レシピの処理設定 / 抽出確認の編集） | 集合としての所属の差分、分類と有効期間・選んだ新しい版と保存値の差分、レシピ設定の差分、抽出確認の未保存編集（抽出確認は画面固有の文言） |

ブラウザの戻る / 進む（`popstate`）も、data router の root（`main.tsx`）に 1 つだけ置いた共有の `UnsavedChangesBlocker` で確認する（#138 / #586）。1 画面に離脱の確認が複数あっても（検索・回答プロファイルのエディタと知識の節など）、どのフォームが未保存でも確認する。キャンセルすると URL と入力が残る。

## 作業状態の保持

`platform/packages/system-settings/src/rag-screens/lib/workspace-state.ts` の `useWorkspaceState` が、同じタブの `sessionStorage` に allowlist（`WorkspaceField`）の field だけを保存する。

- namespace：`production-ready-rag.workspace.v1:`（field ごとに `<namespace><field>[:<scope>]`）。field の名前の正本は `WorkspaceField` の allowlist（下の表は画面ごとの主な field。一覧のページングだけの field は一部を省く）
- 期限：最終保存から 8 時間。1 field の JSON は 200,000 文字まで
- ユーザーの結び付け：`AuthProvider` が今のユーザー ID を `…owner` に記録し、変わったら namespace 配下を消す。logout でも消す
- storage が使えない・上限を超えた場合は初期値で動き、初期値から変わった入力は `beforeunload` で保護する

| 画面 | 保存する内容 | 保存方法 |
|---|---|---|
| RAG 検索 | 質問（`search.query`）、対象の検索・回答プロファイル（`search.searchAnswerProfileId`）、詳細条件（文書の分類と基準日 `search.classification`・抽出項目の値の条件 `search.extractionFields`（#549）・開閉 `search.advancedOpen`）、「LLM で回答を生成する」のオン / オフ（`search.generateAnswer`。#649）、選んだ回答のモデル（`search.modelId`、空は「既定」。#7469）、「拡張あり」のオン / オフ（`search.expanded`、既定はオフ。#7456）、「個人用の資料も検索」のオン / オフ（`search.includePersonalDocuments`、既定はオン。#7274） | sessionStorage |
| Wiki 検索 | 入力（`wiki.search`。Wiki 検索の画面は入力とファイルの選択だけを保ち、戻っても検索を送り直さず、結果は初期化する。#6132）、選んだファイル（共通のチャットの作業状態 `chat.fileSelection`。#7352）と選んだ分類（`categoryScope.selection`。#7271）。どちらも Graph 検索・チャットと共有し、検索・回答プロファイルを変えると外す（#7187・#7188） | sessionStorage |
| Graph 検索 | 入力（`graph.search`。検索・回答プロファイル、ナレッジベース、質問。戻っても検索を送り直さず、図と一覧は残さない。ナレッジベース詳細の「Graph の図」には質問の欄が無い。#7155・#7176）、選んだファイル（共通のチャットの作業状態 `chat.fileSelection`。#7352）と選んだ分類（`categoryScope.selection`。#7271）。どちらも Wiki 検索・チャットと共有（#7187・#7188） | sessionStorage |
| 検索・回答プロファイル | 絞り込み・検索・並べ替え（#7461）・ページ・表示件数（#1891） | sessionStorage |
| 検索・回答プロファイル | 編集対象 | URL の `?id=`（なし / `new` / `<id>`。[frontend-page-archetypes-spec.md §1.1](./frontend-page-archetypes-spec.md)）。#132 の `searchAnswerProfiles.view.editingId` は使わず、保存値に残っていても読み捨てる |
| 検索・回答プロファイルの知識（登録済み Q&A・用語・業務ガイド） | 開いているタブと、編集中の業務ガイド（#7839） | URL の `?tab=`（なし / `terms` / `guides`）と `?guide=`（なし = 一覧 / `new` / `<id>`）。タブの切り替えは履歴に積まず、業務ガイドの開く・閉じるは積む。`?id=` が変わったら両方を外す |
| 文書インデックス | 状態の絞り込み・KB の絞り込み・検索・並べ替え（#7271）・ページ・表示件数（#1891） | sessionStorage |
| 個人用の資料（RAG・Agent） | 検索・状態と持ち主の絞り込み・並べ替え・ページ・表示件数（`personalDocuments.view`。#7865） | sessionStorage |
| 検索・回答プロファイル | 作成 / 編集の未保存の下書き | sessionStorage の `searchAnswerProfiles.draft:<?id= の値>`（`new` または検索・回答プロファイルの ID）。同じ対象のエディタを開き直すと復元する。編集を始めたときの基準も `<同じ key>:baseline` に残し、復元では利用者が変えた項目だけを最新の値に重ねる（同じ項目が両方で変わっていたら下書きを残す。#7235）。取り込んだ内容の版も `<同じ key>:version` に残し、同じ項目が両方で変わっていたら版を進めない（保存は 409 になる。D-7584）。開いたまま詳細を取り直したときも、同じ重ね方で取り込む。新規の下書きは一覧の「下書きを開く」から再開する。`変更を元に戻す`・保存の成功で消す |
| ナレッジベース | 状態の絞り込み・検索・並べ替え（#7461）・ページ・表示件数（#1891） | sessionStorage |
| ナレッジベースの所属文書 | 検索・ページ（ナレッジベースごと）・表示件数（別のナレッジベースでも保つ。#1891）（`knowledgeBases.documentsPage`） | sessionStorage |
| 検索・回答プロファイルの業務ガイド・用語 / ルール・登録済みQ&A、業務ガイドの公開の履歴、品質評価のケースごとの結果（クライアント側で全件を持つ一覧） | ページと表示件数（`supportGuides.listPaging` / `runtimeKnowledge.listPaging` / `approvedFaqs.listPaging` / `supportGuides.revisionsPaging` / `evaluation.casesPaging` / `evaluation.previewPaging`。対象（検索・回答プロファイル・絞り込み・評価の結果）が変わったら 1 ページ目から、表示件数は保つ。`lib/list-paging.ts` の `useClientListPaging`。#1891）と、列見出しで並べ替える一覧の並べ替え（同じ key の `sort`。使えない値は既定の並び。#7461） | sessionStorage |
| 文書の分類（#2141） | 選んだ大分類・中分類（URL の `?large=` / `?middle=`。共有・再読込で同じ位置を開く。一覧に無い ID は選んでいないものとして扱う）。検索語は残さない（消したとき、検索中に開いていた位置を URL に残す。#7065） | URL |
| ナレッジベース | 作成 / 詳細の名前・説明の未保存の下書き | sessionStorage の `knowledgeBases.draft:<new または KB の ID>`。同じ対象を開き直すと復元する。編集を始めたときの基準も `<同じ key>:baseline` に残し、復元では利用者が変えた項目だけを最新の値に重ねる（同じ項目が両方で変わっていたら下書きを残す。#7235）。取り込んだ内容の版も `<同じ key>:version` に残し、同じ項目が両方で変わっていたら版を進めない（保存は 409 になる。D-7584）。開いたまま詳細を取り直したときも、同じ重ね方で取り込む。新規の下書きは一覧の「下書きを開く」から再開する。`変更を元に戻す`・保存の成功で消す（#555） |
| 品質評価 | 検索・回答プロファイル（`evaluation.profileId`）、回答のモデル（`evaluation.answerModelId`）、「拡張あり」のオン / オフ（`evaluation.expanded`、既定はオフ。#7456）、「LLM で回答を生成する」のオン / オフ（`evaluation.generateAnswer`、既定はオン。#7469）、実行時のプロファイルの名前（`evaluation.runProfileName`）、結果の出力に使う実行時の入力（`evaluation.runInput`。保存上限は取込と同じ）、検証した評価リクエストの Excel の結果（ケース・プレビュー・ファイル名。`evaluation.import`。200,000 文字を超えると保存しない。選んだファイルそのものはメモリだけ）、読み込んだケースのページ（`evaluation.previewPaging`）、評価の job id（`evaluation.runJobId`。戻ったらこの id でサーバーの状態を確かめる。#390）と、その評価のケースの見出し（質問・期待する根拠。`evaluation.runCaseLabels`。#2065）と、見出しを残した評価の job id（`evaluation.runLabelsJobId`。別の評価を開いたら見出しを使わない。#4811）、過去の評価の一覧のページ・表示件数・並べ替え（`evaluation.historyPaging`。#4811・#7461）。表示する評価の正本は URL の `?job=<評価 ID>`（一覧で選ぶ・評価を実行すると変わる。共有・別のブラウザーで同じ評価を開く。#4811）で、`evaluation.runJobId` は URL に無いときの同じタブの続き（消えていれば外す。D-7494） | URL / sessionStorage |
| 実行履歴（#1890・#1955） | 検索・状態・種類・期間・実行者の絞り込み・ページ・表示件数・最後に開いた行（`history.view`。#1891）。詳細はパスの `:runId` | sessionStorage |
| フィードバック | 期間・絞り込み・検索・並べ替え（`sort`＝`question` / `rating` / `created_at` と `order`＝`asc` / `desc`。既定は `created_at`・`desc`、使えない値は既定に置き換える。#7461）・ページ・表示件数（`size`。10 / 25 / 50 / 100、既定 100。#1891・#7208）・選んだ行（`feedback`） | URL の検索パラメータ。サイドナビでパラメータなしの URL に戻ったときは `RememberedSearchParams` が直前の URL を復元（選んだ行 `feedback` は除き、一覧を開く。再読込・戻る / 進む・直接開いた URL では選んだ行も残る。#7916） |

保存しないもの：回答・引用・評価結果などのサーバー応答、結果行、秘密情報（token・API key）、文書インデックスの行の選択（一括削除につながるため、ページを離れたら解除）、確認ダイアログと確認語。戻っただけで検索・チャット・評価を送り直さない。

復元した対象（検索・回答プロファイル・KB の絞り込み）が一覧に無くなった場合は、その選択だけを外し、別の対象へ置き換えない。URL の `?id=` の検索・回答プロファイルが無い場合は「対象が見つかりません」と一覧へ戻る導線を出し、別の検索・回答プロファイルを開かない。チャットの会話が取得できない場合は、選択を残してエラーと再試行を示す。

## 検証

- vitest：`src/components/layout/use-entity-editor-draft.test.ts`（復元の重ね合わせ）
- Playwright：`e2e/workspace-state.spec.ts`（desktop / mobile-375）。離脱の確認とキャンセル・破棄、dirty でないときの自由な移動、`beforeunload`、保存後の基準更新、検索・回答プロファイルの新規の下書きの一覧からの再開（対象ごとの下書きと `?id=` の戻る / 進むは `e2e/search-answer-profiles.spec.ts`、ナレッジベースの作成・詳細の下書きは `e2e/knowledge-bases.spec.ts`）、検索・チャット・文書インデックスのページ往復と再読込、フィードバックの URL の復元
- Vitest：`platform/packages/system-settings/tests/rag-screens/workspace-state.test.ts`（期限・型不一致・上限・storage 無効・ユーザー切替・namespace 外を消さないこと）
