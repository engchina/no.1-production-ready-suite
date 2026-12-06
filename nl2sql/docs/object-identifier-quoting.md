---
title: "対象識別子の引用規則（Data Grant・業務プロファイル・schema catalog・オントロジー）"
version: 1.0.0
status: approved
owner: nl2sql
created: 2026-12-07
updated: 2026-12-07
---

# 対象識別子の引用規則（Data Grant・業務プロファイル・schema catalog・オントロジー）

> 扱う範囲: owner / object / 列の名前を、引用の有無で区別して検証・保存・照合する規則（canonical token）と、それを使う経路（DeepSec の Data Grant・業務プロファイルの対象表・schema catalog・オントロジー・列単位の許可チェック・画面の表示）、規則を入れる前に保存したデータの扱い。
> [security-rbac-deepsec.md](./security-rbac-deepsec.md) の節「対象識別子の引用規則（Issue #560）」を分けた（#6157。本文は分ける前のまま）。Data Grant の判定と適用は [deepsec-data-grant.md](./deepsec-data-grant.md)。

## 規則と DeepSec のデータ権限の対象（Issue #560）

DeepSec のデータ権限は、対象の owner / object と列（`column_names`、行条件の列、関連キー、関連テーブル）を
`app/features/nl2sql/object_identity.py` の `canonical_object_part` と同じ規則の **canonical token** で
検証・保存・照合する。frontend の `formatDbObjectName` / `formatEntitlementTargetName` も同じ規則である。

| 入力 | 保存値（token） | 意味 |
|---|---|---|
| `orders` / `ORDERS` / `"ORDERS"` | `ORDERS` | 引用が不要な名前。従来の保存値と同じ |
| `"Mixed_Case"` | `"Mixed_Case"` | 大文字小文字を保持する引用名。`MIXED_CASE` とは別の object |
| `Mixed_Case`（引用なし） | `MIXED_CASE` | Oracle と同じく大文字として解釈する |
| `DEPT@REMOTE`、`my table`（引用なし） | 拒否 | 非引用識別子にならない名前は推測で引用しない |

- `resource_code` は `target_owner` と `target_object` の token を `.` で単純連結した値に揃える
  （例: `SALES."Mixed_Case"`）。引用が不要な名前では従来の大文字の `OWNER.OBJECT` と同じになる。
- 二重引用符・NUL・制御文字を含む名前、前後に空白がある引用名、引用符を含めて 128 バイトを超える token は拒否する。
  `TARGET_OWNER` / `TARGET_OBJECT` / `SCOPE_COLUMN` 列が `VARCHAR2(128)` のため、引用が必要な名前は
  126 バイトまでとなる。
- Data Grant / GRANT / `SET USE DATA GRANTS ONLY` の SQL には token をそのまま識別子として埋め込む
  （token は内部に `"` を含まない）。PL/SQL の文字列リテラル内（`ALL_OBJECTS` の照合、`EXECUTE IMMEDIATE`）
  では `'` を `''` に escape する。辞書ビュー（`ALL_OBJECTS` / `ALL_TAB_COLUMNS` / `DBA_DATA_GRANTS` /
  `DBA_POLICIES` / `ALL_CONSTRAINTS` / `ALL_DEPENDENCIES`）の照合は、token から引用符を外したカタログ上の名前を
  bind 変数で渡す。
- `GET /api/security/deepsec/target-objects` と詳細 API は、`owner` / `name` をカタログ上の値のまま
  （大文字化せず）返し、`qualified_name` を canonical な修飾名で返す。詳細 API の path は token で指定し
  （`/target-objects/SALES/%22Mixed_Case%22`）、`columns[].column_name` は token で返す。
- 関連条件の候補（外部キー、Ontology edge、既存 Data Grant predicate 内の表参照）も同じ規則で修飾名にする。
  predicate 内の引用されていない表名は大文字、引用された表名は大文字小文字を保つ。
  関連テーブル条件の候補範囲になる業務プロファイルの対象表も、#561 から同じ規則で保存する（下の「業務プロファイルの対象表（Issue #561）」）。

### 既存データの互換と移行

引用が不要な名前の保存値・`resource_code`・Data Grant 名（`NL2SQL_DG_...` の hash 入力）・checksum は変わらないため、
自動移行はしない。

