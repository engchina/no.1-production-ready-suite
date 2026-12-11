provider "oci" {
  region = var.region
}

# IAM の資源の作成・更新・削除はホーム・リージョンでしかできない（#6401）。PAF の dynamic group と policy が使う。
data "oci_identity_tenancy" "home" {
  count      = var.deploy_paf ? 1 : 0
  tenancy_id = var.tenancy_ocid
}

data "oci_identity_regions" "home" {
  count = var.deploy_paf ? 1 : 0
  filter {
    name   = "key"
    values = [data.oci_identity_tenancy.home[0].home_region_key]
  }
}

provider "oci" {
  alias  = "home"
  region = var.deploy_paf ? data.oci_identity_regions.home[0].regions[0].name : var.region
}
