# Oracle AI Data Platform Workbench（AIDP。任意の配備。#5917）。
# - deploy_aidp=true のときだけ 1 つ作る（既定 false）。置き場所は ADB のコンパートメント。
# - AI 機能（Knowledge Base・Agent）の vector DB は、既定で AIDP 専用の ADB（DW・公開。AIDP の画面の「Create new」と同じ考え方）を
#   作って関連付ける（D-6442）。stack の ADB（LH・プライベート）では有効化が作成の timeout を超えるか終わらないため。
#   aidp_vector_db_create=false なら stack の ADB（新規 / 既存）を関連付ける。関連付けには ADMIN のパスワードが要る
#   （AIDP が ADB に自分の schema を作る）。Vault は作らず vector_db_admin_cred で渡す（値は state に残る）。
# - is_enable_ai_feature は後から変えると資源が作り直される（ForceNew）ため、既定で有効にする。
# - IAM policy は stack で作らない（tenancy の範囲の policy を含むため）。無いと作成が 20〜40 分後に失敗するので、
#   確認の入力（aidp_iam_policies_confirmed）で止める。要る policy は terraform/README.md「Oracle AI Data Platform」。
# - workspace・cluster・External Catalog・AIDP の Agent は Terraform の資源が無く、AIDP の画面で作る。
# - External Catalog が ADB に接続する DB ユーザー（aidp_db_user_name）は、Compute の suite-init.sh が ADMIN で作る
#   （platform/deploy/suite-db-user.py apply-aidp）。Terraform からは DB に接続しない。deploy_suite=false（#6430）では
#   主 Compute が無いので作らず、その入力も求めない。
locals {
  aidp_db_user = upper(trimspace(var.aidp_db_user_name))
  # AI 機能が stack の ADB を vector DB にするか（D-6442。既定は専用の ADB を作る）。
  aidp_vector_db_on_stack_adb = var.deploy_aidp && var.aidp_ai_feature_enabled && !var.aidp_vector_db_create
  aidp_vector_db_dedicated    = var.deploy_aidp && var.aidp_ai_feature_enabled && var.aidp_vector_db_create
  # AI 機能に関連付ける ADB の workload（専用は DW、stack の新規は入力、既存は ADB の値）。LH では有効化が作成の timeout を超える（D-6436）。
  aidp_vector_db_workload = var.aidp_vector_db_create ? "DW" : local.create_new_adb ? var.adb_workload : try(data.oci_database_autonomous_database.selected_existing_adb[0].db_workload, "")
  aidp_ocid               = var.deploy_aidp ? oci_ai_data_platform_ai_data_platform.suite[0].id : ""
  # 画面の host は「alias key ＋ リージョンの 3 文字の符号」（資源の属性に URL は無い。実環境と画面の実装で確認。#5917）。
  # 対応リージョン（variables.tf の region の validation）と同じ並びにする。
  aidp_region_keys = {
    "ap-tokyo-1"   = "nrt"
    "ap-osaka-1"   = "kix"
    "us-chicago-1" = "ord"
  }
  aidp_url = var.deploy_aidp ? "https://${oci_ai_data_platform_ai_data_platform.suite[0].alias_key}${local.aidp_region_keys[var.region]}.datalake.oci.oraclecloud.com/" : ""
  # Workbench REST API（workspace・catalog・Agent など）の基点。公式文書の例は /api/ を挟むが、実環境では
  # /api/ を挟むと 404 になり、挟まない形で応答する（2026-11 に Osaka で確認）。
  aidp_api_endpoint = var.deploy_aidp ? "https://aidp.${var.region}.oci.oraclecloud.com/20260430/aiDataPlatforms/${local.aidp_ocid}" : ""
}