#560 より前は、対象一覧が owner / object を大文字化して返し、入力チェックも引用符を外して大文字化していた。
そのため `"Mixed_Case"` を選ぶと、同じ owner に大文字の `MIXED_CASE` がある場合だけ詳細取得・適用が成功し、
**大文字の同名表（または同名列）へ権限が付与されていた可能性がある**（同名表が無い場合は適用時に拒否され、誤付与は起きない）。
保存値から利用者の意図は判別できず、別の object へ自動で付け替えると公開範囲が変わるため、自動移行はしない。
次の SQL（Data Grant owner で実行する参考例。実 Oracle では未検証）で大文字小文字だけが異なる object / 列が並存する
ルールを洗い出し、該当ルールは画面で対象を選び直して適用し直すこと。

```sql
-- 保存済みの対象と、大文字小文字だけが異なる object が並存するルール
SELECT e.ROLE_ID, e.ENTITLEMENT_ID, e.TARGET_OWNER, e.TARGET_OBJECT,
       o.OWNER AS CATALOG_OWNER, o.OBJECT_NAME AS CATALOG_OBJECT, o.OBJECT_TYPE
  FROM NL2SQL_APP_DATA_ENTITLEMENTS e
  JOIN ALL_OBJECTS o
    ON UPPER(o.OWNER) = e.TARGET_OWNER
   AND UPPER(o.OBJECT_NAME) = e.TARGET_OBJECT
 WHERE e.TARGET_OBJECT NOT LIKE '"%'
   AND (o.OWNER <> e.TARGET_OWNER OR o.OBJECT_NAME <> e.TARGET_OBJECT)
   AND o.OBJECT_TYPE IN ('TABLE', 'VIEW', 'MATERIALIZED VIEW');

-- 保存済みの許可列と、大文字小文字だけが異なる列が並存するルール
SELECT e.ROLE_ID, e.ENTITLEMENT_ID, e.TARGET_OWNER, e.TARGET_OBJECT,
       j.COLUMN_NAME, c.COLUMN_NAME AS CATALOG_COLUMN
  FROM NL2SQL_APP_DATA_ENTITLEMENTS e
 CROSS APPLY JSON_TABLE(e.COLUMN_NAMES, '$[*]' COLUMNS (COLUMN_NAME VARCHAR2(130) PATH '$')) j
  JOIN ALL_TAB_COLUMNS c
    ON c.OWNER = e.TARGET_OWNER
   AND c.TABLE_NAME = e.TARGET_OBJECT
   AND UPPER(c.COLUMN_NAME) = j.COLUMN_NAME
   AND c.COLUMN_NAME <> j.COLUMN_NAME;
```

## 業務プロファイルの対象表（Issue #561）

業務プロファイルの対象表・ビュー（`allowed_tables` / `allowed_views`）も、保存・照合を上表と同じ規則にそろえた。
`app/features/nl2sql/service.py` の `_resolve_profile_object_name` は、`OWNER.OBJECT` を
`canonical_qualified_name`、owner を省略した名前を `canonical_object_part` で正規化する。

| 経路 | #561 以降の挙動 |
|---|---|
| 保存（`POST` / `PATCH /api/nl2sql/profiles`） | `SALES."Mixed_Case"` はそのまま保存し、`SALES.MIXED_CASE` とは別の対象として両方を保持できる。`"SALES"."MIXED_CASE"` / `sales.mixed_case` は従来どおり `SALES.MIXED_CASE`。非引用識別子にならない名前（`SALES.my table`）と引用符の壊れた名前は `ValueError`（API はエラー応答）で拒否する |
| owner 省略の旧形式 | `"Mixed_Case"` はカタログの引用名の表に解決する。引用なしの `mixed_case` は `MIXED_CASE` として解決し、引用名の表 `Mixed_Case` には解決しない |
| SQL 安全性検査（許可表の照合） | SQL の表参照は sqlglot の引用情報（`SqlTableReference.owner_quoted` / `name_quoted`）を使い、引用なしを大文字、引用ありを書かれたとおりに解釈する。`SALES.MIXED_CASE` だけを許可したとき `SELECT * FROM SALES."Mixed_Case"` を拒否し、逆も拒否する（修正前はどちらも `SALES.MIXED_CASE` として許可していた） |
| SQL 生成の schema context | Profile の対象から schema catalog の詳細を読むとき、大文字小文字だけが異なる表の定義は使わない（#563 で schema catalog の詳細取得自体が大文字小文字を区別するようになった） |
| Select AI の `object_list` | #564 で実 Oracle の挙動を確認し、引用が必要な owner / 表名は `{"owner": "SALES", "name": "\"Mixed_Case\""}` の token で反映する（下記「確認結果」）。#561 の時点では確認前のため `PROFILE_OBJECT_LIST_UNSUPPORTED` で同期を止めていたが、#564 で解除した。引用が不要な名前の `object_list` は従来と同じ |
| オントロジー | 質問補完の代表値も引用規則どおりに Profile の対象へ絞る。node の識別と Profile の view は #563、AI 構築・業務定義・SQL 接地は #573 で引用名に対応した（次節） |
| DeepSec の関連テーブル候補（`GET /api/security/deepsec/relations`） | Profile の object が canonical な修飾名になるため、引用名の表を対象・関連テーブルとして選べる |
| 画面（業務プロファイル・スキーマ参照） | 対象の選択・件数・一括選択・未保存判定のキーを `normalizeDbObjectKey`（`dbObjectIdentity.ts`）にそろえ、引用名を大文字化しない |

