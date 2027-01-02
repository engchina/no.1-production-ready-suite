---
title: "フロントエンド メッセージ機構（NL2SQL の差分）"
version: 1.4.0
status: approved
owner: nl2sql
created: 2026-07-11
updated: 2027-01-02
---

# フロントエンド メッセージ機構（NL2SQL の差分）

> 通知・成功 / エラー表示・フォーム検証・確認ダイアログ・空 / 読込 / エラー状態の共通規約は platform の [UX 契約 messaging.md](../../platform/docs/ux-contracts/messaging.md) が正本。
> 本書には NL2SQL 固有の通知の例・実装の場所だけを書く。節番号は共通規約にそろえる。

---

## 3.1 Toast（NL2SQL 固有）

- **合成データ生成の終了通知**: 終端遷移を観測したときだけ、終了状態と対象表名を共通 Toast に表示する。結果画面へ遷移する action は付けず、4 秒で自動消去し、閉じるボタンも利用できる。ページ上部に終了履歴の Banner を表示せず、初回取得・再読込・同一状態の再取得では通知を再送しない。履歴と詳細はデータ管理画面で確認する。
- `danger` の Toast は共有 UI の `toast.error()` をそのまま使う（既定で利用者が閉じるまで残る。自動消滅の時間を上書きしない）。以前の `src/lib/toast.ts` の `toastError()` は、共有 UI の既定が UX 契約に合ったため削除した（#351）。`<Toaster/>` は `src/main.tsx` で一度だけ描画する。

## 3.3 FormStatus（NL2SQL 固有）

### SQL 実行エラーの具体的な対応例

- `DbAdminErrorNotice` は概要・原因候補・次の対応に加え、既知のエラーにはコピー可能な構文例を同じ結果領域に表示する。分類は statement の `error_code` を優先し、従来の Oracle メッセージは `ORA-xxxxx` を補助的に使う。日本語メッセージの部分一致で分類しない。
- `DB_ADMIN_COMMENT_SQL_POLICY_VIOLATION` は `COMMENT ON TABLE`（ビューも同じ構文）/ `COLUMN` / `MATERIALIZED VIEW`、`DB_ADMIN_ANNOTATION_SQL_POLICY_VIOLATION` と `ORA-11548` は表・列の `ANNOTATIONS` 例を共通の `dbAdminErrorRecovery` で管理する。未知のエラーには修正 SQL を推測表示しない。
- 構文例と対象に適用済みの修正 SQL を区別する。例の所有者・対象・列・説明文は利用者が実際の値へ置換する必要があることを明記し、コピーで入力変更・自動実行・確認ゲートの省略を行わない。
- コピーには共通 `Button` の `secondary` / `sm` を使い、例の名前を含む `aria-label` を付ける。SQL はモバイル幅で折り返して表示し、コピー成功・失敗は既存 Toast で通知する。

### 3.3.1 業務プロファイルのエディタの保存の失敗（#585）

