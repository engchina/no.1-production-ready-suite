---
title: "ページの型の割り当て（NL2SQL の差分）"
version: 1.1.0
status: approved
owner: nl2sql
created: 2026-07-12
updated: 2027-01-02
---

# ページの型の割り当て（NL2SQL の差分）

> ページの型（A〜D）と共有プリミティブの共通規約は platform の [UX 契約 page-archetypes.md](../../platform/docs/ux-contracts/page-archetypes.md) が正本。
> 本書には NL2SQL の各ページがどの型に属するかと、NL2SQL 固有の補足だけを書く。

## 1. 割り当て

### A. 一覧 → 全画面エディタ

`ProfileManagementPage`（業務プロファイル）を参照実装とする。URL の検索パラメータは `?id=` / `?profile=` など。

- **割当**: 業務プロファイル / 用語・同義語 / 検証用サンプルデータ / コメント管理 / アノテーション管理 / ドメイン管理。テーブルの管理・ビューの管理の作成・取込（`?` を持たない画面内の切り替え）もこの型の置き方（`PageHeader` の `back`）にする。
- **割当（全幅の一覧 → 全幅の詳細。#4645）**: テーブルの管理 / ビューの管理 / データの管理の「テーブル・ビューデータの表示」。部品は `components/DbObjectManagementShared.tsx` の `DbObjectListDetail`（共有の `ListDetailLayout` の `layout="single"` / `listVariant="table"`）と `DbObjectDetailPanel`。テーブルの管理とビューの管理は、画面の骨格（`components/DbObjectManagementPage.tsx`）と、一覧・詳細・再取得・出力・削除の状態と通信（`useDbObjectManagement.ts`）も 1 つにし、画面には取込・正確な件数・JOIN・WHERE 条件の抽出だけを置く（#7782）。
  - 一覧: 全幅の表。テーブル「テーブル名（`OWNER.NAME`）・コメント・行数・行の操作（正確な件数を取得・列情報 Excel をダウンロード・削除）」、ビュー「ビュー名・コメント・行の操作（列情報 Excel をダウンロード・削除）」、データ「対象名・種別・コメント・行数（統計未取得）」（行の操作なし）。行の操作は詳細の `ObjectActionBar` と同じ操作（テーブルの「正確な件数を取得」は詳細を開いて数える）。検索・所有者の接頭辞（データは種別の `FilterSelect` も。28rem 未満は「絞り込み（N）」のシート）・件数 → 表 →「さらに読み込む」（100 件ずつ）。md 未満は名前の列だけを残し、ほかの値を名前の下の 1 行に畳む。テーブル / ビューは、DB 構造を一度も取得していない（一覧の応答の `catalog_version` が 0）とき、「ありません」と書かずに「DB 構造を再取得」へ案内する（#7709）。
  - 選択: URL の `?table=` / `?view=` / `?object=<OWNER.NAME>`（`useWorkspaceUrlSelection(param, { singlePane: true })`。一覧から詳細へ入るときは履歴に積む。keep-alive の間はほかの画面の URL を読まず、サイドナビから戻ると最後の選択を URL に戻す）。先頭の行を自動で選ばない。一覧へ戻るとその行のページ・スクロール・フォーカスを戻す。データの表示は、ほかのタブへ移るときに URL から `?object=` を外し（選択は作業状態に残す）、`?object=` 付きのリンクで開くとこのタブを開く。
  - 詳細: `PageHeader` の見出しは対象名、`status` は種類・列数・行数のバッジ（`DbObjectHeaderBadges`）、補足はコメント。詳細の間は一覧の操作（作成・取込・最新情報を取得など）を出さない。詳細の操作の行は `ObjectActionBar` と、右端の前へ / 次へ（今の一覧の並び。640px 未満では操作の上の行の右端に置き、DOM の順もそろえる。#7529。読み込み中・失敗の間も同じ位置に残す）。テーブル / ビューは列情報 / DDL のタブ（DDL は重い GET_DDL を伴うので初めて開いたときに取る）、ビューは「JOIN・WHERE 条件」のタブ（抽出。開くと DDL を後追いで取る）を足す。データの表示は取得件数上限 →「データを表示」→ 表示結果（`ResultTable`）。行を開く・前へ / 次へで、今の取得件数上限でデータを表示する。データの表示の詳細の間は画面のタブを隠す。
  - 以前の B 型（狭い一覧 | 広い詳細。#2281 / #2315）は、未選択の詳細の空の状態が画面の大半を占め、一覧で属性を見比べられなかったので、全幅の一覧 → 全幅の詳細にした。ビューの「JOIN/WHERE 条件抽出」は PageHeader の操作で先に一覧でビューを選んでおく必要があったので、詳細のタブに移した。
