---
title: "Deep Data Security の設定と Data Grant"
version: 2.0.0
status: approved
owner: nl2sql
created: 2026-12-07
updated: 2027-01-02
---

# Deep Data Security の設定と Data Grant

> 扱う範囲: Deep Data Security（DeepSec）の前提と V001 の適用、実行時の失敗と再適用、Data Grant の判定・付け外しの順序、行条件の条件グループと関連テーブル条件。
> [security-rbac-deepsec.md](./security-rbac-deepsec.md)（認証・RBAC・データの見え方・MCP の権限・SQL 実行画面の安全境界）から分けた（#6157。本文は分ける前のまま）。
> 対象の owner / object / 列の名前の検証・保存・照合の規則は [object-identifier-quoting.md](./object-identifier-quoting.md)。

## 実行時の失敗と V001.2 の再適用

通常ユーザーの SELECT SQL 実行は DeepSec data plane を通り、Oracle / DeepSec runtime failure は
HTTP 502 の実行エラーとして画面に表示する。これはアプリケーションのメニュー権限不足ではない。
通常ユーザーに出す文は、権限・Deep Data Security・DATA USER に触れない中立の文だけにし、読む権限の無い表は
存在しない表と同じ文にする（[D-7707](./decisions/D-7707-permission-limits-not-shown.md)）。原因は backend の warning
（`oracle_data_plane_select_failed` の `oracle_error_codes`、`oracle_deepsec_data_user_login_failed`）で確かめる。
`NL2SQL_DEEPSEC_CTX_PKG` の context クリアロジックを更新した後は、Deep Data Security 画面で
V001.2「アプリケーションコンテキスト」を再適用する。古い package を DB に残したままでは通常ユーザーの
SELECT 実行が `データベースに接続できません。管理者に連絡してください。` で失敗し続ける。
`CLEAR_APP_USER` は `DBMS_SESSION.CLEAR_CONTEXT` ではなく、trusted package 内で
`DBMS_SESSION.SET_CONTEXT(..., NULL)` により `LOGIN_USER_ID` と legacy `APP_USER_ID` を空に戻す。
`PLS-00905: object ... NL2SQL_DEEPSEC_CTX_PKG is invalid` が出る場合も V001.2 を再適用し、適用結果が
失敗になったときは画面の compile error を修正してから再実行する。
V001 step の Oracle 実行・compile エラーは HTTP 409 として返し、DeepSec plan には `FAILED` と
安全化した error message を保存する。これは再適用・DB 権限修正で解消する運用エラーであり、API の
未処理 500 ではない。
`oracle_data_connection_close_failed` の `DPY-1001` は破棄済み接続を close した副作用であり、
実際の context クリア失敗は backend の `oracle_deepsec_context_clear_failed` warning を確認する。

## DeepSec V001 の前提

DeepSec は既定で無効（`NL2SQL_ORACLE_DEEPSEC_ENABLED` の未指定・`backend/.env.example`・Terraform の
`nl2sql_oracle_deepsec_enabled` の既定は `false`。#1707）で、使う環境だけが有効にする。Deep Data Security 画面で
DATA USER password を保存すると、`backend/.env` に `NL2SQL_ORACLE_DEEPSEC_ENABLED=true` を書いて有効にする。

DeepSec は python-oracledb Thin mode のみ対応する。`NL2SQL_ORACLE_DEEPSEC_ENABLED=true` の場合、
`PLATFORM_ORACLE_DRIVER_MODE=thick` は起動時の設定 validation、Oracle 接続検証、DeepSec status / V001 適用で
fail-fast する。DATA USER password は Deep Data Security 画面から保存でき、保存後は API を再起動せずに
次の適用・検証・data-plane query から使用される。保存した worker 以外の worker（gunicorn は 2 workers）も、
次のリクエストで `backend/.env` の更新を検知して `NL2SQL_ORACLE_DEEPSEC_*` の 3 項目を読み直し、
DATA USER の接続 pool を作り直す（#1022）。環境変数で与えた項目は読み直さない（環境変数が `.env` より優先）。`DATA USER 認証` の保存 / `Oracle へ同期` は
`DEEPSEC_DATA_USER` が未作成なら `CREATE END USER IF NOT EXISTS ...`、作成済みなら
`ALTER END USER IF EXISTS ... IDENTIFIED BY ...` で DB 側の password / account unlock / schema association
も同期する。同期に失敗した場合、`backend/.env`（`NL2SQL_ORACLE_DEEPSEC_*`）と runtime 設定は保存前へ戻す。

