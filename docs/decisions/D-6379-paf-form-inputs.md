---
id: D-6379
status: approved
decided: 2026-12-11
issue: 6379
guards:
  - terraform/scripts/tests/test_paf_stack.py
  - terraform/scripts/tests/test_paf_host.py
---

# D-6379 PAF の配備フォームはパスワードを直接入力し、Vault を使わない

## 決定

PAF の管理者パスワード・専用 DB パスワード・コンテナレジストリの Auth Token はフォームで入力し、専用 VM へ cloud-init で渡す。Vault と secret は使わない。共有 ADB の ADMIN パスワードは ADB の入力（新規の `adb_password`・既存の `existing_adb_admin_password`）を使い、Terraform job の管理処理だけが使う（専用 VM には渡さない。D-6371 を維持）。

コンテナイメージは一覧から選ぶ。既定は `container-registry.oracle.com/database/applied-ai:26.10.1.0.0`（ログインが必要）で、ほかは「手入力」で指定する。ユーザー名が空ならログインしない。Marketplace の stack と同じ OCIR のリポジトリ（kix・nrt・iad）は一覧に出さない（利用者の判断、#6384）。

管理者ユーザー（既定 `system_admin@example.com`）と専用 DB ユーザー名（既定 `AGENT_FACTORY_APP_USER`）はフォームで変えられる。所有の照合は名前ではなく、配備ごとの乱数の接尾辞を持つ専用台帳・profile・VM のタグで行う。

フォームは主 Compute と同じ形にそろえる（「PAF の構成」と「PAF のネットワーク」、SSH 公開鍵は構成の最後）。主 Compute・bastion の SSH 公開鍵もそれぞれの構成の最後に置く。

## 理由

利用者の判断（2026-12-11）。配備の前に Vault・キー・secret を用意させる手間を省き、Marketplace の PAF の stack と同じ入力の流れにするため。

## 採らなかった案

- Vault の secret を一覧から選ばせる（#6381 の初版）。準備の手間が大きく、リージョンの Vault の上限に当たることがあった。
- stack が secret を自動で作る。Vault の用意は残るため採らなかった。
- イメージの版だけを入力させる。Marketplace と同じリポジトリも選べるよう、完全な参照の一覧と手入力にした。

## AI への指示

cloud-init のメタデータは VM を参照できる利用者が読めることを、フォームと README に書き続ける。ADB の ADMIN パスワードを専用 VM に渡さない。同名の既存 DB ユーザーは引き継がず止める（D-6371）。

## 守るテスト

`terraform/scripts/tests/test_paf_stack.py` はフォームの既定・入力の型・前提条件（イメージの形とレジストリの認証の組）と、ユーザー名と接尾辞による所有の照合を検証する。`terraform/scripts/tests/test_paf_host.py` は管理者ユーザーの受け渡しと、公開リポジトリでログインしないことを検証する。
