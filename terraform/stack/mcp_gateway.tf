# MCP の入口の API Gateway（任意の配備。#6023）。
# - 自作の CA を信頼に足せない MCP クライアント（Oracle AI Data Platform の Agent の Remote MCP server など）のために、
#   OCI API Gateway（PUBLIC）を前に置き、各製品の MCP の入口（/<製品>/api/mcp）だけを Compute の private IP へ転送する。
#   Gateway の既定のホスト名には OCI が管理する公開の CA の証明書が付く（独自のドメイン・証明書は使わない）。
# - Gateway → Compute は同じ VCN の中。Compute の証明書は自作なので、この区間だけ証明書の確認を外す（HTTPS のとき）。
# - deploy_mcp_gateway=true のときだけ作る（既定 false）。置き場所は Compute のコンパートメント。
# - 転送するのは、mcp_gateway_products のうち配備した製品だけ。画面やほかの API は Gateway から見えない。
# - stack はセキュリティ・リスト・NSG を作らない（#259）。要る規則（送信元 → Gateway の 443、Gateway のサブネット →
#   Compute の公開 port）と IAM policy は terraform/README.md「MCP の入口の API Gateway」。既存の NSG は
#   mcp_gateway_nsg_ids で付けられる。
# - Compute の cloud-init には何も書かない（後から切り替えても Compute は作り直されない）。
# - 転送する要求に、その製品の Gateway の公開の URL を header（X-Prs-Mcp-Public-Url）で付ける
#   （呼び出し元が付けた同じ header は上書きする）。Agent は MCP の応答で返すファイルの URL のホストを
#   これで Gateway にする（Compute へ直接来た呼び出しは PLATFORM_PUBLIC_BASE_URL のまま。#6486）。
locals {
  mcp_gateway_deployed_products = local.product_enabled
  # カンマ区切りの入力（#6034）を分け、配備した製品だけを残す。
  mcp_gateway_requested_products = distinct([for p in split(",", var.mcp_gateway_products) : trimspace(p) if trimspace(p) != ""])
  mcp_gateway_products           = var.deploy_mcp_gateway ? [for p in local.mcp_gateway_requested_products : p if local.mcp_gateway_deployed_products[p]] : []
  mcp_gateway_subnet_id          = trimspace(var.mcp_gateway_subnet_id) != "" ? trimspace(var.mcp_gateway_subnet_id) : var.subnet_ai_subnet_id
  # 転送先は Compute の private IP の Nginx（3 製品を 1 台に置く。#1316）。
  mcp_gateway_private_ip = try(oci_core_instance.suite[0].private_ip, "")
  mcp_gateway_backend_base = var.https_enabled ? (
    "https://${local.mcp_gateway_private_ip}${var.https_port != 443 ? ":${var.https_port}" : ""}"
    ) : (
    "http://${local.mcp_gateway_private_ip}${var.http_port != 80 ? ":${var.http_port}" : ""}"
  )
  mcp_gateway_path_prefix = "/suite"
}

data "oci_core_subnet" "mcp_gateway" {
  count     = var.deploy_mcp_gateway ? 1 : 0
  subnet_id = local.mcp_gateway_subnet_id
}

resource "oci_apigateway_gateway" "mcp" {
  count = var.deploy_mcp_gateway ? 1 : 0

  compartment_id             = var.compartment_ocid
  display_name               = "${var.instance_display_name}-mcp-gateway"
  endpoint_type              = "PUBLIC"
  subnet_id                  = local.mcp_gateway_subnet_id
  network_security_group_ids = var.mcp_gateway_nsg_ids

  lifecycle {
    precondition {
      condition     = var.deploy_suite
      error_message = "MCP の入口の API Gateway は主 Compute へ転送するため、deploy_suite=true のときだけ作れます。"
    }
    precondition {
      condition     = !data.oci_core_subnet.mcp_gateway[0].prohibit_public_ip_on_vnic
      error_message = "MCP の入口の API Gateway は PUBLIC のため、public のサブネットに置きます。Compute のサブネットが private のときは mcp_gateway_subnet_id に public のサブネットを指定してください。"
    }
  }
}

resource "oci_apigateway_deployment" "mcp" {
  count = var.deploy_mcp_gateway ? 1 : 0

  compartment_id = var.compartment_ocid
  gateway_id     = oci_apigateway_gateway.mcp[0].id
  display_name   = "${var.instance_display_name}-mcp"
  path_prefix    = local.mcp_gateway_path_prefix

  specification {
    dynamic "routes" {
      for_each = local.mcp_gateway_products
      content {
        # Streamable HTTP の MCP（POST の要求・GET の通知の stream・DELETE のセッションの終了）。
        path    = "/${routes.value}/api/mcp"
        methods = ["GET", "POST", "DELETE"]
        request_policies {
          header_transformations {
            set_headers {
              items {
                name      = "X-Prs-Mcp-Public-Url"
                values    = ["https://${oci_apigateway_gateway.mcp[0].hostname}${local.mcp_gateway_path_prefix}/${routes.value}/api/mcp"]
                if_exists = "OVERWRITE"
              }
            }
          }
        }
        backend {
          type                    = "HTTP_BACKEND"
          url                     = "${local.mcp_gateway_backend_base}/${routes.value}/api/mcp"
          is_ssl_verify_disabled  = var.https_enabled
          read_timeout_in_seconds = 300 # API Gateway の上限。応答の間が 300 秒を超えると切れる（README）
        }
      }
    }
  }

  lifecycle {
    precondition {
      condition     = length(local.mcp_gateway_products) > 0
      error_message = "mcp_gateway_products に、配備する製品（deploy_rag / deploy_nl2sql / deploy_agent）を 1 つ以上含めてください。"
    }
  }
}