DeepSec V001 と `DATA USER 認証` の同期を実行する `PLATFORM_ORACLE_USER` には少なくとも `CREATE ROLE`、
`CREATE END USER`、`ALTER END USER`、`CREATE DATA ROLE`、`GRANT ANY ROLE`、`CREATE ANY CONTEXT`、
`CREATE PROCEDURE`、対象 object への `GRANT SELECT`（別の schema なら `GRANT ANY OBJECT PRIVILEGE`）、DeepSec metadata view 参照権限と、
Data Grant の `GRANT ANY DATA ROLE`（DATA ROLE を END USER に付ける）・`ADMINISTER ANY DATA GRANT`（Data Grant の作成・削除）・
`SET USE DATA GRANTS ONLY` が必要。Autonomous AI Database の `PDB_DBA` は最後の 3 つを含まない（無いと `ORA-01031`）。
統合 stack の配備は、アプリ用の DB ユーザーに `PDB_DBA` とこの 3 つを付ける（[terraform/README.md「アプリ用の DB ユーザー」](../../terraform/README.md#アプリ用の-db-ユーザー16681675)。#1668・#1675）。
`ORA-01017` が通常ユーザーの SELECT 実行時だけ発生する場合は、application RBAC ではなく
DATA USER password の漂移を疑い、Deep Data Security 画面で password を保存し直すか、
`Oracle へ同期` を再実行する。Oracle は DATA USER が無いときも同じ `ORA-01017` を返すので、構成を解除した後は
`基盤構成を適用` を実行する。

共通設定:

```dotenv
NL2SQL_ORACLE_DEEPSEC_ENABLED=true
NL2SQL_ORACLE_DEEPSEC_DATA_USER=DEEPSEC_DATA_USER
NL2SQL_ORACLE_DEEPSEC_DATA_USER_PASSWORD=<strong-random-secret>
PLATFORM_ORACLE_DRIVER_MODE=thin
PLATFORM_ORACLE_CLIENT_LIB_DIR=
PLATFORM_ORACLE_CONNECTION_SECURITY=wallet_mtls
PLATFORM_ORACLE_WALLET_DIR=<thin-mode-wallet-or-config-directory>
PLATFORM_ORACLE_WALLET_PASSWORD=<wallet-password-if-required>
```

Thin mTLS の Wallet / config directory には `tnsnames.ora` と `ewallet.pem` を配置する。
`sqlnet.ora` と `cwallet.sso` は Thick 互換の Oracle Net 構成向けであり、DeepSec 有効時の必須条件にはしない。
DeepSec 無効の運用で Thick 専用機能が必要な場合のみ、別 service/process として設計し直す。

本システムは database access token や python-oracledb の `set_end_user_security_context()` を使わず、
共有 `DEEPSEC_DATA_USER` の direct logon と application context / `CLIENT_IDENTIFIER` で実行時 user を
伝播する。ただし DeepSec 全体の driver mode は Thin に統一する。

管理画面の `セキュリティ設定 > Deep Data Security` で以下を行う。

1. status の driver mode、前提権限、既存 object 名を確認する。
2. `DATA USER 認証` tab で DATA USER password を保存し、必要に応じて `Oracle へ同期` で DB 側へ反映する。
3. V001 の SQL preview と SHA-256 checksum を確認する。V001.1 は DATA ROLE を付ける前に、保存済みの DATA USER password で
   `CREATE END USER IF NOT EXISTS ...` を実行する（新しい配備で END USER が無いと `GRANT DATA ROLE` が `ORA-52516` になるため。#1676）。
   既に END USER があれば作り直さず、password の変更・同期は `DATA USER 認証` の `Oracle へ同期` が行う。preview と checksum の
   password は placeholder のままで、DATA USER password が未保存なら適用は 409 で止まる。
4. 各 step は `ADMIN_EXECUTE` 実行確認語を入力して順番に適用する。API は version、step、checksum、confirmation だけを
   受け付け、SQL 本文は受け付けない。
5. 失敗した場合は ledger の完了 step を保持し、原因を解消して失敗 step から再開する。
6. `データ権限` tab で実 table/view/materialized view、許可列、必要な row scope を role ごとに設定し、SQL preview と checksum を確認してから `ADMIN_EXECUTE` で Data Grant を適用する。適用は現在保存済みの role policy への同期であり、新規作成・更新・削除・全削除を反映する。

Oracle DDL は暗黙 commit を含むため、V001 全体を一括 rollback したようには表示しない。既存の無関係な
END USER、DATA ROLE、context、Data Grant は DROP/上書きしない。

## Data Grant ポリシーの判定

`データ権限` は fake/probe table を作成せず、既存の Oracle table/view/materialized view に対する role-based policy を
`NL2SQL_APP_DATA_ENTITLEMENTS` に保存する。新規 app table は作成しない。UI は対象 object と column を
既存 schema catalog / live metadata から選ばせ、任意 SQL や raw predicate は受け付けない。

Data Grant SQL は backend が固定生成する。`NL2SQL_DEEPSEC_CTX_PKG.SET_APP_USER_UUID` は現在の
内部 application user UUID を検証し、DDS policy evaluator から参照できる `CLIENT_IDENTIFIER` へ設定する。
同時に、ユーザー管理で登録したログインユーザー ID を `NL2SQL_APP_USER_CTX.LOGIN_USER_ID` へ設定する。predicate は
`ORA_END_USER_CONTEXT.CLIENT_IDENTIFIER` で現在の内部 application user UUID を取得し、
`PLATFORM_USER_ROLES` / `PLATFORM_ROLES` /
`NL2SQL_APP_DATA_ENTITLEMENTS` から、その user に割り当てられた active role の policy を解決する。
権限設定そのものは user id 単位ではなく `ROLE_ID` 単位であり、複数 role の policy は加法的に合成される。
行 scope で値ソース「ログインユーザー ID」を選んだ場合は、
`SYS_CONTEXT('NL2SQL_APP_USER_CTX', 'LOGIN_USER_ID')` を業務列と比較する。

capability は SELECT Data Grant のみを対象にする。行 scope の UI は `ALL` と条件ツリー
(`EXPRESSION`) で指定する。従来の structured filter (`FILTERS`) は互換読み取りする。旧 UI の文字列系 column 値一致 (`COLUMN_EQUALS`) は互換入力として backend に
残すが、画面では AND グループ内の `EQ + 固定値` 条件へ統合する。`FILTERS` は UI/API から列・operator・
値ソース・値を JSON として受け付け、backend が AND predicate へ固定生成する。`EQ` の文字列列と
NUMBER 列では、値ソースとして固定値またはログインユーザー ID を選べる。ログインユーザー ID は
`ORA_END_USER_CONTEXT.CLIENT_IDENTIFIER` を使い、現在の application user id と対象列を比較する。
NUMBER 列の `EQ` 値は正整数のみ許可し、ログインユーザー ID が正整数へ変換できない場合は
一致なしになる。対応列型は文字列、数値、日付/時刻の主要型と NULL 判定に限定し、任意 SQL や raw predicate
は受け付けない。列 scope は選択した column list から生成する。適用時は対象 object に
`SET USE DATA GRANTS ONLY ... ENABLED` を設定するため、対象 object は管理対象であることを UI と preview
で明示する。この enforcement は Deep Sec users に対する強制であり、通常 DB user / DB role への汎用
VPD ではない。

`Data Grant を適用` は UI の現在 draft をアプリ DB へ保存してから Oracle 側を同期する。backend は
`NL2SQL_DG_%` prefix かつ `NL2SQL_APP_DATA_ROLE` grantee の managed Data Grant を Oracle metadata から
照合し、アプリ DB の現在 policy に存在しない stale grant は DROP する。stale grant の対象 object に
現在 policy が 1 件も残らない場合は、DB role の SELECT を REVOKE してから DROP し、最後に
`SET USE DATA GRANTS ONLY ... DISABLED` を実行する。

### 付け外しの順序と途中の失敗（fail-closed、#1022）

DATA USER は `NL2SQL_APP_DATA_ROLE` 経由で `NL2SQL_APP_DB_ROLE` の SELECT（object privilege）を持つ。
`USE DATA GRANTS ONLY` が無効な表では、この SELECT だけで行の制限なしに読める。DDL は暗黙 commit で
rollback できないため、どの文で止まっても「SELECT があり、DATA GRANTS ONLY が無効」にならない順序にし、
失敗した文の後ろは実行しない（`oracle_statement_executor.execute(..., stop_on_error=True)`）。

| 操作 | 順序 |
|---|---|
| Data Grant の作成・更新 | `SET USE DATA GRANTS ONLY ... ENABLED` → `DROP DATA GRANT IF EXISTS` → `CREATE OR REPLACE DATA GRANT` → `GRANT SELECT ... TO NL2SQL_APP_DB_ROLE` |
| 対象を使う最後の Data Grant の削除 | SELECT の REVOKE（REVOKE 後も `DBA_TAB_PRIVS` に残っていたら ORA-20003 で止める）→ `DROP DATA GRANT` → `SET USE DATA GRANTS ONLY ... DISABLED` |
| DeepSec 構成の解除 | 管理対象の SELECT の REVOKE → DATA GRANTS ONLY の無効化 → Data Grant の DROP → …… → `DROP ROLE NL2SQL_APP_DB_ROLE` |

Data Grant の適用が Oracle の文の途中で止まった場合は、そのロールの保存済み Data Grant を
`APPLY_STATUS = 'FAILED'`（`APPLY_ERROR_MESSAGE` に失敗の文）にする。predicate は
`APPLY_STATUS = 'APPLIED'` を条件にしているため、再適用が成功するまで、このロールの Data Grant は行を許可しない。
応答は 409 で、1 文目は利用者向けの日本語、括弧の中に何番目の文で失敗したかと Oracle の応答（ORA）を入れる。
Oracle の文を実行する前の検証エラー（400 など）では FAILED にしない。

#1022 より前の版で対象の最後の Data Grant を削除した環境では、`NL2SQL_APP_DB_ROLE` に SELECT が残り、
DATA GRANTS ONLY が無効のままの表がありうる（DATA USER が全行を読める）。管理者は Data Grant owner で次の SQL
（参考例。実 Oracle では未検証）を実行し、管理対象の Data Grant が無いのに SELECT が残る表を確認して、
該当する表の SELECT を REVOKE する（または同じ表に Data Grant を作り直して適用する）。

```sql
-- NL2SQL_APP_DB_ROLE に SELECT が残り、NL2SQL の管理する Data Grant が無い表
SELECT p.OWNER, p.TABLE_NAME
  FROM DBA_TAB_PRIVS p
 WHERE p.GRANTEE = 'NL2SQL_APP_DB_ROLE'
   AND p.PRIVILEGE = 'SELECT'
   AND NOT (p.OWNER = USER
            AND p.TABLE_NAME IN ('PLATFORM_USER_ROLES', 'PLATFORM_ROLES',
                                 'NL2SQL_APP_DATA_ENTITLEMENTS'))
   AND NOT EXISTS (
         SELECT 1 FROM DBA_DATA_GRANTS g
          WHERE g.OWNER = USER
            AND g.GRANT_NAME LIKE 'NL2SQL_DG\_%' ESCAPE '\'
            AND g.OBJECT_OWNER = p.OWNER
            AND g.OBJECT_NAME = p.TABLE_NAME);

-- 該当した表ごとに実行する
REVOKE SELECT ON <OWNER>.<TABLE_NAME> FROM NL2SQL_APP_DB_ROLE;
```

Data Grant の grantee は標準 DB role ではなく DeepSec の DATA ROLE / END USER を使う。本システムでは
共有 connection pool END USER の `DEEPSEC_DATA_USER` が direct logon し、Data Grant の grantee は
`NL2SQL_APP_DATA_ROLE` とする。V001 で `NL2SQL_APP_DB_ROLE` を `NL2SQL_APP_DATA_ROLE` へ付与し、
さらに `DEEPSEC_DATA_USER` へ `GRANT DATA ROLE NL2SQL_APP_DATA_ROLE` を行うことで、共有 END USER の
direct logon と対象 object 参照に必要な DB role を有効化する。生成 predicate は Oracle 仕様に合わせて
4000 文字以内で検証し、超過時は SQL 実行前に validation error とする。

`Data Grant を検証` は fake row count ではなく、適用済み role policy について metadata を照合する。
具体的には foundation object、保存済み Data Grant 名、対象 owner/object、grantee、Data Grants Only の状態、
対象 object 上の enabled VPD/RLS policy を確認し、項目ごとの合否と説明で表示する（件数・名前は「詳細」）。DeepSec が正しく
許可していても、旧 VPD/RLS policy が同じ object に残っていると Oracle は追加で行を絞り込むため、
`SQL_ASSIST_VPD_%` のような legacy policy は無効化または削除してから DeepSec を適用する。

`SYSTEM_ADMIN` の SQL 実行はアプリ用の接続を使い、Deep Data Security の DATA USER を通らない。
Data Grant は非 system_admin の利用者に適用される。非 system_admin の実データへのアクセス範囲は、`データ権限` workflow で明示的に
設定・適用する。

## 条件グループと関連テーブル条件（Issue #447）

行条件は `すべて満たす（AND）` / `いずれかを満たす（OR）` のグループで編集する。
各グループが括弧に相当し、文字要約と読み取り専用 SQL preview で確認できる。
根を含む 3 階層、ルール全体で 20 フィールド条件・3 関連カード、関連キーは 8 組を製品上限とする。
関連カード内の条件グループも階層数に含める。空グループ、空値、未完了の関連は保存・preview・apply
できず、最後の条件を削除しても `ALL` に切り替わらない。既存の型別 operator とログインユーザー ID を継続する。

関連カードは同じ DB の Profile、関連テーブル、等値キー、関連レコードの条件を指定する。
確認済み外部キー（enabled / validated）と公開 revision / view の承認済み Ontology edge を候補にし、
管理者による実在列の手動指定も可能。複合キーを保持し、一つのカードは一つの相関 `EXISTS` に変換する。
同一カードの条件は同一の関連レコードで満たす必要があり、別レコードの部分一致を合成しない。
自関連、多段関連、関連カード内の関連、DB link、任意 SQL、NOT グループ、NOT EXISTS、集約・関数編集、
`WHEN … GRANTED ON` による権限継承、書込み権限は対象外。

Profile は設定候補の範囲のみを定める。Data Grant は物理オブジェクトに対して全 Profile で有効となる。
Profile の変更・削除で既存の DB grant を自動削除しない。保存した Profile 範囲 version と関係の ID/version、
実在列・型・参照権限・既存 grant/view の依存を preview/apply 時に再検証する。変更や検証不能はエラーで止め、
別オブジェクトへの置換、利用者権限の自動拡大、長い条件の複数 grant への自動分割は行わない。

Oracle の predicate は最大 4,000 文字で、参照権限は Data Grant owner、循環は query runtime でも確認される。
アプリ側は認可のガードを含む完全な predicate で文字数を検証する。
[Oracle CREATE DATA GRANT](https://docs.oracle.com/en/database/oracle/oracle-database/26/sqlrf/create-data-grant.html)
に従い、固定のユーザー・active role・適用済み entitlement の条件の内側に括弧付きユーザー条件を置く。
OR はこのガードを迂回できない。複数 Data Grant の実効権限は和集合なので、追加した「制限ルール」で
既存許可を狭めることはできない。AND が必要な条件は同じルールへまとめる。
[Oracle About Data Grants](https://docs.oracle.com/en/database/oracle/oracle-database/26/ddscg/data-grants.html)

関連条件は関連テーブルへの読み取り権限を自動付与しない。関連テーブル自身の DeepSec/VPD 設定によって
照合できる行が制限される可能性がある。2026-09-11 の隔離 Oracle 実機検証では、関連表を
`USE DATA GRANTS ONLY` で保護すると、関連表の grant が D3 のみの時は本人分（ID=3）のみ、
D1/D3 に変更すると関連条件に一致する ID=1 も返った。これは検証環境で観測した結果であり、
任意の権限構成の最終可視行を継承する機能としては提供しない。

### API・移行・状態保持

`scope_mode: EXPRESSION` / `scope_expression: {version: 1, root: ...}` を entitlement API に追加した。
ノードは `group`、`condition`、`related_exists` の discriminated union で、SQL 断片は受け付けない。
`GET /api/security/deepsec/scope-profiles` と `GET /api/security/deepsec/relations` が設定候補を返す。
対象一覧の `profile_id` は候補を絞る任意パラメーターで、runtime 認可には追加しない。

nullable の `SCOPE_EXPRESSION` CLOB と mode 制約（`EXPRESSION`）は、`app_security_migrate --apply` が migration 004 で
作る（旧形の表に列を足す migration 020 は #1648 で削除した）。
旧 `FILTERS` / `COLUMN_EQUALS` はそのまま読み、編集・保存したルールのみ新形式にする。
既存 entitlement ID / Data Grant 名 / checksum / apply 状態は未変更時に保持する。
複雑ルールへの旧形式上書きは拒否する。新 UI が明示的に全行へ変更する場合のみ
`scope_expression_version: 1` で対応クライアントであることを示す。

草稿は既存 WorkspaceState により同一ユーザー・DB の同一タブ sessionStorage に期限付きで保持する。
確認語・SQL preview は復元せず、ルール変更や画面復帰で実行同意を解除する。
再取得は草稿を上書きせず、保存時に元の role version を用いて競合を検出する。

### 回帰検証

`test_deepsec_scope_expression.py` は括弧の違い、OR の認可ガード、同一関連行、重複、NULL、複合キー、
旧形式互換・所有フィールド・CLOB 契約、範囲/型/権限/循環/長さの拒否を検証する。
`security-rbac.spec.ts` は desktop と mobile-375 で編集・preview・草稿復元・確認解除・空条件・レイアウトを検証する。
実機の opt-in `test_deepsec_expression_only_isolated_objects` は新規隔離テーブルと grant のみを作り、
実 SELECT の結果、保護された関連表、4KB 超 CLOB、runtime `ORA-52561` を確認し、finally で削除する。

```bash
NL2SQL_RUN_DEEPSEC_INTEGRATION=1 \
NL2SQL_DEEPSEC_INTEGRATION_CONFIRM=I_UNDERSTAND_DEEPSEC_DB_MUTATION \
uv run pytest tests/test_deepsec_real_oracle_integration.py -k expression_only
```

70–80% は常用シナリオの設計目標であり、計測済み業務カバレッジではない。
