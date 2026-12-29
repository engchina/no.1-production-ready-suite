# 既存環境の更新手順（#7417 DB の接続 pool を 3 製品でそろえ、大きさを固定する）

3 製品の接続 pool の作り方と大きさがそろい、設定は `platform/.env` の `PLATFORM_ORACLE_POOL_SIZE` の 1 つになる（既定 8）。backend は起動時からこの数の接続を開いたままにする。データは変わらない。

## 更新

1. 3 製品の backend が開いたままにする接続の合計を確かめる。既定の 8 本で、RAG 8・Agent 8・NL2SQL 最大 24（アプリ 8、管理者の業務データ 8、一般の利用者の業務データ 8）の、1 プロセスずつで最大 40 本。Deep Data Security が有効なら DATA USER の 8 本が加わり、最大 48 本。backend のプロセスの数を増やしている環境は、その数を掛ける。ADB の session の上限に近いときは、手順 2 で小さくする。
2. 既定の 8 本から変えるときだけ、`platform/.env` に `PLATFORM_ORACLE_POOL_SIZE` を書く（1〜64）。
3. 次の変数を消す（読まれなくなる。残っていても動きは変わらない）。
   - `rag/backend/.env`: `RAG_ORACLE_POOL_MAX`・`RAG_ORACLE_POOL_MIN`
   - `nl2sql/backend/.env`: `NL2SQL_ORACLE_STATE_POOL_MAX`・`NL2SQL_ORACLE_RUNTIME_POOL_MAX`
   - `agent/backend/.env`: `AGENT_ORACLE_POOL_MIN_CONNECTIONS`・`AGENT_ORACLE_POOL_MAX_CONNECTIONS`
4. [共通の更新手順](../../deployment.md) に従い、3 製品を一緒に更新する（`suite-update.sh`）。

## 確かめ方

システム設定の「データベース」で「接続テスト」が成功し、3 製品の画面でデータを読める。

## 戻し方

前の版の release に戻す。`PLATFORM_ORACLE_POOL_SIZE` は残っていても、前の版は読まない。大きさを変えていた環境は、手順 3 で消した変数を元の値で書き直す。
