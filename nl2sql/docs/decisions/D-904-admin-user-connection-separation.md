---
id: D-904
status: approved
decided: 2026-10-04
issue: 904
guards:
  - nl2sql/backend/tests/test_nl2sql_db_roundtrips.py
  - nl2sql/backend/tests/test_nl2sql_db_profiling.py
---

# D-904 業務データの SQL の接続は system_admin と非 system_admin で分ける

## 決定

NL2SQL が業務データの SQL を実行する接続は、実行する人（actor）で決める。system_admin はアプリの接続の system_admin 用の pool、非 system_admin は、Deep Data Security が有効なら DATA USER の pool（借りるたびに利用者の context を設定し、返すときに消す。消せなければ接続を捨てる）、無効ならアプリの接続の非 system_admin 用の pool を使う。system_admin 用と非 system_admin 用で pool・接続を共有しない。状態の保存先の SQL は状態の pool だけで実行し、業務データの SQL と混ぜない。

## 管理用の採取（#6368、2026-12-11 利用者承認）

COMMENT・ANNOTATION・DOMAIN の各管理メニューでは、選んだ表・ビューに対して管理用の接続で値を採る。管理の ontology 構築では、権限を確認したプロファイルで選択済みの表・ビューに限る。管理用の採取結果は、状態の接続で管理専用の領域に保存する。個人情報の判定と列ごとの管理設定は D-6347 に従う。質問・生成・実行・MCP の経路から管理用の接続や採取結果を使わない。Select AI、Select AI Agent、Enterprise AI Direct は、業務プロファイルで有効にした辞書情報（コメント・アノテーション）を、許可された対象について個別に利用する。これらの設定と、DeepSec による接続・行・列の制御はそれぞれ適用する。

## 理由

接続を混ぜると、非 system_admin が Deep Data Security の制限を受けずに実行したり、別の利用者の context が残った接続で実行したりする。接続と往復を減らす作業（#904）でも、この使い分けは必ず守ると利用者が決めた。

## 採らなかった案

- 接続の数を減らすために、1 つの pool を全員で共有する。
- ジョブの中の接続を、actor に結び付けずに使い回す。

## AI への指示

- 接続・pool・往復の削減の作業で、この境界を崩さない。接続の使い回しは actor（system_admin か・`user_uuid`）に結び付ける。
- 業務データの SQL の接続は `OracleNl2SqlAdapter.user_data_connection` で決まる。別の経路で接続を選ぶ処理を足さない。
- system_admin が他の利用者のデータにできる操作は D-3244。

## 守るテスト

- `nl2sql/backend/tests/test_nl2sql_db_roundtrips.py::test_business_sql_connection_follows_job_actor`（D-904）

## SQL の生成と実行の境界（#6376）

SQL の生成・評価は、利用できる業務プロファイルの表・ビューと質問で明示した範囲を使う。DeepSec の有効・無効や実行者の行・列の権限で生成資料を切り替えない。実行時は各経路でログイン中の利用者の接続を使い、その時点の行・列の制御を適用する。管理用のサンプルとそこから生成した情報の取り扱いは D-6347 に従う。

Select AI Agent の通常の生成は、選択中の Oracle プロファイルで SQL テキストを返す `showsql` 専用の関数と tool を使う。旧構成の再同期は管理者の「Oracle 反映」で明示して行う。同期する接続には、その schema にスタンドアロン関数を作成する `CREATE PROCEDURE` が必要となる。業務の利用者にその権限を追加しない。
