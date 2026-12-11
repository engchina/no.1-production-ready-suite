# PAF の管理処理は job の資格で動かす。VM に渡すのは常用 secret の参照だけ。
data "oci_core_subnet" "paf" {
  count     = var.deploy_paf ? 1 : 0
  subnet_id = var.paf_subnet_id
}

resource "random_id" "paf" {
  count       = var.deploy_paf ? 1 : 0
  byte_length = 10
}

# レジストリの認証情報は username と token の入力から組み立て、専用 VM が読む JSON の secret にする。
resource "oci_vault_secret" "paf_registry" {
  count          = var.deploy_paf ? 1 : 0
  depends_on     = [terraform_data.paf_preflight]
  compartment_id = var.paf_vault_compartment_id
  vault_id       = var.paf_vault_id
  key_id         = var.paf_vault_key_id
  secret_name    = "paf-registry-${random_id.paf[0].hex}"
  description    = "PAF 専用 VM が Oracle Container Registry にログインする認証情報"
  secret_content {
    content_type = "BASE64"
    content      = base64encode(jsonencode({ username = trimspace(var.paf_registry_username), token = var.paf_registry_token }))
  }
}

locals {
  paf_db_user = var.deploy_paf ? "PAF_${upper(random_id.paf[0].hex)}" : ""
  paf_management = {
    adb        = local.effective_adb_ocid
    alias      = "${lower(local.effective_adb_name)}_tp"
    admin      = var.paf_adb_admin_password_secret_id
    password   = var.paf_db_password_secret_id
    region     = var.region
    username   = local.paf_db_user
    private_ip = local.paf_use_rm_private_endpoint ? one(data.oci_resourcemanager_private_endpoint_reachable_ip.paf[*].ip_address) : ""
  }
  paf_use_rm_private_endpoint = var.deploy_paf && var.paf_rm_private_endpoint_id != ""
  paf_container_image         = "container-registry.oracle.com/database/applied-ai:${var.paf_container_image_version}"
  paf_registry_secret_id      = one(oci_vault_secret.paf_registry[*].id)
  paf_private_ip              = local.create_new_adb ? one(oci_database_autonomous_database.generated_database_autonomous_database[*].private_endpoint_ip) : one(data.oci_database_autonomous_database.selected_existing_adb[*].private_endpoint_ip)
}

data "oci_resourcemanager_private_endpoint_reachable_ip" "paf" {
  count               = local.paf_use_rm_private_endpoint ? 1 : 0
  private_endpoint_id = var.paf_rm_private_endpoint_id
  private_ip          = local.paf_private_ip
}

resource "terraform_data" "paf_preflight" {
  count            = var.deploy_paf ? 1 : 0
  triggers_replace = [local.paf_management, var.paf_subnet_id, var.paf_image_id]

  lifecycle {
    precondition {
      condition = alltrue([for ocid in [
        var.paf_admin_password_secret_id,
        var.paf_db_password_secret_id,
        var.paf_adb_admin_password_secret_id,
      ] : startswith(ocid, "ocid1.vaultsecret.")])
      error_message = "PAF の管理者・DB の各 secret と、共有 ADB の ADMIN パスワードの Vault secret を選んでください。"
    }
    precondition {
      condition     = length(distinct([var.paf_admin_password_secret_id, var.paf_db_password_secret_id, var.paf_adb_admin_password_secret_id])) == 3
      error_message = "管理処理専用の資格情報と PAF が使う各資格情報は、別々の Vault secret に分けてください。"
    }
    precondition {
      condition     = var.paf_vault_compartment_id != "" && var.paf_vault_id != "" && var.paf_vault_key_id != "" && trimspace(var.paf_registry_username) != "" && var.paf_registry_token != ""
      error_message = "Oracle Container Registry のユーザー名と Auth Token、secret を作る Vault とキーを指定してください。"
    }
    precondition {
      condition     = var.paf_vcn_id != "" && data.oci_core_subnet.paf[0].vcn_id == var.paf_vcn_id && trimspace(var.paf_ssh_public_key) != "" && var.paf_image_id != ""
      error_message = "PAF の VCN とそのサブネット、専用 SSH 公開鍵、ホストイメージを指定してください。"
    }
    precondition {
      condition     = can(regex("^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$", var.paf_container_image_version)) && lower(var.paf_container_image_version) != "latest"
      error_message = "database/applied-ai の版のタグ（例 26.10.1.0.0）を指定してください。latest は使えません。"
    }
  }
  provisioner "local-exec" {
    command     = "bash paf/manage.sh check"
    working_dir = path.module
    environment = { PAF_MANAGEMENT = jsonencode(local.paf_management) }
  }
}

