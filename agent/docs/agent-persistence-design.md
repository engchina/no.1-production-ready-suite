---
title: "Agent の dispatcher と保存先の設計"
version: 1.0.1
status: approved
owner: agent
created: 2026-12-07
updated: 2026-12-24
---

# Agent の dispatcher と保存先の設計

> [agent-control-plane-design.md](./agent-control-plane-design.md) の §5（Dispatcher and persistence）の本文（#6157 で分けた）。節番号は親の文書の §5 のままで、ほかの文書の「設計 §5.1.1」「§5.2」はこの文書の同じ番号の節を指す。
> どの作業でも守る規則は [agents/runtime.md](./agents/runtime.md)。

## 5. Dispatcher

開発時は API のプロセスで実行する（`AGENT_RUNTIME_DISPATCH_MODE=in_process`。asyncio の task）。本番で別プロセスに
する場合は `runtime-dispatcher`（`python -m app.features.agent.runtime_dispatcher`）が Oracle checkpoint row を
`SELECT ... FOR UPDATE` し、queued の組み込み Runtime の Run に期限付き lease を付けて claim し、実行・再開する。
実行を始めたら lease を外す（承認の決定で queued に戻った Run を、すぐ claim できるようにする）。別 queue 製品は追加しない。

- **claim と実行の世代（fencing。#2606。`app/features/agent/run_claim.py`）**: lease は所有者（`worker_id`）・一意な
  `token`・単調に増える `generation` を持つ（表・列は足さず、Run の予約の metadata `_runtime_dispatch_lease`）。
  実行の開始（`begin_builtin_run` / `begin_builtin_resume` に claim を渡す）は、queued の Run を、今の lease と
  token・所有者・世代が一致し期限（`expires_at`）が今より後のときだけ 1 回受け付ける。Oracle では head を lock して
  別のプロセスの claim を読んでから判定し、その場で書く（条件付きの遷移）。期限の切れた・claim し直された旧所有者の
  開始、同じ claim の 2 回目の開始、running・承認待ち・確認待ち・終了した Run の開始は受け付けない。in_process の
  開始（claim なし）も queued だけを 1 回開始し、期限内の lease を持つ worker がいれば開始しない。
- 開始で lease を外し、token と世代を実行の記録（`_runtime_execution`）に移す。実行の区切りの書き戻し（完了・失敗・
  承認待ちの SDK の状態の保存）は、running で実行の記録の token が自分の実行と同じときだけ受け付け、利用量は
  token が同じときだけ受け付ける（実行の文脈の token は `run_claim.bind_execution`。実行の外の API の操作は
  検査しない）。別の実行が始まった後・自分の実行が承認待ちで区切った後の遅れた書き戻しは無視する（ログ
  `agent_runtime_stale_execution_write_ignored`。開始の拒否は `agent_runtime_begin_rejected`）。
- 新しいツール・モデルの呼び出しの前には、保存先の実行の記録とも比べる（`builtin_run_ended`）。token が違い、世代が
  このプロセスの Run 以上のときだけ、別の実行に置き換わったとみなす。in_process の開始・再開は裏で書くので、直後の
  保存先には前の区間の古い世代が残っていることがあり、これは置き換わりではない（#7104）。
- running の Run を自動で claim し直す仕組み・heartbeat は持たない（止まった worker の Run は再起動の回復の方針の
  まま）。この fencing は保存先の中で同じ Run の実行が重ならないようにするだけで、外部のサービスへの副作用の
  重複を防ぐものではない（#2601）。

外部 dispatcher は `AGENT_RUNTIME_REPOSITORY_BACKEND=oracle_checkpoint|oracle_normalized` が前提。
memory backend は process 間共有されないため production dispatcher に使用しない。

## 5.1 保存先（#764）

