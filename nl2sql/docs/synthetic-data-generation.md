---
title: "合成データの生成・確認・適用"
version: 1.3.0
status: approved
owner: nl2sql
created: 2026-09-10
updated: 2026-12-29
---

# 合成データの生成・確認・適用

「データ準備 › データ管理」の合成データ生成の仕様（受付・worker の実行・Oracle の記録との照合・適用の前の確認・適用と破棄・保持・配置）。受付と worker は単独 repo の時代の Issue #305、適用の前の確認は同 #510 で入れた。

## 概要

1. **受付**: UI の `生成開始` は永続記録の受理であり、書込み成功の通知ではない。API は生成の記録（run）を作って 202 を返す。
2. **生成**: worker が、業務の対象表へ直接書き込まず、生成番号ごとに独立した Oracle 表（確認用データの一時表）へ生成する。
3. **確認**: 生成終了後に対象表ごとのデータを表示する。
4. **適用 / 破棄**: 確認語と確認ダイアログで適用する。適用では Select AI を再呼び出さず、表示対象となった同じ生成データをコピーする。画面の表示件数上限を超える生成行も適用対象である。適用しない確認用データは破棄できる。

要求件数と `DBA_LOAD_OPERATIONS` / operation の状態表が報告する書込み件数を分離する。既存表の総行数から今回の生成件数を推定しない。

## 状態

生成の状態（`status`）と適用の状態（`review_status`）を分ける（`backend/app/features/nl2sql/synthetic_models.py`）。

| `status` | 画面の表示 | 終端か |
|---|---|---|
| `pending` | 受付済み・開始を待っています | いいえ |
| `running` | 生成中 | いいえ |
| `verifying` | 結果を確認中 | いいえ |
| `completed` | 完了（全対象の件数が要求と一致） | はい |
| `partial` | 部分完了（一部のデータを生成） | はい |
| `failed` | 生成失敗 | はい |
| `no_data` | 追加 0 件（処理は終了したが追加なし） | はい |
| `unknown` | 結果未確認（終了を断定しない） | いいえ |

`review_status` は `pending`（確認用データの準備前）/ `ready`（確認できる）/ `applied`（適用済み。`applied_at` を持つ）/ `discarded`（破棄済み）。

`preview` は、適用の前の確認を使う記録か。新しい受付は常に `preview=true`（request に直接適用を選択する field はない）。適用の前の確認を入れる前の旧記録は `preview=false` として従来の現在表内容を表示し、適用操作は提供しない。`preview`・`review_status`・`applied_at` は既存 run payload に足した項目で、migration は不要。

## API

すべて `/api/nl2sql/synthetic-data` の下（`backend/app/features/nl2sql/synthetic_router.py`）。

- `POST /runs` → 202。既存生成条件に `idempotency_key`（16〜128 文字）を追加する。常に事前確認を必要とする。応答の body と `Location` header（`/api/nl2sql/synthetic-data/runs/{run_id}`）から個別状況を取得できる。
  - 同一 actor・context・受付キーで同じ条件なら既存 run を返す。条件が変われば 409。受付キーの幂等保証は記録が残る限り続く。
  - 同じ表・別の表に未終了 run があっても、新しい受付キーの生成を独立した run として受理する。
  - Select AI の Credential が無ければ、run を作る前に 409 で止める（#1688）。業務プロファイル（Profile）が空なら、欄を指す 422（`synthetic_profile_required`。#540）。対象は 1〜100 表。
  - 確認語（`confirmation`）は、単一表は対象の表名（接続 schema の外の表は owner-qualified の表名）、複数表は `ADMIN_EXECUTE`。
  - 生成の指示（`user_prompt`・`extra_prompt`）は、受付の照合・保存の前に安全チェックを通す（#5110。止めたら 422）。