resource "oci_ai_data_platform_ai_data_platform" "suite" {
  count = var.deploy_aidp ? 1 : 0

  compartment_id         = var.adb_compartment_ocid
  display_name           = var.aidp_display_name
  default_workspace_name = var.aidp_default_workspace_name
  is_enable_ai_feature   = var.aidp_ai_feature_enabled
  vector_db_id           = !var.aidp_ai_feature_enabled ? null : var.aidp_vector_db_create ? oci_database_autonomous_database.aidp_vector_db[0].id : local.effective_adb_ocid
  vector_db_admin_cred   = !var.aidp_ai_feature_enabled ? null : var.aidp_vector_db_create ? var.aidp_vector_db_admin_password : local.effective_adb_admin_password

  # 作成は 20〜40 分かかることがある。provider の実装の既定（60 分。資源の文書の 20 分とは違う）と同じ値を明示する。
  timeouts {
    create = "60m"
    update = "60m"
    delete = "60m"
  }

  lifecycle {
    precondition {
      condition     = var.aidp_iam_policies_confirmed
      error_message = "Oracle AI Data Platform の IAM policy を設定してから、aidp_iam_policies_confirmed を true にしてください（要る policy は terraform/README.md「Oracle AI Data Platform」。stack は policy を作りません）。"
    }
    precondition {
      condition     = local.create_new_adb || trimspace(var.existing_adb_admin_password) != "" || !(var.deploy_suite || local.aidp_vector_db_on_stack_adb)
      error_message = "既存の Autonomous AI Database の ADMIN のパスワード（existing_adb_admin_password）が必要です（AIDP 用の DB ユーザーの作成と、stack の ADB を vector DB にするときの関連付けに使います）。"
    }
    precondition {
      condition     = !local.aidp_vector_db_dedicated || trimspace(var.aidp_vector_db_admin_password) != ""
      error_message = "AIDP 専用の vector DB を作るときは、その ADMIN のパスワード（aidp_vector_db_admin_password）が必要です。"
    }
    precondition {
      # AIDP のサービスは LH の ADB でも作成を受け付けるが、AI 機能は ENABLING のまま約 65 分かかり、provider の作成の
      # timeout（60 分）を超える（2026-12-13 に Chicago で、ほかの入力を同じにして DW は約 3 分で READY。#6436・#6440）。
      condition     = !var.aidp_ai_feature_enabled || local.aidp_vector_db_workload != "LH"
      error_message = "workload が LH の Autonomous AI Database では、Oracle AI Data Platform の AI 機能の有効化に約 65 分かかり、作成の timeout（60 分）を超えます。「AIDP 専用の vector DB を作る」（aidp_vector_db_create）をオンにしてください。"
    }
    precondition {
      condition     = !var.deploy_suite || trimspace(var.aidp_db_user_password) != ""
      error_message = "deploy_aidp=true で主 Compute を作るときは、AIDP 用の DB ユーザーのパスワード（aidp_db_user_password）が必要です。"
    }
    precondition {
      condition     = !var.deploy_suite || local.aidp_db_user != upper(trimspace(local.effective_oracle_user))
      error_message = "aidp_db_user_name は、3 製品の接続のユーザー（アプリ用の DB ユーザー・ADMIN・既存の DB のユーザー）と別の名前にしてください。"
    }
    precondition {
      condition     = !var.deploy_suite || !strcontains(lower(var.aidp_db_user_password), lower(local.aidp_db_user))
      error_message = "aidp_db_user_password に aidp_db_user_name を含めないでください（Autonomous AI Database のパスワードの規則）。"
    }
  }
}

# AIDP 専用の vector DB（D-6442）。AIDP の画面の「Create new」と同じ考え方で、DW・公開（mTLS）にする。
# ponytail: PoC 用の固定の大きさ（ECPU 2・1 TB・バックアップ 1 日・自動スケールなし）。本番の大きさが要るなら入力を足す。
resource "random_string" "aidp_vector_db_suffix" {
  count   = local.aidp_vector_db_dedicated ? 1 : 0
  length  = 8
  upper   = false
  special = false
}

resource "oci_database_autonomous_database" "aidp_vector_db" {
  count                                = local.aidp_vector_db_dedicated ? 1 : 0
  admin_password                       = var.aidp_vector_db_admin_password
  autonomous_maintenance_schedule_type = "REGULAR"
  backup_retention_period_in_days      = 1
  character_set                        = "AL32UTF8"
  compartment_id                       = var.adb_compartment_ocid
  compute_count                        = 2
  compute_model                        = "ECPU"
  data_storage_size_in_tbs             = 1
  db_name                              = "AIDP${upper(random_string.aidp_vector_db_suffix[0].result)}"
  db_version                           = "26ai"
  db_workload                          = "DW"
  display_name                         = "${var.aidp_display_name}-vector-db"
  is_auto_scaling_enabled              = false
  is_auto_scaling_for_storage_enabled  = false
  is_dedicated                         = false
  is_mtls_connection_required          = true
  license_model                        = var.license_model
  ncharacter_set                       = "AL16UTF16"
}