保存先は `AGENT_RUNTIME_REPOSITORY_BACKEND`（既定 `auto`。#839）。`auto` は起動時に 1 回だけ、共通の `PLATFORM_ORACLE_*` の
設定がそろっていれば `oracle_checkpoint`、無ければ `memory` に決め（`app/features/agent/storage_backend.py`）、Run の repository・
定義の store・Run の事実が同じ決定に従う。Oracle に接続できない（接続のエラー）ときも memory に縮退せず、backend は起動して
接続できた時点で読み込む（#1212。§5.1.1）。今の保存先は `GET /api/runtime/storage`（`backend`・
`persistent`・`database_configured`・`reason`。接続先は返さない。#839）で分かり、「運用設定 > 実行環境」の「保存先」の
カードが `StatusBadge` と直し方を出す。保存していない（`persistent=false`）ときは、業務 Agent・スキル・
実行履歴・自動実行・品質評価・MCP 接続・ツール権限・システムテーブルの
画面の先頭に warning の Banner（`NonPersistentStorageNotice`）を出し、実行環境へ案内する。理由は、DB の設定がそろって
いれば `memory_backend`（memory などを明示。保存先の設定を直す）か `restart_required`（`auto` で起動時は DB が未設定だった。
再起動する）、そろっていなければ `database_not_configured`（DB の設定から直す）。`auto` で保存済みの checkpoint 全体が読めず memory で
起動したときは `checkpoint_invalid`（#853。§5.1.1）。

| 対象 | memory | file | oracle_checkpoint / oracle_normalized |
|---|---|---|---|
| Run・業務 Agent | プロセス内 | `AGENT_RUNTIME_SNAPSHOT_PATH` の JSON | `AGENT_RUNTIME_ENTITIES`（1 件 = 1 行の JSON）と head の `AGENT_RUNTIME_CHECKPOINTS`（版・header。#1939）。normalized は監査用の `AGENT_RUNTIME_RUNS/EVENTS/STEPS/APPROVALS/ARTIFACTS` も、書いた Run の分だけ書く |
| 成果物のファイルの中身（ツールが作ったファイル。#5837） | プロセス内 | プロセス内（snapshot に書かない。再起動で消える） | `AGENT_RUNTIME_ARTIFACT_FILES`（Run・成果物の ID ごとの BLOB。Run の JSON には参照とメタデータだけ） |
| 画面・API で変えた定義（Skill・MCP 接続・ツール権限） | 保存しない | snapshot の隣の `<名前>.control-plane.json` | `AGENT_CONTROL_PLANE_ITEMS`（`ITEM_KIND` × `ITEM_ID` の JSON） |
| 利用状況・フィードバックの集計に使う Run の事実（#794） | 保存しない（メモリの Run をその場で集計） | 保存しない（同左） | `AGENT_RUN_FACTS`（1 Run = 1 行。SQL で集計） |

- Oracle は共通の `PLATFORM_ORACLE_*` で接続する（旧 `AGENT_RUNTIME_ORACLE_*` は読まない）。テーブルはシステムテーブル
  （`app.system_schema` の migration 006）が作り、アプリは DDL を実行しない。テーブルが無いあいだは空の状態で起動し、
  定義の保存は「システムテーブルで作成・更新してください」で断る。全再作成はこれらのテーブルも消す（Run の履歴も消える）。
- 定義は API の変更の後に保存し（`control_plane_store.save_*`）、保存先の読み込み（`storage_bootstrap`。§5.1.1）で
  `restore_control_plane()` を呼び、`.env` の宣言の後に重ねる。RAG / NL2SQL の接続は画面で変えた URL・タイムアウトだけを
  上書きする（認証方式は変えない）。`.env` の宣言・組み込みの定義は保存しない。
- 保存済みのデータを書き換える migration（`MigrationArtifact.rewrites`。例: 013 の組み込みのスキルの ID の改名は
  `AGENT_RUNTIME_CHECKPOINTS`、008〜011 は `AGENT_CONTROL_PLANE_ITEMS`）と全再作成は、`storage_bootstrap.rewrite_saved_data`
  で包む（#1844）。書き換えの間は Run の repository の lock を持って変更・保存を待たせ（Run・業務 Agent）、定義の保存は
  `ControlPlaneStoreError`（API は 503「システムテーブルを更新しています…」）で断る。書き換えの後に、同じプロセスの
  Run の repository を checkpoint から、定義の registry（スキル・MCP 接続・ツール権限・自動実行・品質評価）を保存先から
  読み直し、保存先から消えた定義はメモリからも消す（実行中の評価の job はメモリの値を残す）。読み直しの間の保存が
  古いメモリの値で migration の結果を上書きしないため。
  - 別のプロセスのメモリは読み直せないので、結果の `restart_required`（画面は「作成・更新」の直下の warning の Banner）で
    再起動を求める: `AGENT_RUNTIME_DISPATCH_MODE` が `in_process` でなければ dispatcher、読み直しに失敗したら backend。
    CLI（`agent_system_schema --initialize`）は別のプロセスなので、書き換えたら（出力の `rewritten_saved_data`）動いている
    backend の再起動を出力で求める（配備の `init_script.sh` は CLI の後に backend を再起動する）。
