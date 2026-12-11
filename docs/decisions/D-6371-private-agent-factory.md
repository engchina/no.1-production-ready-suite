---
id: D-6371
status: approved
decided: 2026-12-11
issue: 6371
guards:
  - terraform/scripts/tests/test_paf_stack.py
  - terraform/scripts/tests/test_paf_host.py
---

# D-6371 Private Agent Factory の任意配備とデータの所有

## 決定

既定を無効とし、Suite と同じ ADB を使う PAF を専用 Compute に任意配備する。公開先は専用 VM の HTTPS 443 とし、コンテナの 8080 はループバックで受ける。

PAF の DB 管理（権限の確認・専用 2 ユーザーと profile・所有台帳の作成と削除）は、主 Compute と同じく専用 VM の初回起動で、共有 ADB の ADMIN として行う。ADMIN パスワードは cloud-init で VM に渡し、作成後は VM のファイルから消す。Resource Manager の job は ADB に接続しない（#6397 で変更。それまでは job の `local-exec` で管理し、ADMIN を VM に渡さなかった）。

再起動・差分なしの Apply は状態を保持する。VM 置換を適用すると、新しい VM が初回起動で、前の VM のディスク・専用の 2 ユーザーとそのオブジェクトを消してから作り直す。無効化では DB ユーザーを消さず、手で消す（terraform/README.md）。消去の承認は Plan の確認と Apply で行う。

## 理由

利用者の判断（2026-12-11、#6397）。Resource Manager private endpoint を用意せずに、プライベート・エンドポイントの ADB へ配備できるようにするため。

PAF を空の状態から作り直せるようにしつつ、共有 ADB の Suite・AIDP・業務スキーマと外部 Vault secrets を保持するため。

## 採らなかった案

- job の `local-exec` で DB を管理する（#6371 の初版）。job は VCN の外で動くため、プライベート・エンドポイントの ADB には Resource Manager private endpoint が要った。利用者の判断（2026-12-11）で、private endpoint を作らない形にした。
- job が OCI Run Command で VM に DB 管理を実行させる。無効化でも消せるが、Run Command の plugin と権限が増えるため採らなかった。

常設の削除許可スイッチは設けない。既存 VCN の疎通・名前解決・セキュリティ規則は配備者が用意し、stack は専用ホストのファイアウォールを設定する。

## AI への指示

管理資格情報不足は専用 VM の初回起動のログで報告する（Apply は成功する）。ADMIN の認証が拒否されたら再試行しない（共有 ADB の ADMIN のロックで Suite を巻き込まない）。ユーザーの名前だけで削除を決めず、同名の既存ユーザーは引き継がない。共有 ADB を置換しない。関連する D-1316 と D-6018 を維持する。

## 守るテスト

`terraform/scripts/tests/test_paf_stack.py` は既定、フォームの表示と警告、必須設定と所有確認の失敗経路を検証する。`terraform/scripts/tests/test_paf_host.py` は、VM の初回だけ ADMIN で確認・前の専用ユーザーの削除・作成を行い、ADMIN パスワードを VM のファイルから消すことを検証する。