- `GET /runs` → 同一 actor / DB context の、未終了（受付済み・生成中・結果確認中・結果未確認）の run のすべてと、終端の run の新しい 100 件を、受付の新しい順に返す（未終了の run は件数の上限に数えない。#6156）。
- `GET /runs/{run_id}` → 保存済み状態。一覧に無い古い run も ID で参照できる。各 run は確認用データの期間を過ぎたか（`review_expired`）を返す。HTTP 200 は取得成功だけを意味し、生成が続いているかどうかは `status` / `checked_at` / `operation_ids` で判断する。
- `GET /runs/{run_id}/results?table_name=...&limit=100` → 今回の対象だけを現在の actor の参照権限で取得。上限 1〜100000（既定 100）。
  - 新しい記録（`preview=true`）では今回生成した行のみを返す。`sample_rows` に指定した参考用の既存行は含めない。応答の `preview_digest` はその表の生成行全体の SHA-256。確認用データの準備が済んでいない・破棄済み・期限を過ぎて片付け済みなら 409。
  - 旧記録（`preview=false`）では現在のテーブル内容を返す。削除・再作成された対象表の結果参照は 409 で拒否する。
- `POST /runs/{run_id}/apply` は `confirmation`（単一表は owner-qualified 表名、複数表は `ADMIN_EXECUTE`）と全対象表の `previews: {表名: preview_digest}` が必要。
- `POST /runs/{run_id}/discard` は生成終了後の未適用データを破棄する。適用済みの対象表は変更しない。
- 確認用データの期間（下の「保持とクリーンアップ」）を過ぎた記録の適用・破棄は 409。
- 旧 `POST /generate` も同じ永続受理を使う（202、`executed=false`、`status=accepted`、`engine_meta.run_id/status_url`）。旧レスポンスの成功判定に依存する外部クライアントは新 API へ移行する。旧 endpoint の再送は受付キーを持たないため、応答不明時は一覧から確認する。
- `GET /results?table_name=...&limit=100`（`router.py`）は、生成の記録を選ばずに表の現在の内容を返す（画面は、生成の記録を選んでいないときだけ使う）。

## 画面

### 生成状況

「生成状況」に受付済み、生成中、結果確認中、完了、部分完了、生成失敗、追加 0 件、結果未確認を表示する。
表ごとの要求・追加件数、処理終了日時、失敗理由を保持する。生成番号は常時表示する。
画面内の詳細領域と結果欄への移動専用ボタンは設けず、データ参照は下部の「データを表示」を使う。
ページ遷移・再読込では既存 run を再取得し、生成を再送しない。確認語は解除する。
別ページでは完了を toast で通知する（対象の表の名前を添える。結果を開く操作は付けない）。`/data-management?synthetic_run=<run_id>` で生成番号を指定して開ける。状態取得失敗時は以前の状態を残して更新失敗を明示する。

受理リクエストの処理中だけ二重クリックを防ぎ、受理後は確認語を解除して次の入力・生成・参照を許可する。

### 結果の表示

完了・部分完了後、結果の表示条件を編集していなければ、一度だけ上限付きの参照を行う。SQL/結果本体は永続化しない。

- 新しい記録（`preview=true`）の参照結果は、今回生成した確認用データであり、参考用の既存行は含まない。表示した表ごとの `preview_digest` を画面が持ち、適用のときに送る。
- 旧記録（`preview=false`）の参照結果は「現在のテーブル内容」であり、今回生成された行だけの抽出ではない。

生成記録の追加件数が正数でも参照が 0 件なら、接続・権限・生成後の変更を確認する説明を表示する。
参照エラーは生成失敗に書き換えない。

### 適用と破棄

結果の下の「確認したデータを適用」の欄（`frontend/src/features/nl2sql/SyntheticReview.tsx`）で行う。