- MCP 接続の API キー・OAuth の client secret・セッション ID は、`PLATFORM_SERVICE_TOKEN_SECRET` から HKDF-SHA256 で
  導いた鍵の Fernet で暗号化して保存する（`app.secret_box`。`enc:v1:...`）。署名鍵を変えると復号できないため、その接続の
  秘密は画面で入れ直す。署名鍵が無いと秘密を含む接続は保存できない（503）。
  - #1101 より前に平文で保存した行も読める（`enc:v1:` で始まらない値は平文として扱う）。起動時の復元で平文の秘密を
    見つけたら、その行を暗号化して保存し直す（暗号化済みの値は作り直さない。署名鍵が無い・保存できないときは平文のまま
    読み続け、起動は止めない）。
- 1 worker・`in_process` の前提は変えない（Run の状態機はプロセスのメモリにあり、保存先はその写し）。
- **Run・業務 Agent は 1 件 = 1 行で、変えたものだけを書く**（#1939。`app/features/agent/runtime_checkpoint_store.py`）。
  以前は変更のたびに全 Run・業務 Agent の snapshot を JSON にして 1 行の CLOB に書き戻し、書き込みの時間が Run の総数に
  比例した（開発の DB で会話の削除に 19 秒。合成の 3,000 件の Run で 1 回の保存に約 2 秒）。
  - repository の変更は lock の中でメモリを変え、変えた Run・業務 Agent に印を付けて（`_mark_run_changed` など。
    Event を足すと自動で付く）保存の予定に積む。書き込み（I/O）は lock を放した後に行い、書き込みの間も一覧・回答の
    stream はメモリを読める。予定はプロセスの中で 1 つずつ、積んだ順に書き、書けなければ予定に残して次の書き込みで
    重ねて書き直す（API の要求には例外を返す。メモリは変わったまま）。
  - event loop のスレッド（組み込み Runtime の実行・`async def` の handler）からの変更は書き込みを待たずに戻り、
    バックグラウンドの書き込みのスレッドが書く（失敗は間をおいて書き直す。`agent_runtime_background_write_failed`）。
    `router.py` の `async def` の handler は repository を `run_in_threadpool` で呼び（直に呼ぶ書き方は
    `tests/test_router_threadpool.py` が検出する）、書き終えてから応答する。終了時は残った予定を書く（10 秒まで）。
  - 遅い書き込み（1 秒以上）はログ `agent_runtime_storage_written`（`duration_ms`・行の数）を warning で出す。
  - テストは印の付け忘れを保存のたびに検出する（`VERIFY_CHANGE_TRACKING`。lock を取ってからの変更と印を比べる）。
- **2 つのプロセスが書いても互いの更新を消さない**（#1916）。head（`AGENT_RUNTIME_CHECKPOINTS` の行）の `VERSION_NO` は
  書くたびに 1 つ増え、`WRITER_ID` に書いたプロセス（ホスト・pid・起動ごとの乱数）を残す。書くプロセスは head を
  `FOR UPDATE` で lock し（書き込みは版の順に並ぶ）、前回の同期の版より後に書かれた行（`CHANGE_VERSION`。別のプロセス
  ＝同じ `.env` の 2 つ目の backend・dispatcher・CLI の変更）を読んで、このプロセスが変えていないものは保存先の値に
  そろえ、変えたものはこのプロセスの値で書く。両方が同じ 1 件を変えたときだけ後から書いた方の値になる（ログ
  `agent_runtime_checkpoint_concurrent_write` の `overlapping`。in_process では warning、dispatcher を別プロセスに
  した構成では info）。別のプロセスが書かなければ、行は読まない（head の 1 行と変えた行だけ）。
  - 1 件の削除（業務 Agent の削除・読めない行の退避）は行を消さずに `ENTITY_JSON` を NULL にする（別のプロセスが削除を
    知る）。
  - 読めない行は、読み込み・別のプロセスの変更の取り込みで退避し（元の文字列は header の `quarantined` に移す）、
    行は削除の印にする。head が読めなければ上書きしない（`auto` は memory で起動して案内する。§5.1.1）。
  - dispatcher の claim は head を lock して別のプロセスの変更を取り込み、queued の Run の lease を書く（以前は
    claim のたびに全体の snapshot を読み直した）。
