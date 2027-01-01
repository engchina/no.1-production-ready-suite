---
id: D-7610
status: approved
decided: 2027-01-01
issue: 7610
guards:
  - nl2sql/backend/tests/test_nl2sql_profile_assets_lock.py
---

# D-7610 同じ業務プロファイルの反映と削除は、1 つずつ順番に動かす

## 決定

- 同じ業務プロファイルの Oracle への反映と削除は、同時に動かさない。後から来た方は、前の実行が終わってから動く。
- 反映中も保存できる。最後に保存した内容が Oracle に残る。
- 削除中の保存は「削除中です」と断る（#7611）。

## 理由

反映と削除は元に戻せない（`DBMS_CLOUD_AI` のプロファイルを消して作り直す）。重なると、古い内容が Oracle に残るか、業務プロファイルと Oracle の資産の片方だけが残る。反映は数分かかることがあるので、その間の保存まで止めない。

## AI への指示

- 業務プロファイルの Oracle の資産を書く・消す入口は、どれも `Nl2SqlService.profile_assets_lock()` を通す。process の中の lock に置き換えない（API と worker が重なる）。
- 反映は、受付の時の版ではなく、保存済みの最新の版を書き終えるまで続ける。

## 守るテスト

- 先頭の `guards`。実 Oracle での取り合いは `nl2sql/backend/tests/test_nl2sql_profile_assets_lock_oracle_live.py`
