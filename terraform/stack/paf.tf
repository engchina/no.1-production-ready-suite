# PAF の管理処理は job の資格で動かす。VM には常用の資格情報だけを cloud-init で渡し、ADB の ADMIN パスワードは渡さない（D-6379）。
data "oci_core_subnet" "paf" {
  count     = var.deploy_paf ? 1 : 0
  subnet_id = var.paf_subnet_id
}

resource "random_id" "paf" {
  count       = var.deploy_paf ? 1 : 0
  byte_length = 10
}


locals {
  paf_db_user = var.deploy_paf ? upper(trimspace(var.paf_db_username)) : ""
  paf_suffix  = var.deploy_paf ? upper(random_id.paf[0].hex) : ""
  paf_management = {
    adb        = local.effective_adb_ocid
    alias      = "${lower(local.effective_adb_name)}_tp"
    admin      = local.effective_adb_admin_password
    password   = var.paf_db_password
    region     = var.region
    username   = local.paf_db_user
    suffix     = local.paf_suffix
    private_ip = local.paf_use_rm_private_endpoint ? one(data.oci_resourcemanager_private_endpoint_reachable_ip.paf[*].ip_address) : ""
  }
  paf_use_rm_private_endpoint = var.deploy_paf && var.paf_rm_private_endpoint_id != ""
  paf_container_image         = trimspace(var.paf_container_image == "手入力" ? var.paf_container_image_custom : var.paf_container_image)
  paf_availability_domain     = coalesce(var.paf_availability_domain, var.availability_domain)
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
      condition     = var.paf_admin_password != "" && var.paf_db_password != ""
      error_message = "PAF の管理者パスワードと専用 DB パスワードを入力してください。"
    }
    precondition {
      condition     = !startswith(local.paf_container_image, "container-registry.oracle.com/") || (trimspace(var.paf_registry_username) != "" && var.paf_registry_token != "")
      error_message = "container-registry.oracle.com のイメージには、コンテナレジストリのユーザー名と Auth Token を入力してください。"
    }
    precondition {
      condition     = (trimspace(var.paf_registry_username) == "") == (var.paf_registry_token == "")
      error_message = "コンテナレジストリのユーザー名と Auth Token は両方入力するか、両方空にしてください。"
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
      # job は VCN の外で動くため、private endpoint の ADB には RM private endpoint を通してしか届かない。
      condition     = local.paf_private_ip == null || local.paf_private_ip == "" || local.paf_use_rm_private_endpoint
      error_message = "ADB がプライベート・エンドポイントのため、PAF の管理処理は Resource Manager private endpoint を通して接続します。「Resource Manager private endpoint（任意）」で、ADB に届く VCN の private endpoint を選んでください（terraform/README.md の PAF の手順 5）。"
    }
    precondition {
      condition     = can(regex("^[a-z0-9.-]+(:[0-9]+)?/[a-z0-9._/-]+:[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$", local.paf_container_image)) && !endswith(lower(local.paf_container_image), ":latest")
      error_message = "コンテナイメージは <レジストリ>/<リポジトリ>:<版> の形（例 container-registry.oracle.com/database/applied-ai:26.10.1.0.0）で指定してください。latest は使えません。"
    }
  }
  provisioner "local-exec" {
    command     = "bash paf/manage.sh check"
    working_dir = path.module
    environment = { PAF_MANAGEMENT = jsonencode(local.paf_management) }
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
      installer = base64encode(file("${path.module}/paf/install.sh"))
      agent     = base64encode(file("${path.module}/paf/host.py"))
      settings = base64encode(jsonencode({
        adb            = local.effective_adb_ocid
        alias          = local.paf_management.alias
        username       = local.paf_db_user
        admin_username = trimspace(var.paf_admin_username)
        admin          = var.paf_admin_password
        password       = var.paf_db_password
        registry       = { username = trimspace(var.paf_registry_username), token = var.paf_registry_token }
        image          = local.paf_container_image
        region         = var.region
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
  description    = "PAF 専用 VM が必要な Wallet と VNIC の読み取り"
  statements = [
    "Allow dynamic-group id ${oci_identity_dynamic_group.paf[0].id} to use autonomous-databases in tenancy where all {target.id = '${local.effective_adb_ocid}', request.operation = 'GenerateAutonomousDatabaseWallet'}",
    "Allow dynamic-group id ${oci_identity_dynamic_group.paf[0].id} to read vnics in compartment id ${var.compartment_ocid} where request.operation = 'GetVnic'",
  ]
}
