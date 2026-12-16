data "oci_core_subnet" "adb_acl_subnet" {
  count = (
    local.adb_secure_acl_enabled
    && var.adb_acl_notation_type == "VCN"
    && trimspace(local.effective_adb_acl_subnet_id) != ""
  ) ? 1 : 0
  subnet_id = local.effective_adb_acl_subnet_id
}

data "oci_core_subnet" "adb_private_endpoint_subnet" {
  count = (
    local.adb_private_endpoint_enabled
    && trimspace(var.adb_subnet_id) != ""
  ) ? 1 : 0
  subnet_id = var.adb_subnet_id
}

data "oci_database_autonomous_database" "selected_existing_adb" {
  count = local.use_existing_adb && trimspace(var.existing_adb_ocid) != "" ? 1 : 0

  autonomous_database_id = var.existing_adb_ocid

  lifecycle {
    postcondition {
      condition = (
        try(trimspace(self.id) != "", false)
        && try(trimspace(self.compartment_id) != "", false)
        && try(trimspace(self.db_name) != "", false)
      )
      error_message = "既存のAutonomous AI Databaseの情報を取得できませんでした。選択したリージョンとADBのOCID、Resource Managerの実行主体の参照権限を確認してください。"
    }
    postcondition {
      condition     = try(trimspace(self.compartment_id), "") == "" ? true : self.compartment_id == trimspace(var.adb_compartment_ocid)
      error_message = "選択した既存のAutonomous AI Databaseは、ADBのコンパートメントに属している必要があります。"
    }
  }
}

# stack が作った ADB の今のネットワーク（#6439）。provider は private_endpoint_label・nsg_ids が
# 変わらないと subnet_id の変更を送らず、公開 ↔ プライベートの切り替えは Apply が成功しても
# 反映されない。今の ADB と変数が食い違えば plan で止める。ADB の resource を参照すると
# 変更がある plan では読み取りが apply まで遅れるため、コンパートメントの一覧から db_name で探す。
data "oci_database_autonomous_databases" "stack_adb_network" {
  count          = local.create_new_adb && trimspace(var.adb_compartment_ocid) != "" ? 1 : 0
  compartment_id = var.adb_compartment_ocid

  lifecycle {
    postcondition {
      condition = alltrue([
        for db in self.autonomous_databases :
        (try(trimspace(db.subnet_id), "") != "") == local.adb_private_endpoint_enabled
        if upper(db.db_name) == upper(var.adb_name) && !contains(["TERMINATED", "TERMINATING"], db.state)
      ])
      error_message = "stack が作った Autonomous AI Database の公開アクセスとプライベート・エンドポイントの切り替えは、stack の更新ではできません（Apply が成功しても ADB のネットワークは変わりません）。OCI コンソールで ADB のネットワーク・アクセスを切り替えてから、adb_network_access_type と VCN・サブネットをその設定に合わせて Apply してください（terraform/README.md「ネットワーク・アクセスを後から変える」）。"
    }
  }
}