共通規約は [UX 契約 messaging.md §3.3.1](../../platform/docs/ux-contracts/messaging.md#331-全画面のエディタの保存の失敗585)。業務プロファイルのエディタ（`/profiles?profile=`）は、保存ボタンがヘッダーではなくフォームの中（実行確認語の欄と並ぶ）にあるため、欄に結び付かない保存（PATCH / POST）の失敗は保存ボタンの直下の `FormStatus`（`profile-save-error`）の 1 か所だけに出す。`toast.error` は出さない。名前の重複（409）は名前の欄の直下に出してフォーカスし、Oracle 同期の投入の失敗は今までどおりその下の保存結果の領域（`ProfileSaveResultRegion`）に出す。

## 3.7 処理中・経過時間（NL2SQL 固有）

- request budget は `src/lib/requestPolicy.ts` を正本とする。`interactive-list = 60 秒`、`interactive-detail = 30 秒`、`job-control = 5 秒`。それ以上の処理は durable job とする。

## 11. SQL の生成前の確認（チャット・MCP。NL2SQL 固有。#1439 / #1715 / #1727 / #1839）

SQL の生成前の確認は、チャットと MCP（`nl2sql_query`）だけにある。「SQL 生成」の画面には置かない（[D-7445](./decisions/D-7445-no-requirement-check-in-query-page.md)）。確認のカードは Agent のチャットが共通の部品で出す（[UX 契約 confirm-before-answer.md](../../platform/docs/ux-contracts/confirm-before-answer.md)）。ここには、確認事項を作る側（`sql_requirement.py`・`job_requirement.py`）の決まりだけを書く。

- **最低限だけを確かめる（#1715）**: 確認する（不足 / あいまいにする）のは、それが無いと SQL を 1 つに決められないものだけ（対象の表が特定できない・主な指標や列が複数の候補で決まらない・期間の基準の日付の列が複数ありうる・年度の開始月が分からない「今年度」・質問に書かれた条件の列や値が決まらない・同じ表の間の承認済みの関係が複数ある・結合の条件の無い表）。質問に書かれていない絞り込み・期間・集計・並び順・件数の上限・結合・サブクエリは「指定なし（使わない）」として確認しない（件数の上限は既定の上限）。実行日から 1 つに決まる期間（「先月」など）と、承認済みの関係で 1 つに決まる結合の経路も聞かない。
- **利用者の質問を書き換えない（#1727）**: 確かめた質問・要件は SQL の生成にだけ使い（`JobCreateRequest.generation_question`・`applied_requirement_spec`）、ジョブの `question` は利用者の質問のまま残す。
- **MCP の「確認せずに SQL を生成」（#1839）**: `nl2sql_query` の `skip_clarification: true`（`requirement_session_id` と一緒に）で、利用者が確認せずに進めると選んだことを渡す。業務プロファイルの方針 `assume` と同じに、要件を反映できれば反映し、できなければ確認を使わずに作り、`requirement.status = skipped`（message に前提を示すよう書く）を返す。`answer` と一緒には指定できない。Agent の確認のカードの「確認せずに回答」が使う。
- **確認のカードを持たない（#1761）**: MCP は確認の質問があれば 1 問を返し、無ければ要件を反映してジョブを作る（呼び出し元の Agent が利用者の確認を担う）。
- **対象を推測で決めない（#1761）**: LLM の指示の規則 11。業務プロファイルに表が複数あり、質問の語（例: 「employee」の 1 語）が複数の表に当てはまりうる・1 つに決まらないときは、FROM を「要確認」にし、当てはまりうる表を候補にした 1 つの質問にする（最低限の要件の方針は保ち、ほかの細部は聞かない。prompt の版 `sql_requirement_v4_target`）。
- **「使う表」の問いの選択の数と選択肢の名前（#7696）**: モデルが候補つきで返した問いは、モデルの選択の数（`answer_kind`）のまま出す。候補が無く、プログラムが業務プロファイルの表を並べるときだけ、つないで使う表をいくつでも選べるようにする。選択肢の名前はプログラムが決め、業務の名前（論理名・コメント。無ければ公開版で出典を確かめた概念の名前）を先に、物理名を説明に出す。業務の名前が無い表は物理名、同じ名前の表が並ぶときは名前に物理名を添える。答えた後の要件は物理名で残す（SQL の生成と再検査が読む）。
- **つながらないビューを FROM から外す（#1991）**: 回答（例: 「… と結合する（ビューでもよい）」）や AI の推測が、同じ内容のビューと元の表を両方 FROM に入れ、承認済みの関係・外部キーでつなげないときは、FROM 以外の項目（SELECT・WHERE など）が列・SQL の断片で使う表が 1 つのまとまり（承認済みの関係でつながる表）に収まるなら、列を使わない別のまとまりの表・ビューを FROM から外して答える（外したことは FROM の項目の理由に出す）。どの項目も列を書かなければ AI が書き直した質問の文の表で決める。承認されていない結合は作らない（#1741）。FROM にビューが無い・使う列が 2 つ以上のまとまりにまたがるときは今までどおり「この業務プロファイルでは答えられません」を返す。
- **確認事項は 1 回 3 件まで（#1917）**: 実モデルは同じ質問でも確認事項の数が揺れる（2〜8 件）。LLM の指示（規則 12）に上限と優先度を書き、プログラムでも強制する（`MAX_OPEN_QUESTIONS`）。答えが大きく変わるもの（FROM → SELECT → 結合 → 期間 → WHERE → GROUP BY → ORDER BY → 件数 → サブクエリ → そのほか）から 3 件を残し、超えた分は聞かずに「AI の推測」にする（候補があれば先頭の候補、無ければ SQL の生成で AI が判断）。FROM・SELECT は最低の基準なので推測にしない。答えた後にプログラムの規則が推測の項目を開き直しても、そのときの上限の中で聞く（prompt の版 `sql_requirement_v5_cap`）。
- **選択肢の名前に内部の値を出さない（#1917）**: 選択肢・項目の名前・値・質問の文に、LLM が相対的な期間の種類の値（`this_month` など）を書いたら既定の名前（「今月」）に置き換える（構造化出力の Pydantic の検証）。ほかの英小文字の識別子は Schema の表・列の表示名に直し、直せなければ説明を名前にし、それも無い選択肢は出さない（「その他（自由入力）」で答えられる）。期間の表現が値のままなら、質問の文の期間の語で補う。
- **日付で書いた期間・質問に無い欄は聞かない（#1948）**: 日付・年月で書いた期間（「2025-04-01〜2025-06-30」「2025 年 4 月から 6 月まで」「2025 年 5 月」）は、その範囲（両端を含む）で確定し、「いつからいつまでですか？」と聞き返さない（年度は開始月が要るので今までどおり確かめる。`absolute_period_range`）。集計の単位・並び順の不足（候補も値も無い）は、質問に集計・並び順を求める語（「別」「ごと」「順」「多い」など）が無ければ「指定なし」にする（件数の上限の #1718 と同じ考え方）。
- **入力が SQL の文でも同じに確かめる（#1727）**: SQL の文かどうかは判断に使わない。判断は SQL を 1 つに決める最低限の情報があるかだけで、完全な SQL の文（例: `select * from employee`）は LLM が最低限を満たすと判断して質問 0 件になる（LLM の指示の規則 10）。
- **業務プロファイルの「回答前の確認」（#1839）**: 業務プロファイルの編集に節「回答前の確認」を置き、「曖昧な質問の扱い」（確認してから SQL を生成する（既定）/ 前提を示して SQL を生成する）と「確認の上限（往復）」（1〜6 回。新しく作るときは 3 回。最初の確認を 1 回目に数え、AI の再検査の上限はこの値 - 1。1 回なら答えの後に再検査せず、決まらない点は前提を示して SQL を生成する。#6455。使う表の答えで、選んだ表と合わない推測の項目を外したときだけは、選んだ表で作り直すために 1 回呼び、回数には数えない。#7685）を保存する（`Nl2SqlProfile.clarification_policy` / `clarification_max_rounds`。JSON の payload。#6455 の前の「システムの既定」（0）は migration 028 が 3 にした）。「前提を示して…」のときは、MCP の `nl2sql_query`（Agent のチャットを含む）は聞かずに、要件を反映できれば反映し、できなければ確認を使わずに作る（`requirement.status = skipped`）。「SQL 生成」の画面は確かめずに生成するので、この設定を使わない（D-7445）。

## 4.3 API problem 契約（NL2SQL 固有）

- problem の factory は `backend/app/api/problems.py`。`type` は `urn:nl2sql:problem:<code>`。

---

## 付録 A: 実装の場所

通知の部品は共有 UI（`@production-ready/ui`）にあり、NL2SQL の `frontend/src` には、文言（i18n）と NL2SQL の画面の事情を渡す薄い層だけを置く。

```
@production-ready/ui                 <Toaster/> / toast / <ConfirmProvider> / useConfirm() / <SelectField/>
                                     <Banner/> / <FieldError/> / <FormStatus/> / <ApiErrorBanner/>
                                     FeedbackTone（4 トーン）+ toneIcon / toneText / toneSurface / toneRole
src/components/StateViews.tsx        LoadingState / ErrorState / EmptyState（共有 UI の部品に NL2SQL の文言を渡す）
platform の sql-screens/components/page-notice.tsx  PageNotice / RetryPageNotice / usePageNotice（ページ・セクションの常設の Banner）
platform の sql-screens/components/DataLoadStates.tsx  DataLoadFailure / DataLoadStaleNotice（読み取りの失敗・前回の取得の表示）
src/components/WarningsBanner.tsx    WarningsBanner（API の応答の warnings を 1 つの Banner にまとめる）
src/main.tsx                         <ConfirmProvider labels navigationKey> + <Toaster/> を 1 回だけ配線する
```

- 4 トーンの視覚の定義は、共有 UI の `feedback-tone`（`platform/packages/ui/src/components/ui/feedback-tone.ts`）を単一の正とする（各チャネルはこれを参照する）。NL2SQL の中に同じ定義を持たない。
- `tests/messaging-source-contract.test.ts` が、業務の TSX が直接 `role="alert"` を書くことと、手書きの danger の面（`border-danger` と `bg-danger` の組）が許可した数を超えて増えることを検知する。
- 共通規約の 6 チャネルに入れないもの（意図した例外）:
  - **状態の可視化**（`StatusBadge`・`PageHeaderStatusBadge`、`WorkflowProgressStrip`・`OperationStatusStrip` の進行の表示）: 通知ではなくデータの表示。
  - **設定の接続テストの結果**（要約 + 詳細の一覧の複合。3 製品共通の `SettingsTestResultPanel`。`@production-ready/system-settings`）: 専用の部品として持つ。成功は 1 行、失敗と警告はパネル（共通規約 §10.2。#7427）。
  - **中立の `role="status"` の軽い表示**（合成データの生成状況〔`syntheticRuns.tsx`〕・実行の経過〔`ExecutionActivityPanel`〕など）。

## 付録 B: 機能ごとの通知の規則

### オントロジーの公開（Issue #491）

- 初回取得は `LoadingState`、空結果は `EmptyState`、再取得失敗は再試行を伴う `ErrorState`。以前の内容を残す場合は前回取得の情報であることを明記する。
- バージョンは読み取り DTO の `display_version` に由来する `vN` を表示する。解決できない場合は「版番号を取得できません」と取得可能な日時を示す。ID や一覧順から推測しない。
- 一般状態・操作は日本語のみ。Ontology の概念・契約には専門用語の英日併記を維持する。
- 定義検証と実データ検証はそれぞれの実施状況・日時・範囲・阻害事項を表示する。原始 JSON は初期状態で閉じた技術詳細へ置く。
- 受入テストの JSON エラーは入力に関連付ける。下書きの JSON の構文の誤りは保存の失敗に行と列で示し、競合・阻害事項を公開前に示す。移行と公開の確認は共通ダイアログで行い、公開の対象 Profile と実際の版を明記する。
- 公開成功はトースト、公開前チェックと取得失敗は対応する操作の近くに表示する。下書きの編集で準備済み確認を失効させ、草稿は保持する。
- 公開成功後の再取得は本文が同じでも新しい草稿 ETag を受理する。公開 snapshot と草稿 revision の ID が異なる場合も、次の編集を保存可能にし、未保存入力は保持する。
- 応答喪失時は保存した冪等キーで公開結果を照会し、自動再実行しない。構築結果の独立パネルは使用しない。

### 合成データの事前確認（Issue #510）

新規生成の完了は「準備が完了しました（未適用）」と通知する。確認用データの読込は結果領域内で示し、表切替のたびに成功 Toast を積み重ねない。適用・破棄は画面内で独立した状態を表示し、適用には確認語と共通 ConfirmDialog を使う。適用エラーは確認領域の FormStatus に表示して確認語を解除する。詳細は [合成データの生成・確認・適用](./synthetic-data-generation.md)「適用と破棄」を参照。
