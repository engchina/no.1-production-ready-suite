---
id: D-6436
status: superseded
decided: 2026-12-13
issue: 6436
guards:
  - terraform/scripts/tests/test_stack_inputs.py
  - terraform/scripts/tests/test_aidp_inputs.py
---

> **一部を D-6442 が置き換えた（2026-12-13）。** 既定の `DW` は `LH` に戻した。「stack の `LH` の ADB を vector DB にするときは Plan で止める」と「`DW` を選択肢に残す」は D-6442 が引き継ぐ。

# D-6436 stack の ADB の workload の既定は DW（AIDP の AI 機能の有効化は LH の ADB では作成の timeout を超える）

## 決定

- 統合 stack（`terraform/stack`）の `adb_workload` の既定を `DW` にする（#1558 の既定 `LH` を置き換える）。選択肢は `OLTP` / `AJD` / `DW` / `LH`。
- `LH` は選択肢に残す（既存の stack の変数の `LH` を壊さない）。
- Oracle AI Data Platform を配備して AI 機能を有効にするとき（`deploy_aidp` と `aidp_ai_feature_enabled`）、関連付ける ADB（新規は `adb_workload`、既存は ADB の `db_workload`）が `LH` なら Plan で止める。

## 理由

- 測って決めた（2026-12-13、Chicago）。ネットワーク・ほかの入力を同じにして workload だけを変えると、`DW` の ADB では AIDP の AI 機能が約 3 分で `READY` になり、`LH` の ADB では `ENABLING` のまま約 65 分かかって `READY` になった（provider の作成の timeout の 60 分を超えるので、stack の作成は失敗する。#6440 で実測を追記）。AIDP の「新規作成」が自分で作る ADB も `DW`。
- 2026-11-27 の Osaka の配備（当時の既定 `LH`。`terraform/README.md`「実環境で確かめたこと」）では、AI 機能の関連付けができていた。リージョンかサービスの版による違いかは未確認だが、現在の Chicago では `LH` が timeout を超え `DW` は約 3 分なので、一律に `DW` にして `LH` を止める（`DW` はどのリージョンでも AIDP 自身が使う workload）。
- コンソールは `DW` と `LH` のどちらも「レイクハウス」と表示し、公式文書の要件は「26ai 以上」だけなので、利用者は画面から違いに気づけない。止めないと provider の timeout（60 分）まで待たされたうえで失敗する。
- 利用者の判断（2026-12-13。#6436）。

## 採らなかった案

- 既定は `LH` のまま、AIDP のときだけ `LH` を止める: AIDP だけを配備する構成で毎回 `DW` に切り替える必要があり、既定のままで完了しない。
- `LH` を選択肢から外す: 既存の stack の変数（`LH`）が validation で通らなくなる。

## AI への指示

- `adb_workload` の既定を `LH` に戻さない。AIDP の AI 機能が `LH` の ADB で `READY` になることを、AIDP の開発チームの回答か、対応する全リージョンでの実測で確かめるまで、`LH` の検査を外さない。
- `DW` を選択肢から外さない（2026-09 の stack は `DW` を外していた。理由の記録は無い）。

## 守るテスト

- `terraform/scripts/tests/test_stack_inputs.py`（D-6436。既定と選択肢）
- `terraform/scripts/tests/test_aidp_inputs.py`（D-6436。LH の ADB での AI 機能を Plan で止める）