locals {
  adb_deployment_mode_normalized = trimspace(var.adb_deployment_mode)
  adb_deployment_mode_create_values = [
    "CREATE_NEW",
    "新規 Autonomous Database の作成",
    "新規 Autonomous AI Database の作成"
  ]
  adb_deployment_mode_existing_values = [
    "USE_EXISTING",
    "既存の Autonomous Database を選択",
    "既存の Autonomous AI Database を選択"
  ]
  create_new_adb   = contains(local.adb_deployment_mode_create_values, local.adb_deployment_mode_normalized)
  use_existing_adb = contains(local.adb_deployment_mode_existing_values, local.adb_deployment_mode_normalized)
  adb_display_name = trimspace(var.adb_display_name) != "" ? var.adb_display_name : var.adb_name
  adb_private_endpoint_enabled = (
    local.create_new_adb
    && var.adb_network_access_type == "プライベート・エンドポイント・アクセスのみ"
  )
  adb_secure_acl_enabled = (
    local.create_new_adb
    && var.adb_network_access_type == "許可されたIPおよびVCN限定のセキュア・アクセス"
  )
  adb_public_access_enabled = (
    local.create_new_adb
    && var.adb_network_access_type == "すべての場所からのセキュア・アクセス"
  )
  effective_adb_acl_vcn_id    = trimspace(var.adb_acl_vcn_id)
  effective_adb_acl_subnet_id = trimspace(var.adb_acl_subnet_id)

  adb_acl_cidr_entries = local.adb_secure_acl_enabled && var.adb_acl_notation_type == "IPアドレスまたはCIDRブロック" && trimspace(var.adb_acl_cidr_blocks) != "" ? [
    for cidr in split(",", var.adb_acl_cidr_blocks) : trimspace(cidr)
    if trimspace(cidr) != ""
  ] : []

  adb_acl_vcn_entries = local.adb_secure_acl_enabled && var.adb_acl_notation_type == "VCN" && trimspace(local.effective_adb_acl_vcn_id) != "" ? [
    trimspace(local.effective_adb_acl_subnet_id) != "" ? "${local.effective_adb_acl_vcn_id};${data.oci_core_subnet.adb_acl_subnet[0].cidr_block}" : local.effective_adb_acl_vcn_id
  ] : []

  # プライベート・エンドポイントの ADB にも ACL を付けると、その IP / CIDR からの公開アクセスを足せる（#6488）。
  # 空なら公開アクセスなし（null）。コンソールで足した ACL は、ここへ写さないと次の Apply で消える。
  adb_private_endpoint_public_access_entries = local.adb_private_endpoint_enabled ? [
    for cidr in split(",", var.adb_private_endpoint_public_access_cidr_blocks) : trimspace(cidr)
    if trimspace(cidr) != ""
  ] : []

  adb_whitelisted_ips = (
    local.adb_secure_acl_enabled ? concat(local.adb_acl_vcn_entries, local.adb_acl_cidr_entries)
    : length(local.adb_private_endpoint_public_access_entries) > 0 ? local.adb_private_endpoint_public_access_entries
    : null
  )

  existing_adb_db_name = try(data.oci_database_autonomous_database.selected_existing_adb[0].db_name, "")
  # 3 製品は短い照会を多数並行に投げるので、既定の接続先は TP のサービスにする（#6018）。HIGH は同時に
  # 実行できる文が 3（自動拡張ありで 9）で、Lakehouse では照会を並列に実行する。Lakehouse も
  # 2025-10-07 から TP / TPURGENT のサービスを使える（Wallet の tnsnames.ora に入る）。
  effective_existing_oracle_dsn = trimspace(var.existing_oracle_dsn) != "" ? trimspace(var.existing_oracle_dsn) : (
    trimspace(local.existing_adb_db_name) != "" ? "${lower(local.existing_adb_db_name)}_tp" : ""
  )

  effective_adb_ocid   = local.create_new_adb ? oci_database_autonomous_database.generated_database_autonomous_database[0].id : var.existing_adb_ocid
  effective_adb_name   = local.create_new_adb ? var.adb_name : local.existing_adb_db_name
  effective_oracle_dsn = local.create_new_adb ? "${lower(var.adb_name)}_tp" : local.effective_existing_oracle_dsn

  # アプリ用の DB ユーザー（#1668）。有効なら 3 製品はこのユーザーで接続し、システムの表もこのユーザーの schema に作る。
  # ユーザーの作成と grant は Compute の上で行う（cloud-init → platform/deploy/suite-init.sh が製品の配備の前に、
  # ADMIN で接続して platform/deploy/suite-db-user.py を実行する）。ADB には Compute からしか接続できない
  # （プライベート・エンドポイント・ACL）ため、Terraform（provider・local-exec）では DB に接続しない。
  # 無効なら今までどおり（新規の ADB は ADMIN、既存の ADB は existing_oracle_user）。
  adb_app_user                 = upper(trimspace(var.adb_app_user_name))
  effective_adb_admin_password = local.create_new_adb ? var.adb_password : var.existing_adb_admin_password
  effective_oracle_user = var.adb_app_user_enabled ? local.adb_app_user : (
    local.create_new_adb ? "ADMIN" : var.existing_oracle_user
  )
  effective_oracle_password = var.adb_app_user_enabled ? var.adb_app_user_password : (
    local.create_new_adb ? var.adb_password : var.existing_oracle_password
  )
  # Wallet のパスワードは接続のユーザーのパスワード（platform/.env の PLATFORM_ORACLE_WALLET_PASSWORD）。
  # アプリ用のユーザーを使うときに ADMIN のパスワードを platform/.env に書かないため、ADMIN のパスワードにしない。
  # 主 Compute を作らないとき（#6430）は platform/.env が無いので ADMIN のパスワードにする。
  # ponytail: そのときの Wallet は使われないが、ADB の入力の precondition をここに集めているため作る。
  effective_oracle_wallet_password = var.deploy_suite ? local.effective_oracle_password : local.effective_adb_admin_password
}