- 旧タブ（list/create/import 等）は **一覧上のアクション** か **エディタ内の節** へ平坦化。破壊的操作は `useConfirm` + `ADMIN_EXECUTE` ゲートへ集約。

### B. マスタ詳細の閲覧

- **割当（フィードバック管理。#2283）**: 「アプリ内フィードバック」のタブ（フィードバック履歴 + 管理者レビュー）も同じ `ListDetailLayout`（`id="feedback-management"`）。一覧の列は見出し・`ListToolbar`（履歴検索・利用者評価・業務プロファイル。列は 28rem 未満なので「絞り込み（N）」のシート）・件数 → 質問（2 行まで）と補足 1 行（評価の日時・利用者評価・管理者レビュー）の 1 列の表 → 列の下の `OffsetPagination`、詳細の列は管理者レビューのフォーム（業務プロファイル・日時・処理時間・生成 SQL・評価・コメント・確定の行）。選択は URL の `?feedback=<履歴の ID>`（`useWorkspaceUrlSelection("feedback")`）で、先頭の行を自動で選ばない。編集欄の上の履歴の選択欄は持たない（一覧と前へ / 次へ で選ぶ）。未保存のレビューがあるときは、行・前へ / 次へ・1 ペインの「一覧へ戻る」の前に破棄を確認する（確認した編集は保存済みの扱いにしてから戻るので、戻る / 進むの確認を重ねない）。選んだ履歴が絞り込み・ページ送りで一覧から外れても別の行へ置き換えず、詳細に「選んだ履歴は今の一覧にありません」。
- 「Select AI feedback」のタブも同じ `ListDetailLayout`（`id="feedback-entries"`・`layout="single"`。[D-7570](./decisions/D-7570-select-ai-feedback-list-detail.md)）。一覧は質問（`CONTENT`）と SQL の 2 列（3 行まで）で見比べ、詳細は SQL の全文と削除。選んだ行は URL の `?entry=<プロファイル>:<ROWID>`、開いているタブは `?tab=`（URL に持つ選択は開いているタブの 1 つだけ）。今のページに無い行は、別の行に置き換えず知らせる。
- 実行履歴は 3 製品共通の型（一覧 → `?id=<run_id>` の全幅の詳細。UX 契約 `platform/docs/ux-contracts/run-history.md`。#1955）に移した。A 型の一覧内詳細は本規約を流用可。種類の絞り込みの既定は「品質評価以外」（Agent の品質評価の Run が MCP で呼んだ実行を隠す。選択肢は品質評価以外 / すべて / SQL 生成 / MCP / 品質評価、「条件をクリア」は既定へ戻す）。品質評価の実行だけがあるときは、絞り込みを出したまま表の空の状態に隠している件数と出し方を出す（#1986。`security-rbac-deepsec.md`「実行履歴の種類」）。

### C. ツール / ワークフロー

- **割当**: SQL 生成 / SQL から質問を生成。入力と結果を左右に並べる画面（SQL から質問を生成・サンプルデータ管理）は `FixedSplitPane`（§3）。
- **一覧 + 詳細に移さないもの（#2315 で点検）**:
  - データの管理の「Excel/CSV アップロード（既存テーブル）」: アップロード先の表の選択は、ファイル・取込方法・実行確認語と並ぶフォームの 1 つの必須の欄（`fieldset` の複合入力）で、選んだ表の詳細を読む画面ではない。1 列の C 型（入力 → 実行 → 結果）のまま。
  - データの管理の「合成データ生成」: 業務プロファイル → 対象の表（複数選択の `ListPicker`）→ 条件 → 生成 → 確認 → 結果の段階の作業（C 型）。行を開いて点検する一覧が無い。
  - サンプルデータ管理（`sample-data-import` / `sample-data-delete`）と SQL から質問を生成（`sql-to-question-input`）: 入力（文・SQL）と実行の結果を同じ重さで見比べる C 型の `FixedSplitPane`。

### D. ダッシュボード / 状態