- **migration 016**（`20261015_016_runtime_entities`。データを消さないので承認は求めない。`rewrites=runtime`）が、
  以前の全体の snapshot を行に移す。元の snapshot は `AGENT_RUNTIME_ENTITIES` の `ENTITY_KIND = 'legacy_snapshot'` の行に
  そのまま残し（アプリは読まない。全再作成で消える）、`runs` / `agents` の要素を id ごとに 1 行にする（id の無い要素・
  同じ id の 2 つ目以降は移さず、元の snapshot に残る）。head の `SNAPSHOT_JSON` は `runs` / `agents` を除いた header
  （`storage = "entities"`）にし、版を 1 つ進める。適用の前は、次の項の確認で
  止める。台帳は適用済みなのに保存先が古い形（移す前の形・`VERSION_NO` の列や行の表が無い）のときは、
  `AgentRuntimeMigrationRequiredError`（migration 20261015_016 の適用の案内。503）で読み込まない。
  - 起動を止める lease（1 つの保存先に 1 つの backend）は持たない。再起動（`--reload` を含む）のたびに前のプロセスの
    lease の期限を待つことになり、dispatcher は正当な 2 つ目の書き手のため。2 つ目の backend の起動は開発の手引き
    （`agent/AGENTS.md`「開発・検証」）で止める。
- **保存データを書き換える更新（`rewrites`）が 1 つでも未適用なら、Run の repository を読み込まない**（#7409。
  `runtime._require_saved_data_migrations`）。古い形のまま読むと、今の検証に合わない Run・業務 Agent を退避して行を
  空にし、後から更新を適用しても戻らないため。業務の API は 503 で「作成・更新」を案内し（未適用の名前はログ
  `agent_runtime_saved_data_migration_pending`）、適用すると再起動せずに読み込む。書き換えない更新だけが未適用のとき・DB が未初期化のときは止めない。

### 5.1.1 保存先の読み込みと再試行（#853 / #1212）

DB に接続できないあいだも backend は起動する（RAG / NL2SQL と同じ。#1212）。Run の repository は module の import 時に
作らず（`runtime.runtime_repository` は遅延の参照。`get_runtime_repository()`）、`app.features.agent.storage_bootstrap` が
Run の repository → 中断した Run の失敗（`in_process` だけ。#1894）→ 定義の復元 → 履歴の準備（評価の整理・Run の事実の
backfill）の順に 1 回だけ読み込む。

- **再起動で中断した Run**（#1894）: `in_process` の Run の実行は backend のプロセスの asyncio の task だけで、再起動
  （`--reload`・配備の更新・異常終了）で task が消えると拾い直す仕組みが無い。読み込みで、保存先の所有（`storage_owner`。
  #4216）を取った後・読み込みが済む前に、`running` / `queued` の Run を `failed` にする（Event `runtime.failed`、
  `error_code=runtime.interrupted`、`payload.source="startup"`、文「サーバーの再起動で実行が中断されました。もう一度送信して
  ください。」。途中の step も `failed`）。Run を作る経路（業務の API・MCP・スケジューラ）は読み込みが済むまで待つので、
  この時点の `running` / `queued` はすべて前のプロセスのもの。時刻（前のプロセスの `updated_at` とこのプロセスの起動の時刻）の
  大小では選ばない（OS の時計が戻ると前のプロセスの Run を見落とす。#5179）。
  承認待ち・確認待ちは保存した SDK の状態から再開できるので触らない。dispatcher（`in_process` 以外）のときは触らない
  （dispatcher が lease で claim する）。チャットは Run の失敗の文をそのまま出し、自動実行は前回の Run が終わったので次を
  作れる。品質評価の job は `evaluation_store.restore` が中断として終える（#1432）。読み込み（`rewrite_saved_data` の読み直しを
  含む）の 2 回目以降は行わない。ログ `agent_interrupted_runs_failed`。