- 適用は、全対象の生成件数が確認できた `completed` で、すべての対象表のデータを表示した後に、確認語（単一表は owner-qualified 表名、複数表は `ADMIN_EXECUTE`）と共通 ConfirmDialog で行う。
- 破棄は確認語なしで、確認ダイアログだけで行う。一部生成（`partial`）は閲覧と破棄を提供する。
- 再読込・画面の移動・対象の切り替えで、確認語と表示済みの記録を解除する（表示し直してから適用する）。
- 適用エラーは確認の欄に表示して確認語を解除する。通知の規則は [frontend-messaging-spec.md](./frontend-messaging-spec.md)「合成データの事前確認」。

### 待機表示と時間

生成状況は「生成開始」の直下、結果データ領域の手前に配置する。送信中は共通
`ProcessingIndicator` の受付表示とボタン内の spinner、受理後は状態パネル内の spinner
1 個に切り替える。状態ラベルは `StatusBadge`、計時は `useOperationTiming` を再利用する。

受付待ち・生成中・結果確認はサーバー状態の polling に追従する。経過時間は受付時刻
`created_at` から毎秒更新し、待機時間を含む。開始への遷移や再読込でリセットしない。
終了後は `finished_at - created_at` を「処理時間」として保持する。表示は共通規約の
`mm:ss` / `h:mm:ss`、読み上げは `role="timer" aria-live="off"`、reduced motion に対応する。

状態取得失敗時は直前の情報と「現在の処理状況は未確認」を表示し、spinner を停止する。
この場合の時計は受付からの経過であり、処理継続の証拠ではない。結果不明 (`unknown`) は
終了を断定せず、計時表示を外して再確認を案内する。新規生成を受理したら過去結果の
URL 選択を解除し、新しい生成状態を表示する。

## Oracle と worker

migration `019_synthetic_runs.sql` が `NL2SQL_SYNTHETIC_RUNS` と `NL2SQL_SYNTHETIC_LOCKS` を作成する。
受理は run のみを commit し、actor/context/受付キーの unique 制約で同一要求の再送をまとめる。
表単位の排他は使用しない。`NL2SQL_SYNTHETIC_LOCKS` は既存環境との互換性のため残し、旧版の
lock 行は対応 run の終端時に片付ける。追加 migration は不要。CAS version で `pending → running` を一度だけ claim する。
実行直前に actor/権限、DB context、対象 OBJECT_ID、Profile、非対応列を再検証する。
生成前に監視権限と専用接続の SID / SERIAL# / USERNAME / 開始時刻を確認・保存する。
`DBA_LOAD_OPERATIONS` はこの組合せで検索し、全体の `MAX(ID)` を使わない。
Oracle 終端状態と全対象の chunk 件数を確認して初めて完了とする。未確認件数は null のまま保持する。

worker 再起動時は既に claim した生成を再実行せず、Oracle 記録との照合だけを再開する。
書込み開始後の応答切断は `unknown` とし、同じ run は再実行しない。照合が復旧すれば最終状態へ移行する。

**時間切れ・切断・worker の消失で途中で切れた生成**（#7403）: Oracle の operation は `RUNNING` のまま残ることがあるので、operation の状態だけで生成中とは扱わない。

- 呼び出しが戻っていて元の session が残っている間は `unknown`（`running` に戻さない）。
- 元の session と、状態表に記録された chunk ごとの session が、どのインスタンスにも無ければ（`GV$SESSION`）、一時表の実際の行数で確定する（Oracle が終了を記録したのに件数が欠けているときも同じ）。0 行は `failed`、1 行以上は `partial`（要求の件数に達していても、Oracle の完了の記録が無いので適用はできない）。理由は `message` に残す。
- session は operation より先に読む（間に完了した生成を、途中で切れたと誤らないため）。
- 一時表を持たない旧記録（`preview=false`）と、対応する operation が無い・一意でない記録は確定しない。

生成の呼び出しは、モデルを何度も呼ぶ 1 回の同期の処理なので、時間の上限を通常の SQL と分ける（`NL2SQL_SYNTHETIC_CALL_TIMEOUT_SECONDS`、既定 1800 秒）。生成した行の INSERT が失敗すると、Oracle はパッケージの中でモデルを呼び直してから失敗を返す（アプリは再送していない。回数を変える引数は無い）。上限が短いと、その失敗の理由が時間切れに隠れる。