- **割当**: 品質評価。区画は共有の `Card` / `CardTitle` / `MetricTile` で、3 製品共通の順（評価の条件 → 過去の評価 → 実行状況 → 評価結果 → ケース別結果）に縦に並べる。実行状況から下は評価を選んだとき（URL の `?job=`）だけ出し、空の案内は 1 つだけにする（[D-7494](../../docs/decisions/D-7494-evaluation-screens-same-shape.md)）。

## 3. 一覧 + 詳細と分割ペイン

- `FixedSplitPane`（C 型の入力 | 結果と比較）は共有の `@production-ready/ui` の部品で、`DbObjectManagementPanelShell` の `splitId` に渡すと左右に並べる。保存 key の前置きは `FIXED_SPLIT_STORAGE_PREFIX`（`src/lib/ui-store.ts`）。
- `ListDetailLayout` は、フィードバック管理（B 型の一覧 + 詳細）と、`DbObjectListDetail`（A 型の全幅の一覧 → 全幅の詳細。#4645）が使う。一覧の幅と開閉の保存 key の前置きは `LIST_DETAIL_STORAGE_PREFIX`（`production-ready-nl2sql.listDetail`。B 型だけが使う）。入れ物の `DbObjectManagementPanelShell` は、一覧 → 詳細の画面では枠を持たず（`framed={false}`）、枠は詳細の列が持つ。
- 共通のユーザー管理・ロール管理・権限管理（`@production-ready/system-settings` の `UserManagementPage` / `RoleManagementPage` / `RolePermissionsPage`）は A 型の全幅の一覧 → 全幅のエディタ（#4635）。開いている対象は URL の `?user=` / `?role=`（`new` は新規作成）。ロール管理のエディタの「権限管理で設定」は `?role=` を付けて権限管理の同じロールのエディタを開き、権限管理のエディタの「ロール管理で開く」はその逆（製品のラッパー `features/security/Security*Page.tsx` が、ロール管理を開ける利用者にだけ `roleManagementPath` を渡す）。
- **画面の本文は、灰色の地の上の白い箱に入れる**（#6241。箱を外した #6169 を戻した）。管理のパネルの入れ物（`ManagementPanelShell` / `DbObjectManagementPanelShell`）・SQL 生成の作業領域・オントロジー構築・管理 SQL / SELECT SQL の実行のフォーム・用語と共通ルールの本文は、外側に 1 つの白い箱（`rounded-md border border-border bg-surface p-card`）を持つ。品質評価の区画は共有の `Card` を使う。一覧 → 詳細の画面だけは入れ物が箱を持たず（`framed={false}`）、一覧の表と詳細の列がそれぞれ箱になる。箱の中に灰色の箱を重ねない（オントロジー構築の設定と確認の間は 1 本の線、用語と共通ルールの本文は枠なし）。箱の中の部品の枠と地は、次の使い分けに従う。業務プロファイルの編集は、外側の箱の代わりに共有の `Card` が最初のブロックになる（入れ物は `framed={false}`。#4538）。
- **灰色の地（`bg-surface-sunken`）は中身の窪みだけに使う**（#6182）。使い分け（操作をまとめる入れ物・繰り返す項目・中身の窪み）は 3 製品で同じで、正本は platform の [decisions-layout.md](../../platform/docs/design-system/decisions-layout.md)「灰色の地（`bg-surface-sunken`）の使い分け」（#6199）。NL2SQL の補足:
  - 一覧の上の帯は共有の `ListToolbar` をそのまま置く（`DbObjectSelectorToolbar` も枠を持たない）。横に並ぶ区画の区切りは、並ぶ幅で左の線にする。
  - 手書きの開閉できる区画（見出しの行を押して開く）は、共有の `Disclosure` の既定と同じ形（枠・`bg-surface`）。
  - 中身の窪みには、進捗の帯 `WorkflowProgressStrip`・job の状態の区画・sticky の見出しの地を含む。
  - 枠を持ち地が `bg-surface` の列: `ListDetailLayout`、Deep Data Security のデータ権限の編集。

## 4. 色の移行

生のパレットの class をトークンへ置き換えるときは、重いファイルから着手する：共有 `DbObjectManagementShared`（テーブル / ビュー / SQL 分析の見た目の核）/ `DbAdminShared` / `DataManagementPage` / `EvaluationPage`。