### 確認結果: Select AI の `object_list`・合成データ生成と引用名（Issue #564）

Oracle のドキュメント（`DBMS_CLOUD_AI` の profile 属性 `object_list`）は `{"owner": "SH", "name": "customers"}` の
形式だけを示し、大文字小文字や二重引用符の扱いを規定していない。そこで実 Oracle で次を確認した。

- 環境: Oracle Autonomous AI Database（Oracle AI Database Enterprise Edition Release 23.26.3.3.0）、2026-09-14 実施。
- 同じ owner に `ZZ_CLAUDE_QV_<時刻>`（列 `ID` / `UPPER_ONLY_COL`）と `"Zz_Claude_Qv_<時刻>"`（列 `"Id"` /
  `"Quoted_Only_Col"`）を作り、`object_list` の表記ごとに Select AI profile を作成して `showprompt` / `showsql` と
  `GENERATE_SYNTHETIC_DATA`（1 行）を実行した。検証用の表・profile は確認後にすべて削除した。

| 渡した表記 | `USER_CLOUD_AI_PROFILE_ATTRIBUTES` の再読込 | `showprompt` の表定義 / `showsql` の FROM | 合成データの生成先 |
|---|---|---|---|
| `{"owner": "ADMIN", "name": "Zz_Claude_Qv_…"}`（引用なし・大文字小文字混在） | 渡したとおり | **大文字の表** `"ADMIN"."ZZ_CLAUDE_QV_…"` | `object_name` / `object_list` とも **大文字の表** |
| `{"owner": "ADMIN", "name": "\"Zz_Claude_Qv_…\""}`（引用あり） | 渡したとおり（引用符付き） | 引用名の表 `"ADMIN"."Zz_Claude_Qv_…"` | `object_name` / `object_list` とも引用名の表 |
| `{"owner": "\"ADMIN\"", "name": "\"Zz_Claude_Qv_…\""}` | 渡したとおり | 引用名の表 | — |
| `{"owner": "ADMIN", "name": "ZZ_CLAUDE_QV_…"}` / `{"owner": "admin", "name": "zz_claude_qv_…"}` | 渡したとおり | 大文字の表 | — |

`DBMS_CLOUD_AI` は `object_list` の owner / name と `GENERATE_SYNTHETIC_DATA` の `owner_name` / `object_name` を
**SQL 識別子として解釈する**（引用なしは大文字化、`"..."` は大文字小文字を保持）。そのため:

- `select_ai_object_list_entry`（`oracle_adapter.py`）は、カタログ上の名前を `format_object_part` の token
  （引用が必要な部分だけ `"..."`）で渡す。引用が不要な名前は従来と同じ値になる。
  Select AI / Select AI Agent の Profile 同期は引用名の表でも通常どおり行い、`PROFILE_OBJECT_LIST_UNSUPPORTED` は廃止した。
- `generate_synthetic_data` も owner / 表名を同じ token で渡す。修正前はカタログ上の名前（`Mixed_Case`）をそのまま
  渡していたため、**引用名の表を対象にすると大文字の同名表に行を生成する**経路があった（現行の受付は必ずプレビュー経由で
  `NL2SQL_SP_…` の一時表を生成対象にするため該当しない。`preview=false` で受け付けた旧履歴の実行と
  `Nl2SqlService.generate_synthetic_data` の直接呼び出しが該当する）。