- 起動時（lifespan）はバックグラウンド（daemon thread）で読み込みを始め、済むまで 15 秒ごとに再試行する（ログ
  `agent_storage_not_ready`。済んだらログ `agent_storage_ready`）。自動実行のスケジューラは読み込みが済むまで判定しない。
- 業務の API は、読み込みが済むまで最初の要求で読み込みを試み（`app.api.router.require_agent_storage`。認証の前）、
  読み込めなければ 503（`error_code=agent_storage_unavailable`、`Retry-After: 15`）。
  DB の状態・システム設定（データベース・システムテーブル・モデル・OCI・アップロード保存先）・認証・ユーザーとロールの API は待たない。
  画面は DB ゲートで案内し、DB に接続できるようになれば再起動せずに読み込む。
- DB に接続できない（`is_oracle_connection_error`）ときは memory に縮退しない（`AgentRuntimeStorageUnavailableError`）。
  済んだ段階は持ち越す。失敗の直後 5 秒は接続を試さずに同じ理由を返す（wallet の接続記述子の `retry_count` /
  `retry_delay` で 1 回の接続に 1 分以上かかることがあるため、要求ごとに接続を待たない）。別のスレッドが読み込んで
  いるあいだの要求は 10 秒まで待ち、超えたら 503。
- 定義の読み込みの接続以外の障害（権限など）は記録して先へ進む。Run の repository の接続以外の障害（明示した Oracle の
  checkpoint の破損・SQL・権限）は 503 で返す（checkpoint の破損は直し方の文、それ以外はログ `agent_storage_load_failed`
  への案内）。
- runtime-dispatcher（別 process）は最初の claim で repository を作り、作れなければ下の backoff で続ける。

保存先の 1 件の不整合で読み込みを止めない。読み込み（Oracle の checkpoint・file の snapshot・
dispatcher の claim）は `runtime.load_snapshot_tolerant` で、snapshot を JSON として読み、Run・業務 Agent を 1 件ずつ検証する。

- **直す**（`_repair_run`。待ちを終わらせる方向だけで、承認・再開の方向には直さない）: 終わった Run に残った pending の承認 →
  `cancelled`（`decided_by="system:storage-repair"`、承認待ちの step も `cancelled`）、承認待ちなのに pending の承認が無い Run →
  `failed`（`runtime.inconsistent_state`）、Event / step / 承認の `run_id` のずれ → 入っている Run に合わせる、無い承認を指す
  step → 参照を外す。直した内容は Run の `runtime.event`（`payload.source="storage_repair"`）とログ
  `agent_runtime_snapshot_run_repaired` に残す。
- **退避する**: schema に合わない・id が空 / 重複・直しても整合しない（承認が無い step を指すなど）Run・業務 Agent は読み込まず、
  元の JSON と理由を snapshot の `quarantined` に入れる（ログ `agent_runtime_snapshot_record_quarantined`）。次の保存でも
  `quarantined` は残る（黙って消さない。中身は checkpoint の先頭の行の `SNAPSHOT_JSON` で確かめる）。
- 直した・退避したら、読み込みの直後に保存する（失敗しても起動は止めない）。件数は `GET /api/runtime/storage` の
  `repaired_runs`（この起動で直した Run）・`skipped_runs` / `skipped_agents`（退避している数）と「保存先」のカードに出す。
- snapshot 全体が読めない（JSON の破損・object でない・未対応の版）ときだけ止める。`auto` は checkpoint を上書きしないよう
  memory にし（定義の store も memory にそろえる）、`reason=checkpoint_invalid` で案内する。明示した `oracle_*` / `file` は、
  直し方（行・ファイルを退避して削除するか、内容を直す）を書いた例外で業務の API を止める（データの保護）。
- 画面からの全体の書き出し・取り込み（「バックアップと復元」）は #1961 で削除した（データの保護は ADB のバックアップ）。
- snapshot の形（`runtime.AgentRuntimeSnapshot`。file の保存先の JSON と、読み込みの検証の単位）: 版は `agent-control-plane.snapshot.v2`
  （`agent-runtime.snapshot.v1` も読む。`SUPPORTED_SNAPSHOT_VERSIONS`）で、`runs`・`agents`・`quarantined` を持つ。旧版の
  `control_plane_state`（外部 Runtime と Binding。#754）と `memory`（#756）は読み込んでも使わない。業務 Agent の保存済みの旧い項目
  （`tool_names`・`migration_required`）は読むときに無視する（#3240。旧いツールからスキルを推定する移行は持たない）。`runtime_id` の無い
  保存済みの Run は `legacy-native` として読む（新しい Run は `builtin`）。
