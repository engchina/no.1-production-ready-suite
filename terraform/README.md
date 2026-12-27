# Production Ready Suite — OCI Resource Manager stack

`terraform/stack/` は、3製品（RAG / NL2SQL / Agent Control Plane）を OCI Resource Manager から配備する **1つだけの** Terraform stack です（#217）。
以前は製品ごとに `rag/` `nl2sql/` `agent/` の下に stack がありましたが、この stack に統合しました。

作成・設定するもの:

- Oracle Autonomous AI Database を **1つ**（新規作成、または既存 ADB の選択）と、その Wallet。選んだ製品すべてで共有する
- OCI Compute を **1台だけ**（Oracle Linux 9。ログインのユーザーは `opc`。#1316・#1611）。選んだ製品（`deploy_rag` / `deploy_nl2sql` / `deploy_agent`）をすべてこの 1 台に入れる
- Compute の cloud-init。suite monorepo を1回 clone し、[`platform/deploy/suite-init.sh`](../platform/deploy/suite-init.sh) が
  選んだ製品の `init_script.sh`（[`rag/`](../rag/init_script.sh) / [`nl2sql/`](../nl2sql/init_script.sh) / [`agent/`](../agent/init_script.sh)）を順に呼び、
  Nginx の site（製品の path の prefix と HTTPS）を 1 つだけ書く
