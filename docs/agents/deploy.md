---
title: "配備"
version: 1.0.0
status: approved
owner: platform
created: 2026-10-18
updated: 2026-11-29
---

# 配備

> 扱う範囲: 配備（Terraform・Compute・Nginx・DB ユーザー・systemd の unit・配備の CI・release）。root の [AGENTS.md](../../AGENTS.md) の目次から読み、root の規則と同じ強さで守る（規則を変えるときはこのファイルを直す）。
> 正本: `terraform/stack/`・`platform/deploy/`・[terraform/README.md](../../terraform/README.md)。

- 自前のコードは Docker を使わずネイティブで動かす（開発は `uv run` / `npm run dev`、本番は systemd + Nginx。Dockerfile・compose は持たない。Agent も組み込み Runtime で、Docker の Runtime は持たない）。
- **再配備は、配備済み Compute の repo の直下で `sudo -n ./platform/deploy/suite-update.sh` を実行する。** `origin/main` を取得し、保存済みの設定・Wallet・HTTPS の CA を保って build・サービス再起動・health 確認を行う。`-n` はパスワード入力を待たずに実行する指定。
- Terraform stack は `terraform/stack/` に 1 つだけ。ADB を 1 つ作り（新規 / 既存）、選んだ製品（`deploy_rag` / `deploy_nl2sql` / `deploy_agent`、最低 1 つ）を 1 台の Compute に入れる。製品固有の入力は `rag_` / `nl2sql_` / `agent_` を付ける。
- **主 Compute は `deploy_suite`（既定 `true`）で作る（#6430）。** `false` では主 Compute・アプリ用の DB ユーザー・AIDP 用の DB ユーザー・MCP の入口の API Gateway を作らず、ADB を AIDP・PAF・OAC だけに使う。主 Compute に付く入力の必須の条件（precondition）は `!var.deploy_suite ||` で外し、フォームでは `visible: deploy_suite` で隠す。主 Compute を参照する式は `[0]` か `try()` で書く（`oci_core_instance.suite` は `count` 付き。`moved` で既存の state を移した）。
- Compute の上では `platform/deploy/suite-init.sh` が各製品の `init_script.sh`（製品は単独では配備しない）を順に呼び、Nginx の site（`/rag/` `/nl2sql/` `/agent/` の prefix・HTTPS・自作の CA・公開の port）を 1 つだけ書く。Nginx の location は `platform/deploy/suite-nginx.sh` だけに書く。frontend の base は build の `FRONTEND_BASE_PATH`（未指定は `/`。配備は `/<製品>/`）。
- **3 製品は既定で ADB のアプリ用の DB ユーザー（ADMIN ではない。既定の名前 `ADB_APP_USER`）で接続する**（#1668・#1675）。ユーザーの作成と grant は Compute の `suite-init.sh` が製品の配備の前に ADMIN で行い（`platform/deploy/suite-db-user.py`）、Terraform からは DB に接続しない（ADB は Compute からしか届かない）。DB の新しい機能を使うときは、付ける権限（`PDB_DBA` と Deep Data Security の 3 つ）で足りるかを確かめ、[terraform/README.md](../../terraform/README.md)「アプリ用の DB ユーザー」の表を更新する。
- **3 製品の接続先（`PLATFORM_ORACLE_DSN`）は ADB の `<db_name>_tp` のサービス（#6018）。** 3 製品は短い照会を多数並行に投げる。`_high` は同時に実行できる文が 3（自動拡張ありで 9）で、Lakehouse では照会を並列に実行するため、並行の照会が待たされる（検証環境の計測で 10 倍前後遅い）。Lakehouse も TP / TPURGENT を使える。AIDP の External Catalog（少数の重い分析の読み取り）だけは `<db_name>_high` を案内する。既存の環境の切り替えは `platform/.env` の `PLATFORM_ORACLE_DSN` の末尾を `_tp` にしてサービスを再起動する（Wallet は同じ）。
- **Oracle AI Data Platform は任意の配備（`deploy_aidp`、既定 off。#5917）。** stack が作るのは instance と ADB の関連付けだけで、IAM policy・ネットワーク・External Catalog・workspace は作らない。External Catalog の接続のユーザー（既定 `ADB_AIDP_USER`。自分の schema だけ）は `suite-db-user.py apply-aidp` が ADMIN で作り、アプリ用の DB ユーザーを AIDP に渡さない。`PLATFORM_AIDP_*`（OCID・リージョン・URL と、AIDP 用の DB ユーザーの名前。パスワードは入れない。3 製品の「システム設定 › データベース」が読む。#5931）と props は `deploy_aidp=true` のときだけ cloud-init に入れる（off の配備の cloud-init を変えると、既存の stack の Compute が作り直される）。前提と手順は [terraform/README.md](../../terraform/README.md)「Oracle AI Data Platform」。
- **Oracle Analytics Cloud は任意の配備（`deploy_oac`、既定 off。#5933）。** stack が作るのは instance だけで（認証は Identity Domain と管理者のユーザー名。IDCS の access token は使わない）、IAM policy・ADB との接続・Private Access Channel は作らない。cloud-init と `platform/.env` には何も書かない。
- **Compute の OS は Oracle Linux 9（image の OCID は `terraform/stack` で固定）、ログインと 3 製品のプロセスのユーザーは `opc`**（#1611）。配備のスクリプトは `dnf`（Nginx は AppStream の module）・`firewalld`・SELinux（enforcing のまま。context と boolean は `suite-init.sh` の `configure_selinux`）を前提にし、Ubuntu の分岐を持たない。
- **製品の systemd の unit・サービスの名前を改名・削除する PR では、同じ PR で次をそろえる**（#2493。#2457 の改名で既存の Compute に新しい unit が入らなかった: #2484・#2486）。
  - 再配備で旧い unit を止めて消し、sudoers の許可も外す。
  - 改名では、新しい unit を初めて作るときに旧い unit の起動 / 停止（enable / disable）を引き継ぐ。利用者が停止したサービスを起動しない。
  - 既存の環境に残る配備の一覧・設定（`rag_services.txt` など）を新しい名前へ移す。stack が常に配備するサービスは再配備の補完（`REQUIRED_RAG_SERVICES` など）にも入れ、一覧から消えた名前が戻らない経路を残さない。
  - 回帰テストを足す: 旧い一覧・unit からの更新、同じ配備の繰り返し、最新の stack の新規配備。`terraform/scripts/verify_stack_contract.py` の契約も合わせる。
  - 配備しなくなった unit の削除と状態の引継ぎは今は `rag/init_script.sh` だけが持つ。NL2SQL / Agent の unit を初めて改名・削除するときは、`platform/deploy/` の共通の関数にする（#2494）。
- CI は `Suite / Deploy`（`suite-deploy.yml`。release も再利用する）が各製品の `init_script.sh` と配備のスクリプト・`terraform/scripts/package_stack.py`・`verify_stack_contract.py`・`platform/deploy/tests/` を 1 つの job で実行し、`Suite / Oracle Linux 9` が `oraclelinux:9` の container で package の名前と Nginx の配置を確かめる（`Suite / Deploy` は製品の frontend・共有 UI・Markdown だけの変更では動かない。#1592）。実際の配備の通しは `deploy-nightly.yml` が毎晩、`oraclelinux:9` の systemd の container で `suite-init.sh` を実行して Nginx を通した 3 製品を確かめる（Oracle・SELinux・OCI の network は対象外。理由は `.github/scripts/deploy-run-through.sh` の冒頭。#1595）。
- release tag は `suite-v*`（`terraform-release.yml` が zip と sha256 と provenance を公開する）。release する commit は main にあり、その commit で main の CI が成功している必要がある（手動の実行は main から。#1594）。製品ごとの release（`<製品>-v*`）は作らない（既存の `nl2sql-v*` は残す）。README の配備ボタンは `releases/latest/download/<asset>` を指す（asset 名は変えない。新しい release を GitHub の Latest にする）。
