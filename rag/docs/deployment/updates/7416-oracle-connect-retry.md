# 既存環境の更新手順（#7416 DB への接続の上限とつなぎ直しを 3 製品でそろえる）

DB への新しい接続が止まったとき、3 製品とも短い上限で打ち切ってつなぎ直す。上限の設定は `platform/.env` の `PLATFORM_ORACLE_TCP_CONNECT_TIMEOUT_SECONDS` の 1 つになり、既定は 10 秒から 5 秒に変わる。データは変わらない。

## 更新

1. `platform/.env` の `PLATFORM_ORACLE_TCP_CONNECT_TIMEOUT_SECONDS` を `5` にする（更新では既存の値を書き換えない）。`10` のままでも動く（1 回の上限は 8 秒に抑える）が、DB に届かないときに失敗が分かるまで最長 26 秒かかり、画面の接続テストは 15 秒の上限で打ち切られる。
2. `nl2sql/backend/.env` の `NL2SQL_ORACLE_CONNECT_TIMEOUT_SECONDS` を消す（読まれなくなる。残っていても動きは変わらない）。
3. [共通の更新手順](../../deployment.md) に従い、3 製品を一緒に更新する（`suite-update.sh`）。

## 確かめ方

システム設定の「データベース」で「接続テスト」が成功する。

## 戻し方

前の版の release に戻す。`PLATFORM_ORACLE_TCP_CONNECT_TIMEOUT_SECONDS` は `5` のままでよい。
