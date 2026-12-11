---
id: D-6371
status: approved
decided: 2026-12-11
issue: 6371
guards:
  - terraform/scripts/tests/test_paf_stack.py
---

# D-6371 Private Agent Factory の任意配備とデータの所有

## 決定

既定を無効とし、Suite と同じ ADB を使う PAF を専用 Compute に任意配備する。PAF の管理者・常用 DB と ADB 管理資格情報を分け、管理処理だけが ADB 管理資格情報を使用する。公開先は専用 VM の HTTPS 443 とし、コンテナの 8080 はループバックで受ける。

再起動・差分なしの Apply は状態を保持する。無効化または VM 置換を適用すると、当該 VM のディスク・専用の 2 ユーザーとそのオブジェクトを消去する。消去の承認は Plan の確認と Apply で行う。

## 理由

PAF を空の状態から作り直せるようにしつつ、共有 ADB の Suite・AIDP・業務スキーマと外部 Vault secrets を保持するため。

## 採らなかった案

常設の削除許可スイッチは設けない。既存 VCN の疎通・名前解決・セキュリティ規則は配備者が用意し、stack は専用ホストのファイアウォールを設定する。

## AI への指示

管理資格情報不足を専用 VM の作成前に報告する。ユーザーの名前だけで削除を決めず、同名の既存ユーザーは引き継がない。共有 ADB を置換しない。関連する D-1316 と D-6018 を維持する。

## 守るテスト

`terraform/scripts/tests/test_paf_stack.py` は既定、フォームの表示と警告、必須設定と所有確認の失敗経路を検証する。
