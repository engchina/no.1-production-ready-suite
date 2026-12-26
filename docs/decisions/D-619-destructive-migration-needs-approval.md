---
id: D-619
status: approved
decided: 2026-09-30
issue: 619
guards:
  - rag/backend/tests/test_system_schema_manager.py
  - nl2sql/backend/tests/test_system_schema_manager.py
---

# D-619 データを消す migration は明示の承認なしに適用しない

## 決定

データを消す migration（`destructive_note` つき。表・列の DROP、行の DELETE など）は、明示の承認（画面のシステムテーブルの作成・更新での削除の確認、CLI の `--allow-destructive`）があるときだけ適用する。起動・再配備・テストの fixture は自動で承認しない。未適用の間、DB の状態は `setup_required` になり、画面は共有の `DatabaseGate` でシステム設定以外を止める（API は動く）。

## 理由

データを消す migration が、データを書き出す前に開発の DB へ適用され、行が戻せない形で失われた（#619）。承認の前で止めれば、利用者が必要なデータを書き出してから消せる。

## 採らなかった案

- 再配備の script が自動で承認する: 書き出す機会が無くなる。
- 「使わない列・表を消すだけ」の migration を承認の対象から外す: 外さない。この種の migration でも承認まで画面が止まることを #6057・#6058 で確かめ、PR と報告の先頭で伝えることにした。

## AI への指示

- データを消す migration には `destructive_note` を付ける。承認を省く経路（配備・起動・fixture での自動の承認）を足さない。
- データを消す migration を入れる PR は影響度 HIGH。承認するまで画面が止まることと承認の手順を、PR 本文と報告の先頭に書く（`docs/agents/change-control.md`）。
- 承認の仕組みを変える要求が出たら、この決定を変える Issue（影響度 HIGH）を先に作る。

## 守るテスト

- `rag/backend/tests/test_system_schema_manager.py::test_initialize_stops_before_destructive_migration_without_approval`（D-619）
