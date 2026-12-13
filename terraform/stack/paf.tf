# PAF の DB 管理（専用ユーザーの確認・作成・置換時の削除）は専用 VM の初回起動で行う。
# job は VCN の外で動き private endpoint の ADB に届かないため、主 Compute と同じく ADMIN パスワードを cloud-init で VM に渡す（D-6371）。
data "oci_core_subnet" "paf" {
  count     = var.deploy_paf ? 1 : 0
  subnet_id = var.paf_subnet_id
}

resource "random_id" "paf" {
  count       = var.deploy_paf ? 1 : 0
  byte_length = 10
}

# 主 Compute と同じく、Wallet は Terraform が作って cloud-init で渡す（VM に IAM の権限を持たせない。#6403）。
# パスワードは PAF 専用にする（主 Compute の Wallet のパスワードはアプリ用の DB ユーザーのパスワード）。
resource "random_password" "paf_wallet" {
  count       = var.deploy_paf ? 1 : 0
  length      = 24
  special     = false
  min_upper   = 1
  min_lower   = 1
  min_numeric = 1
}

resource "oci_database_autonomous_database_wallet" "paf" {
  count                  = var.deploy_paf ? 1 : 0
  autonomous_database_id = local.effective_adb_ocid
  password               = random_password.paf_wallet[0].result
  base64_encode_content  = "true"
  generate_type          = "SINGLE"
}

# user_data の上限に収めるため、主 Compute と同じく使わないファイル（Java 用の jks・ewallet.p12 など）を除く。
# 公式の手順（deploy-from-image の Wallet の型）がコンテナに求めるのは ewallet.pem とそのパスワードの secret。
# 完全な Wallet は 32 KB の上限を超える。
data "external" "paf_wallet" {
  count   = var.deploy_paf ? 1 : 0
  program = ["bash", "${path.module}/extract_wallet.sh"]
  query   = { wallet_base64 = oci_database_autonomous_database_wallet.paf[0].content }
}


locals {
  paf_db_user             = var.deploy_paf ? upper(trimspace(var.paf_db_username)) : ""
  paf_suffix              = var.deploy_paf ? upper(random_id.paf[0].hex) : ""
  paf_container_image     = trimspace(var.paf_container_image == "手入力" ? var.paf_container_image_custom : var.paf_container_image)
  paf_availability_domain = trimspace(var.paf_availability_domain) != "" ? var.paf_availability_domain : var.availability_domain
}

resource "terraform_data" "paf_preflight" {
  count = var.deploy_paf ? 1 : 0

  lifecycle {
    precondition {
      condition     = var.paf_admin_password != "" && var.paf_db_password != ""
      error_message = "PAF の管理者パスワードと専用 DB パスワードを入力してください。"
    }
    precondition {
      condition     = !startswith(local.paf_container_image, "container-registry.oracle.com/") || (trimspace(var.paf_registry_username) != "" && var.paf_registry_token != "")
      error_message = "container-registry.oracle.com のイメージには、コンテナレジストリのユーザー名と Auth Token を入力してください。"
    }
    precondition {
      # 受諾していないと、ログインできても VM で pull が拒否される（#6409）。
      condition     = !startswith(local.paf_container_image, "container-registry.oracle.com/") || var.paf_registry_terms_accepted
      error_message = "container-registry.oracle.com のイメージは、https://container-registry.oracle.com/ords/ocr/ba/database/applied-ai で使用許諾を受諾し、フォームの「使用許諾を受諾した」をチェックしてください。"
    }
    precondition {
      condition     = (trimspace(var.paf_registry_username) == "") == (var.paf_registry_token == "")
      error_message = "コンテナレジストリのユーザー名と Auth Token は両方入力するか、両方空にしてください。"
    }
    precondition {
      condition     = trimspace(local.paf_availability_domain) != ""
      error_message = "PAF の可用性ドメイン（paf_availability_domain）を指定してください（既定の主 Compute の可用性ドメインが空です）。"
    }
    precondition {
      condition     = trimspace(local.effective_adb_admin_password) != ""
      error_message = "共有 ADB の ADMIN パスワードを入力してください（既存の ADB では existing_adb_admin_password）。"
    }
    precondition {
      condition     = var.paf_vcn_id != "" && data.oci_core_subnet.paf[0].vcn_id == var.paf_vcn_id && trimspace(var.paf_ssh_public_key) != "" && var.paf_image_id != ""
      error_message = "PAF の VCN とそのサブネット、専用 SSH 公開鍵、ホストイメージを指定してください。"
    }
    precondition {
      condition     = can(regex("^[a-z0-9.-]+(:[0-9]+)?/[a-z0-9._/-]+:[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$", local.paf_container_image)) && !endswith(lower(local.paf_container_image), ":latest")
      error_message = "コンテナイメージは <レジストリ>/<リポジトリ>:<版> の形（例 container-registry.oracle.com/database/applied-ai:26.10.1.0.0）で指定してください。latest は使えません。"
    }
  }
}

