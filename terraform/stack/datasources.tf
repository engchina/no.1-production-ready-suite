data "oci_core_subnet" "selected_compute_subnet" {
  count     = var.deploy_suite ? 1 : 0
  subnet_id = var.subnet_ai_subnet_id
}