**生成した行の INSERT を失敗させないための準備**（#7405）: 1 つの値でも列に入らないと、Oracle は全行の INSERT を取り消してモデルを呼び直す。生成の前に、次の準備をする。

- **表が受け付ける範囲を `user_prompt` に足す**（表ごと）。辞書から、文字列の長さ・数値の桁数・CHECK の条件を読む。Select AI はこれらをモデルに伝えないので、足さないと `VARCHAR2(10 CHAR)` の列に 14 文字の値などを作る（ORA-12899）。モデルへの指示なので、範囲に収まることの保証ではない。
- **`CHAR(n CHAR)` の列は、一時表だけ `VARCHAR2(n CHAR)` にする**。Select AI の INSERT は、多バイトの文字集合でこの型の列に 1 行も入らない（`CHAR(n BYTE)`・`NCHAR`・`VARCHAR2` は入る）。適用では元の `CHAR` の列へ INSERT するので、空白は Oracle が埋める。

**主キーを既存の行の続きから付ける**: Select AI は、一時表にある最大の主キーの続きから番号を付ける。空の一時表では 1 から始まり、適用で既存の行と重なる。そこで、主キーのある表では `sample_rows` が 0 でも、主キーが最大の既存の行を 1 行、参考行として入れる。

- `sample_rows` が 1 以上のときも、主キーの大きい順に選ぶ。
- 桁の決まった数値 1 列の主キーでは、続きに生成する件数だけ空きのある番号のうち、最大のものから始める（99 のような番号の続きは `NUMBER(2)` に入らず、INSERT が失敗し続けるため）。
- 入れた行は、ほかの参考行と同じく、確認・適用の対象にしない。破棄・cleanup で一時表と一緒に消える。
- 生成の後に業務の表へ行が増えたとき、件数ぶん続いた番号の空きが無いとき、主キー以外の一意の列が重なったときは、今までどおり適用を拒否する。

Oracle が結果を一意に返せない場合は自動再実行しない。新しい明示的な生成要求は別 run として受理できる。
管理者が実行記録を調査する必要がある。現時点では中止・部分実行の自動再試行 UI は提供しない。

監視には接続ユーザーによる `DBA_LOAD_OPERATIONS`、`V$SESSION`、`GV$SESSION`、生成状態表の参照が必要。
監視できない構成では生成前に失敗させる。Oracle runtime / Oracle persistence が必須。

## 確認用データ（一時表）・認可・トランザクション

一時表は接続 schema の `NL2SQL_SP_<run UUID>_<対象番号>`。一般の業務 object 一覧には表示しない。作成予定の名前を DDL より先に run に保存し、作成した object ID、列定義、制約、参考行の ROWID、生成行の checksum と件数を保持する。表・列コメント、主キー・一意・CHECK・外部キーを複製する。複数対象間の外部キーは一時表へ写像し、対象外の参照先は元の表を参照する。参考行は最大 `sample_rows` 件（主キーのある表では 0 の指定でも 1 件）であり、既存参考行だけに未検証の親参照を許す `ENABLE NOVALIDATE` を使用する。

取得・適用・破棄では user / DB context / Profile 権限を確認する。適用は run 行を `FOR UPDATE` でロックし、対象表と一時表をロックした後に object ID、列・制約定義、全生成行の checksum と件数を再検証する。親から子の順に明示列付き INSERT を行い、全表の INSERT と適用済み receipt を同一 transaction で commit する。制約違反などの失敗は全表 rollback。応答消失後の再送は適用済み receipt を返し、二重挿入しない。

一時表を Oracle が更新している間は適用・破棄できない。worker が失われた場合も、元 session と chunk の session の消滅を確認するまで結果を確定しない。自動で生成や適用を再送しない。

## 保持とクリーンアップ