- 再読込の照合（`_select_ai_object_scope_set`）は、Oracle が返す表記を同じ規則（`parse_object_identity`）で解釈する。

### 既存 Profile の互換と誤保存の検出

引用が不要な名前の保存値・Select AI の `object_list`・SQL は変わらないため、自動移行はしない。
#561 より前は、画面の選択と保存の両方で引用符を外して大文字化していたため、引用名の表を選ぶと
**大文字の同名表 `SALES.MIXED_CASE` として保存されていた**（同名表が無い場合も `SALES.MIXED_CASE` として保存され、
Oracle 反映時に object が見つからない）。保存値から利用者の意図は判別できず、別の表へ自動で付け替えると
Profile の公開範囲が変わるため、次の SQL（アプリの管理 schema で実行する参考例。実 Oracle では未検証）で
大文字小文字だけが異なる表・ビューを持つ Profile を洗い出し、画面で対象を選び直して保存し直すこと。

```sql
-- Profile の対象（引用なしの OWNER.OBJECT）と、小文字を含む引用名の object の大文字化が一致する Profile
SELECT p.PROFILE_ID, p.NAME, j.OBJECT_KIND, j.OBJECT_KEY,
       o.OWNER AS CATALOG_OWNER, o.OBJECT_NAME AS CATALOG_OBJECT, o.OBJECT_TYPE
  FROM NL2SQL_PROFILES p
 CROSS APPLY (
         SELECT 'TABLE' AS OBJECT_KIND, t.OBJECT_KEY
           FROM JSON_TABLE(p.PAYLOAD_JSON, '$.allowed_tables[*]'
                           COLUMNS (OBJECT_KEY VARCHAR2(512) PATH '$')) t
         UNION ALL
         SELECT 'VIEW', v.OBJECT_KEY
           FROM JSON_TABLE(p.PAYLOAD_JSON, '$.allowed_views[*]'
                           COLUMNS (OBJECT_KEY VARCHAR2(512) PATH '$')) v
       ) j
  JOIN ALL_OBJECTS o
    ON o.OWNER || '.' || UPPER(o.OBJECT_NAME) = j.OBJECT_KEY
   AND o.OBJECT_NAME <> UPPER(o.OBJECT_NAME)
 WHERE INSTR(j.OBJECT_KEY, '"') = 0
   AND o.OBJECT_TYPE IN ('TABLE', 'VIEW', 'MATERIALIZED VIEW')
 ORDER BY p.PROFILE_ID, j.OBJECT_KEY;
```

該当 Profile では、対象に残っている `SALES.MIXED_CASE` が意図した表か確認し、引用名の表を使う場合は
`SALES."Mixed_Case"` を選び直す。DeepSec のデータ権限の検出は、上の「既存データの互換と移行」の SQL を使う。

## schema catalog・オントロジー・列単位の許可チェック（Issue #563）

#561 の時点で残っていた「大文字化した名前を一意キーにする」経路を、同じ引用規則にそろえた。
内部のキーは **辞書ビュー上の名前（大文字小文字を保持、引用符なし）**、API の入力は **引用規則の token**
（引用なしは大文字、`"Mixed_Case"` は大文字小文字を保持）とし、境界で `normalize_object_part` / `format_object_part`
（`object_match_key` / `catalog_match_key`）で変換する。