# 常用資格・コンテナの参照変更を専用 VM の置換として Plan に出す。
resource "terraform_data" "paf_host_configuration" {
  count = var.deploy_paf ? 1 : 0
  triggers_replace = [var.paf_subnet_id, var.paf_image_id, var.paf_db_password_secret_id, var.paf_admin_password_secret_id,
  local.paf_registry_secret_id, local.paf_container_image]
}

resource "oci_core_instance" "paf" {
  count                = var.deploy_paf ? 1 : 0
  depends_on           = [terraform_data.paf_preflight]
  compartment_id       = var.compartment_ocid
  availability_domain  = var.availability_domain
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
  }
  instance_options {
    are_legacy_imds_endpoints_disabled = true
  }
  freeform_tags = { "paf-owner" = local.paf_db_user }
  lifecycle {
    replace_triggered_by = [terraform_data.paf_host_configuration[0]]
  }
  metadata = {
    ssh_authorized_keys = var.paf_ssh_public_key
    user_data = base64gzip(templatefile("${path.module}/paf/cloud-init.yaml", {
      installer = base64encode(file("${path.module}/paf/install.sh"))
      agent     = base64encode(file("${path.module}/paf/host.py"))
      settings = base64encode(jsonencode({
        adb      = local.effective_adb_ocid
        alias    = local.paf_management.alias
        username = local.paf_db_user
        admin    = var.paf_admin_password_secret_id
        password = var.paf_db_password_secret_id
        registry = local.paf_registry_secret_id
        image    = local.paf_container_image
        region   = var.region
      }))
    }))
  }
}

# 建てる処理の失敗で taint される資源と分け、作業開始前に後始末を state に記録する。
resource "terraform_data" "paf_cleanup" {
  count            = var.deploy_paf ? 1 : 0
  input            = merge(local.paf_management, { instance = oci_core_instance.paf[0].id, compartment = var.compartment_ocid })
  triggers_replace = [oci_core_instance.paf[0].id, local.effective_adb_ocid]
  provisioner "local-exec" {
    when        = destroy
    command     = "bash paf/manage.sh delete"
    working_dir = path.module
    environment = { PAF_MANAGEMENT = jsonencode(self.output) }
  }
}

resource "terraform_data" "paf_configure" {
  count            = var.deploy_paf ? 1 : 0
  triggers_replace = [terraform_data.paf_cleanup[0].id, local.paf_management.password]
  provisioner "local-exec" {
    command     = "bash paf/manage.sh create"
    working_dir = path.module
    environment = { PAF_MANAGEMENT = jsonencode(local.paf_management) }
  }
}

output "paf_url" {
  description = "PAF の HTTPS URL。非公開サブネットでは到達できるネットワークから利用します。"
  value       = var.deploy_paf ? "https://${coalesce(oci_core_instance.paf[0].public_ip, oci_core_instance.paf[0].private_ip)}/" : null
}

# 同じコンパートメントの Suite VM へ権限が波及しないよう instance OCID で限定する。
resource "oci_identity_dynamic_group" "paf" {
  count          = var.deploy_paf ? 1 : 0
  compartment_id = var.tenancy_ocid
  name           = "PAF-${random_id.paf[0].hex}"
  description    = "PAF 専用 VM の instance principal"
  matching_rule  = "instance.id = '${oci_core_instance.paf[0].id}'"
}

resource "oci_identity_policy" "paf" {
  count          = var.deploy_paf ? 1 : 0
  compartment_id = var.tenancy_ocid
  name           = "PAF-${random_id.paf[0].hex}"
  description    = "PAF 専用 VM が必要な Vault、Wallet と VNIC の読み取り"
  statements = concat(
    [for ocid in [var.paf_admin_password_secret_id, var.paf_db_password_secret_id, local.paf_registry_secret_id] : "Allow dynamic-group id ${oci_identity_dynamic_group.paf[0].id} to read secret-bundles in tenancy where target.secret.id = '${ocid}'"],
    ["Allow dynamic-group id ${oci_identity_dynamic_group.paf[0].id} to use autonomous-databases in tenancy where all {target.id = '${local.effective_adb_ocid}', request.operation = 'GenerateAutonomousDatabaseWallet'}",
    "Allow dynamic-group id ${oci_identity_dynamic_group.paf[0].id} to read vnics in compartment id ${var.compartment_ocid} where request.operation = 'GetVnic'"]
  )
}