# 常用資格・コンテナの参照の変更を専用 VM の置換として Plan に出す（cloud-init は初回だけ動く）。
resource "terraform_data" "paf_host_configuration" {
  count = var.deploy_paf ? 1 : 0
  triggers_replace = [var.paf_subnet_id, var.paf_image_id, var.paf_db_password, var.paf_admin_password, var.paf_admin_username,
  local.paf_db_user, var.paf_registry_username, var.paf_registry_token, local.paf_container_image]
}

resource "oci_core_instance" "paf" {
  count                = var.deploy_paf ? 1 : 0
  depends_on           = [terraform_data.paf_preflight]
  compartment_id       = var.compartment_ocid
  availability_domain  = local.paf_availability_domain
  display_name         = "Private Agent Factory"
  shape                = var.paf_shape
  preserve_boot_volume = false

  shape_config {
    ocpus         = var.paf_ocpus
    memory_in_gbs = var.paf_memory_in_gbs
  }
  create_vnic_details {
    subnet_id        = var.paf_subnet_id
    assign_public_ip = !data.oci_core_subnet.paf[0].prohibit_public_ip_on_vnic
  }
  source_details {
    source_id               = var.paf_image_id
    source_type             = "image"
    boot_volume_size_in_gbs = var.paf_boot_volume_size_in_gbs
    boot_volume_vpus_per_gb = var.paf_boot_volume_vpus
  }
  instance_options {
    are_legacy_imds_endpoints_disabled = true
  }
  freeform_tags = { "paf-owner" = local.paf_suffix }
  lifecycle {
    replace_triggered_by = [terraform_data.paf_host_configuration[0]]
  }
  metadata = {
    ssh_authorized_keys = var.paf_ssh_public_key
    user_data = base64gzip(templatefile("${path.module}/paf/cloud-init.yaml", {
      installer = base64gzip(file("${path.module}/paf/install.sh"))
      agent     = base64gzip(file("${path.module}/paf/host.py"))
      database  = base64gzip(file("${path.module}/paf/manage.py"))
      wallet    = data.external.paf_wallet[0].result.wallet_content
      settings = base64encode(jsonencode({
        adb            = local.effective_adb_ocid
        alias          = "${lower(local.effective_adb_name)}_tp"
        username       = local.paf_db_user
        suffix         = local.paf_suffix
        adb_admin      = local.effective_adb_admin_password
        admin_username = trimspace(var.paf_admin_username)
        admin          = var.paf_admin_password
        password       = var.paf_db_password
        registry       = { username = trimspace(var.paf_registry_username), token = var.paf_registry_token }
        image          = local.paf_container_image
        wallet         = random_password.paf_wallet[0].result
        public_ip      = !data.oci_core_subnet.paf[0].prohibit_public_ip_on_vnic
      }))
    }))
  }
}

output "paf_url" {
  description = "PAF の HTTPS URL。非公開サブネットでは到達できるネットワークから利用します。"
  value       = var.deploy_paf ? "https://${coalesce(oci_core_instance.paf[0].public_ip, oci_core_instance.paf[0].private_ip)}/" : null
}
