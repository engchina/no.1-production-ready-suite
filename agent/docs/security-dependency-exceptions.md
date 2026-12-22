---
title: "依存関係セキュリティ例外"
version: 1.0.0
status: approved
owner: agent
created: 2026-06-28
updated: 2026-12-22
---

# 依存関係セキュリティ例外

## 適用中

- **CVE-2026-137940**（pillow 13.0.0 の `ImageMath` の整数の除算・剰余で process が落ちる）: 最新の 13.0.0 に修正版が無い。Agent と依存 package は `ImageMath` を使わないので影響しない。修正版が出たら上げて解除する（#7000）。

## 追加するとき

例外を追加する場合は、対象 advisory・対象バージョン・解消できない理由・影響・対策・解除条件をこのファイルに記録し、`scripts/check-all.sh` と、毎晩の全件の検査（`.github/workflows/dependency-audit-nightly.yml` の Agent の `args`）の `--ignore-vuln` と対応させてください。

## 解除済み

- **GHSA-537c-gmf6-5ccf**（cryptography wheel 内 OpenSSL）: OCI Python SDK 2.179.0 が `cryptography<47` を要求していたため例外としていた。OCI SDK 2.185 系が修正版を許可したため、`cryptography 50.0.1` へ更新して解除（#4）。