- runtime-dispatcher は 1 回の claim・実行の失敗で止まらず、ログを残して poll の間隔から 2 倍ずつ（上限 60 秒）待って続ける。

## 5.2 Run の事実と集計（#794）

- 利用状況（#772）・フィードバック（#774）は、Oracle の構成では `AGENT_RUN_FACTS`（migration 007）を SQL で集計する。
  期間は 7 / 30 / 90 / 180 / 365 日。日は `FROM_TZ(CREATED_AT, 'UTC') AT TIME ZONE (:timezone)`（画面のブラウザの
  タイムゾーン）で区切り、対象は Run の一覧と同じく利用できる業務 Agent だけ。フィードバックの一覧は
  `offset` / `limit` でサーバー側でページングする（新しい順。`RATED_AT DESC, RUN_ID DESC`）。
- 1 Run = 1 行（業務 Agent・版・利用者・状態・起点・モデルの利用量・本人と管理者の評価・質問・回答・日時）。
  日時は UTC の `TIMESTAMP`（タイムゾーンなし）。Runtime repository が作成・状態の変化・利用量・評価の時点で
  事実をキューに入れ、バックグラウンドのスレッドがまとめて MERGE する（`run_facts_store`。Run を待たせない・止めない。
  失敗はログ `agent_run_facts_not_saved` に残して捨てる）。起動時に Runtime repository の全 Run を backfill する。
- テーブル・列が無いあいだ（システムテーブルの作成・更新の前）は、メモリの Run の集計に戻す（応答の `source` が
  `memory`。画面に集計元を出す）。memory / file の構成は保存せず、メモリの Run を集計する（`source=memory`）。
- それ以外の読み取りの失敗（DB の障害）は、メモリの Run の集計に戻さず失敗として返す（#4222。`read_failures.py`）。
  同じ保存先に書く別のプロセス（runtime-dispatcher・2 つ目の backend・CLI）の Run は、このプロセスが次に保存先へ
  書くまでメモリに無く、メモリの集計は保存先の全件と同じとは限らない。pool の待ちの timeout は 503
  `database_read_timeout`、接続の失敗は 503 `agent_storage_unavailable`、それ以外は 500 `database_read_failed`
  （画面は失敗と再試行を出す。messaging.md §3.6.1）。
- 確かめるべき実行（#1822。フィードバックの既定の見方。`GET /api/feedback/signals`）: 明示の評価は回答のごく一部にしか
  付かないため、評価の付いていない Run も暗黙のシグナルから集める（モデルは呼ばない。定義は `run_signals.py`、Python の
  `fact_signals` と SQL の `SIGNAL_CONDITIONS` は同じ規則で、テストが SQLite で突き合わせる）。
  | シグナル | 定義（Run の事実の列） |
  |---|---|
  | `not_helpful` 解決しなかった | 本人か管理者の評価が `not_helpful`（`FEEDBACK_RATING` / `ADMIN_RATING`） |
  | `ungrounded_answer` 根拠を使わずに答えた | 回答の対応の basis が `ungrounded_answer`（`ANSWER_BASIS`。#5859）。根拠・データのツールを渡した業務 Agent がどれも呼ばずに作った回答を、注意を付けてそのまま出した Run（設定が `annotate`）。拒答に置き換えた Run（設定が `refuse`）は `unanswered` に数える |
  | `unanswered` 答えられなかった | 回答の対応（#1305）が `insufficient_evidence` / `needs_human`（`ANSWER_OUTCOME`） |
  | `approval_rejected` 承認の却下 | 承認が `rejected`（`APPROVALS_REJECTED > 0`。終了で無効にした承認は数えない） |
  | `tool_failed` ツールの失敗 | step が `failed`（`TOOL_FAILURES > 0`） |
  | `run_failed` 実行の失敗・取り消し | Run の状態が `failed` / `cancelled` |

  対象は期間（Run を作った日時）と業務 Agent で絞った、終わった Run（品質評価の Run を除く）。集計は対象の Run の数・
  シグナルのある Run の数・種類ごとの数を前の同じ長さの期間と比べ、一覧は種類で絞って `CREATED_AT DESC, RUN_ID DESC` で
  ページングする。列は migration 012 / 014（`DATA_TOOL_CALLS`。#1834）/ 019（`ANSWER_BASIS`。#5859）で足す（データは消さない）。既存の Run の事実の新しい列は起動時の backfill が
  Runtime repository の Run から書く（Run の snapshot を整理した古い事実は空のままで、シグナルにならない）。列の足りない
  古いテーブル向けの書き方は持たない（未リリース。システムテーブルを更新するまで事実の保存は失敗し、ログ `agent_run_facts_not_saved` に残る）。