resource "oci_database_autonomous_database" "generated_database_autonomous_database" {
  count                                          = local.create_new_adb ? 1 : 0
  admin_password                                 = var.adb_password
  autonomous_maintenance_schedule_type           = "REGULAR"
  backup_retention_period_in_days                = var.adb_backup_retention_period_in_days
  character_set                                  = "AL32UTF8"
  compartment_id                                 = var.adb_compartment_ocid
  compute_count                                  = var.adb_compute_count
  compute_model                                  = var.adb_compute_model
  data_storage_size_in_tbs                       = var.adb_data_storage_size_in_tbs
  db_name                                        = var.adb_name
  db_version                                     = var.adb_db_version
  db_workload                                    = var.adb_workload
  display_name                                   = local.adb_display_name
  is_auto_scaling_enabled                        = var.adb_is_auto_scaling_enabled
  is_auto_scaling_for_storage_enabled            = var.adb_is_auto_scaling_for_storage_enabled
  is_dedicated                                   = "false"
  is_mtls_connection_required                    = var.adb_is_mtls_connection_required
  is_preview_version_with_service_terms_accepted = "false"
  license_model                                  = var.license_model
  ncharacter_set                                 = "AL16UTF16"
  subnet_id                                      = local.adb_private_endpoint_enabled ? var.adb_subnet_id : null
  whitelisted_ips                                = local.adb_whitelisted_ips

  lifecycle {
    precondition {
      condition     = trimspace(var.adb_compartment_ocid) != ""
      error_message = "新規Autonomous AI Databaseを作成する場合は、ADBのコンパートメントを選択してください。"
    }
  }

  dynamic "resource_pool_summary" {
    for_each = var.adb_is_elastic_pool_enabled ? [1] : []

    content {
      pool_size                = var.adb_resource_pool_size
      pool_storage_size_in_tbs = var.adb_resource_pool_storage_size_in_tbs
    }
  }
}