| 経路 | #563 以降の挙動 |
|---|---|
| schema refresh（`fetch_schema_manifest` / `fetch_catalog` / 増分 merge / 永続化） | manifest・変更 object・merge・`NL2SQL_SCHEMA_OBJECTS` / `COLUMNS` / `CONSTRAINTS` の key を辞書上の名前にした。修正前は `UPPER` した名前を bind していたため、`Mixed_Case` の列定義を取得できず（同名表があればその定義を保存し）、`MIXED_CASE` と 1 行に潰れていた |
| 詳細 `GET /api/schema/objects/{owner}/{object_name}` | path は引用規則で解釈する（`/SALES/%22Mixed_Case%22` は引用名の表、`/sales/mixed_case` は従来どおり `SALES.MIXED_CASE`）。repository と cache は大文字小文字を区別して完全一致する。引用符が壊れた path は 400 |
| 一覧 `GET /api/schema/objects` / `GET /api/nl2sql/db-admin/objects` | `owner` は引用規則で解釈し、辞書上の owner と完全一致させる。`profile_id` の絞り込みは Profile の対象を辞書上の `(owner, name)` の組にして完全一致させる（Oracle は `JSON_TABLE` の `$.owner` / `$.name`）。keyset cursor は辞書上の名前を保持する（大文字化した cursor では同名表を読み飛ばす・重複する） |
| 詳細の代表値（`fetch_metadata_sample_values`） | owner / object / 列を引用規則で解釈し、辞書ビューの照合と `"..."` 引用に辞書上の名前を使う。修正前は引用符を外して大文字化し、大文字の同名表・同名列の値を取得していた |
| オントロジーの node ID | `stable_physical_id` に渡す名前を `physical_identity_part` にした。大文字化しても変わらない名前（`ORDERS`、`売上`）は **既存の ID・technical_name・schema fingerprint を変えない**。小文字を含む名前だけ `"Mixed_Case"` を ID に含め、`technical_name` も `SALES."Mixed_Case"` にする。metadata / 物理参照の owner・object・column は辞書上の名前を保持する |
| Profile の view・物理 scope の絞り込み・draft scope・質問補完の column policy | 引用規則の照合キーで対応付け、引用名の Profile を引用名の node に対応付ける（#561 の「対象にしない」扱いを解除） |
| オントロジーの AI 構築 | #563 の時点では schema context と LLM 出力の参照解決が名前を大文字化して照合していたため、小文字を含む引用名の表・列・関係を対象外（警告）にしていた。#573 で引用規則に対応し、この除外を解除した（下記「オントロジーの AI 構築・業務定義・SQL 接地（Issue #573）」） |
| 列単位の許可チェック（`allowed_objects.columns`） | 列名は引用規則の token で照合する。SQL の列参照は sqlglot の引用情報（`SqlColumnReference.owner_quoted` / `table_quoted` / `name_quoted`）で解釈する。`"Amount"` だけを許可したとき `SELECT AMOUNT` を拒否し、`AMOUNT` だけを許可したとき `SELECT "Amount"` を拒否する（修正前はどちらも `AMOUNT` として許可していた）。同名表を JOIN したときの表名修飾（`"Mixed_Case"."Amount"`）も引用規則で解決する |
| 画面 | スキーマ参照の列詳細は token で要求する。業務プロファイルのスキーマ別グループは owner を大文字化せず、`"Sales"` と `SALES` を別グループとして件数・一括選択する（表示は SQL と同じ表記）。オントロジーの物理名表示とグラフの cluster も大文字化しない |

### 既存データの互換

- 引用が不要な名前（辞書上の名前が大文字化しても変わるものがない名前）は、保存値・キー・SQL・API 応答・オントロジーの ID が従来と同じ。schema / migration の変更なし。
- 修正前に保存された schema catalog の行は、小文字を含む名前も大文字化されている（列定義は大文字の同名表のもの、または取得できていない）。**DB 構造の全件再取得**で manifest の key が辞書上の名前に揃い、引用名の表は新しい行として取得される。大文字化された行は、大文字の同名表が無ければ削除され、あればその表の行として比較・更新される（targeted refresh は対象 object だけを更新する）。
- オントロジーは、再取得後の catalog から作る次の revision で引用名の node が別 node になる。修正前の revision で 1 node に潰れていた同名表の業務定義・mapping は自動では付け替えない（どちらの表を意図したか判別できないため、ID が変わらない大文字の表の node に残る）。
- API の入力: 引用なしの小文字（`/api/schema/objects/sales/orders`、`owner=sales`、列 `amount`）は従来どおり大文字として解釈する。辞書上の小文字の名前をそのまま渡していたクライアント（`owner=Sales`）は、`owner="Sales"` と引用して渡す必要がある。

## オントロジーの AI 構築・業務定義・SQL 接地（Issue #573）