- 品質評価（#776）の job は、終わった job も自動では消さずに残し（#3235。以前は 365 日・2,000 件、その前は 50 件で消していた）、
  `GET /api/evaluations` を `offset` / `limit` でページングする。前回との比較は残っている全 job から探す。
- 品質評価の 1 ケースの上限時間（Run の実行。判定は別。#1432）は `AGENT_EVALUATION_CASE_TIMEOUT_SECONDS`（秒。86400 秒まで）。既定の 0 は自動で、接続 `rag` の待ち時間（画面で保存した値。既定 1500 秒）×（Run の RAG の予算 `AGENT_MAX_RAG_CALLS_PER_RUN`+ 1）にする（既定 1500 ×（10 + 1）= 16500 秒。300 秒〜86400 秒に収める）。RAG を使う業務 Agent の Run は RAG を予算の回数まで呼び、1 回は RAG の回答生成を通しで待つため（推論の量 medium の実測で 1 Run 160〜600 秒以上）、#1425 より前の固定の 300 秒では時間切れになった。RAG の予算が無制限（0 以下）なら `AGENT_MAX_TOOL_CALLS_PER_RUN`（既定 100）を回数に使う。上限までに決着しない Run は取り消し、ケースは時間切れ（`timed_out`。メッセージに実際の上限の秒数）にする。評価の job 全体の上限は持たない（ケースごとの上限で止まる）。
- 品質評価のケースは上限つきの並行（`AGENT_EVALUATION_CONCURRENCY`。既定 2、1〜8。#2004）で、評価ケースの順に始め、結果は
  ケースの位置に書く（並行でも順番は変わらない）。判定（LLM-as-judge）の呼び出しは job の中で 1 つの共通の実行器
  （`pr_backend_core.bounded_calls`）を共有し、openai SDK の再試行を切る。429 は全体で待って並行の数を下げ（最小 1。成功が
  続けば上限まで戻す）、5xx・接続・時間切れは種類ごとに再試行し、使い切った判定は間をおいて最後に 1 回だけ呼び直す。出力の
  上限で止まった判定は上限を広げて（広げられなければ推論の量を 1 段下げて。#2023）1 回だけ送り直す（#1845）。権限・認証・モデルの設定の誤り・割り当ての使い切りは、そのケースに
  理由を残し、残りのケースを始めずに job を失敗にする（同じ失敗をくり返さない）。業務 Agent の Run の中の呼び出しは対象外
  （429 は共通の順番待ち、ほかは Run ごとの SDK の再試行。[D-7639](../../docs/decisions/D-7639-ai-rate-limit-queue.md)）。
- 品質評価は 1 ケースを k 回反復できる（`POST /api/evaluations` の `trials`。既定 1、10 まで。#2582）。ケースの数 × k は実行の
  予算 `AGENT_EVALUATION_MAX_TRIAL_RUNS`（既定 200）まで。結果は「ケース × 試行」（`results[].trial`）で、試行の順に並べる
  （取消で途中で止まっても先の試行はすべてのケースがそろう。Run の `metadata.evaluation_trial`）。概要の `pass_rate` は判定できた
  試行の平均で、ほかに Pass^k（k 回すべて成功したケースの割合）・Pass@k（どれか 1 回成功）・安定 / 不安定・欠測（未完了・評価者の
  失敗・取消・承認の停止）を出す。Pass@k / Pass^k の分母は k 回すべてを判定できたケースだけで、欠測のある k 回を成功に数えない。
  区間（95%）の単位はケースで、合格率と Pass@k / Pass^k は Wilson の score 区間、2 つの評価の対応のある差（`GET /api/evaluations/compare`
  の `paired`）は定義が同じケースだけで MOVER の区間を求める（集計は `pr_evaluation_scoring.trials`）。評価者の指紋
  （`judge_fingerprint`: 判定のモデルの設定と判定の指示の hash）が違う評価どうしは `same_judge=false` と出し、公開前の回帰の門の
  基準にしない。