- **生成記録（`NL2SQL_SYNTHETIC_RUNS`）は期間で削除しない**（実行の記録は無期限に残す。#3235。以前は処理終了から 24 時間で削除していた）。
- **確認用データ（一時表）は生成終了から 24 時間保持する**（`REVIEW_WINDOW`。旧終端記録に終了日時が無い場合は受付日時から）。期間を過ぎた終端記録（completed / partial / failed / no_data）は閲覧だけにする（確認用データの表示・適用・破棄はできない。適用・破棄は 409）。
- 破棄、生成失敗・0件、期限切れの一時表は worker が削除する（約 60 秒ごとに、一時表の管理情報が残る終端記録だけを読む）。cleanup が失敗した場合は一時表の管理情報を消さず再試行する。予約名と作成時 object ID が一致しない表は削除しない。
- 生成した業務テーブルのデータ（適用した業務データ）や Oracle の operation 記録は削除しない。

DDL 完了直後かつ object ID 保存前に worker が消失した場合、または Oracle operation/session の状態を確認できない場合は、安全のため記録と一時表を保持する。管理者は run の生成番号、記録された一時表名、Oracle operation/session と object ID を確認して復旧する。識別情報を無視した削除・自動再生成は行わない。

## 対応範囲

- 仮想列・IDENTITY 列、有効なトリガー、対象間の循環・自己参照 FK は生成前に理由付きで拒否する。確認値と適用値の同一性、挿入順序を保証するため。
- 従来から非対応の LOB / RAW / VECTOR 等は引き続き拒否する。
- 全対象の生成件数が確認できた `completed` のみ適用可能。一部生成は閲覧と破棄を提供する。
- `CHAR(n CHAR)` の列が外部キーで対象外の表を参照するときは、生成前に理由付きで拒否する（一時表の `VARCHAR2` は `CHAR` を参照できない。ORA-02267）。参照先も対象に含めれば生成できる。ただし、参照先の列が `CHAR(n BYTE)` のように長さの単位が違うときは、対象に含めても拒否する。
- 既存の主キーとの競合や、生成後の対象表変更は適用時に拒否する。既存行の上書きやキーの自動置換はしない。
- 接続 schema に一時表を作成できる権限・容量と、外部 FK の参照権限が必要。未充足の場合は対象表へ書き込まず生成失敗として表示する。

## 生成番号と引数拒否の追跡

受理時に生成番号 (`run_id`) を払い出す。画面では生成番号と最終 Oracle 確認時刻を折りたたまず表示する。
backend は受理・開始・結果変化時に `synthetic_run_state run_id=... status=...`
を記録し、prompt や credential は log に含めない。