- 3製品で共通のサービス間 token の署名鍵（`random_password`。共通 `.env` の `PLATFORM_SERVICE_TOKEN_SECRET`。#233）
- 任意で bastion の Compute を 1 台（`bastion_enabled`、既定 off。VNC のデスクトップと Google Chrome 入り。製品は入れない。下の「bastion の Compute」。#2670）
- 任意で Oracle AI Data Platform Workbench を 1 つ（`deploy_aidp`、既定 off。この stack の ADB と関連付け、External Catalog 用の DB ユーザーを作る。下の「[Oracle AI Data Platform](#oracle-ai-data-platform任意5917)」。#5917）
- 任意で Oracle Analytics Cloud を 1 つ（`deploy_oac`、既定 off。ADB との接続は stack で作らない。下の「[Oracle Analytics Cloud](#oracle-analytics-cloud任意5933)」。#5933）

```text
              ┌──────────────────────────────┐
              │ Autonomous AI Database（1つ） │  PLATFORM_* / RAG_* / NL2SQL_* / AGENT_* の table
              └──────────────┬───────────────┘
                             │ Wallet（1つ）
  ┌──────────────────────────┴───────────────────────────────────────────────┐
  │ Compute（1台。PRODUCTION_READY_SUITE）                                    │
  │   Nginx :443（HTTPS。:80 は開けない）/ HTTPS が off なら :80                 │
  │     /rag/    → frontend の dist、/rag/api/    → 127.0.0.1:8000（RAG）       │
  │     /nl2sql/ → frontend の dist、/nl2sql/api/ → 127.0.0.1:8010（NL2SQL）    │
  │     /agent/  → frontend の dist、/agent/api/  → 127.0.0.1:8020（Agent）     │
  │     /        → /agent/（302）、/platform/ca.crt → 自作の Root CA の証明書     │
  │   systemd: 各製品の backend・worker、RAG の前処理 / parser（127.0.0.1:18010〜） │
  └──────────────────────────────────────────────────────────────────────────┘
```

## 対応リージョン

- **stack は `ap-osaka-1`（大阪）、`ap-tokyo-1`（東京）、`us-chicago-1`（Chicago）をサポートします。** Compute の image（`instance_image_source_id`）は、この 3 つのリージョンの Oracle Linux 9 の platform image（`Oracle-Linux-9.8-2026.09.18-0`）の OCID に固定しています（#1611）。
  - `ap-osaka-1`（既定）: `ocid1.image.oc1.ap-osaka-1.aaaaaaaabdp5adn6fy2h63s5iizgqv77wz4fqrjzosackszdo2gn5rn436ha`
  - `ap-tokyo-1`: `ocid1.image.oc1.ap-tokyo-1.aaaaaaaawxmm5rja45shcpoactn4avvfv2sty55ap5jnaxqmpzbgtdc7qcsa`
  - `us-chicago-1`: `ocid1.image.oc1.us-chicago-1.aaaaaaaaltnu52rsd7s6p7yepblc6cdq7b7orqkndiwlz2eggv5ja2ltn52a`
  - image を新しくするときは、`schema.yaml`・`variables.tf`・`terraform/scripts/verify_stack_contract.py`（`ORACLE_LINUX_IMAGES`）を同じ PR でそろえます。
  Resource Manager のページ先頭の `Region` で配備先を選びます（東京・大阪・Chicago、既定は大阪）。ADB・Compute・ネットワークの候補と配備はこの選択値を `region` として使用します。CLI では `-var=region=<配備先>` で必ず指定します（`region` は必須で、Terraform の変数に既定はありません。#6437）。stack の変数に `region` が無いと、plan は `No value for required variable "region"` で止まります（以前は黙って大阪を使い、別のリージョンの資源を「削除された」と扱っていました）。コンソールで stack を編集した後に plan がこの理由で止まったら、`Region` を選び直して保存してください。主 Compute と bastion の両方に同じリージョンの image を指定します。Chicago への配備では、両方とも `us-chicago-1` の image を選択してください。
  これら以外のリージョンで stack を作ると、`region` の validation で plan が失敗します。
- 共通 `.env` の `PLATFORM_ORACLE_ADB_REGION` には stack のリージョンが入ります。システム設定 > データベース の「Autonomous Database 管理」のリージョンの選択肢も東京・大阪・Chicago です。

## フォームの入力順

設定は用途別に、次の順に表示します。新規 / 既存 ADB と bastion の設定は選択に応じて表示します。

1. 配備先のコンパートメント
2. Autonomous AI Database（ADB のコンパートメント、利用方法と、選んだ方の新規 / 既存 ADB の入力。#6434）、ADB のネットワーク
3. Production Ready Suite を配備するか（`deploy_suite`）、アプリ用の DB ユーザーを使うかと、オンのときだけ出す主 Compute の構成（SSH 公開鍵は最後）、ネットワーク、HTTPS、アプリ用の DB ユーザー（名前・パスワード）、アプリケーション管理者、NL2SQL Deep Data Security（#6434）
4. Oracle AI Data Platform（配備するか、IAM policy の確認、表示名、既定の workspace、AI 機能、AIDP 用の DB ユーザー）
5. MCP の入口の API Gateway（作るか、転送する製品、サブネット、既存の NSG）
6. Oracle AI Database Private Agent Factory（配備するか、イメージ・ユーザー・パスワード、PAF の構成、PAF のネットワーク）
7. Oracle Analytics Cloud（配備するか、名前、Identity Domain、管理者のユーザー名、エディション、ライセンス、OCPU の数）
8. bastion の作成、専用の構成（SSH 公開鍵は最後）、ネットワークと接続（コンパートメントは 1 の配備先を継承）

非表示の内部設定と製品の選択は表示しません。主 Compute と bastion の image 候補は大阪・東京・Chicago の順で、既定はどちらも大阪です。
配備後の output は、アプリケーションの入口（Oracle AI Data Platform・Oracle Analytics Cloud の URL・MCP の入口の API Gateway の URL を含む）、接続、ADB 情報、Oracle AI Data Platform の接続の情報、Oracle Analytics Cloud の OCID の順に表示します。

## 配備する製品

Resource Manager の画面では製品を選ばず、RAG / NL2SQL / Agent Control Plane の 3 製品をすべて 1 台の Compute に配備します（#1562。Suite はセットで配備する）。
「配備する製品」のグループと `deploy_rag` / `deploy_nl2sql` / `deploy_agent` は画面に出しません（`visible: false`。既定はすべて `true`）。

- 主 Compute そのものを作らないときは、フォームの「Production Ready Suite を配備する」（`deploy_suite`、既定 `true`）をオフにします（下の「[Oracle AI Data Platform だけを配備する](#oracle-ai-data-platform-だけを配備する6430)」）。
- 変数は残しています。Terraform の CLI で一部の製品を外すときは `-var deploy_<製品>=false` を渡します（最低 1 つ。1 つも選ばないと plan が precondition で失敗します）。
  外した製品の入力グループ（`RAG` / `NL2SQL Deep Data Security`）は画面に出ません。
- `app_admin_login_user_password`（構成管理者 `system_admin`、3 製品で共通）は必須です。
  NL2SQL で Deep Data Security を有効にする場合は `nl2sql_oracle_deepsec_data_user_password` も必要です。
- 製品の選択は Compute の cloud-init に入るため、選択を変えて apply すると **Compute は作り直されます**（OCI provider は `user_data` の変更で instance を置き換える）。データの正本は ADB で、
  Compute の中のローカルの保存（アップロードの原本・`platform/.env` を画面で変えた値・HTTPS の CA）は失われます。
- cloud-init に入らない入力（ADB の OCPU の数など）だけを変えた apply と、入力を変えない apply では、Compute は作り直されません（#5945）。
  この修正より前に配備した stack は、次の apply で 1 回だけ作り直されます（cloud-init に入れる Wallet の ZIP の作り方が変わったため）。
- 配備が終わると、`/var/log/suite-init.log` に入口の URL（`suite:`。`/` は Agent Control Plane へ転送。#1561）、製品ごとの URL、CA 証明書の URL を出します。
  その後に配備全体の確認の結果（`check:` の行）を出します（下の「配備が正常かの確認」）。

## Autonomous AI Database（全製品で共有）

- **対応バージョン**: 3製品とも Oracle AI Database 26ai 以降が前提です（`VECTOR` 型と Oracle AI Vector Search を使うため）。`adb_db_version` は既定の `26ai` のまま使ってください。
  NL2SQL の SQL ドメインと annotation は旧 Oracle Database 23ai で入った機能で、それより前のバージョンでは NL2SQL がその機能を使いません。
  リポジトリの文書・画面・コメントでは製品名にバージョンを入れず（#564）、対応バージョンはここだけに書きます。
- `adb_deployment_mode` で「新規 Autonomous AI Database の作成」か「既存の Autonomous AI Database を選択」を選びます。
  - 新規: 既定の DB 名は `SUITEADB`、workload は `DW`（Lakehouse。#6436・D-6436）、ECPU は `2`。
    選べる workload は `OLTP` / `AJD` / `DW` / `LH` です。`DW` と `LH` はどちらもコンソールでは「レイクハウス」と表示されます。
    Oracle AI Data Platform の AI 機能は、既定でこの ADB ではなく AIDP 専用の `DW` の ADB を使います（下の「Oracle AI Data Platform」）。
    APEX Service は SQL*Net 接続を提供しないため、フォームと Terraform CLI では選べません。
    3製品を載せる場合は、負荷に合わせて ECPU 数とストレージを上げてください。
  - 既存: SQL*Net 接続が使える ADB の OCID を選びます（APEX Service は利用できません）。`PLATFORM_ORACLE_DSN` は空なら `<db_name>_tp` です（3 製品は短い照会を多数並行に投げるので TP のサービス。`_high` は同時に実行できる文が 3 で、並行の照会が待たされる。#6018）。
    stack は既存 ADB から Wallet を生成するだけで、ネットワーク・アクセス・mTLS・ACL は変更しません。
    アプリ用の DB ユーザーを使う（既定）ときは ADMIN のパスワード（`existing_adb_admin_password`）を、使わないときは
    全製品の `PLATFORM_ORACLE_USER` / `PLATFORM_ORACLE_PASSWORD` に書く値（`existing_oracle_user` / `existing_oracle_password`）を入力します。
- **3 製品は既定で、アプリ用の DB ユーザー（ADMIN ではないユーザー。既定の名前は `ADB_APP_USER`）で接続し、システムの表もそのユーザーの schema に作ります**
  （下の「[アプリ用の DB ユーザー](#アプリ用の-db-ユーザー16681675)」。#1668）。新規 / 既存の ADB のどちらでも使えます。
  使わない（`adb_app_user_enabled=false`）ときは、新規の ADB は `ADMIN`、既存の ADB は `existing_oracle_user` で接続します。
  製品のテーブルは `RAG_` / `NL2SQL_` / `AGENT_`、3製品で共有するユーザー・ロール・セッションのテーブルは `PLATFORM_` の接頭辞で分かれているため、同じスキーマでも衝突しません（#212）。
- ネットワーク・アクセス（既定はプライベート・エンドポイント）の画面構成は Autonomous AI Database の作成画面に合わせています。
  ACL（許可された IP および VCN）を使う場合は、Compute の subnet（または VCN）を許可してください。
  プライベート・エンドポイントの場合は、ADB のプライベート・エンドポイントの subnet の security list（stack の外）に、
  **送信元 = Compute の subnet の CIDR、TCP `1522`** の ingress の規則を足してください（同じ subnet なら、その subnet 自身の CIDR から）。
  規則の一覧は直下の [README.md](../README.md#配備の前に-vcn-の-security-list) にあります。
- <a id="ネットワーク・アクセスを後から変える"></a>**ネットワーク・アクセスを後から変える（#6439）**: stack が作った ADB の公開アクセス ↔ プライベート・エンドポイントは、
  stack の更新（`adb_network_access_type` を変えて Apply）では切り替わりません（OCI の Terraform provider はサブネットだけの変更を ADB の API に送らず、Apply は成功しても ADB は元のまま）。
  食い違いがあると plan が理由つきで止まります。切り替えるときは次の順にします。
  1. OCI コンソールの ADB の詳細 →「ネットワーク・アクセスの更新」で、プライベート・エンドポイント（VCN・サブネット）か公開アクセスへ切り替え、ADB が `AVAILABLE` に戻るのを待つ。
  2. stack の変数の `adb_network_access_type` と VCN・サブネット（プライベート・エンドポイントのとき）を、1. と同じ設定にして Apply する（stack の変数を今の ADB に合わせる）。
  3. プライベート・エンドポイントにしたときは、上の security list の規則（TCP `1522`）を足す。
- **プライベート・エンドポイントの ADB に公開アクセスを足す（#6488）**: プライベート・エンドポイントのままでも、ACL に入れた IP / CIDR からは公開のエンドポイントで接続できます（OCI コンソールの「パブリック・アクセスを許可」）。
  stack では `adb_private_endpoint_public_access_cidr_blocks`（フォームの「パブリック・アクセスを許可するIPアドレスまたはCIDRブロック」。カンマ区切り）に入れます。空なら公開アクセスはありません（既定）。
  OCI コンソールで ADB に ACL を足したときは、同じ値をこの変数にも入れてから Apply してください。入れずに Apply すると、ACL が消えてその IP からの接続が切れます（plan に `whitelisted_ips` の削除が出ます）。
- DB の password / user / DSN に single quote は使えません（共通 `.env` では値を single quote で囲むため）。
- **時間帯（#3255・#3274）**: 時刻は UTC で保存します（3 製品の DB の session の時間帯は、Compute の OS の時間帯に関わらず
  `'+00:00'` に固定します。`pr_backend_core.oracle_session`）。stack の `timezone`（`UTC`〔既定。OCI の Database の Time Zone の既定〕か `Asia/Tokyo`〔日本時間: 東京・大阪など〕）は Compute の OS と
  共通の設定 `PLATFORM_TIMEZONE`（今日〔検索・期間の基準日〕・既定の時間帯・画面の日時の表示・NL2SQL の業務データの SQL の今の日時。#3265）に使い、ADB の時間帯（`DBTIMEZONE`）は変えません
  （OCI の Terraform provider の `oci_database_autonomous_database` に時間帯の引数が無く、stack は DB に接続しないため）。
  ADB の時間帯も合わせるときは、ADMIN で次を実行し、ADB を再起動します（再起動の間は 3 製品が DB を使えません。共有の ADB では
  使っている全員に確かめてから）。
  ```sql
  SELECT DBTIMEZONE FROM DUAL;                -- 今の値（既定 +00:00）
  ALTER DATABASE SET TIME_ZONE = 'Asia/Tokyo'; -- PLATFORM_TIMEZONE と同じ IANA の地域名
  -- OCI コンソールで ADB を再起動する（「その他のアクション › 再起動」）。その後:
  SELECT DBTIMEZONE FROM DUAL;                -- Asia/Tokyo
  ```
  - `ALTER DATABASE SET TIME_ZONE` は `TIMESTAMP WITH LOCAL TIME ZONE` の列がある DB では `ORA-30079` で失敗します（3 製品の表には無い）。
  - DB の時間帯を変えても `SYSDATE` / `SYSTIMESTAMP` は UTC のままです（ADB の `SYSDATE_AT_DBTIMEZONE` の既定 `FALSE`）。
    **`SYSDATE_AT_DBTIMEZONE` を `TRUE` にしない**でください（3 製品は `SYSTIMESTAMP` で書いた時間帯の無い `TIMESTAMP` の列を UTC として
    読むため、時刻が 9 時間ずれます）。
  - 参考: [Autonomous AI Database の SYSDATE_AT_DBTIMEZONE](https://docs.oracle.com/en/cloud/paas/autonomous-database/serverless/adbsb/autonomous-initialization-parameters.html)、[OCI Database の Time Zone](https://docs.cloud.oracle.com/Content/Database/References/timezones.htm)。
- ADB の DDL は Terraform にも cloud-init にも持ちません。各製品の `init_script.sh` がアプリの CLI（冪等）で作成・更新します。
  作成・更新に失敗しても backend は起動します（画面の システムテーブル から直せる）が、配備の最後の確認が `check: <製品> schema NG` で失敗します（[配備が正常かの確認](#配備が正常かの確認1642)）。

### アプリ用の DB ユーザー（#1668・#1675）

3 製品が ADB に接続するユーザーです。**既定（`adb_app_user_enabled=true`。推奨）では、ADMIN ではないアプリ用のユーザー（既定の名前 `ADB_APP_USER`）を作って使います。**
ADMIN を常用しないためです（アプリの不具合・NL2SQL の管理 SQL の誤りを DB 全体の管理者の権限で実行させない。ADMIN のパスワードを `opc` が読む `.env` に置かない）。

| `adb_app_user_enabled` | 新規の ADB | 既存の ADB |
|---|---|---|
| `true`（既定・推奨） | `adb_app_user_name`（既定 `ADB_APP_USER`）を作って接続する。ADMIN のパスワードは `adb_password` | 同じ。ADMIN のパスワードは `existing_adb_admin_password` |
| `false` | `ADMIN`（`adb_password`）で接続する（#1668 の前と同じ） | `existing_oracle_user` / `existing_oracle_password` で接続する（下の「[アプリ用の DB ユーザーを使わないとき](#アプリ用の-db-ユーザーを使わないとき自分で用意したユーザー1648)」） |

フォーム（`schema.yaml`）では、「Production Ready Suite」の group の「Production Ready Suite を配備する」の直後に「アプリ用の DB ユーザーを使う」があり、
「アプリ用の DB ユーザー」の group（名前・パスワード）は HTTPS の後に出ます（#6434）。ADMIN のパスワードと、使わないときの既存の DB のユーザー名・パスワードは、
上の「Autonomous AI Database」の group の中で、ADB の利用方法（新規 / 既存）に応じて出ます。

#### 作り方（Compute の上で行う）

- cloud-init が ADMIN のパスワードとユーザー名を `/u01/aipoc/props/adb_admin.env`（root の 0600）に置き、`platform/deploy/suite-init.sh` が
  製品の配備（各製品の system schema の初期化）の前に、**Compute から** ADMIN で ADB に接続して `platform/deploy/suite-db-user.py` を実行します
  （Wallet・mTLS は製品と同じ。`uv run --no-project --with oracledb==<版>`）。
- ADB はプライベート・エンドポイント・ACL で Compute からしか接続できないため、Terraform（provider・`local-exec`）では DB に接続しません
  （`verify_stack_contract.py` が stack に provisioner が無いことを確かめます）。
- **冪等**: ユーザーが無ければ `CREATE USER`、あれば profile・quota を合わせます。アプリのパスワードで接続できなければ（`ORA-01017` など）
  パスワードを合わせて lock を外します。パスワードは `platform/.env`（画面の「システム設定 > データベース」で保存した値）を優先し、無ければ stack の入力です。
  grant は毎回付け直し、最後にアプリ用のユーザーで接続して権限が効いていることを確かめます。
- **失敗したとき**: ORA の番号と手がかりを `/var/log/suite-init.log` に出し（`[suite-db-user] NG（ORA-01017）: …`・`[suite-init] check: db user NG`）、
  warning を出して製品の配備と起動を続け、最後に失敗（0 以外）を返します（ADB に接続できなくてもアプリケーションは起動する。#1756）。
  ユーザーが無い間は 3 製品とも DB に接続できません。直したら `sudo .../platform/deploy/suite-restart.sh` でやり直します。
- **ADMIN のパスワードの置き場所**: `platform/.env`・各製品の `backend/.env`・Wallet のパスワード（`PLATFORM_ORACLE_WALLET_PASSWORD` はアプリ用のユーザーのパスワード）には書きません。
  `/u01/aipoc/props/adb_admin.env`（root の 0600）にだけ置き、配備の再実行（`suite-restart.sh` / `suite-update.sh`）のたびに、新しい版が要る権限を付け直します
  （使った後に消すと、再配備で権限を足せなくなるため残します）。値は Terraform の state と、Compute の cloud-init の user_data（インスタンスのメタデータ）にも入るため、
  ほかの secret と同じく機密として扱ってください。不要になったら `sudo rm /u01/aipoc/props/adb_admin.env` で消せます（その後の再配備はユーザーの準備を飛ばします）。

#### 付ける権限

`python3 platform/deploy/suite-db-user.py plan` で表示できます。

```sql
CREATE USER ADB_APP_USER IDENTIFIED BY "<password>" DEFAULT TABLESPACE DATA QUOTA UNLIMITED ON DATA PROFILE ORA_APP_PROFILE;
GRANT PDB_DBA TO ADB_APP_USER;                       -- Autonomous AI Database の DBA 相当
GRANT GRANT ANY DATA ROLE TO ADB_APP_USER;           -- Deep Data Security: DATA ROLE を END USER に付ける
GRANT ADMINISTER ANY DATA GRANT TO ADB_APP_USER;     -- Deep Data Security: Data Grant の作成・削除
GRANT SET USE DATA GRANTS ONLY TO ADB_APP_USER;      -- Deep Data Security: 表を Data Grant だけで読ませる
```

- **`DBA` ではなく `PDB_DBA`**: Autonomous AI Database の ADMIN は `DBA` を `WITH ADMIN OPTION` で持たず、他のユーザーに grant できません
  （[ADMIN User Roles and Privileges](https://docs.oracle.com/en/cloud/paas/autonomous-database/serverless/adbsb/autonomous-admin-user-roles.html)）。
  実 ADB では `GRANT DBA TO <user>` はエラーにならず、`PDB_DBA` と `UNLIMITED TABLESPACE` が付きました。ADMIN は `PDB_DBA` を `WITH ADMIN OPTION` で持ちます。
- **`PDB_DBA` に無く、足すもの**: Deep Data Security の `GRANT DATA ROLE … TO <END USER>`（`GRANT ANY DATA ROLE`）、`SET USE DATA GRANTS ONLY ON <表>`
  （`SET USE DATA GRANTS ONLY`）、`CREATE DATA GRANT`（`ADMINISTER ANY DATA GRANT`）。無いと `ORA-01031` です。表領域は `PDB_DBA` に
  `UNLIMITED TABLESPACE` が無いため `QUOTA UNLIMITED ON DATA` にします。
- **profile は `ORA_APP_PROFILE`**（`PASSWORD_LIFE_TIME UNLIMITED`・`FAILED_LOGIN_ATTEMPTS UNLIMITED`）。既定の `DEFAULT` だと 360 日でパスワードが切れて
  3 製品が接続できなくなり、10 回の失敗で lock されます。`ORA_APP_PROFILE` は `PASSWORD_ROLLOVER_TIME`（90 日）のあいだ古いパスワードでも接続できるため、
  パスワードを合わせた後は `ALTER USER … EXPIRE PASSWORD ROLLOVER PERIOD` で新しいパスワードだけにします。profile が無い DB では `DEFAULT` のままにし、log に出します。

この権限で 3 製品の機能が動くことを、実 ADB（26ai）で一時のアプリ用のユーザーに同じ権限を付けて、そのユーザーで実行して確かめました（#1668・#1675。
コードの `DBMS_*`・`CTX_*`・`UTL_*`・dictionary view・DDL・`GRANT` の使い方を網羅的に洗い出した上で、使っているものをすべて実行した。
業務データは別の schema の表・view・materialized view で確かめた）。

| 製品・機能 | 実行して確かめたもの | 結果 |
|---|---|---|
| 3 製品の system schema（初期化・確認） | RAG `system_schema_cli check / initialize`、NL2SQL `nl2sql_system_schema --check / --initialize` と `app_security_migrate --apply`、Agent `agent_system_schema --check / --initialize`（表・index・sequence・IDENTITY・`IS JSON`・SQL ドメイン・package（`AUTHID DEFINER`）・`ALTER SESSION`） | すべて ready |
| RAG の検索 | `VECTOR` 列・HNSW の vector index・`VECTOR_DISTANCE`・`V$VECTOR_GRAPH_INDEX`、Oracle Text（`CTX_DDL.CREATE_PREFERENCE` / `CREATE_STOPLIST`・`CTXSYS.CONTEXT` の索引・`CONTAINS`・`CTX_USER_PREFERENCES`） | OK |
| NL2SQL の DB 構造の取得 | 他の schema の `ALL_TABLES` / `ALL_TAB_COLS`（`DOMAIN_NAME`）/ `ALL_TAB_COMMENTS` / `ALL_COL_COMMENTS` / `ALL_CONSTRAINTS` / `ALL_DEPENDENCIES` / `ALL_DOMAINS` / `ALL_DOMAIN_COLS` / `ALL_ANNOTATIONS_USAGE` / `ALL_TRIGGERS` / `ALL_MVIEWS` / `ALL_USERS`、業務表の `SELECT`、`EXPLAIN PLAN`（他の schema）と `PLAN_TABLE`、`DBMS_METADATA.GET_DDL`（他の schema の view・MV） | OK |
| NL2SQL のデータ準備（コメント・アノテーション・ドメイン・DB 管理・CSV） | 他の schema への `COMMENT ON TABLE / COLUMN / MATERIALIZED VIEW`、`ALTER TABLE / VIEW / MATERIALIZED VIEW … ANNOTATIONS`（列も）、`CREATE DOMAIN IF NOT EXISTS`・`ALTER DOMAIN`・`ALTER TABLE MODIFY … ADD / DROP DOMAIN`・`DROP DOMAIN FORCE`、`CREATE TABLE` / `CREATE VIEW`（管理 SQL・AI の DDL）、`INSERT` / `UPDATE` / `DELETE`、`TRUNCATE TABLE`・`DROP TABLE PURGE`・`DROP VIEW` | OK |
| NL2SQL の Select AI | `DBMS_CLOUD.CREATE_CREDENTIAL`（API キーの形）/ `DROP_CREDENTIAL`、`DBMS_CLOUD_AI.CREATE_PROFILE`（`object_list` は他の schema）/ `DROP_PROFILE`、`DBMS_CLOUD_AI.GENERATE`（`showsql` / `showprompt`。実の OCI Generative AI で SQL が返る）、`USER_CLOUD_AI_PROFILES` / `_ATTRIBUTES`、`ALL_PROCEDURES`（package の可視性） | OK |
| NL2SQL のフィードバック | `DBMS_CLOUD_AI.FEEDBACK`（`ADD` / `DELETE`。`sql_text` と `response` で、`select ai` を実行していない文でも登録できる。feedback の vector 表 `<profile>_FEEDBACK_VECINDEX$VECTAB` を Oracle が作る）、`DBMS_CLOUD_AI.UPDATE_VECTOR_INDEX`、`DBMS_LOCK.REQUEST / RELEASE`（無名 block） | OK |
| NL2SQL の合成データ | `DBMS_CLOUD_AI.GENERATE_SYNTHETIC_DATA`（他の schema の表へ。実の LLM で 3 行）、`DBA_LOAD_OPERATIONS`・`V$SESSION`、preview の `CREATE TABLE … AS SELECT`（元は他の schema）・`ADD CONSTRAINT … ENABLE NOVALIDATE`・`LOCK TABLE <他の schema> IN SHARE ROW EXCLUSIVE MODE NOWAIT` | OK |
| NL2SQL の Select AI Agent | `DBMS_CLOUD_AI_AGENT.CREATE_TOOL / CREATE_AGENT / CREATE_TASK / CREATE_TEAM`、`RUN_TOOL`・`RUN_TEAM`（実の LLM。`params` の `conversation_id` で同じ会話を続ける）、`DROP_* (force => TRUE)`、`DBMS_SQL_TRANSLATOR.DROP_PROFILE`、会話の `DBMS_CLOUD_AI.CREATE_CONVERSATION`・`USER_CLOUD_AI_CONVERSATION_PROMPTS`・`USER_AI_AGENT_TEAM_HISTORY`（#1681） | OK |
| NL2SQL のオントロジーの操作 | 業務表への `SELECT … FOR UPDATE WAIT 5` と `UPDATE`（他の schema） | OK |
| NL2SQL の Deep Data Security | `CREATE ROLE`・`GRANT CREATE SESSION TO <role>`・`GRANT SELECT ON <他の schema の表> TO <role>` と `REVOKE`（`DBA_TAB_PRIVS` の確認を含む無名 block）、`CREATE DATA ROLE`・`CREATE / ALTER / DROP END USER`・`GRANT DATA ROLE`・`CREATE OR REPLACE CONTEXT … USING`、`SET USE DATA GRANTS ONLY … ENABLED / DISABLED`・`CREATE OR REPLACE DATA GRANT`（自分と他の schema の表）、`DBA_END_USERS` / `DBA_DATA_ROLES` / `DBA_ROLES` / `DBA_CONTEXT` / `DBA_DATA_GRANTS` / `DBA_POLICIES`、END USER で接続して Data Grant どおりの行だけが見えること、解除（`DROP DATA GRANT` / `CONTEXT` / `END USER` / `DATA ROLE` / `ROLE`） | OK（3 つの追加の権限が無いと `ORA-01031`） |
| Agent・platform | 自分の schema の表・`MERGE`・`LOCK TABLE`・`SELECT … FOR UPDATE SKIP LOCKED`・`USER_*` の参照だけ（上の system schema の初期化で確かめた） | OK |

- **使っていないもの**（コードを grep して確かめた）: `DBMS_SCHEDULER`・`DBMS_VECTOR` / `DBMS_VECTOR_CHAIN`（DB の中の embedding）・`DBMS_CLOUD` の Object Storage
  （`COPY_DATA`・`PUT_OBJECT`・外部表。Object Storage は OCI SDK で使う）・`DBMS_CLOUD_PIPELINE`・`UTL_*`・PUBLIC SYNONYM・DIRECTORY・DATABASE LINK・
  `ALTER SYSTEM`・`CREATE USER`（アプリのコードとして）。Select AI の network ACL（`DBMS_NETWORK_ACL_ADMIN.APPEND_HOST_ACE`）は、provider が OCI Generative AI で
  [公式の文書](https://docs.oracle.com/en/cloud/paas/autonomous-database/serverless/adbsb/select-ai-manage-profiles.html)が不要と書くため付けません。
  resource principal（`DBMS_CLOUD_ADMIN.ENABLE_RESOURCE_PRINCIPAL`）も、credential が API キーの形だけなので使いません。
- **stored PL/SQL の注意**: role 経由の権限は definer-rights の stored PL/SQL では効きません（例: package の中の `DBMS_LOCK` は `PLS-00201`）。
  今のコードが作る package（`NL2SQL_DEEPSEC_CTX_PKG`）は自分の表と `DBMS_SESSION`（PUBLIC）だけを参照するため問題ありません。
  今後 package の中から `DBMS_*` や `DBA_*` を使うときは、`EXECUTE` / `SELECT` を直接 grant する必要があります（`suite-db-user.py` の `APP_USER_GRANTS` に足す）。
- **NL2SQL の管理 SQL**: 確認語を入れた管理者は、アプリ用のユーザーの権限（`PDB_DBA` を含む）で任意の SQL を実行できます。画面の権限（`menu.db_admin` など）を絞ってください。

#### 配備の後の確認

ADMIN で接続して実行します。

```sql
SELECT USERNAME, ACCOUNT_STATUS, PROFILE, DEFAULT_TABLESPACE FROM DBA_USERS WHERE USERNAME = 'ADB_APP_USER';
SELECT GRANTED_ROLE FROM DBA_ROLE_PRIVS WHERE GRANTEE = 'ADB_APP_USER';          -- PDB_DBA
SELECT PRIVILEGE FROM DBA_SYS_PRIVS WHERE GRANTEE = 'ADB_APP_USER' ORDER BY 1;   -- 足した 3 つ
SELECT TABLESPACE_NAME, MAX_BYTES FROM DBA_TS_QUOTAS WHERE USERNAME = 'ADB_APP_USER';  -- DATA / -1
SELECT COUNT(*) FROM DBA_TABLES WHERE OWNER = 'ADB_APP_USER' AND TABLE_NAME LIKE 'PLATFORM\_%' ESCAPE '\';
```

`/var/log/suite-init.log` に `[suite-db-user] OK: ADB_APP_USER で接続でき、権限が付いています（profile ORA_APP_PROFILE、quota UNLIMITED ON DATA）。` と
`[suite-init] check: db user OK` が出て、最後の `check:` の行で 3 製品の schema が `ready` になります。

#### ADMIN で配備していた環境

表は移しません（未リリースのため移行の仕組みは持ちません）。アプリ用のユーザーで配備し直すと、新しい schema に空の表を作ります
（ADMIN の schema の `PLATFORM_*` などは残ります。要らなければ ADMIN で消してください）。NL2SQL の Deep Data Security の object のうち、
role `NL2SQL_APP_DB_ROLE`・DATA ROLE `NL2SQL_APP_DATA_ROLE`・END USER `DEEPSEC_DATA_USER`・context `NL2SQL_APP_USER_CTX` は DB 全体で 1 つの名前です。
ADMIN で Deep Data Security を適用していた ADB では、先に ADMIN の構成で解除（`ADMIN_RESET`）してから、新しいユーザーで適用し直してください。

#### アプリ用の DB ユーザーを使わないとき（自分で用意したユーザー。#1648）

`adb_app_user_enabled=false` で、既存の ADB の `existing_oracle_user` に ADMIN 以外のユーザーを指定する場合です（新規の ADB は `ADMIN` で接続します）。

- **3 製品の専用の DB ユーザー（schema）を作ることを推奨します。** 3 製品は同じ schema に `PLATFORM_` / `RAG_` / `NL2SQL_` / `AGENT_` の表・索引・sequence・package を作ります。
  業務データや別のアプリケーション（旧版の単独の製品を含む）と同じ schema（とくに `ADMIN`）に入れると、同じ名前の表と衝突し、
  NL2SQL の業務プロファイル・管理 SQL の対象にも 3 製品以外の object が並びます。
- 初期化は、旧名の表（統合の前の `RAG_APP_*` / `NL2SQL_APP_*` など）を改名・削除しません（NL2SQL はその名前を log に出して残します）。
  RAG / Agent の初期化は、台帳（`RAG_SCHEMA_MIGRATIONS` / `AGENT_SCHEMA_MIGRATIONS`）に記録の無い schema に残る廃止した表を、
  承認（`--allow-destructive`、画面では削除の確認）が無ければ削除せずに止めます。
- 権限は、上の「付ける権限」の一式（`PDB_DBA` と Deep Data Security の 3 つ、`QUOTA UNLIMITED ON DATA`）を ADMIN で付けるのが確実です
  （上の表で全機能を確かめた構成）。最小にしたいときは、CI の実 Oracle の結合テスト（`.github/scripts/oracle-free-ci.sh`）と同じ次の構成に、
  使う機能の分を足します。

  ```sql
  CREATE USER <user> IDENTIFIED BY "<password>" DEFAULT TABLESPACE DATA QUOTA UNLIMITED ON DATA;
  -- 表・索引・sequence・view・procedure（NL2SQL の package）・SQL ドメインの作成
  GRANT DB_DEVELOPER_ROLE TO <user>;
  GRANT CREATE SESSION TO <user>;
  -- RAG: ベクトル索引の構築の値（NEIGHBORS / EFCONSTRUCTION）を読む
  GRANT SELECT ON SYS.V_$VECTOR_GRAPH_INDEX TO <user>;
  ```

  - `DB_DEVELOPER_ROLE` を使わない場合は、`CREATE TABLE`・`CREATE SEQUENCE`・`CREATE VIEW`・`CREATE PROCEDURE` と、RAG の全文検索（Oracle Text の索引・lexer・stoplist）の `CTXAPP`（または `EXECUTE ON CTXSYS.CTX_DDL`）を付与します。
  - 表領域の quota が無いと `ORA-01950`、権限が無いと `ORA-01031`（Oracle Text は `PLS-00201`）で初期化が失敗し、配備の最後の確認が NG になります。
  - NL2SQL が SQL を生成・実行する業務データが別の schema にあるときは、その表・view の `SELECT` を付与します。コメント・アノテーション・ドメイン・
    DB 管理・CSV・合成データ・オントロジーの操作で他の schema を変えるときは、その表への `ALTER` / `INSERT` / `UPDATE` / `DELETE` などか、
    `COMMENT ANY TABLE`・`ALTER ANY TABLE`・`CREATE ANY DOMAIN`・`LOCK ANY TABLE` などの ANY 権限が要ります。
  - RAG の Graph を使うとき: `EXECUTE ON DBMS_CLOUD`（資格証明の作成）・`EXECUTE ON DBMS_LOCK` を足します。Graph の作成に失敗したら
    `EXECUTE ON DBMS_AQ`・`EXECUTE ON DBMS_AQADM` も確かめます。
    `DB_DEVELOPER_ROLE` を使わない場合は `CREATE PROPERTY GRAPH`・`CREATE JOB`・`CREATE TRIGGER` も要ります
    （詳しくは [rag/docs/graph-operations.md](../rag/docs/graph-operations.md)「データベースと権限を準備する」）。
  - NL2SQL の機能ごとに使うとき: フィードバックのベクトルの再構築は `EXECUTE ON DBMS_LOCK`、Select AI は `EXECUTE ON DBMS_CLOUD_AI`・`EXECUTE ON DBMS_CLOUD`
    （Select AI Agent は `EXECUTE ON DBMS_CLOUD_AI_AGENT`）、合成データの生成は `SELECT ON SYS.DBA_LOAD_OPERATIONS` と `SELECT ON SYS.V_$SESSION`。
  - NL2SQL の Deep Data Security（`NL2SQL_ORACLE_DEEPSEC_ENABLED=true`）: `CREATE ROLE`・`GRANT ANY ROLE`・`GRANT ANY OBJECT PRIVILEGE`・`CREATE END USER`・
    `ALTER END USER`・`DROP END USER`・`CREATE DATA ROLE`・`DROP DATA ROLE`・`CREATE ANY CONTEXT`・`DROP ANY CONTEXT`・`CREATE PROCEDURE`・
    `GRANT ANY DATA ROLE`・`ADMINISTER ANY DATA GRANT`・`SET USE DATA GRANTS ONLY` と、DeepSec の metadata（`DBA_END_USERS`・`DBA_DATA_ROLES`・`DBA_ROLES`・`DBA_CONTEXT`・
    `DBA_DATA_GRANTS`・`DBA_TAB_PRIVS`・`DBA_POLICIES`。`SELECT_CATALOG_ROLE`）の参照。詳しくは [nl2sql/docs/deepsec-data-grant.md](../nl2sql/docs/deepsec-data-grant.md)「DeepSec V001 の前提」。

## Oracle AI Data Platform（任意。#5917）

`deploy_aidp=true`（既定 `false`）で、Oracle AI Data Platform Workbench（以下 AIDP）を 1 つ作り、この stack の ADB と関連付けます。
データの取り込み・加工（Notebook・Spark・Workflow・カタログ）を AIDP で行い、結果を ADB の表に書いて 3 製品（NL2SQL など）から使う構成です。
RAG・NL2SQL・Agent の機能は 3 製品のまま使い、AIDP の Knowledge Base・Agent に置き換えません。

| stack が作る・設定するもの | stack が作らないもの（AIDP の画面で作る） |
|---|---|
| AIDP の instance と既定の workspace（`oci_ai_data_platform_ai_data_platform`。置き場所は ADB のコンパートメント） | workspace の追加・Spark の cluster・Notebook・Workflow |
| AI 機能（Knowledge Base・Agent）の vector DB の関連付け（`aidp_ai_feature_enabled`、既定 on）。vector DB は既定で AIDP 専用の ADB を新規に作る（`aidp_vector_db_create`、既定 on。DW・パブリック・エンドポイント・ECPU 2・1 TB・バックアップ 1 日・自動スケールなし。ADMIN のパスワードは `aidp_vector_db_admin_password` で別に入力。#6442・D-6442）。オフなら stack の ADB を関連付ける（その ADB が `LH` なら Plan で止める。D-6436） | External Catalog（下の「External Catalog の登録」の値を入力して作る） |
| AIDP 用の DB ユーザー（既定の名前 `ADB_AIDP_USER`。Compute が ADMIN で作る） | AIDP の Agent・AI Compute、AIDP の中のロールと権限 |
| 共通 `.env` の `PLATFORM_AIDP_OCID` / `PLATFORM_AIDP_REGION` / `PLATFORM_AIDP_URL` / `PLATFORM_AIDP_DB_USER`（3 製品の「システム設定 › データベース」に出る。#5931） | IAM policy・security list・NAT Gateway（下の「配備の前に」） |

- **最初の配備で決めてください。** `deploy_aidp` と AIDP の入力は Compute の cloud-init に入るため、後から切り替えると **Compute は作り直されます**（製品の選択と同じ。Compute の中のローカルの保存が失われる）。
  `aidp_default_workspace_name` と `aidp_ai_feature_enabled` は、この stack で後から変えて Apply すると、Terraform が AIDP の instance を作り直します（workspace・Notebook・AIDP が管理する表が失われる。Oracle の製品の挙動ではなく、Terraform の資源の置き換え）。
  AI 機能は、AIDP のホームの AI Integration のカードの Upgrade から、個別に後から有効にすることもできます（[AI feature enablement](https://docs.oracle.com/en/cloud/paas/ai-data-platform/aidug/ai-feature-enablement.html)）。
  ただしコンソールで有効にすると、state の `is_enable_ai_feature`（`false`）と実際の資源がずれ、そのまま stack を Apply すると Terraform が AIDP を作り直します。その後に Apply するときは、先に `aidp_ai_feature_enabled` を `true` にそろえ、Plan で AIDP が置き換え（replace）にならないことを確かめてから Apply します（置き換えが出たら Apply しない。stack は `vector_db_id`・`vector_db_admin_cred` に専用の vector DB〔`aidp_vector_db_create=false` ならこの stack の ADB〕と ADMIN のパスワードを渡すため、コンソールで別の ADB を選んだときは差が出る）。
- AIDP の作成は 20〜40 分かかることがあります（Osaka の実測は約 13 分。stack の timeout は 60 分）。Compute は AIDP の OCID を共通 `.env` に書くため、AIDP の後に作られます。
- **vector DB を専用の ADB にする理由（D-6442）。** 2026-12-13 の Chicago の実測で、AIDP に関連付ける ADB が
  `LH` だと AI 機能の有効化に約 65 分かかりました（作成の timeout の 60 分を超える）。
  プライベート・エンドポイントの ADB（`LH`・`DW` とも）では、2026-11-28 以降の Osaka・Chicago で、AIDP のプライベートの workspace（`Pvt_vector_db_<DB 名>`）の
  作成（Audit の `CreateWorkspace`）が 500 `InternalError` を返し、AIDP が約 30 秒ごとに再試行して `ENABLING` のまま timeout になります
  （11-27 の Osaka では 201 で、続いて `CreatePrivateEndpoint` などが呼ばれた。IAM policy・security list・route table・NAT Gateway は 11-27 と同じ。サービス側の不具合として Oracle に報告済み）。
  公開の `DW` はプライベートの workspace を作らず、ACTIVE から約 2〜3 分で `READY` になります（2026-12-13 の Chicago・Osaka）。そのため、3 製品の ADB（プライベート）とは別に、AIDP の
  画面の「Create new」と同じ考え方の公開の `DW` の ADB を作ります。PoC 用の大きさなので、本番の大きさが要るときは作成後に変えてください。
- **AI 機能を有効にすると、AIDP は vector DB の ADMIN の資格情報を持ちます。** 専用の vector DB（既定）なら 3 製品の表はその ADB にありません。以下は `aidp_vector_db_create=false` で stack の ADB を関連付けたときの注意です。 AIDP は ADB に自分の schema（`AIDP_<id>_KB_WRITE` など）を作り、
  ADMIN で接続する External Catalog（`vector_db_<DB 名>`）とプライベートの workspace（`Pvt_vector_db_<DB 名>`）を自動で作ります（実環境で確認）。
  この catalog を使える AIDP の利用者は、ADMIN の権限で ADB（3 製品のシステムの表を含む）を読み書きできます。**`vector_db_<DB 名>` の catalog の権限を、AIDP の管理者以外に付けないでください**
  （利用者には下の AIDP 用の DB ユーザーの catalog を使わせる）。ADMIN を AIDP に渡したくないときは `aidp_ai_feature_enabled=false` にします（AIDP の Knowledge Base・Agent は使えません）。
- 既定の workspace には Spark の「Default Master Catalog Compute」（driver 2 OCPU / 16 GB と worker 1 台）が自動で作られて起動します。
  Workbench REST API では停止できません（`Stop Operation on Default Cluster is not allowed.`。実環境で確認）。AIDP を配備している間の費用に入れてください。
- `deploy_aidp=false` の配備は、この機能を入れる前と同じです（cloud-init も変わりません）。

### 配備の前に

stack は IAM policy・ネットワークを作りません。次を済ませてから、フォームの「Oracle AI Data Platform の IAM policy を設定済み」（`aidp_iam_policies_confirmed`）をオンにします。
オフのままでは plan が失敗します（policy が無いと、作成が長い待ちの後に失敗するため）。

#### IAM policy

出典は公式文書 [IAM Policies for Oracle AI Data Platform](https://docs.oracle.com/en/cloud/paas/ai-data-platform/aidug/iam-policies-oracle-ai-data-platform.html)。
`<AIDP のコンパートメント>` は ADB のコンパートメント（`adb_compartment_ocid`）の OCID です。サービス側の policy は `allow group` に書き換えられません（`where` の条件を残す）。

利用者側（Resource Manager を実行する利用者の group。AIDP を開くだけの利用者は `use ai-data-platforms`）:

```text
allow group <domain>/<group> to manage ai-data-platforms in compartment id <AIDP のコンパートメント>
allow group <domain>/<group> to manage autonomous-databases in compartment id <AIDP のコンパートメント>
```

`manage autonomous-databases` は、stack が ADB（専用の vector DB〔既定〕・新規の主 ADB）を作るためです（公式文書も「Create new」は `manage`）。
既存の ADB だけを使い、`aidp_vector_db_create=false` のときは `use autonomous-databases` で足ります。

サービス側（tenancy の範囲。root コンパートメントに置く）:

```text
allow any-user TO {AUTHENTICATION_INSPECT, DOMAIN_INSPECT, DOMAIN_READ, DYNAMIC_GROUP_INSPECT, GROUP_INSPECT, GROUP_MEMBERSHIP_INSPECT, USER_INSPECT, USER_READ} IN TENANCY where all {request.principal.type='aidataplatform'}
allow any-user to {TAG_NAMESPACE_USE} in tenancy where all {request.principal.type = 'aidataplatform'}
allow any-user to use generative-ai-family in tenancy where all { request.principal.type='aidataplatform'}
allow any-user to use generative-ai-family in tenancy where all { request.principal.type='datalake'}
```

`generative-ai-family` の 2 つは AI 機能（Knowledge Base・Agent）用です。公式文書は、AI 機能を有効にするときは両方を置くか、instance に合う方を選ぶとしています（どちらが要るかは確かめていないので、両方を置きます）。

サービス側（AIDP のコンパートメントの範囲）:

```text
allow any-user to manage log-groups in compartment id <AIDP のコンパートメント> where ALL { request.principal.type='aidataplatform' }
allow any-user to read log-content in compartment id <AIDP のコンパートメント> where ALL { request.principal.type='aidataplatform' }
allow any-user to use metrics in compartment id <AIDP のコンパートメント> where ALL {request.principal.type='aidataplatform', target.metrics.namespace='oracle_aidataplatform'}
allow any-user to manage buckets in compartment id <AIDP のコンパートメント> where all { request.principal.type='aidataplatform', any {request.permission = 'BUCKET_CREATE', request.permission = 'BUCKET_INSPECT', request.permission = 'BUCKET_READ', request.permission = 'BUCKET_UPDATE'}}
allow any-user to manage buckets in compartment id <AIDP のコンパートメント> where all { request.principal.id=target.resource.tag.orcl-aidp.governingAidpId, any {request.permission = 'BUCKET_DELETE', request.permission = 'PAR_MANAGE', request.permission = 'RETENTION_RULE_LOCK', request.permission = 'RETENTION_RULE_MANAGE'} }
allow any-user to read objectstorage-namespaces in compartment id <AIDP のコンパートメント> where all { request.principal.type='aidataplatform', any {request.permission = 'OBJECTSTORAGE_NAMESPACE_READ'}}
allow any-user to manage objects in compartment id <AIDP のコンパートメント> where all { request.principal.id=target.bucket.system-tag.orcl-aidp.governingAidpId }
```

プライベート・ネットワーク用（AIDP からプライベート・エンドポイントの ADB に接続するときに要る。AIDP が ADB の subnet に接続する）。
要るのは、3 製品の ADB（stack の既定はプライベート）を External Catalog に登録するときと、`aidp_vector_db_create=false` で stack のプライベートの ADB を AI 機能に関連付けるときです。
既定（専用の公開の vector DB）の AI 機能の有効化には要りません（公式文書でも Optional）。
上のとおりプライベートの workspace の作成が 500 を返すことがあるため、プライベートの ADB への External Catalog の接続は、2026-11-28 以降は確かめていません。

```text
allow any-user to manage vnics in compartment id <AIDP のコンパートメント> where all { request.principal.type='aidataplatform'}
allow any-user to use subnets in compartment id <AIDP のコンパートメント> where all { request.principal.type='aidataplatform'}
allow any-user to use network-security-groups in compartment id <AIDP のコンパートメント> where all { request.principal.type='aidataplatform'}
```

VCN・subnet が別のコンパートメントにあるときは、プライベート・ネットワーク用の 3 つをそのコンパートメントに向けます。

#### ネットワーク（AIDP からプライベート・エンドポイントの ADB に接続するとき）

上のプライベート・ネットワーク用の policy と同じ場合に要ります。既定（専用の公開の vector DB）の AI 機能の有効化だけなら要りません。

- ADB のプライベート・エンドポイントの subnet の security list に、**送信元 = VCN の CIDR、すべての port** の ingress の規則を足します
  （公式文書 [Workspaces](https://docs.oracle.com/en/cloud/paas/ai-data-platform/aidug/workspaces.html) の「VCN の中のすべての送信元からすべての port への ingress」。Compute 用の「TCP `1522`」の規則だけでは足りません）。
- AIDP のプライベートの workspace と AI Compute は、ADB と同じ subnet に置かれます。そこから OCI Generative AI などへ出るため、その subnet の route table に NAT Gateway（`0.0.0.0/0`）か Service Gateway の経路が要ります。
- AIDP の Agent を使うときの AI Compute は、ADB と**同じ subnet** のプライベートの workspace に作ります（同じ VCN の別の subnet は使えません）。

### AIDP 用の DB ユーザー

AIDP の External Catalog が ADB に接続するユーザーです。アプリ用の DB ユーザー（`ADB_APP_USER`）とは別にします
（`ADB_APP_USER` は `PDB_DBA` を持ち、3 製品のシステムの表と同じ schema のため、AIDP に渡さない）。
External Catalog は登録した 1 組のユーザーで接続し、AIDP を使う全員がそのユーザーの権限で ADB を読み書きします。

- **作り方**: アプリ用の DB ユーザーと同じです。cloud-init が `/u01/aipoc/props/adb_aidp_user.env`（root の 0600。ADMIN のパスワードと、AIDP 用のユーザーの名前・パスワード）を置き、
  `platform/deploy/suite-init.sh` がアプリ用の DB ユーザーの後・製品の配備の前に、Compute から ADMIN で接続して `platform/deploy/suite-db-user.py apply-aidp` を実行します（冪等。再配備のたびに権限を合わせ直す）。
  失敗すると `/var/log/suite-init.log` に `[suite-init] check: aidp db user NG` を出し、製品の配備と起動を続けて、最後に失敗（0 以外）を返します。
- **パスワード**: stack の入力 `aidp_db_user_password` です。props のファイルにだけ置き、`platform/.env`・各製品の `backend/.env`・画面・output には出しません（`platform/.env` に書くのは名前の `PLATFORM_AIDP_DB_USER` だけ）。値は Terraform の state と cloud-init の user_data にも入ります。
- **ADMIN のパスワード**: `deploy_aidp=true` のときは、既存の ADB でアプリ用の DB ユーザーを使わない構成でも `existing_adb_admin_password` が必須です（このユーザーの作成と、`aidp_vector_db_create=false` のときの AI 機能の関連付けに使う。主 Compute を作らないときは Wallet にも使う）。
- **名前**: `aidp_db_user_name`（既定 `ADB_AIDP_USER`）。3 製品の接続のユーザーと同じ名前にはできません。

付ける権限（`python3 platform/deploy/suite-db-user.py plan-aidp` で表示できます。`CREATE SESSION`・`DATA_PUMP_DIR` の出典は公式文書 [External Catalogs](https://docs.oracle.com/en/cloud/paas/ai-data-platform/aidug/external-catalogs.html) の最小の権限）:

```sql
CREATE USER ADB_AIDP_USER IDENTIFIED BY "<password>" DEFAULT TABLESPACE DATA QUOTA UNLIMITED ON DATA PROFILE ORA_APP_PROFILE;
GRANT CREATE SESSION TO ADB_AIDP_USER;
GRANT READ, WRITE ON DIRECTORY DATA_PUMP_DIR TO ADB_AIDP_USER;  -- 公式の最小の権限（Spark の書き込みでも使う）
GRANT DWROLE TO ADB_AIDP_USER;                                 -- 書き込み（INSERT・表の作成）。aidp_db_user_write_enabled=true（既定）のとき
GRANT CTXAPP TO ADB_AIDP_USER;                                 -- Oracle Text の preference（lexer・stoplist）と索引の保守。書き込みのとき（#6424）
GRANT EXECUTE ON CTXSYS.CTX_DDL TO ADB_AIDP_USER;              -- 同じ。role の効かない definer の権限の PL/SQL・job から CTX_DDL を呼ぶため
```

- **使えるのは自分の schema だけです。** AIDP で加工した結果は、このユーザーの schema に表として書きます（AIDP の結果の置き場所）。
  NL2SQL から使うときは、業務プロファイルの対象にこの schema の表を選びます（アプリ用の DB ユーザーは `PDB_DBA` で読めます）。
- `aidp_db_user_write_enabled=false` にすると読み取りだけになります（`QUOTA 0 ON DATA`、`DWROLE`・`CTXAPP`・`CTX_DDL` を付けない。付いていれば再配備で外す）。
- **日本語の文を Oracle Text で全文検索するときは、索引に lexer を指定してください。** ADB の既定の lexer（`CTXSYS.DEFAULT_LEXER` = `BASIC_LEXER`）は空白と記号でしか語を分けないため、日本語の文は 1 文が 1 語になり、文の一部の語で `CONTAINS` を使っても当たりません。
  RAG と同じ `WORLD_LEXER` を使います。system の preference の `CTXSYS.WORLD_LEXER` をそのまま指定でき、preference を作る必要はありません（stoplist などを変えるときは、`CTX_DDL.CREATE_PREFERENCE('<名前>', 'WORLD_LEXER')` で自分の schema に作ります）。

  ```sql
  CREATE INDEX <索引> ON <表>(<列>) INDEXTYPE IS CTXSYS.CONTEXT PARAMETERS ('LEXER CTXSYS.WORLD_LEXER SYNC (ON COMMIT)');
  ```

- ほかの schema を AIDP から読ませるときは、ADMIN で必要な表・view にだけ `GRANT SELECT ON <schema>.<表> TO ADB_AIDP_USER` を実行します（stack は付けません）。
  3 製品のシステムの表（`PLATFORM_` / `RAG_` / `NL2SQL_` / `AGENT_`）は付けないでください。
- **NL2SQL の Deep Data Security は AIDP に効きません。** Data Grant は END USER にだけ効き、AIDP は通常の DB ユーザーで接続するためです。
  AIDP に見せる範囲は、このユーザーに付ける `SELECT`（表・view）と、AIDP の中のロールと権限で絞ります。

### 配備の後

output（Resource Manager の「Outputs」）:

| output | 内容 |
|---|---|
| `aidp_url` | AIDP の画面を開く URL（`https://<alias key><リージョンの符号>.datalake.oci.oraclecloud.com/`。符号は Osaka `kix`・Tokyo `nrt`・Chicago `ord`） |
| `aidp_ocid` / `aidp_alias_key` / `aidp_default_workspace_name` | instance の OCID・alias key・既定の workspace の名前 |
| `aidp_api_endpoint` | Workbench REST API（workspace・catalog・Agent）の基点（`https://aidp.<region>.oci.oraclecloud.com/20260430/aiDataPlatforms/<OCID>`。OCI のリクエスト署名で呼ぶ。公式文書の例にある `/api/` を挟むと 404 になる） |
| `aidp_web_socket_endpoint` | WebSocket の endpoint |
| `aidp_external_catalog_info` | External Catalog の登録に要る値（ADB の OCID・DB 名・サービス名・ユーザー名。パスワードは出さない） |

- **3 製品の画面**: 「システム設定 › データベース」の「Oracle AI Data Platform」の区画に、AIDP の URL（開くリンク）・OCID・リージョンと、External Catalog の登録に要る値
  （ADB の DB 名・サービス名・AIDP 用の DB ユーザーの名前）、そのユーザーが ADB に在るかが出ます（読み取り専用。パスワードは出ません。`PLATFORM_AIDP_OCID` が空なら区画は出ません。#5931）。
- **利用者の権限**: AIDP を開く利用者は、OCI IAM の `use ai-data-platforms` に加えて、AIDP の中のロール・workspace・catalog の権限が要ります（AIDP を作った利用者が管理者になり、ほかの利用者に付ける）。
- **External Catalog の登録**（AIDP の画面）: Master Catalog › Create catalog › External catalog › Oracle Autonomous AI Lakehouse を選び、`aidp_external_catalog_info` の ADB・サービス名と、
  AIDP 用の DB ユーザーの名前・パスワードを入力します。ADB がプライベート・エンドポイントのときは「Enable private network」をオンにし、ADB の subnet に接続するプライベートの workspace を選びます
  （既定の workspace はプライベート・ネットワークにできません）。Wallet を使うときは instance wallet を使います（regional wallet は使えません）。
- ADB の側で表を作った・AIDP から書いた後は、AIDP の catalog のメタデータを更新（refresh）すると新しい表が見えます。

### 実環境で確かめたこと（2026-11-27、Osaka）

新規の ADB（Lakehouse・プライベート・エンドポイント・mTLS 必須）と `deploy_aidp=true` で stack を配備して確かめました。
当時の既定の workload は `LH`（#1558）で、この構成では AI 機能の関連付けができていました。2026-12-13 の Chicago では `LH` の ADB で AI 機能の有効化に約 65 分かかり（作成の timeout の 60 分を超える）、
`DW` では約 3 分で `READY` になり、プライベート・エンドポイントの `DW` は終わらなかった（プライベートの workspace の作成が 500 を返す。上の「vector DB を専用の ADB にする理由」）ため、stack は AI 機能に専用の公開の `DW` の ADB を作ります
（#6442・D-6442。主 ADB の既定は `DW`〔D-6436〕。stack の ADB を関連付けるときは `LH` を Plan で止める〔D-6436〕。リージョンかサービスの版による違いかは未確認）。

| 確かめたこと | 結果 |
|---|---|
| Terraform での作成 | ADB 約 2 分 → AIDP 約 13 分 → Compute。`ACTIVE` になり、既定の workspace とプライベートの workspace（`Pvt_vector_db_<DB 名>`）ができる |
| プライベート・エンドポイント・mTLS 必須の ADB の AI 機能の関連付け | できる。External Catalog `vector_db_<DB 名>`（ADMIN で接続）が `ACTIVE`、メタデータの更新も成功。ADB に `AIDP_<id>_KB_WRITE` ができる |
| AIDP 用の DB ユーザー | `[suite-init] check: aidp db user OK`。role は `DWROLE`、system privilege は `CREATE SESSION` だけ（ANY 権限なし）。自分の schema に表を作って書ける。アプリ用の DB ユーザーの表は見えず（`ORA-00942`）、ほかの schema に表を作れない（`ORA-01031`） |
| AIDP 用の DB ユーザーでの External Catalog の接続 | Workbench REST API の接続テスト（`actions/testConnection`。source は Oracle Autonomous AI Lakehouse、instance wallet・TNS の別名 `<db>_high`）が成功。誤ったパスワードでは `logon denied` で失敗する（プライベート・エンドポイントの ADB に実際に接続している）。catalog の作成そのものは未実施 |
| Workbench REST API | `https://aidp.<region>.oci.oraclecloud.com/20260430/…` が API キーの署名で応答する（`/api/20260430/…` は 404） |
| 画面の URL | host は「alias key ＋ リージョンの符号」（画面の実装で確認）。**ブラウザでのログインは未確認** |

要った前提: 上の IAM policy（tenancy の範囲の 3 つは既にあり、コンパートメントの範囲とプライベート・ネットワーク用を足した）、
ADB の subnet の security list の「VCN の CIDR → すべての port」、その subnet の route table の NAT Gateway。

### Oracle AI Data Platform だけを配備する（#6430）

`deploy_suite=false`・`deploy_aidp=true` で、主 Compute（3 製品）を作らず、AIDP だけを配備します。
AI 機能の vector DB は、既定では AIDP 専用の ADB（`aidp_vector_db_create`。D-6442）で、この stack の ADB は使いません（`aidp_vector_db_create=false` にすると、この stack の ADB を関連付けます）。

- 作るもの: ADB（新規を選んだとき）・AIDP・AIDP 専用の vector DB（既定）。bastion・PAF・OAC は今までどおり各自の入力で作れます（PAF は同じ ADB を使います）。
- 作らないもの: 主 Compute、アプリ用の DB ユーザー、AIDP 用の DB ユーザー（主 Compute の `suite-init.sh` が作るため）、MCP の入口の API Gateway（`deploy_mcp_gateway=true` は plan で止まります）。
  External Catalog に要る DB ユーザーは、ADMIN で手で作ります（`python3 platform/deploy/suite-db-user.py plan-aidp` の SQL）。
- 要る入力: ADB のコンパートメントと新規 / 既存の ADB の入力、AIDP の入力。既存の ADB では `existing_adb_admin_password`（Wallet と、`aidp_vector_db_create=false` のときの AI 機能の関連付けに使う）。専用の vector DB では `aidp_vector_db_admin_password`。
  主 Compute・HTTPS・アプリケーション管理者・アプリ用の DB ユーザーの入力はフォームに出ません。
- output の `application_url`・`ssh_to_instance`・製品の URL は出ません。`aidp_external_catalog_info` のユーザー名は「not created」になります。
- 配備済みの stack で `deploy_suite` をオフにして Apply すると、主 Compute は**消されます**（オンに戻すと新しく作られます）。
  既定（`true`）の stack は、この変更の後の Apply でも Compute は作り直されません（`moved` で state の住所を `oci_core_instance.suite[0]` に移す）。

### 配備済みの環境で使うとき

`deploy_aidp` を後からオンにすると Compute が作り直されるため、配備済みの環境では AIDP を OCI コンソールで作り、Compute の repo の `platform/.env` に次を書きます（書いた後に `sudo -n ./platform/deploy/suite-restart.sh`）。

```text
PLATFORM_AIDP_OCID=<Workbench の OCID>
PLATFORM_AIDP_REGION=<リージョン>
PLATFORM_AIDP_URL=<Workbench の画面の URL>
PLATFORM_AIDP_DB_USER=<AIDP 用の DB ユーザーの名前>
```

AIDP 用の DB ユーザーは、`python3 platform/deploy/suite-db-user.py plan-aidp` の SQL を ADMIN で実行して作ります
（`PLATFORM_AIDP_DB_USER` にはその名前を書く。パスワードは書かない）。

## Oracle Analytics Cloud（任意。#5933）

`deploy_oac` をオンにすると、Oracle Analytics Cloud（OAC）の instance を ADB のコンパートメントに 1 つ作ります（既定はオフ）。
ADB のデータ（3 製品の表・Oracle AI Data Platform で加工した結果）の可視化（dataset・workbook）に使います。

- **stack が作るもの**: OAC の instance（公開の endpoint。容量は OCPU の数で指定）。
- **stack が作らないもの**: IAM policy、ADB との接続、Private Access Channel、dataset・workbook。接続は OAC の画面で作ります（下の「配備の後」）。
- **認証は Identity Domain**。`oac_identity_domain_ocid`（Identity Domain の OCID）と `oac_admin_user`（その domain の利用者のユーザー名。OCID ではない）を入力します。IDCS の access token は使いません。
- 3 製品と Compute は OAC を使いません（`platform/.env` と cloud-init には何も書きません）。
- 後からオンにしても Compute は作り直されません（cloud-init に入らないため。#5945 の修正より前に配備した stack は、次の apply で 1 回だけ作り直されます）。
- `oac_name`・`oac_identity_domain_ocid`・`oac_feature_set` は、後から変えると OAC が作り直されます（dataset・workbook が失われる）。

### 配備の前に

- stack を apply する利用者に、OAC を作る権限が要ります（stack は IAM policy を作りません）。

  ```text
  Allow group <group> to manage analytics-instances in compartment <ADB のコンパートメント>
  ```

- `oac_admin_user` は、`oac_identity_domain_ocid` の Identity Domain に居る利用者にします（別の domain の利用者は指定できません）。
- 費用は OCPU の数とエディション・ライセンスで決まります。`oac_capacity_ocpus = 1` は試用だけに使えます（本番は 2 以上）。使わない間は OCI コンソールで一時停止できます。

### 配備の後

output の `oac_url` を開き、`oac_admin_user` でサインインします。ADB との接続は次の手順で作ります。

1. ADB の Wallet を用意します（OCI コンソールの ADB の「データベース接続」からダウンロードする。mTLS のとき）。
2. OAC の「作成 › 接続 › Oracle Autonomous AI Lakehouse」で、Wallet（クライアント資格証明）・ユーザー名・パスワード・サービス名を入力します。
   - **3 製品の接続のユーザー（アプリ用の DB ユーザー）と ADMIN は入力しないでください。** Oracle AI Data Platform を配備しているときは、AIDP 用の DB ユーザー（既定 `ADB_AIDP_USER`。自分の schema だけを使える）を使うと、AIDP で加工した結果をそのまま可視化できます。ほかの schema の表を見せるときは、ADMIN が `GRANT SELECT` で個別に付けます。
3. **ADB がプライベート・エンドポイントのとき**は、公開の endpoint の OAC からは届きません。OAC の instance に Private Access Channel を作り（Enterprise Edition だけ。ADB の VCN・subnet と、ADB のプライベート・エンドポイントの DNS zone を指定する）、接続を作ります。Private Access Channel は stack で作りません。

### 実環境で確かめたこと（2026-11-27、Osaka）

| 確かめたこと | 結果 |
|---|---|
| Identity Domain の OCID と管理者のユーザー名だけで作れるか（IDCS の access token なし） | 作れる。作成は約 5 分（Enterprise Edition・1 OCPU・公開の endpoint） |
| `oac_url`（資源の `service_url`） | `https://<名前>-<識別子>.analytics.ocp.oraclecloud.com/ui/`。開くと Identity Domain のサインインへ転送される |
| 作成の後の plan | OAC に差分なし |

確かめていないこと: 画面でのサインイン、ADB との接続（Private Access Channel を含む）、Professional Edition、`BRING_YOUR_OWN_LICENSE`、Tokyo・Chicago。

## MCP の入口の API Gateway（任意。#6023）

`deploy_mcp_gateway` をオンにすると、OCI API Gateway（PUBLIC）を Compute のコンパートメントに作り、配備した製品の MCP の入口（`/<製品>/api/mcp`）だけを Compute の private IP へ転送します（既定はオフ）。
Compute の HTTPS の証明書は自作の CA なので、CA を信頼に足せない MCP クライアント（**Oracle AI Data Platform の Agent の Remote MCP server** など）は、Compute へ直接つなげません。Gateway の既定のホスト名には、OCI が管理する公開の CA の証明書が付くため、そのまま TLS が通ります。Claude Code・Codex のように CA を足せるクライアントには要りません（[platform/docs/mcp-api-keys.md](../platform/docs/mcp-api-keys.md)）。

```text
MCP クライアント ──HTTPS（公開の CA）──▶ API Gateway ──HTTPS（証明書の確認なし。同じ VCN の中）──▶ Compute の Nginx
  https://<gateway のホスト名>/suite/<製品>/api/mcp            https://<Compute の private IP>[:<https_port>]/<製品>/api/mcp
```

- **stack が作るもの**: API Gateway（PUBLIC）と deployment（path の prefix は `/suite`）。route は `mcp_gateway_products`（既定 `rag`・`nl2sql`・`agent`）のうち配備した製品の `/<製品>/api/mcp` だけ（`GET`・`POST`・`DELETE`）。画面やほかの API は Gateway から見えません。
- **stack が作らないもの**: IAM policy、セキュリティ・リスト・NSG の規則（#259。下の「配備の前に」）、独自のドメイン・証明書。
- **認証は製品の API キー**（`Authorization: Bearer <API キー>`）。Gateway では認証しません（キーの確かめは製品が行う）。キーなしで呼ぶと製品の 401 が返ります。
- Gateway → Compute の区間だけ、Compute の自作の証明書の確認を外します（`https_enabled = false` のときは HTTP で転送）。
- 転送する要求に、その製品の Gateway の公開の URL を header `X-Prs-Mcp-Public-Url` で付けます（呼び出し元が付けた同じ header は上書き）。Agent は MCP の応答で返すファイルの URL（`files[].download_url`）のホストをこれで Gateway にします（#6486）。
- 応答の待ちは 300 秒（API Gateway の上限）。応答の間が 300 秒を超えると切れます。長くかかる `rag_chat` は、client が進み具合の通知（`_meta.progressToken`）を求めるか、Agent の `agent_chat` のように `wait_seconds` で区切ります。
- 3 製品と Compute は Gateway を使いません（cloud-init に何も書かないため、後から切り替えても Compute は作り直されません）。

| 入力 | 既定 | 説明 |
|---|---|---|
| `deploy_mcp_gateway` | `false` | Gateway を作る |
| `mcp_gateway_products` | `rag,nl2sql,agent` | 転送する製品をカンマ区切りで書く（配備しない製品は除く）。Resource Manager は配列の入力を文字列で渡すため、文字列にしている（#6034） |
| `mcp_gateway_subnet_id` | 空 | Gateway を置く public のサブネット。空なら Compute のサブネット（private のサブネットなら plan で止まる） |
| `mcp_gateway_nsg_ids` | `[]` | Gateway に付ける既存の NSG（任意。stack は NSG を作らない） |

### 配備の前に

1. **IAM policy**（stack を apply する利用者。stack は policy を作りません）。PUBLIC の Gateway は、ネットワークのコンパートメントで公開 IP を扱う権限も要ります（[API Gateway の policy](https://docs.oracle.com/en-us/iaas/Content/APIGateway/Tasks/apigatewaycreatingpolicies.htm)）。

   ```text
   Allow group <group> to manage api-gateway-family in compartment <Compute のコンパートメント>
   Allow group <group> to manage virtual-network-family in compartment <VCN のコンパートメント>
   ```

   転送先が HTTP の back end だけなので、Gateway のサービス側の policy（Functions・Vault を使うときの dynamic group）は要りません。
2. **Gateway のサブネット**は public のサブネットにします（`mcp_gateway_subnet_id`。空なら Compute のサブネット）。
3. **送信元 → Gateway の 443**: Gateway のサブネットのセキュリティ・リスト（または `mcp_gateway_nsg_ids` の NSG）で、MCP クライアントの送信元だけに TCP 443 を許します。0.0.0.0/0 には開けないでください。
   - Oracle AI Data Platform の Agent から呼ぶときの送信元は、AIDP の通信が出てくる IP です（AIDP の private network を使うときは、その VCN の NAT Gateway の公開 IP。使わないときは、AIDP の Agent から Gateway を呼んで、Gateway のサブネットの VCN Flow Logs で送信元を確かめます）。
4. **Gateway → Compute の公開の port**: Compute のサブネットのセキュリティ・リストで、Gateway のサブネットの CIDR から `https_port`（既定 443。HTTPS がオフなら `http_port`）を許します。Gateway を Compute と同じサブネットに置き、そのサブネットの中の通信をすでに許しているなら不要です。

### 配備の後

1. output の `mcp_gateway_urls` に、製品ごとの URL（`https://<gateway のホスト名>/suite/<製品>/api/mcp`）が出ます。
2. 製品の画面の「アカウント › API キー」で、MCP 用の API キーを発行します（使える製品を絞り、期限を短くする。[platform/docs/mcp-api-keys.md](../platform/docs/mcp-api-keys.md)）。
3. 手元で確かめます（キーなしは 401、キーありは `tools/list` の一覧）。

   ```bash
   curl -s https://<gateway のホスト名>/suite/rag/api/mcp -H 'Content-Type: application/json' \
     -H 'Accept: application/json, text/event-stream' -H "Authorization: Bearer ${PR_API_KEY}" \
     -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
   ```

4. MCP クライアントに URL とキーを設定します。Oracle AI Data Platform の Agent では、Agent Flow の **Remote MCP server** に URL を入れ、Authentication を **Bearer Token** にします（設定と注意は [platform/docs/mcp-api-keys.md](../platform/docs/mcp-api-keys.md)「CA を足せないクライアント」）。

### 実環境で確かめたこと（2026-11-29、Osaka）

| 確かめたこと | 結果 |
|---|---|
| 配備済みの stack に `deploy_mcp_gateway = true` を足した plan | `Plan: 2 to add, 0 to change, 0 to destroy`（Gateway と deployment だけ。Compute に差分なし） |
| 作成の時間・output | 約 5 分。`mcp_gateway_urls` に製品ごとの URL |
| Gateway 経由の呼び出し | 3 製品ともキーなしは 401、キーありは `tools/list`（RAG 9・NL2SQL 7・Agent 7）。MCP 以外の path は 404。証明書は公開の CA（DigiCert） |
| Oracle AI Data Platform の Agent の Remote MCP server | 3 製品とも読み込め、`agent_chat`・`nl2sql_query` → `nl2sql_get_job` の答えが返った。AIDP はツールの呼び出しを約 30 秒で打ち切る（[platform/docs/mcp-api-keys.md](../platform/docs/mcp-api-keys.md)） |

確かめていないこと: `mcp_gateway_subnet_id`・`mcp_gateway_nsg_ids` の指定、HTTPS がオフの配備、Tokyo・Chicago。

### Oracle AI Database Private Agent Factory（任意、#6371・#6379・#6397・#6403）

オンにすると、Suite と同じリージョン・コンパートメントに Oracle Linux の専用 VM を追加します。既定はオフです。フォームは「Oracle AI Database Private Agent Factory」（イメージ・ユーザー・パスワード）、「PAF の構成」（主 Compute の構成と同じ項目。既定は VM.Standard.E5.Flex、4 OCPU、32 GB、ブートボリューム 200 GB・10 VPU/GB）、「PAF のネットワーク」（可用性ドメイン・VCN・サブネット）の 3 つに分かれます。Suite が使う ADB に専用の 2 ユーザーを作ります。既存の ADB は `MAX_STRING_SIZE=EXTENDED` が必要です。

1. **コンテナイメージを選びます。** 既定は Oracle Container Registry の `container-registry.oracle.com/database/applied-ai:26.10.1.0.0` です。このイメージには、事前に https://container-registry.oracle.com に Oracle アカウントでサインインし、[database/applied-ai](https://container-registry.oracle.com/ords/ocr/ba/database/applied-ai) の画面で、フォームに入れるユーザー名と同じアカウントで使用許諾（Oracle Standard Terms and Restrictions）を受諾し、フォームの「使用許諾を受諾した」をチェックします。受諾していないと、ログインできても専用 VM でのイメージの取得が `requested access to the resource is denied` で拒否されます（受諾すれば、専用 VM は 45 秒ごとの再試行で続きから進みます）。同じサイトの右上のユーザーメニュー「Auth Token」でトークンを作り、フォームの「コンテナレジストリのユーザー名」と「Auth Token」に入力します。使える版は上の画面の Tags で確かめます。ほかの版やレジストリは「手入力」を選び、`<レジストリ>/<リポジトリ>:<版>` を入力します（`latest` は使えません）。ログインの要らない公開リポジトリなら、ユーザー名と Auth Token は空のままにします。
2. **管理者と専用 DB ユーザーを決めます。** 「PAF 管理者ユーザー」（既定 `system_admin@example.com`）と「PAF 管理者パスワード」（8 文字以上で、英大文字・数字・記号 `-+_!@#$%^&*.,?` のどれかを含める）は PAF の画面へのログインに使います。「PAF 専用 DB ユーザー」（既定 `AGENT_FACTORY_APP_USER`）と「PAF 専用 DB パスワード」（12〜30 文字で、英大文字・英小文字・数字を含める）は、専用 VM が初回起動で共有 ADB に作るユーザーです。`AAI_RO_<ユーザー名>` も作ります。共有 ADB に同名のユーザーがあると、引き継がずに VM の初期化が止まります（Apply は成功します。手順 6 のログで確かめます）。共有 ADB の ADMIN パスワードは、新規 ADB では「新規 ADB」の ADMIN パスワード、既存の ADB では `existing_adb_admin_password` を使います。主 Compute と同じく cloud-init で専用 VM に渡し、VM は初回起動で ADMIN として専用ユーザーを作った後、VM のファイルからは消します（インスタンスのメタデータには残ります）。
3. **パスワードの扱いを確かめます。** PAF 管理者パスワード・専用 DB パスワード・Auth Token・共有 ADB の ADMIN パスワード・Wallet は、専用 VM の cloud-init（インスタンスのメタデータの `user_data`）で渡します。このため、この VM を参照できる利用者は値を読めます。値は Resource Manager の変数と Terraform の state にも残ります。Vault は使いません（D-6379）。
4. **ネットワークを用意します。** 「PAF のネットワーク」で可用性ドメイン（既定は主 Compute と同じ）、VCN・サブネットを選び、「PAF の構成」の最後で SSH 公開鍵を指定します。配備者は既存のルート、DNS、セキュリティリスト、NSG を設定し、利用者から 443、管理者から 22、PAF から ADB への Wallet 用 1522、パッケージ配布元・選んだコンテナレジストリ・公開 IP の照会先（主 Compute と同じ `whatismyip.akamai.com`・`api.ipify.org`・`ifconfig.me`。公開 IP を持てるサブネットのとき）への HTTP/HTTPS を許可してください。異なる VCN を使う場合は VCN 間の疎通も必要です。stack はホストの firewalld に HTTPS を追加し、初回起動で root のファイルシステムをブートボリュームいっぱいに広げます（主 Compute と同じ）。podman の既定のネットワーク 10.88.0.0/16 と VCN・ADB の CIDR が重ならないようにしてください。
5. **IAM の準備は要りません。** 主 Compute と同じく、stack が PAF 専用の Wallet（専用のパスワード）を作って cloud-init で渡し、VM は ADB に直接接続します。stack は dynamic group・IAM policy を作りません（#6403）。Resource Manager の job は ADB に接続しないため、ADB がプライベート・エンドポイントでも Resource Manager private endpoint は要りません。
6. Plan で変更を確認して Apply します。Outputs の `paf_url` は公開 IP があれば公開 URL、なければプライベート IP の URL です。DB ユーザーの作成は専用 VM の初回起動で行うため、失敗しても Apply は成功します。`sudo journalctl -u paf -f` と `sudo podman logs paf` で初期化を確認します（失敗の理由が出て、45 秒ごとに再試行します。共有 ADB が ADMIN の資格を拒否したときは、ADMIN のロックを避けるため再試行せず、stack で ADMIN パスワードを直して Apply すると VM を置き換えて作り直します。パスワードが正しいまま拒否が解けたとき〔ADB 側で一時的に変えて戻したときなど〕は、VM で `sudo rm /var/lib/paf/admin-rejected` を実行すると再試行が始まります）。SSH ホスト鍵を照合した接続で `ssh opc@<PAFホスト> 'sudo cat /etc/paf/tls/ca.crt' > paf-ca.crt` を実行し、端末の信頼ストアに CA を登録します。初期化後、PAF 管理者ユーザーとパスワードでログインします。
7. 通常の再起動と変更のない Apply では同じ /mount とユーザーを再利用します。可用性ドメイン・サブネット・ホストイメージ・コンテナイメージ・ユーザー・パスワード（共有 ADB の ADMIN パスワードを含む）の変更などで専用 VM を置換する Apply では、新しい VM が初回起動で、前の VM の専用ディスクと 2 ユーザーの全オブジェクトを消してから作り直します。必要な内容を退避して Plan を承認してください。消す前に、ADMIN 内の専用台帳（`PO_<接尾辞>`）に記録した ADB・USER_ID・専用 profile を照合し、衝突や外部参照があれば止まります。共有 ADB、他スキーマの業務表、Suite・AIDP のデータは消しません。
8. **無効化しても DB ユーザーは ADB に残ります。** 不要なら ADMIN で次を実行して消します。接尾辞は ADMIN の `SELECT table_name FROM user_tables WHERE table_name LIKE 'PO\_%' ESCAPE '\'` で確かめます。同じユーザー名で再び有効にする前にも消してください（残っていると、新しい VM は所有を確認できずに止まります）。共有 ADB を別の ADB に変えたときも、前の ADB に同じものが残ります。

   ```sql
   DROP USER "AAI_RO_<ユーザー名>" CASCADE;
   DROP USER "<ユーザー名>" CASCADE;
   DROP PROFILE PF_<接尾辞>;
   DROP TABLE PO_<接尾辞> PURGE;
   ```

[Oracle の本番コンテナ](https://docs.oracle.com/en/database/oracle/agent-factory/26.10/paias/deploy-from-image.html)・[DB の準備](https://docs.oracle.com/en/database/oracle/agent-factory/26.10/paias/database-setup.html)。

## 製品ごとの入力と instance 上の構成

AI の設定（OCI 認証、OCI Enterprise AI、埋め込み / リランクなど）は stack では受け取りません。起動後に各アプリのシステム設定で行います。
stack は secret を cloud-init に埋め込んで `backend/.env` と共通 `platform/.env` を作るため、Resource Manager の stack・job 履歴・state は機密として扱ってください。

### 設定ファイル（#211）

Compute には `platform/.env` を 1 つと、製品ごとの `backend/.env` を置きます。cloud-init が `/u01/aipoc/props/`
（`platform.env`・`<製品>.backend.env`）に書き、各製品の `init_script.sh` がリポジトリへ配置します（0600）。

| ファイル | 内容 | 接頭辞 |
|---|---|---|
| `platform/.env` | 3製品共通の設定（ADB 接続・OCI の region / compartment・アップロード保存先・構成管理者 `PLATFORM_ADMIN_*`・サービス間 token の署名鍵 `PLATFORM_SERVICE_TOKEN_SECRET`・`PLATFORM_AUTH_COOKIE_SECURE`（`https_enabled` と同じ値）・時間帯 `PLATFORM_TIMEZONE`（`timezone` と同じ値。#3255）・ログインの Cookie 名 `PLATFORM_AUTH_SESSION_COOKIE_NAME` / `PLATFORM_AUTH_CSRF_COOKIE_NAME`）。1 台の Compute では 3 製品が同じファイルを読み書きする（システム設定画面の保存先）。既にあれば上書きしない | `PLATFORM_` |
| `<製品>/backend/.env` | その製品だけの設定 | `RAG_` / `NL2SQL_` / `AGENT_` |

`model-settings.json` は `platform/.env` と同じ場所の 1 つを 3 製品で共有し、アップロードの原本などのデータは製品ごとの
`/u01/data/production-ready-<製品>`（各製品の Settings の既定値）に置きます。3 製品のプロセスは同じユーザー `opc` で動きます
（共通の `platform/.env`・Wallet・`~/.oci/config` を画面から読み書きするため。#1316）。

変数名の規則と既存環境の移行は [AGENTS.md](../AGENTS.md) の「設定（`.env`）とデータベース object の命名」と各製品の配備ドキュメントを参照してください。

**画面で読み取り専用の値（#6301）**: 「システム設定 › データベース」の ADB OCID と、「Oracle AI Data Platform」の区画の値は、`platform/.env` が正本で、画面では変えられません（画面の欄の説明にも変数の名前は出しません。ADB OCID が未設定のときだけ、警告に変数の名前が出ます）。変えるときは、Compute の repo の `platform/.env` の次の変数を直し、`sudo -n ./platform/deploy/suite-restart.sh` で反映します（backend は起動のときに読みます）。

| 画面の欄 | 変数 |
|---|---|
| Autonomous Database 管理 › ADB OCID | `PLATFORM_ORACLE_ADB_OCID`（stack が書く） |
| Oracle AI Data Platform › URL / OCID / リージョン / ユーザー名 | `PLATFORM_AIDP_URL` / `PLATFORM_AIDP_OCID` / `PLATFORM_AIDP_REGION` / `PLATFORM_AIDP_DB_USER`（上の「Oracle AI Data Platform」の「配備済みの環境で使うとき」） |

画面からアップロードした OCI 認証の秘密鍵は `opc` の `~/.oci/oci_api_key.pem`、Wallet は `platform/.env` の `PLATFORM_ORACLE_WALLET_DIR` の場所に置かれます（保存先の path は画面に出しません）。

**LLM の出力の上限（#1719）**: 出力の上限は「システム設定 › モデル」の登録モデルごとの「出力の上限（tokens）」（既定 32768、入力の上限以下）です。
#1719 より前の共通の上限（`llm_max_output_tokens`。既定 1200）は読み捨て、`PLATFORM_OCI_ENTERPRISE_AI_LLM_MAX_OUTPUT_TOKENS` /
`_VLM_MAX_OUTPUT_TOKENS` も読みません。既存の環境を更新したら、システム設定 › モデル で各モデルの出力の上限が 32768（以上・入力の上限以下）
になっていることを確かめて「登録モデル: 保存」で保存し直してください（`model-settings.json` が version 6 になります）。推論のあるモデルは推論の
token も出力の上限に数えるため、1200 のような小さい値ではコメント管理・回答前の確認などの Structured Outputs が未完了になります。

### RAG（`deploy_rag`）

RAG は NL2SQL / Agent と同じく、Docker を使わずネイティブ（uv の venv + systemd + Nginx）で動かします（#286）。
文書の前処理と解析は、依存が大きく異なるためサービスごとに uv の venv を分け、それぞれを systemd の unit にします。
詳細は [rag/docs/deployment.md](../rag/docs/deployment.md)、既存環境（Docker Compose で配備した Compute）からの移行は [rag/docs/deployment/updates/286-docker-compose-to-native.md](../rag/docs/deployment/updates/286-docker-compose-to-native.md) を参照してください。

- ログイン: 共通認証（`PLATFORM_AUTH_MODE=authenticated`。#214）。最初は構成管理者 `system_admin`（`app_admin_login_user_password`）でログインし、
  「ユーザーとロール」でユーザーとロールを作り、「セキュリティ設定 > 権限管理」でロールごとのメニュー・検索・回答プロファイル・ナレッジベースを設定します。
  Cookie を HTTPS 限定にするか（`PLATFORM_AUTH_COOKIE_SECURE`）は `https_enabled` から決まります。`RAG_AUDIT_CONTEXT_HASH_SALT` は instance 上で生成します。
- 前処理 4 つと CPU の parser を配備します（出力 `rag_services`）。GPU の parser（Dots.OCR）は含めず、
  起動後に「取込・検索・回答設定 > 文書解析」で外部 API として指定します。音声・動画のファイルは取り込みません。

  | service | 既定 | 入力 |
  |---|---|---|
  | `parser-docling` | 常に配備 | 既定の解析エンジン（`RAG_PARSER_ADAPTER_BACKEND=docling`。PDF と画像。#286） |
  | `parser-unstructured` | 配備する（#1559。文書解析の設定でも有効にする: `RAG_PARSER_UNSTRUCTURED_ENABLED`） | なし（入力 `rag_enable_parser_unstructured` は既定 true のまま画面に出しません。テキスト・HTML・Office・メールなど Docling が扱えない形式を、処理レシピで Unstructured を選んで取り込みます） |
  | `parser-structured-records-jsonl` | 常に配備（#2457） | 構造化レコード JSONL の解析エンジン（`RAG_PARSER_ADAPTER_BACKEND=structured_records_jsonl`。ファイル準備の CSV→JSON・Excel→JSON が作る構造化レコードの JSONL）。Excel・CSV の形式別の既定が使います（文書解析の既定か処理レシピの使用エンジンでも選べます）。CSV / Excel の前処理と同じく、初めて配備したときに起動します |
  | `parser-xml-tree-json` | 常に配備・既定は停止（#2453） | XML ツリー JSON の解析エンジン（`RAG_PARSER_ADAPTER_BACKEND=xml_tree_json`。対応する形の `.json`）。文書解析の既定か処理レシピの使用エンジンで選んだときだけ使います（#2042）。初めて配備しても起動しないので、使うときは「運用設定 > サービス管理」で起動します |

  Docling を配備するかを選ぶ入力（以前の `rag_enable_parser_docling`）は廃止しました（Docling は既定の解析エンジンのため常に配備します）。
  Marker の parser（`parser-marker`）と入力 `rag_enable_parser_marker` は削除しました（#270）。
  OCI Generative AI（Vision）の parser（`parser-oci-genai-vision`）と GPU の ASR の parser（`parser-asr`）、前処理の
  スキャン画像の補正（`preprocess-image-enhance`）と URL→Markdown（`preprocess-url-to-markdown`）は削除しました（#2042）。
  前処理の「PDF を画像として読み直す」（`preprocess-pdf-to-page-images`）も削除しました（#3347。スキャンの PDF は Docling が OCR で読みます）。
  取込時の「PIIマスク」（`preprocess-pii-redact`）と、その spaCy の日本語モデルの取得も削除しました（#3358）。
  OCI Document Understanding の parser（`parser-oci-document-understanding`）と入力 `rag_enable_oci_cloud_parsers` は削除しました（#6263。
  以前の配備で入れた unit は、再配備で止めて〔`disable --now`〕消し、sudoers からも外します。既存の stack に残った入力の値は使いません）。既存の Compute は
  `sudo platform/deploy/suite-update.sh` の再配備で `parser-structured-records-jsonl`（起動します）と `parser-xml-tree-json`（起動はしません）の unit が入り、削除したサービスの unit は止めて消されます
  （以前の stack が書いた `/u01/aipoc/props/rag_services.txt` も今の一覧に書き戻します）。

- 前処理 / parser の起動 / 停止は「運用設定 > サービス管理」画面から行えます（`RAG_SERVICE_CONTROL_ENABLED=true`）。backend の実行ユーザーには、
  配備した前処理 / parser の unit の `systemctl enable --now / disable --now / restart` と `journalctl -u <unit>` を
  sudoers（`/etc/sudoers.d/production-ready-rag-services`）で許可します。利用者が最後に操作した起動 / 停止の状態は、再起動・再配備でも保たれます
  （初めて配備する unit は起動します。既定は停止の `parser-xml-tree-json` は起動しません）。
- RAG も NL2SQL / Agent と同じユーザー `opc` で動きます（#1316・#1611）。

| 項目 | 値 |
|---|---|
| backend | `production-ready-rag-backend.service`（`127.0.0.1:8000`）と `production-ready-rag-ingestion-worker.service`。Nginx が `/rag/` で `frontend/dist` を配信し `/rag/api/` を proxy |
| 前処理 / parser | `production-ready-rag-<service>.service`（`rag/services/*/*/.venv`、`127.0.0.1:18010〜18023`） |
| 実行ユーザー | `opc`（1 台の Compute。#1316・#1611） |
| 設定 | `/u01/aipoc/no.1-production-ready-suite/rag/backend/.env` と `platform/.env`（`0600`） |
| ログ | `/var/log/rag-init.log`、`sudo journalctl -u production-ready-rag-backend.service -f` |

```bash
sudo tail -f /var/log/rag-init.log
systemctl list-units --all 'production-ready-rag-*'
# RAG の system schema の初期化（冪等）を手動で再実行する
cd /u01/aipoc/no.1-production-ready-suite/rag/backend
sudo -u opc .venv/bin/python -m app.rag.system_schema_cli initialize
sudo systemctl restart production-ready-rag-backend.service
```

### NL2SQL（`deploy_nl2sql`）

- ログイン: 構成管理者 `SYSTEM_ADMIN`（ユーザー ID は `system_admin` 固定、RAG と共通）。`app_admin_login_user_password`（12〜30 文字、`admin` と `"` を含まない）。
- Deep Data Security: `nl2sql_oracle_deepsec_enabled`（既定 `false`。使う環境だけがオンにします。#1707）。オンの場合は `nl2sql_oracle_deepsec_data_user_password` が必要です。
  配備した後に「セキュリティ設定 > Deep Data Security」で DATA USER のパスワードを保存しても有効になります（`backend/.env` に `NL2SQL_ORACLE_DEEPSEC_ENABLED=true` を書きます）。
- Nginx + systemd に直接配備します（Docker は使いません）。backend は `127.0.0.1:8010`（ローカルの開発と同じ。#1316 で 8000 から変えた）。
- instance 上の構成・更新手順・障害対応は [nl2sql/docs/compute-operations.md](../nl2sql/docs/compute-operations.md) を参照してください。

### Agent Control Plane（`deploy_agent`）

- ログイン: 共通認証（`PLATFORM_AUTH_MODE=authenticated`。#215）。最初は構成管理者 `system_admin`（`app_admin_login_user_password`。RAG / NL2SQL と共通）で
  ログインし、「ユーザーとロール」でユーザーとロールを作り、「セキュリティ設定 > 権限管理」でロールごとのメニュー・実行 / 承認 / 監査 / 管理の権限・
  エージェントを設定します（検索・回答プロファイルは RAG の権限管理）。`init_script.sh` が `python -m app.cli.agent_system_schema --initialize` で認証・権限のテーブルを作ります。
  Nginx の Basic 認証は廃止しました。
  Cookie を HTTPS 限定にするか（`PLATFORM_AUTH_COOKIE_SECURE`）は `https_enabled` から決まります。
  Cookie のないリクエストは 401 です（header / JWT の認可は #750 で削除。[agent/docs/security-rbac.md](../agent/docs/security-rbac.md)）。
- RAG / NL2SQL との連携（#233）: 同じ stack で RAG / NL2SQL も配備すると、Agent の `backend/.env` に
  `AGENT_EXTERNAL_RAG_MCP_URL` / `AGENT_EXTERNAL_NL2SQL_MCP_URL`（同じ Compute の backend を直接呼ぶ `http://127.0.0.1:8000/api/mcp` /
  `http://127.0.0.1:8010/api/mcp`。Nginx を通さない。#1316）を書きます。
  これは Agent の「MCP 接続」の `rag` / `nl2sql` の初期値です（#757）。配備しなかった製品の URL は空で、後から画面の「MCP 接続」で設定できます。Agent は Run を作った利用者として
  呼び、認証は共通 `.env` の `PLATFORM_SERVICE_TOKEN_SECRET`（stack が生成して全 Compute に同じ値を配る）で署名した短命の token です。
  あわせて `AGENT_EXTERNAL_RAG_PUBLIC_URL=/rag` を書きます。Agent の画面で RAG の図の根拠・根拠の原文を開く短命の URL（#1311・#2389）を、
  同じ origin の `/rag` の下（Nginx が `/rag/api/` を RAG の backend へ渡す）に付け替えます（#1316）。
- Agent の実行は Control Plane の組み込み Runtime（OpenAI Agents SDK と OCI Enterprise AI の Responses API。#754）。外部の Runtime と Docker は使いません。
  モデルは「システム設定 > モデル」の OCI Enterprise AI の接続と既定のテキストモデルです。
- Runtime 状態（Run・業務 Agent）と画面で変えた定義（Skill・MCP 接続・ツール権限）は Oracle に保存します（`oracle_checkpoint`。接続は共通の `PLATFORM_ORACLE_*`、table は `init_script.sh` の `agent_system_schema --initialize` が作成。#764）。旧 `AGENT_RUNTIME_ORACLE_*` は書きません。gunicorn は 1 worker、dispatcher は `in_process` に固定します。

| 項目 | 値 |
|---|---|
| backend | `production-ready-agent-backend.service`（`127.0.0.1:8020`、1 worker） |
| 設定 | `/u01/aipoc/no.1-production-ready-suite/agent/backend/.env` |
| データ | `/u01/data/production-ready-agent`（model 設定、Binding、Artifact） |
| ログ | `/var/log/agent-init.log`、`journalctl -u production-ready-agent-backend` |

```bash
sudo tail -f /var/log/agent-init.log
sudo journalctl -u production-ready-agent-backend -f
curl -i http://127.0.0.1:8020/api/health
# システムテーブル（認証・権限）の作成・更新（冪等）を手動で再実行する。画面の 運用設定 > システムテーブル でもできる
cd /u01/aipoc/no.1-production-ready-suite/agent/backend && sudo -u opc /usr/local/bin/uv run python -m app.cli.agent_system_schema --initialize
```

既存の Agent の環境を更新する手順（共通 `.env` の確認・システムテーブルの作成・更新・データを消す migration の承認）は [agent/docs/security-rbac.md §8](../agent/docs/security-rbac.md#8-既存環境の更新手順215) を参照してください。

### Agent の sandbox 用 project を手動で用意する（#5132）

sandbox 用の OCI Generative AI project と IAM policy は、必要な環境だけ OCI コンソールで作成・設定します。
Terraform による自動作成は行いません。project を作るだけでは Agent のコード実行は有効になりません。
下の準備の後に、管理者が Agent の「実行環境」の画面の Sandbox のカードで、project の OCID とリージョンを入れてオンにします（#5128。既定はオフ）。

1. OCI コンソールで sandbox の[対応リージョン](https://docs.oracle.com/en-us/iaas/Content/generative-ai/sandbox-regions.htm)
   （例: `ap-osaka-1`）を選び、Generative AI の project 一覧から作成を開きます。東京は現在対応していません。
   sandbox は project と同じリージョンを使います。モデルの接続先と別の project でもかまいません。
2. [project の作成](https://docs.oracle.com/en-us/iaas/Content/generative-ai/create-project.htm)の
   「Sandbox configuration」で「Enable sandboxes in this project」を有効にします。
   Networking mode は `Managed`、Network policy mode は `DENY_ALL` を選びます。
   外部接続が必要な場合だけ、[ネットワークの設定](https://docs.oracle.com/en-us/iaas/Content/generative-ai/sandbox-networking.htm)に沿って
   宛先を限定した `ALLOW` を使います。warm pool は任意です。
3. 作成して `ACTIVE` になるまで待ち、project の OCID・リージョン・compartment を控えます。
   sandbox は一度有効にすると無効に戻せません。永続化の有無と Custom networking の構成は有効化後に変更できないため、事前に決めます。
4. [sandbox の IAM 権限](https://docs.oracle.com/en-us/iaas/Content/generative-ai/sandbox-permissions.htm)を設定します。
   project を作成・設定する管理者には `manage generative-ai-project` が必要です。
   実行する Compute の主体には、対象 compartment に対して次の権限を付けます（管理者の権限とは別です）。

   | 認証（`PLATFORM_OCI_AUTH_MODE`） | policy の例 |
   |---|---|
   | `config_file`（API キーのユーザー） | `Allow group <group> to manage generative-ai-sandbox in compartment <compartment>` と `Allow group <group> to read generative-ai-project in compartment <compartment>` |
   | `instance_principal` | Compute を含む dynamic group に `Allow dynamic-group <dynamic-group> to manage generative-ai-sandbox in compartment <compartment>` と `Allow dynamic-group <dynamic-group> to read generative-ai-project in compartment <compartment>` |

   共通の OCI 認証は「システム設定 > OCI 認証」で設定します。Agent の Sandbox は `config_file`（API キー）で確かめています。
   `instance_principal` は対応していません。
   sandbox 内のコードの resource principal には、既定で追加の権限を与えません。
   既存の条件なしの `any-user` policy が sandbox の主体にも権限を与えていないか確認します。
   OCI サービスへのアクセスが必要な場合だけ、`request.principal.type='generativeaisandbox'` と
   `request.principal.project_id`、対象リソースの条件で絞ります。権限の異なる処理は project を分けます。
5. OCI 側だけ先に確認する場合は、公式の[作成・実行の手順](https://docs.oracle.com/en-us/iaas/Content/generative-ai/create-sandbox.htm)に沿い、
   CLI / SDK から短命の sandbox を作成し、合成の入力でコマンド実行と停止を確認します。
6. Agent の「実行環境」の Sandbox のカードで状態を確かめ、スキル「コマンドの実行」を付けた業務 Agent に計算を頼んで、承認と実行を確認します。

project と policy は Terraform state の管理外です。stack の更新・削除では変更・削除されないため、不要になったときは手動で片付けます。

### Compute・Nginx・HTTPS（3 製品で共通。#1316）

主 Compute、踏み台、PAF はインスタンス・メタデータの取得に IMDSv2 だけを許可します。
既存環境では、更新前に [OCI の移行手順](https://docs.oracle.com/en-us/iaas/Content/Compute/Tasks/gettingmetadata.htm) に従い、
イメージ、エージェント、追加したスクリプトの対応を確認し、`InstanceMetadataRequests` メトリックで IMDSv1 の利用状況を調べてください。
旧版への依存を解消してから、更新したスタックの plan で対象と差分を確認し、適用後に各インスタンスの設定を確認します。
アプリケーションの更新だけでは既存の Compute の設定は変わりません。


- 3 製品を入れる Compute は 1 台です（bastion の Compute は別。下の「bastion の Compute」）。既定は **4 OCPU / 32 GB / boot volume 200 GB**。RAG の CPU の parser（Docling）が最も多く使うので、
  文書の取込が多いときは OCPU とメモリを上げてください。
- root の filesystem（`/`）は、最初の起動で boot volume いっぱいに広げます（#1984）。Oracle Linux 9 の image の root（LVM の
  `ocivolume-root`）は boot volume を大きくしても image の大きさ（約 30 GB）のままで、3 製品の Python の環境・RAG の parser・
  LibreOffice が入りきらないためです。cloud-init の `bootcmd` が package と配備の前に `/usr/libexec/oci-growfs -y` を実行し
  （無ければ `oci-utils` を入れる）、`suite-init.sh` も最初に同じことをして `/` の空きを log に出します（空きが 30 GB 未満なら警告）。
  この変更の前に作った Compute で `df -h /` が 30 GB のまま満杯なら、`sudo /usr/libexec/oci-growfs -y` で広げてから
  `sudo .../platform/deploy/suite-restart.sh` で配備をやり直してください。
- Nginx は 1 つの site（`/etc/nginx/conf.d/production-ready-suite.conf`。`platform/deploy/suite-nginx.sh` が生成）で、製品を path の prefix で分けます。
  `/etc/nginx/nginx.conf` は、package の既定の server（port 80）を外したもの（`platform/templates/nginx/nginx.conf`）に置き換えます。

  | path | 内容 |
  |---|---|
  | `/rag/` `/nl2sql/` `/agent/` | 各製品の frontend（`FRONTEND_BASE_PATH=/<製品>/` で build した dist）。画面の URL は `index.html` に返す |
  | `/<製品>/api/...` | 製品の prefix だけを外して各 backend（`127.0.0.1:8000` / `8010` / `8020`）へ。SSE・MCP・ログインの上限（#1173）も今までと同じ。待ち時間は既定 600 秒（SSE は heartbeat）、LLM を同期で呼ぶ API は RAG 1260 秒・NL2SQL 2460 秒・Agent の `tools/invoke` 1560 秒。本文の上限は各製品の `<製品>_MAX_UPLOAD_BYTES` + 10 MiB（既定は NL2SQL 210M、RAG・Agent 110M）。値の根拠は `platform/deploy/suite-nginx.sh`（#1597） |
  | `/<製品>/health` | backend の `/api/health` |
  | `/` | `/agent/` へ 302（Agent を配備しないときは、最初に配備した製品へ） |
  | `/platform/ca.crt` | 自作の Root CA の証明書（HTTPS が on のときだけ）。`/platform/` は platform（共通基盤）が配る共有の内容のために予約し、ほかの path は 404 |

- **HTTPS（`https_enabled`、既定 on）**: Nginx が `https_port`（既定 443）だけで TLS 1.2 / 1.3 を受けます。`http_port`（既定 80）は
  firewalld でも開けず、Nginx も listen しません（`http://` から https への転送もしません。#1638）。HSTS は付けません（IP の証明書のため）。
  off にすると `http_port` の HTTP だけで配信します。フォームには on なら `https_port`、off なら `http_port` が出ます。
  以前の配備（`http_port` も開けて https へ転送していた版）は、`suite-restart.sh` / `suite-update.sh` の再配備で firewalld に残った
  `http_port` を閉じます（`firewall-cmd --permanent --remove-port=<http_port>/tcp`。`/var/log/suite-init.log` に出ます）。
  既定でない port は output の URL に付きます（例 `https://<IP>:8443/rag/`）。
- **使えない port**: SSH（22）・よく使われる service（25 / 53 / 111 / 1521 / 1522 / 3306 / 5432 / 6379 / 9090）・Compute の中で製品が使う port
  （frontend の開発・プレビューの 3000 / 3001 / 3002、backend の 8000 / 8010 / 8020、RAG の前処理 / parser の 18000〜18099）と、1〜65535 の外。一覧は `terraform/stack/locals.tf` の
  `reserved_ports` / `reserved_port_ranges`（apply の precondition）と `platform/deploy/suite-nginx.sh` の `SUITE_RESERVED_PORTS` /
  `SUITE_RESERVED_PORT_RANGES`（手で配備したときも先に失敗する）が同じ値を持ち、`verify_stack_contract.py` が照合します。
  - 証明書は初回の起動で Compute の中で作ります（`platform/deploy/suite-tls.sh`）。発行者などは固定で、stack の入力にはしません。

    | | subject | 鍵・有効期間 |
    |---|---|---|
    | Root CA | `C=JP, ST=Tokyo, L=Minato-ku, O=Oracle, OU=Production Ready Suite, CN=Production Ready Root CA` | RSA 3072・SHA-256・3650 日 |
    | サーバー | `C=JP, ST=Tokyo, L=Minato-ku, O=Oracle, OU=Production Ready Suite, CN=<公開 IP>`、SAN = 公開 IP + private IP | RSA 3072・SHA-256・397 日 |

  - CA の秘密鍵は `/u01/aipoc/ssl/ca.key`（root の 0600）で、Compute の外へは出しません。利用者には CA の証明書（`/platform/ca.crt`）だけを配ります。
    各製品の「システム設定 > 外観と証明書」の「HTTPS の証明書」から、ダウンロードと端末への取り込み方を確認できます。
  - 逆向き（Suite の backend が、自己署名・私有 CA の証明書を使う接続先〔A2A・MCP・モデル〕へ接続する）は、system_admin が
    「システム設定 > 外観と証明書」の「信頼する CA 証明書」で接続先の CA を登録します（#6469。保存は `/u01/aipoc/trusted-ca`。再起動は不要）。
  - 公開 IP は OCI の instance metadata に無いため、Compute に公開 IP があるときだけ外部のサービス（`http://whatismyip.akamai.com/`、`https://api.ipify.org`、`https://ifconfig.me/ip` の順で、IPv4 が取得できるまで）に
    送信元の IP を問い合わせます。分からないときは private IP だけの証明書を作り、`/var/log/suite-init.log` に警告を出します。
    公開 IP を指定して作り直す: `sudo bash /u01/aipoc/no.1-production-ready-suite/platform/deploy/suite-tls.sh renew --public-ip <公開 IP>`
  - **公開の URL（`PLATFORM_PUBLIC_BASE_URL`。#1870）**: suite-init.sh は製品の配備の前に、上と同じ決め方の公開 IP（無ければ private IP）と
    公開の port（HTTPS が on なら `https_port`、off なら `http_port`。既定の 443 / 80 は付けない）から `https://<公開 IP>[:<port>]` を作り、
    `platform/.env`（初回は props の `platform.env` から写す）の `PLATFORM_PUBLIC_BASE_URL` に書きます（再配備のたびに書き直す）。
    API キーの画面の接続先に「公開の URL（OCI）」として出ます（[platform/docs/mcp-api-keys.md](../platform/docs/mcp-api-keys.md)）。
    公開 IP が変わったら、`platform/.env` を直して 3 製品を再起動するか（`suite-restart.sh`）、`suite-update.sh` で再配備します。
  - サーバー証明書は、期限の 30 日前から timer（`production-ready-suite-tls-renew.timer`、毎日）が作り直して Nginx を reload します。CA は作り直しません。
    状態は `sudo bash .../platform/deploy/suite-tls.sh status` で確認します。
- **subnet の security list または NSG**（stack の外で管理。stack は ingress の規則・NSG を作りません。#259）で、利用者の端末からの
  TCP `https_port`（HTTPS が off なら `http_port`）だけを許可してください（HTTPS が on のとき `http_port` は Compute で使いません）。
  SSH の 22 と ADB への 1522 を含む規則の一覧は直下の [README.md](../README.md#配備の前に-vcn-の-security-list) にあります。
  Compute の OS の firewall（firewalld）は suite-init.sh が選んだ port を開けます（`firewall-cmd --permanent --add-port=<port>/tcp`）。製品間の通信（Agent → RAG / NL2SQL の MCP）は同じ Compute の
  127.0.0.1 なので、security list は要りません。
- ログインのセッションは 3 製品で共通です（#1565。下の「ログインのセッションの共有（#1565）」）。`/`（Agent、無ければ最初の製品）を含め、
  どの製品の `/login` でログインしても全製品を使えます。
- Docling のモデル取得は、RapidOCR の ONNX／Torch と版面・表などの Hugging Face モデルを、公式 registry の SHA-256／取得版の ETag と照合します。不一致は対象モデルだけ再取得し、検証成功後に原子的に置き換えます。取得・検証の失敗は配備ログに残します。既存環境の復旧コマンドは [Docling の手順](../rag/services/parsers/docling/README.md#ocr-モデルの検証と復旧)を参照してください。
- Wallet は `/u01/aipoc/wallet`、ログは `/var/log/cloud-init-custom.log`（bootstrap）・`/var/log/suite-init.log`（全体）・`/var/log/<製品>-init.log`。
- apply 後の output に、`application_url`（`/`）、製品ごとの URL（`rag_application_url` など。配備しなかった製品は表示されない）、
  `ca_certificate_url`（HTTPS のとき）、`ssh_to_instance`、bastion を作ったときは `bastion_vnc_address`・`ssh_to_bastion` が出ます。

#### bastion の Compute（任意。#2670）

- フォームの「Bastion Compute」（`bastion_enabled`、既定 off）をオンにすると、Suite の Compute とは別に bastion の Compute を 1 台作ります
  （`terraform/stack/bastion.tf`）。3 製品は入れません。private subnet の Compute の画面や、プライベート・エンドポイントの ADB に、
  GUI のブラウザ・SQL の道具で届くための踏み台です。
- 既定は **2 OCPU / 16 GB / boot volume 100 GB / 10 VPUs/GB**（`bastion_flex_shape_ocpus` / `bastion_flex_shape_memory` /
  `bastion_boot_volume_size` / `bastion_boot_volume_vpus`）。shape（`bastion_shape`）・image（Oracle Linux 9 の `bastion_image_source_id`）・
  SSH キー（`bastion_ssh_authorized_keys`）は bastion 専用に設定します。主 Compute からの継承はしません。
  shape は独立した既定の E5 Flex、image は大阪の x86 Oracle Linux 9 です。image の候補は大阪・東京・Chicago の順です。
  コンパートメントは先頭の `compartment_ocid`（Suite の配備先）を継承し、別途選択しません。
  AD・VCN・subnet の候補も同じコンパートメントで絞り込み、`bastion_availability_domain` / `bastion_vcn_id` / `bastion_subnet_id` で指定します。
  bastion を有効にした場合は配置先・subnet と SSH 公開キーを入力してください。未指定のままでは plan が失敗します。
  以前の入力で主 Compute の値を継承していた stack も、次の更新前に bastion 専用の値を明示してください。
  公開 IP は subnet から自動で決めます（public subnet なら付ける）。
- 最初の起動で cloud-init（`terraform/stack/cloud_init/bastion.sh`）が、root の filesystem を広げ、GNOME（「Server with GUI」）・TigerVNC
  （display `:1` = TCP `5901`、ユーザー `opc`）・Google Chrome（Google の dnf repository。署名を確かめて入れる）・日本語の font を入れ、
  firewalld で `5901` を開けます。再起動のたびに `ensure-vnc.service` が VNC の起動と firewalld の `5901` を確かめます。
  ログは `/var/log/bastion-init.log`。GNOME の package が多いため、使えるまで 10〜20 分ほどかかります。
- VNC のパスワードはフォームの `bastion_vnc_password`（ちょうど 8 文字。TigerVNC は先頭の 8 文字だけを使うため、それより長い値は受けない）で、instance metadata
  （`bastion_vnc_password_b64`）で渡します。スクリプトには書きません。値は Terraform の state と instance metadata に残ります。
- apply 後の output に `bastion_vnc_address`（`<IP>:5901`）と `ssh_to_bastion` が出ます。VNC のクライアントで `<IP>:5901` に接続します。
  5901 を開けたくないときは、SSH の port forward（`ssh -L 5901:localhost:5901 opc@<bastion の IP>`）で `localhost:5901` に接続します。
- **security list**（stack は規則を作りません。#259）に、次の ingress（ステートフル・TCP）を足してください。直下の
  [README.md](../README.md#配備の前に-vcn-の-security-list) の表にもあります。

  | 足す security list | 送信元 CIDR | 宛先の port（TCP） | 用途 |
  |---|---|---|---|
  | bastion の subnet | 管理者の端末の CIDR（`0.0.0.0/0` にしない。VNC の認証はパスワードだけ） | `22`・`5901` | bastion への SSH と VNC |
  | Compute の subnet | bastion の subnet の CIDR | 公開の port（`https_port`、既定 `443`。HTTPS が off なら `http_port`）・`22` | bastion の Chrome から 3 製品の画面、bastion から Compute への SSH |
  | ADB のプライベート・エンドポイントの subnet | bastion の subnet の CIDR | `1522` | bastion から ADB への接続 |

  - bastion と Compute（または ADB）が同じ subnet でも、その subnet の security list に「送信元 = その subnet 自身の CIDR」の規則が要ります。
  - ADB が「許可された IP および VCN 限定のセキュア・アクセス」（ACL）なら、security list ではなく ADB の ACL で bastion の subnet（または VCN）を許可します。
  - egress: bastion は dnf と Google Chrome の取得（`dl.google.com`）で外部へ HTTPS で出ます。private subnet なら NAT gateway の経路を用意します。
  - Suite の Compute の HTTPS の証明書は自作の CA なので、bastion の Chrome で警告を消すには `ca_certificate_url` の CA を Chrome に取り込みます。

#### Compute の OS（Oracle Linux 9。#1611）

| 項目 | Oracle Linux 9 の Compute |
|---|---|
| 時間帯 | stack の `timezone`（`UTC`〔既定〕か `Asia/Tokyo`。値は OCI と同じ IANA の地域名。#3255・#3274）。配備した後は `platform/.env` の `PLATFORM_TIMEZONE` に任意の IANA の地域名を書ける（`suite-restart.sh` で OS にも反映）。cloud-init の `timezone` と、`suite-init.sh` の `configure_timezone`（`platform/.env` の `PLATFORM_TIMEZONE` を `timedatectl set-timezone` で。同じなら変えない。再配備でも効く）が合わせる。不正な値は配備の最初で失敗する。時刻の保存は UTC のまま |
| ログイン・実行ユーザー | `opc`（`ssh opc@<IP>`。3 製品のプロセスと repository の所有者。sudo は OCI の image の設定のまま無制限） |
| package | `dnf`。BaseOS / AppStream だけを使い、EPEL・CodeReady Builder は有効にしない。Nginx は module `nginx:1.24`、Node.js は module `nodejs:24`（入らなければ公式の tarball を SHASUMS256 で確かめて `/usr/local/lib/nodejs`）。Python は今までどおり uv の `uv python install 3.12` |
| Nginx | site は `/etc/nginx/conf.d/production-ready-suite.conf`。worker のユーザーは `nginx`、ログは `/var/log/nginx/production-ready-<製品>-*.log` |
| firewall | `firewalld`。HTTPS が on なら `https_port` だけ、off なら `http_port` だけを `--permanent` で開ける（on のときに `http_port` が開いていれば閉じる。#1638） |
| SELinux | enforcing のまま（無効にしない）。`suite-init.sh` の `configure_selinux` が次を設定する |
| RAG の前処理 / parser の OS の依存 | LibreOffice（`libreoffice-core` / `-writer` / `-impress` / `-calc`、AppStream の 7.1）・`google-noto-sans-cjk-ttc-fonts` / `google-noto-serif-cjk-ttc-fonts`・`poppler-utils`・`tesseract` / `tesseract-langpack-eng` / `tesseract-langpack-jpn` |
| Agent の PDF のファイルの作成（`pdf_create`）と透かし（`pdf_edit`）の OS の依存 | LibreOffice（`libreoffice-core` / `-writer` / `-impress`）・`google-noto-sans-cjk-ttc-fonts`。RAG と同じ package で、Agent だけの配備では Agent が入れる（約 480 MB。#7197・#7198） |

SELinux の設定（`semanage` は `policycoreutils-python-utils`）:

- `semanage fcontext -a -t usr_t '/u01/aipoc/no.1-production-ready-suite(/.*)?'` と `restorecon -R`: systemd（`init_t`）は `/u01` の既定の
  `default_t` のファイルを実行も読みもできないため、repository を `usr_t` にする（RAG の unit の `.venv/bin/gunicorn` と `EnvironmentFile`）。
  新しく作るファイル（venv・`node_modules`・`git pull` の分）は親の `usr_t` を受け継ぐ。
- `semanage fcontext -a -t httpd_sys_content_t '<repository>/<製品>/frontend/dist(/.*)?'`: Nginx が配信する dist。build の後に `restorecon -R`。
- `semanage fcontext -a -t cert_t '/u01/aipoc/ssl(/.*)?'`: Nginx が読む証明書と鍵（`/platform/ca.crt` も）。
- `setsebool -P httpd_can_network_connect 1`: Nginx から `127.0.0.1` の各製品の backend への proxy。
- `restorecon -v /usr/local/bin/uv /usr/local/bin/uvx`（各製品の `init_script.sh` の `install_uv`。#1642）: uv の installer は一時の場所から
  移すため `bin_t` にならず、systemd が NL2SQL / Agent の unit の `ExecStart=/usr/local/bin/uv` を実行できない（`status=203/EXEC`）。
  suite-v0.1.3 までの Compute は、`sudo restorecon -v /usr/local/bin/uv /usr/local/bin/uvx` の後、systemd の自動の再起動で起動する。
- 公開する port（HTTPS が on なら `https_port`、off なら `http_port`）が 80 / 443 以外なら `semanage port -a -t http_port_t -p tcp <port>`。
- Ubuntu で配備した Compute は更新しません。Oracle Linux 9 にするには stack を apply して Compute を作り直してください（データの正本は ADB。
  Compute の中だけにあるものは下の「製品ごとの Compute の stack からの更新」と同じく引き継がれません）。

#### 製品ごとの Compute の stack からの更新（#1316）

- 製品ごとの Compute（`oci_core_instance.product` / `oci_core_instance.agent`）は、apply で削除され、1 台の Compute（`oci_core_instance.suite`）が作られます。
  データの正本は ADB なので、DB のデータ（ユーザー・ロール・各製品のテーブル）はそのまま使えます。
- Compute の中だけにあるもの（アップロードの原本などのローカルの保存、画面で変えた `platform/.env` / `model-settings.json` の値、`~/.oci/config`）は
  引き継がれません。必要なら apply の前に退避し、新しい Compute で各製品の「システム設定」から設定し直してください（data migration の仕組みは持ちません）。
- 入力の変更: `application_port`・`<製品>_instance_*`・`rag_app_auth_cookie_secure` / `nl2sql_app_auth_cookie_secure` / `agent_app_auth_cookie_secure` は
  廃止し、`instance_display_name`・`instance_flex_shape_ocpus` / `_memory`・`instance_boot_volume_size`・`https_enabled`・`http_port`・`https_port` を足しました。
- 製品の `init_script.sh` を単独で実行する配備（製品ごとの Nginx の site）はやめました（3 製品はこの suite でセットで配備します）。
- URL が `http://<製品ごとの IP>/` から `https://<IP>/<製品>/` に変わります。ブックマークを更新してください。

### 配備した後の更新と再起動（#1566・#1577）

| スクリプト（`platform/deploy/`） | 実行 | 内容 |
|---|---|---|
| `suite-pull.sh` | opc か `sudo` | repository の所有者（opc）で `origin/main` を取得し、`main` を付け替える（clone は depth 1）。追跡ファイルに変更があれば中止し、未追跡のファイルは保つ。取得だけで、build・再起動はしない |
| `suite-restart.sh` | `sudo` | 最初に ADB が止まっていれば起動して `AVAILABLE` を待つ（下の「ADB の自動の起動」。`--status` を除く。起動できなくても続ける）。既定: 今のコードから build して再配備する（`suite-init.sh` の再実行。依存の同期・共有 UI と各製品の frontend の build・DB の初期化と migration・systemd・Nginx・再起動）。最後に配備全体を確かめる（下の「配備が正常かの確認」）。`--no-build` は build せずに、有効（enabled）な `production-ready-*` の service と Nginx だけを再起動する。`--status` は再起動せず、確認だけを 1 回行う |
| `suite-update.sh` | `sudo` | `suite-pull.sh` で取得し、取得した新しい `suite-restart.sh`（既定）を実行する |

- `suite-init.sh` は props（Resource Manager の入力）から、各製品の `backend/.env` を作り直す。
  - そのため `suite-restart.sh` は、build の前に今の `backend/.env` を `/u01/aipoc/props/<製品>.backend.env` へ写す（画面で保存した値を保つ）。
  - 元の props は `/u01/aipoc/recovery/<時刻>/` に退避する。
  - `platform/.env`・Wallet・HTTPS の CA は、`suite-init.sh` がそのまま保つ。
- 画面の「運用設定 › システムテーブル」の「作成・更新」で、保存済みのデータを書き換える migration（Agent の
  業務 Agent のスキルの ID の改名など）を適用したとき、Agent の backend は同じプロセスのメモリを保存先から読み直す
  （再起動は要らない。#1844）。結果に「再起動が必要なプロセスがあります」と出たら、挙げたプロセス（別に動かす
  dispatcher・読み直せなかった backend）を再起動する（backend は `suite-restart.sh --no-build`）。CLI で適用したときは、
  動いている backend を再起動する（`suite-restart.sh` は再起動まで行う）。
- **初回配備で `git: command not found` になる場合**: bootstrap は clone／fetch の前に Git と `ca-certificates` の RPM を確認し、どちらかが未導入なら `dnf -y install ca-certificates git` を再試行付きで実行します。導入に失敗した場合はそこで停止します。
  旧 bootstrap で停止済みの Compute は、`sudo dnf -y install ca-certificates git` が成功した後、`sudo bash /u01/aipoc/bootstrap-suite.sh` で再開できます。VM を作り直す必要はありません。
  最初に cloud-init の package 導入が失敗した原因は `/var/log/cloud-init.log`・`/var/log/cloud-init-output.log`・`/var/log/dnf.log` で確認してください。cloud-init の終了表示だけでは、製品の配備完了を示しません。
- **配備が途中で失敗したときのやり直し**（#1994）: 先に `sudo tail -n 50 /var/log/cloud-init-custom.log` と `/var/log/suite-init.log` で止まった所を確かめ、
  原因（`/` の空き〔`df -h /`。#1984〕・ネットワーク・ADB など）を直してから、repo（`/u01/aipoc/no.1-production-ready-suite`）があれば
  `sudo .../platform/deploy/suite-update.sh`（最新の main を取得して再配備）か `suite-restart.sh`（今のコードで再配備）を実行する。
  repo の clone の前に止まったときだけ `sudo bash /u01/aipoc/bootstrap-suite.sh` を実行する（repo があれば所有者〔opc〕で更新してから
  `suite-init.sh` を実行する）。stack の再 apply はしない（cloud-init の user_data が変わると Compute が作り直される）。
- 2 つのスクリプトは lock を共有し、同時の実行を防ぐ。log は `/var/log/suite-ops.log`（再配備の詳細は `/var/log/suite-init.log`）。
- `git`・`tmux`・`ca-certificates` は cloud-init と共通の `suite-init.sh` で導入します。初回の package 導入に失敗しても、Git と CA は HTTPS の clone 前に bootstrap が再試行して補完し、tmux は共通初期化で補完します。通常の `suite-update.sh` も共通初期化を実行するため、既存 Compute の tmux の欠落を補完できます。更新の取得前から Git／CA が欠けている場合は、先に `sudo dnf -y install ca-certificates git` を実行してください。
  `tmux: command not found` の場合は `rpm -q tmux ca-certificates` と `command -v git tmux` で確認してください。tmux だけを先に使いたい場合は `sudo dnf -y install tmux`、通常の再配備は repo の直下で `sudo -n ./platform/deploy/suite-update.sh` を実行します。初回に未導入となった理由は cloud-init／dnf のログで切り分け、未導入だけで配備全体の失敗と断定しません。
  `curl` は Oracle Linux 9 image の `curl-minimal` を使い、衝突する `curl` package を追加しません。`dos2unix` は任意の改行正規化（未導入でも処理継続）で、共通の必須依存へは追加しません。
- 製品の `init_script.sh` は backend の `/api/health` を 3 秒ごとに最大 300 秒待ち（`SUITE_BACKEND_HEALTH_TIMEOUT_SECONDS`）、15 秒ごとに経過・状態・
  再起動の回数を出す。service が `failed` になるか再起動を 3 回繰り返したら、すぐに status と journal を出して失敗にする（#1642）。
- OS の再起動では、enabled の unit（`WantedBy=multi-user.target`）と Nginx が自動で起動する。
  - enabled の unit は、各製品の backend・worker と、起動にした RAG の前処理 / parser。
  - ADB は Compute の外にあるため、OS の再起動では起動しない。止まっていれば `suite-restart.sh`（`--no-build` でもよい）を
    実行する（下の「ADB の自動の起動」）か、OCI のコンソールから起動する。

#### ADB の自動の起動（#1745）

`suite-restart.sh`（既定と `--no-build`）と `suite-update.sh` は、DB を使う処理（build の migration・system schema の初期化・
サービスの起動）の前に、ADB の状態を確かめる（`platform/deploy/suite-adb.py`。製品の backend の venv の Python で、`opc` として実行する）。

- 対象は `platform/.env` の `PLATFORM_ORACLE_ADB_OCID`（stack が書く）、region は `PLATFORM_ORACLE_ADB_REGION`（空なら `PLATFORM_OCI_REGION`）。
- OCI の呼び出しはシステム設定 › データベース の「起動」と同じ（`pr_system_settings.oci_database`）。認証は `PLATFORM_OCI_AUTH_MODE` で選ぶ。
  - `config_file`（既定。未設定も同じ）: システム設定 › OCI 認証 で保存する `opc` の `~/.oci/config`（`PLATFORM_OCI_CONFIG_FILE` /
    `PLATFORM_OCI_CONFIG_PROFILE`）。
  - `instance_principal`: Compute の instance principal。
- 状態ごとの振る舞い:

| 状態 | 振る舞い |
|---|---|
| `AVAILABLE`（と、DB を開いたままの `AVAILABLE_NEEDS_ATTENTION`・`BACKUP_IN_PROGRESS`・`SCALE_IN_PROGRESS`） | そのまま進む |
| `STOPPED` | 起動を要求し、`AVAILABLE` を待つ |
| `STARTING`・`STOPPING`（`STOPPED` になってから起動）・`PROVISIONING`・`RESTARTING`・`UPDATING`・`MAINTENANCE_IN_PROGRESS` など | 待つ |
| `UNAVAILABLE`・`TERMINATED`・`RESTORE_FAILED`・`INACCESSIBLE`・`STANDBY` など | 起動せず、理由を warning として出して続ける |

- 待つ上限は 600 秒（`SUITE_ADB_START_TIMEOUT_SECONDS`）。15 秒ごとに状態を問い合わせ、状態が変わったときと 60 秒ごとに経過を
  `/var/log/suite-ops.log` に出す。
- 確認・起動は best effort（#1756）。使える状態にできないとき（`PLATFORM_ORACLE_ADB_OCID`・OCI の認証の設定が無い、401・404、時間切れ、
  上の続ける状態）は、`[suite-adb] NG:` の行に理由と起動する方法（画面・OCI のコンソール・`oci db autonomous-database start`）を出し、
  `[suite-restart] WARNING:` の行を出して、build・再起動をそのまま続ける（DB に接続できなくてもアプリケーションは起動する）。
  ADB の NG だけでは終了コードを失敗にしない。DB に接続できない間は、各製品の system schema の初期化が warning のまま進み、
  最後の確認（[配備が正常かの確認](#配備が正常かの確認1642)）が `check: <製品> schema NG` で 0 以外を返す（配備の時点の DB を見た結果）。
  DB に接続できない間も、構成管理者 `system_admin` はログインできる。`system_admin` で「システム設定 › データベース」から ADB を
  起動すれば、そのまま DB を使える（`suite-restart.sh` の再実行は要らない。#1762）。認証の値・secret は出さない。
- `--status` は状態を見るだけで起動しない（結果は確認の終了コードに含めない）。ADB を停止する処理は持たない。
- OCI の認証を Compute に置かず、ADB を手で起動して運用するときは `SUITE_ADB_AUTOSTART=skip` で確認を飛ばせる
  （`sudo SUITE_ADB_AUTOSTART=skip .../suite-restart.sh`。飛ばさなくても warning が出るだけで続く）。

要る IAM の権限（状態の取得 `GetAutonomousDatabase` は `AUTONOMOUS_DATABASE_INSPECT`＝`inspect`、起動 `StartAutonomousDatabase` は
`AUTONOMOUS_DATABASE_UPDATE`＝`use`）。`use autonomous-databases` は `inspect` を含む:

| 認証（`PLATFORM_OCI_AUTH_MODE`） | policy の例 |
|---|---|
| `config_file`（API キーのユーザー） | `Allow group <group> to use autonomous-databases in compartment <compartment>` |
| `instance_principal` | dynamic group（例: `instance.id = '<Compute の OCID>'`）を作り、`Allow dynamic-group <dynamic-group> to use autonomous-databases in compartment <compartment>` |

起動だけを許すときは `use` の代わりに `inspect autonomous-databases` と
`manage autonomous-databases where request.operation = 'StartAutonomousDatabase'` を付ける。権限が無いと OCI は 404
（`NotAuthorizedOrNotFound`）を返し、`[suite-adb] NG:` に要る verb を出す。

### 配備が正常かの確認（#1642）

`suite-init.sh` の最後（`suite-restart.sh` の最後と `--status` も同じ。`platform/deploy/suite-health.sh` の `suite_check_deployment`）に、次を確かめる。

- 有効な `production-ready-*` の service（証明書の更新の oneshot を除く）がすべて `active` で、再起動を繰り返していないか
- 配備した製品の backend の `/api/health`（`127.0.0.1:<port>`）と、Nginx を通した `/<製品>/api/health`（HTTPS が on なら `https://127.0.0.1:<https_port>`）
- Nginx が `active` か
- 各製品の system schema が ready か（#1648。製品の schema の CLI の `check`。DDL は実行しない）。`init_script.sh` は表の作成・更新に
  失敗しても backend を起動する（画面から直せる）ため、health だけでは OK に見える。NG なら CLI の要約（状態・不足の object・
  前回の失敗の ORA コード）、製品の初期化の log（`/var/log/<製品>-init.log`）の最後の ORA コード、権限の不足の手がかりを出す

結果は製品ごとに 1 行で出す。1 つでも NG なら、NG の service の journal の末尾を出し、0 以外で終わる。

```
[suite-init] check: rag backend OK / services 4/4 active / nginx OK / ui OK
[suite-init] check: nl2sql backend OK / services 5/5 active / nginx OK / ui OK
[suite-init] check: agent backend OK / services 1/1 active / nginx OK / ui OK
[suite-init] check: nginx.service active（https://127.0.0.1:443）
[suite-init] check: rag schema OK（status=ready）
[suite-init] check: nl2sql schema OK（status=ready）
[suite-init] check: agent schema OK（status=ready）
[suite-init] check: OK（すべての service が active で、各製品の health が backend と Nginx の両方で応答し、system schema が ready です）。
```

schema の CLI（backend の directory で `sudo -u opc .venv/bin/python <下の引数>`。ready なら 0）:
RAG `-m app.rag.system_schema_cli check`・NL2SQL `-m app.cli.nl2sql_system_schema --check`（`app_security_migrate` の表も見る）・
Agent `-m app.cli.agent_system_schema --check`。

- 配備の直後は `sudo tail -n 20 /var/log/suite-init.log` の最後の `check:` の行を見る。
- 後から確かめるときは `sudo /u01/aipoc/no.1-production-ready-suite/platform/deploy/suite-restart.sh --status`（再起動しない）。

### ログインの試行の回数の共有（#1173）

ログインの試行の回数の制限（#1087。`PLATFORM_AUTH_LOGIN_*`）は、失敗の記録を共通のテーブル `PLATFORM_LOGIN_ATTEMPTS` に置き、
3 製品・gunicorn の全 worker・再起動をまたいで同じ回数を数えます（構成管理者 `system_admin` のパスワードを、製品・worker の数だけ
多く試せないようにする）。

- テーブル: `KEY_HASH`（`VARCHAR2(64)`）・`ATTEMPT_ID`（`VARCHAR2(36)`）・`ATTEMPTED_AT`（`TIMESTAMP`、DB の UTC）。主キー `PK_PLATFORM_LOGIN_ATTEMPTS`
  （`KEY_HASH, ATTEMPT_ID`）と index `IX_PLATFORM_LOGIN_ATTEMPTS_AT`（`ATTEMPTED_AT`）。ログイン ID と送信元 IP は保存せず、共通 `.env` の
  `PLATFORM_SERVICE_TOKEN_SECRET` から導いた鍵の HMAC-SHA256 だけを保存します（テーブルを読めても利用者の ID・IP は分からない）。
  `PLATFORM_SERVICE_TOKEN_SECRET` が空（32 文字未満）のときは DB に記録せず、従来どおりプロセス内だけで数えます（起動時にログ
  `auth_login_throttle_shared_store_disabled`）。
- 1 回の失敗で 2 行（ログイン ID＋送信元 IP・送信元 IP）を足します。窓（`PLATFORM_AUTH_LOGIN_ATTEMPT_WINDOW_MINUTES`）を過ぎた行は、
  失敗を記録するついでに 1 回 1,000 行まで消すので、テーブルには窓の中の失敗の分しか残りません。成功した試行・429 で拒否した試行は残しません。
- DB が使えない（接続できない・テーブルが無い）ときは、プロセス内の記録に自動で切り替えて制限を続け、ログ
  `auth_login_throttle_shared_store_unavailable`（`error_code`・`hint` 付き）を出します。30 秒ごとに DB を試し直し、戻れば DB で数えます
  （停止中にプロセス内で数えた失敗も、窓の中なら合わせて数える）。ログインは止まりません（構成管理者は DB の停止中もログインできる）。
- テーブルは各製品のシステムテーブルの初期化（RAG `app.rag.system_schema_cli initialize`・NL2SQL `app.cli.app_security_migrate --apply`・
  Agent `app.cli.agent_system_schema --initialize`。どれも `init_script.sh` が実行する）が、`PLATFORM_USERS` などと一緒に冪等に作ります。
- Nginx: 3 製品の Nginx（`init_script.sh` が書く）は、`/api/auth/login` だけに送信元 IP ごとの緩い上限（1 秒あたり 1 回、burst 30。
  zone は `/etc/nginx/conf.d/production-ready-login-rate-limit.conf`）を掛けます。回数の制限の正本は backend で、Nginx の上限は 1 つの送信元からの
  大量の要求（429 の連打を含む）を照合・DB の前で止めるためのものです。超えたときは backend と同じ形の JSON（`error_code`
  `SECURITY_RATE_LIMITED`）と `Retry-After: 60` の 429 を返します。backend の 429 はそのまま返します。Compute の前にロードバランサーなどの
  proxy を置く場合は、Nginx が利用者の IP を見られるように（`real_ip` など）してください（見られないと、全員が 1 つの送信元として数えられる）。

既存環境の更新（3 製品は同じ schema を共有するので、テーブルの作成はどれか 1 つの製品で行えばよい）:

1. 各 Compute のコードを更新し、backend を再起動します。テーブルを作るまでは、プロセス内で数えてログに上の警告が出ます。
2. テーブルを作ります（冪等。既存の `PLATFORM_*` は変えません）。

   ```bash
   # RAG
   cd /u01/aipoc/no.1-production-ready-suite/rag/backend
   sudo -u opc .venv/bin/python -m app.rag.system_schema_cli initialize
   # NL2SQL
   cd /u01/aipoc/no.1-production-ready-suite/nl2sql/backend
   sudo -u opc /usr/local/bin/uv run python -m app.cli.app_security_migrate --apply --skip-bootstrap
   # Agent
   cd /u01/aipoc/no.1-production-ready-suite/agent/backend
   sudo -u opc /usr/local/bin/uv run python -m app.cli.agent_system_schema --initialize
   ```

3. Nginx のログインの API の上限は、`platform/deploy/suite-nginx.sh` の site（`/<製品>/api/auth/login`）に入っています。
4. 確認: backend のログに `auth_login_throttle_shared_store_unavailable` が出ないこと。存在しないログイン ID で 1 回ログインに失敗すると、
   `SELECT COUNT(*) FROM PLATFORM_LOGIN_ATTEMPTS` が 2 増えること（窓を過ぎると、次の失敗のときに消える）。

### ログインのセッションの共有（#1565）

1 台の Compute の 3 製品（`/rag/`・`/nl2sql/`・`/agent/`）は同じ origin なので、ログインの Cookie を共有し、1 回のログインで全製品を使えます。

- Cookie: セッション `pr_session`（HttpOnly）と CSRF `pr_csrf`（`Path=/`・`SameSite=Lax`、HTTPS なら `Secure`）。名前は共通 `.env` の
  `PLATFORM_AUTH_SESSION_COOKIE_NAME` / `PLATFORM_AUTH_CSRF_COOKIE_NAME`（変えるなら frontend の `CSRF_COOKIE_NAME`
  （`@production-ready/system-settings`）も同じにする）。製品ごとの `RAG_` / `NL2SQL_` / `AGENT_APP_AUTH_*_COOKIE_NAME` は読みません。
- セッションは共通のテーブル `PLATFORM_AUTH_SESSIONS` にあり、どの製品の backend でも検証できます。構成管理者 `system_admin` の token
  （DB の行を持たない署名付きの token）も、接頭辞 `platform-system-admin-v1` と署名の鍵（共通の `PLATFORM_ADMIN_LOGIN_*` から導く）が 3 製品で同じです。
- ログインし直すと、ブラウザが持っていた古いセッションは失効します。ログアウトは共有のセッションを失効させ、開いているほかの製品・タブは
  `BroadcastChannel` で知らせを受けてログイン画面へ移ります（受けなくても次の API の 401 で移る）。
- 権限はこれまでどおり製品ごとです（ロールに権限の無い製品は 403 の画面）。

既存環境の更新:

1. コードを更新します。`platform/.env` に次を足します（無くても既定値は同じ）。製品の `backend/.env` の
   `RAG_APP_AUTH_SESSION_COOKIE_NAME` / `RAG_APP_AUTH_CSRF_COOKIE_NAME`・`NL2SQL_APP_AUTH_*_COOKIE_NAME`・`AGENT_APP_AUTH_*_COOKIE_NAME` は
   もう読まないので消します。

   ```bash
   PLATFORM_AUTH_SESSION_COOKIE_NAME=pr_session
   PLATFORM_AUTH_CSRF_COOKIE_NAME=pr_csrf
   ```

2. 3 製品の frontend を build し直し（`@production-ready/system-settings` の CSRF の Cookie 名が変わる）、backend を再起動します
   （「配備した後の更新と再起動（#1566）」の `suite-update.sh` で行える。`backend/.env` に残った旧名の行は読まれないだけで害はない）。
3. 利用者は一度ログインし直します。古い Cookie（`rag_session` など）は読まれず、期限（`PLATFORM_AUTH_ABSOLUTE_TIMEOUT_HOURS`）で
   ブラウザから消えます。古い Cookie のセッションの行は、期限が過ぎると使えなくなります。構成管理者の古い token（`rag-system-admin-v1` など）も使えません。

## パッケージと検証

monorepo root から実行します。

```bash
python terraform/scripts/package_stack.py
python terraform/scripts/verify_stack_contract.py terraform/dist/production-ready-suite-terraform-stack.zip
```

出力は `terraform/dist/production-ready-suite-terraform-stack.zip` です。この zip を Resource Manager へ upload して stack を作成します。
`verify_stack_contract.py` は、フォーム（`schema.yaml`）と Terraform 変数の一致、製品選択と 1 台の Compute・HTTPS の入力の契約、製品ごとの `backend/.env` の key が各製品の Settings にあること、
backend の port（RAG 8000・NL2SQL 8010・Agent 8020）が init_script.sh・Nginx・MCP の URL で一致し衝突しないこと、証明書の固定の subject、
RAG の前処理 / parser（`rag/scripts/rag-systemd.sh` の unit の定義と uv.lock があること）、各製品の `init_script.sh` の配備契約
（Docker を入れないこと、RAG の sudoers・状態の保持を含む）と、Dockerfile・compose が無いこと（#356 / #754）を検証します。

CI（`.github/workflows/ci.yml` の `Suite / Deploy`。中身は `.github/workflows/suite-deploy.yml` で、release の workflow も再利用する。#1592）は、
`terraform fmt` / `terraform validate`（Terraform 1.5.7）と上の2つに加え、
`platform/deploy/tests/`（suite-init の振る舞い、openssl で証明書の subject・SAN・拡張・有効期間、隔離した Nginx で prefix・SSE・MCP・ログインの上限・
`/` → `/agent/`・HTTPS on / off）と、各製品の `init_script.sh` と配備・更新のスクリプトのテスト（`<製品>/scripts/tests/`）を 1 つの job で実行します。
製品の frontend・共有 UI・Markdown だけの変更では動きません。実テナンシーへの配備確認は手動で行います。

## release

`.github/workflows/terraform-release.yml` が `suite-v*` の tag（例: `suite-v0.1.0`）から release を作り、
`production-ready-suite-terraform-stack.zip` と `.sha256` を公開し、その release を GitHub の Latest にします。次のボタンは最新の release を配備します。

[![Deploy to Oracle Cloud](https://oci-resourcemanager-plugin.plugins.oci.oraclecloud.com/latest/deploy-to-oracle-cloud.svg)](https://cloud.oracle.com/resourcemanager/stacks/create?region=ap-osaka-1&zipUrl=https://github.com/engchina/no.1-production-ready-suite/releases/latest/download/production-ready-suite-terraform-stack.zip)

root の [README.md](../README.md)「OCI へのデプロイ」のボタンも `releases/latest` を指すので、release のたびに書き換えません。版ごとの変更は release のノートに書きます。

製品ごとの release（`rag-v*` / `nl2sql-v*` / `agent-v*`）は作りません。既に公開済みの release（例: `nl2sql-v0.1.32`）はそのまま残ります。

## 製品ごとの stack からの移行

既存の製品ごとの stack で作った環境は、そのまま動き続けます。統合 stack へ移る場合は、新しい stack を作って「既存の Autonomous AI Database を選択」で
今の ADB を指定し、配備する製品を選んで apply します（Compute は新しく作られます）。新しい Compute で動作を確認してから、古い stack の Compute を destroy してください。
古い stack が ADB を作っていた場合、その stack を destroy すると ADB も削除されます。

入力の名前は、製品固有のものに製品名の接頭辞を付けました。

| 旧（製品ごとの stack） | 新（統合 stack） |
|---|---|
| RAG の `app_login_user` / `app_login_password` / `app_auth_cookie_secure` | 廃止（ログインは構成管理者 `app_admin_login_user_password` と DB ユーザー。#214） / 廃止 / `rag_app_auth_cookie_secure` |
| RAG の `enable_parser_docling` / `enable_parser_marker` / `enable_oci_cloud_parsers` | 廃止（Docling は常に配備。#286） / 廃止（Marker は削除。#270） / 廃止（OCI Document Understanding の parser は削除。#6263） |
| NL2SQL の `app_admin_login_user_password` / `oracle_deepsec_enabled` / `oracle_deepsec_data_user_password` | `app_admin_login_user_password`（RAG と共通） / `nl2sql_oracle_deepsec_enabled` / `nl2sql_oracle_deepsec_data_user_password` |
| NL2SQL の `app_environment` / `app_auth_cookie_secure` / `app_admin_login_user_id` | `platform_environment` / `https_enabled` / `app_admin_login_user_id`（RAG と共通） |
| Agent の `app_basic_auth_user` / `app_basic_auth_password` | 廃止（ログインは構成管理者 `app_admin_login_user_password` と DB ユーザー。#215） |
| 統合 stack の `agent_app_basic_auth_user` / `agent_app_basic_auth_password`（output の `agent_basic_auth_user`） | 廃止（`app_admin_login_user_password` を Agent にも使う。#215）。Cookie を HTTPS 限定にする `agent_app_auth_cookie_secure` を新設 |
| `instance_display_name` / `instance_flex_shape_ocpus` / `instance_flex_shape_memory` / `instance_boot_volume_size` | `<製品>_instance_display_name` / `<製品>_instance_flex_shape_ocpus` / `<製品>_instance_flex_shape_memory` / `<製品>_instance_boot_volume_size` |
| `adb_name` の既定 `RAGADB` / `NL2SQLADB` / `AGENTADB` | `SUITEADB` |
| NL2SQL の `adb_workload` の既定 `LH` | `DW`（#6436。統合の当初は `OLTP`、#1558 で `LH`。AIDP の AI 機能の有効化が `LH` では作成の timeout を超えるため） |

## Always Free ADB を手動作成して利用する場合

この stack は Always Free の Compute / ADB を作成しません。
Compute の新規作成は x86 の E4 / E5 Flex、新規 ADB は有料構成です。

Always Free ADB が必要な場合は、OCI コンソールで事前に手動作成し、フォームで
「既存の Autonomous AI Database を選択」を指定してください。

1. tenancy のホーム・リージョンで Always Free ADB を作成します。Suite の SQL*Net 接続が使える
   workload と、必要な製品機能に対応する DB バージョンを選びます。
   APEX Service は SQL*Net 接続を提供しません。Vector Search を利用する場合は対応する DB バージョンが必要です。
2. Always Free ADB は private endpoint 非対応です。パブリック・エンドポイントの ACL、
   Compute からの接続経路（Service Gateway または固定出口 IP）、mTLS 接続の条件を手動で設定します。
   stack の新規 ADB 用ネットワーク入力は、既存 ADB の設定を変更しません。
3. `adb_compartment_ocid` にその ADB のコンパートメント、`adb_deployment_mode` に `USE_EXISTING`、
   `existing_adb_ocid` に手動作成した ADB の OCID を指定します。
4. 既定のアプリ用 DB ユーザーを使う場合は、`existing_adb_admin_password` と
   `adb_app_user_name` / `adb_app_user_password` を指定します。使わない場合は、必要な権限を持つ
   `existing_oracle_user` / `existing_oracle_password` を指定します。
   `existing_oracle_dsn` は空欄なら選択した ADB の DB 名から `<db_name>_tp` を使います。

stack は既存 ADB の Wallet を生成して接続先へ渡します。既存 ADB の無料 / 有料の種別、
CPU・容量・ネットワークは変更しません。無料枠の残量と制約、実際の接続・初期化・同時接続数・性能は
利用する環境で確認してください。Compute や AI の利用料が無料になる設定ではありません。

公式資料:

- [Always Free Autonomous AI Database の制約](https://docs.oracle.com/en-us/iaas/autonomous-database-serverless/doc/autonomous-always-free.html)
- [Autonomous AI Database の作成](https://docs.oracle.com/en/cloud/paas/autonomous-database/serverless/adbsb/autonomous-provision.html)
- [APEX Service の接続制約](https://docs.oracle.com/en/cloud/paas/apex/gsadd/restrictions-and-limitations.html)