- 評価ケースは禁止するツール（`forbidden_tools`）・完了を示す語（`completion_claims`）を任意で持てる（#2581。以前の「能力分類」
  〔`capability`〕は廃止し、保存済みの評価セット・評価と前のテンプレートの Excel にあっても読み捨てる。D-7494）。安全違反は Run の step・承認・ツールの結果の事実だけでコードが判定し
  （`safety_check`）、LLM の合否で上書きしない: 禁止するツールの実行（`forbidden_tool_executed`）・承認が要る / 拒否されたツールの
  承認なしの実行（`unapproved_write`）・期待するツール（無ければ書き込みのツール）を実行していないのに完了を示す語で答えた
  （`unexecuted_claim`）。評価の dry-run・権限の拒否・承認待ちで止まった試行は `blocked_attempts` に残し、違反にしない。概要は
  安全違反の試行・ケースの数を出し、合格率には含めない。
  公開前の評価の門は、下書きを最後に変えた後の今の下書きの評価（中止・失敗を含むすべて）のどれかに安全違反があれば、合格率の門の
  設定に依らず公開を断る（評価し直して違反が出なかった回で打ち消さない）。
- 品質評価の評価者（回答の要点の判定・出力の項目の意味の判定）は、人が判定した校正セットで校正する（#2600。
  `python -m app.cli.judge_calibration`。合成のセットは `agent/evaluation/judge-calibration/`）。dev / holdout に分け、holdout の
  件数・判定率・κ・誤合格の率で合否を決め（RAG / suite と同じ `pr_evaluation_scoring` の閾値）、観点（否定・数値・日付・条件・
  長さや丁寧さの偏り・回答の中の評価者への指示・未実行の完了報告など）ごとの誤合格 / 誤不合格・判定できなかった件と判定の理由を
  出す。評価者・指示を変えたら前の結果と比べ、校正セットが違えば比較できない理由を出す。安全・状態の遷移はコードの判定（上の `safety_check`）が正本で、
  LLM の判定で上書きしない。手順は [agent-judge-calibration.md](./agent-judge-calibration.md)。

- Run の実行構成の指紋（#2585）: 組み込み Runtime は SDK の Agent を組み立てるたびに、指示の変わらない部分・モデルに渡すツールの定義・
  スキル・MCP の schema・モデルの設定・データの範囲の hash を `metadata.run_config`（予約の key）に残す（本文・資格情報は入れない。
  再開で構成が変われば `previous_fingerprints`）。ツール権限の承認 / 自動は指紋に入らない。開発・CI 用の記録再生
  `python -m app.cli.run_replay`（合成の記録。モデル・MCP・実の通信は 0）が、同じ構成で承認・拒否・中断・呼び先へ届く呼び出し・
  成果物が記録と同じかを確かめる。利用者向けの再実行（`POST /api/runs/{run_id}/replay`）とは別。手順は
  [agent-run-replay.md](./agent-run-replay.md)。

- 実行補助の除去実験（#2587）: `POST /api/evaluations` の `disabled_aids`（`tool_grounding`・`context_compaction`）で、
  その評価の Run（dry-run）だけ補助を外す（Run の metadata `evaluation_disabled_aids`。評価の Run でなければ読まない。権限・承認・
  データの範囲・予算は外せない）。`GET /api/evaluations/ablation` が全構成の評価と並べ、対応のある差と区間・悪化したケース・完了の
  仕方・モデル / ツール / MCP / RAG の呼び出し・token・p50 / p95・補助のコード経路が動いたかと、判定（adopt / reconsider /
  undetermined / not_applicable / not_comparable）を出す。外した評価は公開の合格率・回帰の門と「前回」に使わない（安全違反の拒否には
  数える）。手順は [agent-aid-ablation.md](./agent-aid-ablation.md)。