[No.1-SQL-Assist の固定版](https://github.com/engchina/No.1-SQL-Assist/blob/cacd0959a5fa2a279cb1147de2d04e5a9b01815f/utils/selectai_util.py#L6542)
と [Oracle のパラメータ仕様](https://docs.oracle.com/en/database/oracle/oracle-database/19/arpls/dbms_cloud_ai1.html)
に合わせ、複数表の `object_list` で空の `user_prompt` はキーごと省略する。指定された
プロンプトは各対象に保持する。JSON null を含めると Oracle は
`Missing value for user_prompt ... in argument object_list` で拒否する。

過去の `unknown` も、この特定の引数拒否・呼出しからの戻り・対応 operation の不在・
元 session の終了を確認でき、過去に operation / 書込み件数を観測していない場合に限り
`failed` / 0 件 (`failure_phase=validation`) に確定する。旧版の表 lock が残る場合は通常の終端処理で片付ける。汎用 ORA-20000・timeout・監視失敗はこの処理の対象外（operation がある timeout は「Oracle と worker」の規則で確定する）。
新規生成はユーザーの再実行操作を必要とし、worker は失敗記録を自動再送しない。

## 複数の生成を継続する

進行中や結果未確認の記録は、新しい生成や現在のテーブル参照を妨げない。同じ表への新規要求も
別の生成番号で扱い、保存した生成条件・Oracle session・追加件数を run ごとに独立して追跡する。
履歴では時刻・状態・対象表・短縮番号を併記し、同時刻の要求を区別する。選択中以外の記録の
完了によって、新しく編集中の生成条件をリセットしない。

既存の worker は 1 process あたり 2 実行を並行処理し、枠を超えた要求は `pending` で待つ。
これは受理の拒否とは異なる。新しい生成ごとに確認語が必要で、HTTP 再試行だけの場合は同じ
受付キーを使う。完了件数は各 Oracle operation の記録から確認し、テーブル総行数を流用しない。

## 配置

1. 既存のシステムテーブル初期化フローで migration 019 を適用する。
   `cd backend && uv run python -m app.cli.nl2sql_system_schema --initialize`
2. ローカルは `NL2SQL_SYNTHETIC_WORKER_MODE=inprocess`（既定）。生成の本体は API の要求処理外で動く。
3. 新規 systemd 配置は `production-ready-nl2sql-synthetic-worker.service`（ローカルで専用 worker を試す場合は下の `uv run`）。
   専用 worker 構成では backend を `NL2SQL_SYNTHETIC_WORKER_MODE=external` にする。
4. 旧 systemd 配置に専用 unit が無い場合、更新スクリプトは backend の inprocess 動作を維持する。
   手動で external に変更した場合は専用 worker も起動する。

worker: `uv run python -m app.cli.nl2sql_synthetic_worker`。
システム表の再作成は未終了・未確認 run があれば拒否する。

## 検証

pytest（`backend/tests/test_nl2sql_synthetic_runs.py`）は受理、認可、再起動、CAS、部分/0/null 件、API の隔離を検証する。
`backend/tests/test_nl2sql_synthetic_preview.py` は受付、生成先隔離、状態・確認語・checksum・所有権の拒否、再送、失敗保持、破棄と cleanup retry、API 境界を検証する。

Playwright は desktop / mobile-375 で再読込、状態、通知、空結果、参照上限、既存操作を検証する。
`synthetic preview` シナリオは desktop / mobile-375 で全表確認、確認取消、reload 時の確認解除、適用、破棄、一部生成、適用エラーを検証する。

実 Oracle のテスト（どれも業務表を変更しない）:

- `NL2SQL_SYNTHETIC_LIVE_TEST=1 uv run pytest tests/test_nl2sql_synthetic_oracle_live.py`
  は独立した一時メタデータ表を作成・削除し、実 Oracle の CLOB/JSON、CAS、同表の独立受理、
  受付キー競合の rollback、旧 lock の互換 cleanup、後始末の対象の読み出し（`list_cleanup_candidates`）を検証する（CI の Oracle integration の Free で実行する）。ADB だけにある `DBA_LOAD_OPERATIONS` を読む `capture_session` は `NL2SQL_SYNTHETIC_ADB_LIVE_TEST=1` のときだけ確かめる。
  このテストは業務表・生成プロシージャを変更/実行しない。
- `NL2SQL_SYNTHETIC_LIVE_TEST=1 .venv/bin/pytest tests/test_nl2sql_synthetic_preview_oracle_live.py -k atomic_apply` はランダムな隔離テスト表だけを作成し、実 Oracle の主外キー、参考行除外、全体 rollback、原子的 receipt、再送、改変拒否、cleanup を検証する（CI の Oracle integration の Free で実行する）。
- 同じファイルの `-k char_length` は、`CHAR(n CHAR)` の列の一時表の型・外部キー・適用後の値と、対象外の表を参照するときの拒否を検証する（同じく Free で実行する）。
- `NL2SQL_SYNTHETIC_LLM_LIVE_TEST=1 .venv/bin/pytest tests/test_nl2sql_synthetic_preview_oracle_live.py -k select_ai` は既存 OCI Select AI Profile を使い、一時表への実 API 生成を1行だけ検証する。テスト後に一時表を削除する。CI の Oracle integration では skip する（Select AI は Free に無い）。
