---
id: D-6442
status: approved
decided: 2026-12-13
issue: 6442
guards:
  - terraform/scripts/tests/test_stack_inputs.py
  - terraform/scripts/tests/test_aidp_inputs.py
---

# D-6442 AIDP の AI 機能の vector DB は既定で専用の ADB（DW・公開）を作る。主 ADB の既定は LH に戻す

## 決定

- 統合 stack（`terraform/stack`）の `adb_workload` の既定を `LH` に戻す（D-6436 の `DW` を置き換える）。選択肢は `OLTP` / `AJD` / `DW` / `LH` のまま。主 ADB のネットワークの既定（プライベート・エンドポイント）は変えない。
- Oracle AI Data Platform の AI 機能の vector DB は、既定で AIDP 専用の ADB を新規に作って関連付ける（`aidp_vector_db_create`、既定 `true`）。AIDP の画面の「Create new」と同じ考え方で、`DW`・パブリック・エンドポイント（mTLS）・ECPU 2・1 TB・バックアップ 1 日・自動スケールなし（PoC 用。本番の構成にしない）。
- 専用の ADB の ADMIN のパスワードは主 ADB と別に入力する（`aidp_vector_db_admin_password`）。
- `aidp_vector_db_create=false` で stack の ADB を関連付け、その ADB が `LH` なら Plan で止める（D-6436 の検査を引き継ぐ）。

## 理由

- 測って決めた（2026-12-13、Chicago）。公開の `DW` は約 3 分で `READY`。公開の `LH` は約 65 分（provider の作成の timeout 60 分を超える）。プライベート・エンドポイントの `DW` は 40 分以上 `ENABLING` のままで、Audit に AIDP の `CreatePrivateEndpoint` が無かった（2026-11-27 の Osaka の成功時は有効化の約 5 分後に作っていた）。IAM policy・security list・route table は Osaka と同じで、こちらの設定では直せない。
- 3 製品の ADB はプライベート・`LH` のまま保ち、AIDP は自分の公開の `DW` の ADB を使えば、どちらの問題も避けられる。AIDP に主 ADB の ADMIN を渡さずに済む（3 製品の表を AIDP の ADMIN の catalog から読み書きされない）。
- 利用者の判断（2026-12-13。#6442）。

## 採らなかった案

- 既定は stack の ADB のまま、専用の ADB を選択肢にする: 既定（`LH`・プライベート）のままでは AI 機能の有効化が終わらない。
- 専用の ADB の ADMIN のパスワードを主 ADB と同じにする: AIDP が持つ資格情報で主 ADB にも入れてしまう。
- 専用の ADB の大きさ・バックアップ・自動スケールを入力にする: PoC 用で、要る利用者がいない（要るときに足す）。

## AI への指示

- `adb_workload` の既定を `DW` にしない。AIDP の AI 機能の vector DB の既定を stack の ADB に戻さない。AIDP の開発チームの回答か、対応する全リージョンでの実測で、`LH`・プライベート・エンドポイントの ADB で AI 機能が 60 分以内に `READY` になると確かめるまで変えない。
- 専用の ADB を本番の構成（自動スケール・長いバックアップ）にしない。

## 守るテスト

- `terraform/scripts/tests/test_stack_inputs.py`（D-6442。既定は `LH`）
- `terraform/scripts/tests/test_aidp_inputs.py`（D-6442。専用の vector DB の構成・ADMIN のパスワード。D-6436 から引き継いだ `LH` の検査）