#563 で残した「owner / object / column 名を大文字化して照合する」経路を、同じ引用規則にそろえた。
照合キーは `object_identity.py` の `object_match_key`（SQL・LLM 出力・業務定義の mapping など、SQL と同じ表記の入力）と
`catalog_match_key`（カタログ上の名前）で作り、SQL parser の識別子は `sql_identifier_token`（引用の有無）で解釈する。
`SALES."Mixed_Case"` と大文字の同名表 `SALES.MIXED_CASE`、列 `"Amount"` と `AMOUNT` は常に別のものとして扱う。

| 経路 | #573 以降の挙動 |
|---|---|
| AI 構築の schema context（`build_schema_context_from_catalog` / `build_schema_context`） | 名前は ontology の technical_name と同じ表記（`physical_identity_part`: 小文字を含む名前だけ `"Mixed_Case"`）で LLM に渡す。Profile の引用名の表・列・外部キー・ビュー依存を除外しない（#563 の警告「オントロジーの AI 構築の対象にできません（未対応）」を廃止）。system prompt で「schema_context の表記どおり、引用符と大文字小文字を保つ」ことを指示する |
| LLM 出力・Q/A SQL の参照解決（`_ScopeResolver` / `_SchemaContextLookup` / `merge_build_extractions`） | LLM 出力は SQL と同じ表記として解釈する（引用しない `SALES.Mixed_Case` は Oracle と同じく `SALES.MIXED_CASE`）。Q/A SQL の表・列・Join 条件は SQL parser の引用情報で解決し、Join 候補の裏付け確認も列名の token で行う |
| 業務定義の静的検証・実データ検証・公開版の scope（`ontology_definition_validation` / `ontology_sql_validation` / `ontology_definition_data_validation` / `ontology_published_context`） | `schema_objects` と mapping のキー、定義 SQL の表・列の解決、qualify 用 schema を照合キーにした。mapping を SQL の `"..."` に埋め込む前にカタログ上の名前へ戻す（修正前は `amount` を `"amount"` として小文字の別列を参照していた）。SQL 生成に渡す公開版の許可 object / 列も大文字化しない |
| 能力（`ontology_capabilities`）・接地 graph（`ontology_unified_model`）・Mermaid（`ontology_mermaid`） | SQL の表・列、mapping、物理 node の索引（`physical_node_index`）を照合キーで引く。業務定義から作る物理参照の owner / object はカタログ上の名前にそろえる |
| SQL の 3 者照合（`ontology_service`） | Profile 範囲外の表（`SQL_OBJECT_OUTSIDE_PROFILE`）、質問の解釈にない表、指標・dimension・filter の対象列を引用規則で照合する。`SqlSemanticGraph` の `referenced_columns` は引用符を保持する（`m."Amount"`）。引用されていない部分は SQL に書かれたままで、従来と同じ値 |
| 逆生成の列ラベル・DB 管理のコメント / アノテーション SQL 用サンプル（`service.py`） | 引用識別子を 1 つの識別子として扱い、論理名・代表値を完全一致の列から引く |
| 画面の SQL 接地（`sqlGrounding.ts`） | SQL の表・列は backend の引用情報（`owner_quoted` / `table_quoted` / `name_quoted`）、無い旧 artifact は引用符を保持した SQL の表記で解釈し、ontology node はカタログ上の名前で照合する（`dbObjectKeyTokens` / `sqlIdentifierToken` / `formatDbObjectPart`）。同名表を参照する SQL で別の表を強調しない |

互換: 引用が不要な名前は、schema context の表記・`schema_objects` のキー・node ID・technical_name・schema fingerprint が
従来と同じ（schema / migration の変更なし）。保存済みの業務定義の mapping（`APP` / `ORDERS`、小文字の `app` / `orders`）も
従来どおり解決する。小文字を含む引用名の表を AI 構築の対象にした Profile は、schema context が変わるため公開済み業務版の
再検証（`BUSINESS_SCOPE_CHANGED`）が必要になる。修正前に大文字の同名表として作られた業務定義は自動では付け替えない。

## 画面表示

表名・列名は SQL と同じ表記（引用が必要な部分だけ `"..."`）で表示する。一覧で `SALES.MIXED_CASE` と
`SALES."Mixed_Case"` は別の候補として並び、選択後の見出し・許可列・プレビュー SQL も同じ表記になる。
入力規則に反する識別子の API エラーは「… は有効な Oracle identifier で指定してください。大文字小文字の混在や
記号を含む名前は "Mixed_Case" のように二重引用符で囲みます。」と返す。