resource "oci_database_autonomous_database_wallet" "generated_autonomous_database_wallet" {
  autonomous_database_id = local.effective_adb_ocid
  password               = local.effective_oracle_wallet_password
  base64_encode_content  = "true"
  generate_type          = "SINGLE"

  # ADB の入力と製品の選択は、Compute の台数に関係なく1回だけ検証したいので、常に1つ作る Wallet に置く。
  lifecycle {
    precondition {
      condition     = !var.deploy_suite || length(local.selected_products) > 0
      error_message = "配備する製品を1つ以上選択してください（deploy_rag / deploy_nl2sql / deploy_agent）。"
    }
    precondition {
      condition     = local.create_new_adb ? trimspace(var.adb_password) != "" : true
      error_message = "adb_password must be configured."
    }
    precondition {
      condition = (
        local.create_new_adb && local.adb_private_endpoint_enabled
      ) ? trimspace(var.adb_private_endpoint_vcn_compartment_id) != "" : true
      error_message = "プライベート・エンドポイントを作成する場合は、VCNのコンパートメントを選択してください。"
    }
    precondition {
      condition = (
        local.create_new_adb && local.adb_private_endpoint_enabled
      ) ? trimspace(var.adb_private_endpoint_vcn_id) != "" : true
      error_message = "プライベート・エンドポイントを作成する場合は、仮想クラウド・ネットワークを選択してください。"
    }
    precondition {
      condition = (
        local.create_new_adb && local.adb_private_endpoint_enabled
      ) ? trimspace(var.adb_private_endpoint_subnet_compartment_id) != "" : true
      error_message = "プライベート・エンドポイントを作成する場合は、サブネットのコンパートメントを選択してください。"
    }
    precondition {
      condition = (
        local.create_new_adb && local.adb_private_endpoint_enabled
      ) ? trimspace(var.adb_subnet_id) != "" : true
      error_message = "プライベート・エンドポイントを作成する場合は、サブネットを選択してください。"
    }
    precondition {
      condition = (
        local.create_new_adb
        && local.adb_private_endpoint_enabled
        && trimspace(var.adb_subnet_id) != ""
        && trimspace(var.adb_private_endpoint_vcn_id) != ""
      ) ? data.oci_core_subnet.adb_private_endpoint_subnet[0].vcn_id == trimspace(var.adb_private_endpoint_vcn_id) : true
      error_message = "選択したサブネットは、プライベート・エンドポイント用VCNに属している必要があります。"
    }
    precondition {
      condition = (
        local.create_new_adb
        && local.adb_secure_acl_enabled
        && var.adb_acl_notation_type == "VCN"
      ) ? trimspace(var.adb_acl_vcn_compartment_id) != "" : true
      error_message = "VCNアクセス制御を使用する場合は、VCNのコンパートメントを選択してください。"
    }
    precondition {
      condition = (
        local.create_new_adb
        && local.adb_secure_acl_enabled
        && var.adb_acl_notation_type == "VCN"
      ) ? trimspace(local.effective_adb_acl_vcn_id) != "" : true
      error_message = "VCNアクセス制御を使用する場合は、許可する仮想クラウド・ネットワークを選択してください。"
    }
    precondition {
      condition = (
        local.create_new_adb
        && local.adb_secure_acl_enabled
        && var.adb_acl_notation_type == "VCN"
        && trimspace(var.adb_acl_subnet_id) != ""
      ) ? trimspace(var.adb_acl_subnet_compartment_id) != "" : true
      error_message = "許可するサブネットを指定する場合は、サブネットのコンパートメントを選択してください。"
    }
    precondition {
      condition = (
        local.create_new_adb
        && local.adb_secure_acl_enabled
        && var.adb_acl_notation_type == "IPアドレスまたはCIDRブロック"
      ) ? length(local.adb_acl_cidr_entries) > 0 : true
      error_message = "IPアドレスまたはCIDRブロックによるアクセス制御を使用する場合は、許可する値を入力してください。"
    }
    precondition {
      condition     = local.create_new_adb || trimspace(var.existing_adb_ocid) != ""
      error_message = "existing_adb_ocid must be configured when adb_deployment_mode selects an existing Autonomous AI Database."
    }
    precondition {
      condition = !var.deploy_suite || local.create_new_adb || var.adb_app_user_enabled || (
        trimspace(var.existing_oracle_user) != ""
        && trimspace(var.existing_oracle_password) != ""
      )
      error_message = "existing_adb_ocid, existing_oracle_user, and existing_oracle_password must be configured when adb_deployment_mode selects an existing Autonomous AI Database and adb_app_user_enabled is false."
    }
    # アプリ用の DB ユーザー（#1668）。名前とパスワードの形は variables.tf の validation、ここでは入力どうしの関係を見る。
    precondition {
      condition     = !var.deploy_suite || !var.adb_app_user_enabled || trimspace(var.adb_app_user_password) != ""
      error_message = "adb_app_user_password must be configured when adb_app_user_enabled is true."
    }
    precondition {
      condition     = !var.deploy_suite || !var.adb_app_user_enabled || local.create_new_adb || trimspace(var.existing_adb_admin_password) != ""
      error_message = "existing_adb_admin_password (the ADMIN password of the existing Autonomous AI Database) must be configured when adb_app_user_enabled is true. The Compute instance connects as ADMIN to create the application database user."
    }
    precondition {
      condition     = !var.deploy_suite || !var.adb_app_user_enabled || !strcontains(lower(var.adb_app_user_password), lower(local.adb_app_user))
      error_message = "adb_app_user_password must not contain adb_app_user_name (Autonomous AI Database password rule)."
    }
    precondition {
      condition     = trimspace(local.effective_adb_ocid) != ""
      error_message = "An Autonomous AI Database OCID is required to generate the wallet."
    }
    precondition {
      condition     = trimspace(local.effective_oracle_wallet_password) != ""
      error_message = "A wallet password is required to generate the Autonomous AI Database wallet (with deploy_suite=false and an existing Autonomous AI Database, enter existing_adb_admin_password)."
    }
  }
}

# Wallet を小さくして cloud-init に入れる（user_data の上限に収めるため）。
# Wallet の内容は query（stdin）で渡す。作業ディレクトリのファイルを経由すると、次の plan でファイルが無く
# （Resource Manager は job ごとに作業ディレクトリが新しい）、wallet_content が apply の時点まで決まらず、
# 入力を変えなくても Compute が作り直される（#5945）。Wallet の資源は state にあり、内容は plan の時点で決まる。
data "external" "wallet_files" {
  program = ["bash", "${path.module}/extract_wallet.sh"]
  query = {
    wallet_base64 = oci_database_autonomous_database_wallet.generated_autonomous_database_wallet.content
  }
}
