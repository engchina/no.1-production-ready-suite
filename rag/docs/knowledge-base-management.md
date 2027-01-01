---
title: "ナレッジベース管理"
version: 1.2.1
status: approved
owner: rag
created: 2026-06-15
updated: 2026-12-30
---

# ナレッジベース管理

ナレッジベース（KB）のデータモデル・API・認可・画面の今の仕様をまとめる。導入のときの設計案（当初の DDL 案・tab の画面案・段階の実装計画・受け入れ基準）は、保管した [archive/knowledge-base-management-initial-plan.md](./archive/knowledge-base-management-initial-plan.md) にある（今の仕様ではない）。節番号はコードと他の文書が参照するため、導入のときのまま保つ（欠番は保管へ移した節）。

## 1. 位置づけと方針

ナレッジベースは、検索対象の文書をまとめる運用の単位（first-class resource）で、所属（スコープ）と名前・説明だけを持つ。文書の処理の設定は文書のレシピ、検索・回答の設定は検索・回答プロファイルが持つ（3 層モデル。[agents/settings-responsibility.md](./agents/settings-responsibility.md)）。

- ナレッジベースは `rag_knowledge_bases` として独立に管理する。
- 文書とナレッジベースは多対多の関連表で管理し、同じ文書・chunk・embedding を物理複製しない。
- 検索、評価、監査、認可はナレッジベース ID をスコープとして扱う。利用者は検索・回答プロファイルを選び、その参照 KB が検索の範囲になる。
- 文書の分類（`category_name`）は、ナレッジベースとは別の文書の属性として持つ。
- UI 表示名は日本語で「ナレッジベース」とし、i18n key 経由で管理する。

## 2. 参考プロジェクトから取り込む考え方

| 参考元 | 取り込む考え方 | 本プロジェクトでの再マッピング |
|---|---|---|
| Dify | Knowledge / Dataset をアプリ・検索範囲の単位にする | Oracle 上の `rag_knowledge_bases` と retrieval scope |
| RAGFlow | 複雑文書をナレッジベース単位で取込・検索・引用確認する | 既存の構造化抽出 / chunk metadata / citation と接続 |
| AnythingLLM | ワークスペース/コレクション単位で文書を整理する | tenant + knowledge base + document membership |
| FastGPT / MaxKB | ナレッジベース管理と RAG 検索 UI を一体化する | サイドナビ、アップロード、文書一覧、検索の共通スコープ |
| R2R | API first の文書管理・検索管理 | FastAPI の CRUD / membership / search API と pytest 契約 |

外部ベクトル DB と別のフロントエンド基盤は導入しない。

## 3. 用語

| 用語 | 意味 |
|---|---|
| ナレッジベース | 検索対象文書をまとめる運用単位。例: 社内規程、製品 FAQ、契約書、障害対応手順。 |
| 文書 | アップロードされた原本ファイルと抽出結果。既存の `rag_documents`。 |
| membership | 文書がどのナレッジベースに所属するかを表す関連行。 |
| カテゴリ | 文書の軽量 facet。既存 `category_name`。ナレッジベースとは別物として残す。 |
| DEFAULT | アップロード時に明示選択がない文書を入れるデフォルトの所属先。予約名。 |

## 4. 機能範囲

扱うこと:

- ナレッジベースの作成、一覧、詳細、更新、アーカイブ。
- 文書アップロード時のナレッジベース指定、既存文書のナレッジベースへの追加・外す。
- 文書一覧のナレッジベース絞り込み、検索・評価の範囲の指定。
- tenant / access scope とナレッジベース scope の AND 条件の適用。
- KB ごとの項目抽出の定義（§8.4.1a）と、KB の Wiki の案内（[wiki-navigation.md](./wiki-navigation.md)）。

持たないもの:

- ナレッジベースごとの取込・検索の設定（文書のレシピと検索・回答プロファイルが持つ。#301・#302）。
- ナレッジベースごとの別の embedding モデルと外部の vector store。

## 5. データモデル

### 5.1 基本方針

- `rag_documents` は文書原本・状態の正本。
- chunk はナレッジベースごとに複製しない（文書のレシピごとの chunk_set を、所属するすべてのナレッジベースが共有する）。所属を変えても再 embedding しない。
- `rag_document_knowledge_bases` で文書所属を表す。
- 検索は、文書の所属と KB の状態（`ACTIVE`）で範囲を絞る（§6.5）。
- `tenant_id_hash` をナレッジベースと membership にも持たせ、tenant predicate を軽くする。

### 5.2 表

DDL の正本は `rag/artifacts/oracle-schema.sql` の `-- section: knowledge_bases`（`app.clients.oracle` の `oracle_knowledge_base_schema_sql()`）。

| 表 | 主な列 |
|---|---|
| `rag_knowledge_bases` | `knowledge_base_id`・`tenant_id_hash`・`name`（tenant の中で一意。索引は大文字小文字だけを、登録・改名の検査は表記の違いを区別しない。[D-7419](../../docs/decisions/D-7419-ignore-notation-when-matching.md)）・`description`・`status`（`ACTIVE` / `ARCHIVED`）・`extraction_fields`（項目抽出の定義。§8.4.1a）・`wiki_build_actor_uuid`（使っていない。Wiki の構築の実行者は `rag_wiki_documents.owner_user_uuid`。#7162）・`created_at`・`updated_at`・`archived_at`。`retrieval_config`（JSON。使っていない。§6.1）。`default_search_mode` は保存値を返すだけで、検索には使わない |
| `rag_document_knowledge_bases` | `knowledge_base_id`・`document_id`（2 つで主キー）・`tenant_id_hash`・`assigned_at`・`assigned_by_user_id_hash`。索引は `(document_id, knowledge_base_id)` と `(tenant_id_hash, knowledge_base_id, assigned_at DESC)` |
| `rag_role_knowledge_bases` | ロールが使えるナレッジベース（対象範囲。§7.1） |

### 5.3 計測のログの項目

`rag_documents` にナレッジベースの列は持たない（所属は関連表だけで表す）。計測の構造化ログの `rag_search_audit` は `knowledge_base_ids`（ID の配列）を持ち、名前・説明は出さない（§7.3）。`rag_ingestion_audit` は文書単位の計測で、ナレッジベースの項目を持たない。

### 5.4 DEFAULT ナレッジベース

アップロード時にナレッジベースが指定されない場合は、tenant ごとに `DEFAULT` を自動作成し、その文書を所属させる。`DEFAULT` は予約名で、ユーザー作成・改名・アーカイブはできない。

説明は必須のため（#521）、DEFAULT の KB と検索・回答プロファイルには既定の説明を入れる。作成するとき（`_ensure_default_knowledge_base` / `_ensure_default_search_answer_profile`）と、
説明が空の既存の DEFAULT を読み込んだとき（検索・回答プロファイル一覧の `ensure_default_search_answer_profile`・DEFAULT 行きのアップロード）に補い、
migration `20260930_001_default_descriptions` も説明が空の DEFAULT に同じ文言を入れる。利用者が入れた説明は上書きしない。
文言は `DEFAULT_KNOWLEDGE_BASE_DESCRIPTION` / `DEFAULT_SEARCH_ANSWER_PROFILE_DESCRIPTION`（`app/schemas/`）。

理由:

- ナレッジベース未所属の文書が検索対象に混ざる状態を避ける。
- CI / local 開発では tenant header がなくても `__GLOBAL__` 相当の `DEFAULT` 所属で動作する。

## 6. Backend API

### 6.1 ナレッジベース CRUD

| Method | Path | 用途 |
|---|---|---|
| `GET` | `/api/knowledge-bases?status=ACTIVE&q=&limit=50&offset=0&ids=` | 一覧。文書数・索引済み数・エラー数も返す。`ids`（繰り返し、最大 200）を渡すとその ID の KB だけを返す（status を省くとアーカイブ済みも返す。#302）。 |
| `POST` | `/api/knowledge-bases` | 作成。 |
| `GET` | `/api/knowledge-bases/{knowledge_base_id}` | 詳細。 |
| `PATCH` | `/api/knowledge-bases/{knowledge_base_id}` | 名前、説明を更新。詳細の `etag` を `If-Match` で送る。無ければ 428、ほかの人が先に変えていれば 409（`EDIT_CONFLICT`。D-7584）。 |
| `POST` | `/api/knowledge-bases/{knowledge_base_id}/archive` | アーカイブ。文書と chunk は削除しない。 |

- 名前は tenant 内で一意（全角と半角・大文字小文字・空白などの表記の違いを区別せず、アーカイブ済みを含む。D-7419）。作成・改名で重複すると 409 と理由を返す（#282）。
- 変更系（`PATCH` / `archive` / 文書の追加・外す）の応答は、文書数・索引済み数などの集計列を取り直した詳細を返す（#282）。
- アーカイブ済みの KB でも所属文書の一覧（`GET /api/documents?knowledge_base_id=`）は所属を返す。検索対象から外すのは検索の SQL だけ（#282）。
- アーカイブ済みの KB は変更しない。`PATCH`・文書の追加（`POST .../documents`）・外す（`DELETE .../documents/{document_id}`）・項目抽出の定義の保存は 409 を返す（画面の読み取り専用と同じ。#961）。
- `POST` / `PATCH` の `adapter_config` は受け付けない（#302）。指定すると（`null` や `{}` でも）422「adapter_config は指定できません。…」を返し、何も保存しない。KB は取込・検索の設定を持たない（[agents/settings-responsibility.md](./agents/settings-responsibility.md)）。応答の `adapter_config` と `default_search_mode` は保存値を読み取り用に返すだけで、取込・検索のどちらでも使わない（`default_search_mode` は書き込みも受けるが、動作は変わらない）。
- `retrieval_config` は使っていない JSON の列。以前の Wiki の構築の指定（`wiki_build_enabled`）が残っていても読まない（#7162）。`POST` / `PATCH` の `retrieval_config` は受け付けない（#6189）。指定すると（`null` や `{}` でも）422「retrieval_config は指定できません。」を返し、何も保存しない。作成した KB の `retrieval_config` は空で、`PATCH` はこの列を書かない。応答（`KnowledgeBaseDetail.retrieval_config`）は保存値を返す。

作成 payload:

```json
{
  "name": "社内規程",
  "description": "就業規則、情報セキュリティ規程、申請手順を含む"
}
```

KB が持つのは所属（スコープ）と名前・説明だけとする。文書の処理（文書解析・文書分割など）は文書のレシピ、
検索方法（回答の検索と生成）と安全チェックは検索・回答プロファイルの検索・回答設定で扱い、品質評価はグローバル設定だけで扱う(#301)。

> 形式別の既定（`/settings/file-type-defaults`。#4732）は全体の設定で、解決の順は文書のレシピ > 形式別の既定 > 全体の既定。KB には取り込みの設定を持たせない。

一覧はKBを絞り込み・並べ替え・ページングしてから、そのページの文書数を集計する。並べ替えは `sort`（`name` / `status` / `document_count` / `indexed_document_count` / `updated_at`）と `order`（`asc` / `desc`）で指定し、省略すると DEFAULT を先頭にした名前の順。文書数・索引済みの件数で並べるときだけ、並べ替えのために全件の件数を先に数える（#7461）。`searchable_chunk_count` は一覧では未集計の `null` を返し、0件とみなさない。正確な検索対象Chunk数は詳細APIで取得する。一覧の値を数値と仮定した外部クライアントは `null` に対応する必要がある。

`GET /api/knowledge-bases/count` は一覧と同じ閲覧範囲・`status`/`q`/`ids`条件で総数だけを返す（`data` は整数）。文書・Chunkの統計は集計しない。

レスポンス summary:

```json
{
  "id": "kb_...",
  "name": "社内規程",
  "description": "就業規則、情報セキュリティ規程、申請手順を含む",
  "status": "ACTIVE",
  "default_search_mode": "hybrid",
  "document_count": 42,
  "indexed_document_count": 38,
  "error_document_count": 2,
  "searchable_chunk_count": null,
  "created_at": "2026-06-15T00:00:00Z",
  "updated_at": "2026-06-15T00:00:00Z",
  "archived_at": null
}
```

### 6.2 文書 membership API

| Method | Path | 用途 |
|---|---|---|
| `GET` | `/api/documents?knowledge_base_id={knowledge_base_id}&status=&q=&limit=&offset=` | 対象ナレッジベースの文書一覧（文書一覧 API の絞り込み）。 |
| `POST` | `/api/knowledge-bases/{knowledge_base_id}/documents` | 既存文書を一括追加。 |
| `DELETE` | `/api/knowledge-bases/{knowledge_base_id}/documents/{document_id}` | 文書をナレッジベースから外す。文書自体は削除しない。 |
| `GET` | `/api/documents/{document_id}/knowledge-bases` | 文書の所属ナレッジベースと編集の版（`{etag, knowledge_bases}`）。 |
| `PUT` | `/api/documents/{document_id}/knowledge-bases` | 文書の所属を指定リストに置換。読んだときの `etag` を `If-Match` で送る（違えば 409。D-7584）。 |

一括追加 payload:

```json
{
  "document_ids": ["doc_1", "doc_2"]
}
```

置換 payload:

```json
{
  "knowledge_base_ids": ["kb_1", "kb_2"]
}
```

制約:

- アーカイブ済みナレッジベースへ新規文書は追加できない。
- 文書が少なくとも 1 つのナレッジベースに所属する状態を原則とする。
- 最後の membership 削除は、代替所属先を指定するか、`DEFAULT` へ自動移動する。
  `DELETE /api/knowledge-bases/{id}/documents/{document_id}` は、利用者の KB 範囲外を含めてほかに所属がなければ
  `DEFAULT` へ所属させてから外す。`DEFAULT` にだけ所属する文書は外せない（409。#282）。

### 6.3 アップロード API

`POST /api/documents/upload` は multipart form の `knowledge_base_ids`（繰り返し）で登録先を受ける。

```text
file=<UploadFile>
knowledge_base_ids=kb_1
knowledge_base_ids=kb_2
```

指定がない場合は `DEFAULT` へ所属させる。ただし、利用できるナレッジベースが制限された利用者は指定が必須で、無ければ 400 を返す（`DEFAULT` に入ると自分では見えない文書になるため。#214）。

`UploadResult` は所属先を `knowledge_bases` に返す。

```json
{
  "id": "doc_...",
  "file_name": "security-policy.pdf",
  "status": "UPLOADED",
  "file_size_bytes": 12345,
  "content_sha256": "...",
  "duplicate_of_document_id": null,
  "knowledge_bases": [
    { "id": "kb_1", "name": "社内規程" }
  ]
}
```

### 6.4 文書一覧 API

`GET /api/documents` は `knowledge_base_id` の query で、そのナレッジベースに所属する文書に絞る。

```text
GET /api/documents?knowledge_base_id=kb_1&status=INDEXED&q=規程&limit=50&offset=0
```

`DocumentSummary`・`DocumentDetail` は所属先を `knowledge_bases` に返す。`category_name`（文書の分類）は別の属性として返す。

```json
{
  "id": "doc_...",
  "file_name": "security-policy.pdf",
  "status": "INDEXED",
  "category_name": "社内規程",
  "knowledge_bases": [
    { "id": "kb_1", "name": "社内規程" }
  ],
  "uploaded_at": "2026-06-15T00:00:00Z",
  "indexed_at": "2026-06-15T00:10:00Z"
}
```

### 6.5 検索 API

`POST /api/search` はナレッジベースの範囲を `knowledge_base_ids`（最大 200）で受ける。

```json
{
  "query": "リモートワーク時の申請手順は？",
  "knowledge_base_ids": ["kb_1"],
  "top_k": 20,
  "filters": {
    "content_kind": "text"
  }
}
```

`filters.knowledge_base_id` も受ける（`knowledge_base_ids` と両方を指定するときは同じ値。違えば 422）。

検索・回答プロファイルで検索するときは `search_answer_profile_id` を 1 つ渡す（RAG 検索・チャット・MCP の `rag_search` / `rag_chat` が使う）。
検索・回答プロファイルの参照 KB を検索対象へ展開し、その検索・回答プロファイルの検索・回答設定で回答する。複数の検索・回答プロファイルを受ける
`search_answer_profile_ids` は無く、送ると 422 を返す（読み捨てて検索・回答プロファイルの外を検索しないため。#635）。

検索の対象は、`INDEXED` の文書のうち、指定した `ACTIVE` のナレッジベースに所属する文書（と、自前の索引を持たない重複の文書の正本）の有効な chunk_set で、tenant・利用者の対象範囲の条件と AND で絞る。SQL の条件の形は [rag-architecture.md](./rag-architecture.md) の「1. ドキュメントアップロード」（#2124）。
監査ログには ID のみ保存し、名前・説明は保存しない。

項目抽出の値による絞り込み（#549）は `filters.extraction_fields` に条件の JSON 配列（文字列）で渡す。

```json
{
  "filters": {
    "extraction_fields": "[{\"name\":\"金額\",\"value_type\":\"number\",\"op\":\"gte\",\"value\":\"1000000\"},{\"name\":\"契約日\",\"value_type\":\"date\",\"op\":\"gte\",\"value\":\"2025-01-01\"}]"
  }
}
```

- 演算子は `eq`（一致）・`gte`（以上）・`lte`（以下）。`string` / `bool` は `eq` だけ、`number` / `date` は 3 つとも使える。
  範囲は `gte` と `lte` の 2 つの条件で指定し、条件どうしは AND。値は `number` が数値、`date` が `YYYY-MM-DD`、
  `bool` が `true` / `false`。条件は 10 件まで。検証は `app/schemas/search.py` の `ExtractionFieldCondition`。
- 絞り込みは文書単位の `EXISTS` で、文書の採用中の抽出（active な chunk_set が参照する `rag_document_extractions` の行）の
  `extraction_json.fields` を `JSON_TABLE` で行にして、項目名と値を比べる（`app/clients/oracle.py` の
  `_extraction_field_where`）。項目名と値は bind で渡し、SQL に埋めるのは演算子と列の許可リストの値だけ。
- 項目の無い文書、`number` / `date` に変換できない値（例: 「約100万円」）は一致しない（除かれる）。取込は抽出値を
  型に寄せて保存する（`normalize_field_value`。桁区切りを除いた数字・`YYYY-MM-DD`・`true` / `false`）。
- 関数索引は作っていない。実データの件数で実行計画を確かめ、必要なら検討する。
- 画面の候補は `GET /api/search/extraction-fields?search_answer_profile_id=` が返す（選んだ検索・回答プロファイルの参照 KB の定義の和集合）。アーカイブ済みの検索・回答プロファイルは検索と同じく 409（#961）。

### 6.6 評価 API

品質評価（`POST /api/evaluation/jobs/run`）は、範囲を `search_answer_profile_id`（プロファイルの参照するナレッジベース）で受ける。ケース（`cases[]`）は `id`・`query`・`relevant_document_ids`・`standard_answer` などを持ち、ケースごとの範囲は持たない。評価の指標と基準は [evaluation-observability-guardrails.md](./evaluation-observability-guardrails.md)。

## 7. 認可・tenant・監査

### 7.1 tenant

- production（`PLATFORM_AUTH_MODE=authenticated`）では client の `X-Tenant-ID` を使わず、tenant なし（単一 tenant）で動かす（#225）。利用できるナレッジベースはログイン中の利用者（MCP ではサービストークンの利用者）のロールの対象範囲で決める（#214）。
- local（`PLATFORM_AUTH_MODE=local`）だけは開発・検証のため、`X-Tenant-ID` がある場合にナレッジベース、membership、文書、chunk を同じ `tenant_id_hash` に限定する。
- raw tenant id は DB / レスポンス / 監査ログへ保存しない。
- tenant header がない local / CI では全体を参照できるが、`DEFAULT` は global 相当として扱う。

### 7.2 access scope

local（`PLATFORM_AUTH_MODE=local`）だけは、次の header を要求の範囲として使う（production は header を使わず、ログイン中の利用者のロールの対象範囲。#214）。

```text
X-RAG-Allowed-Knowledge-Base-Ids: kb_1,kb_2
```

適用ルール:

- `allowed_document_ids`、`allowed_category_names`、`allowed_knowledge_base_ids` はすべて AND 条件。
- header が存在するが有効値が 0 件の場合は deny-all。
- ナレッジベース一覧は許可された ID のみ返す。
- 文書一覧、詳細、membership 更新、検索 retrieval、評価 retrieval は同じ predicate を使う。
- membership 変更は、対象ナレッジベースと対象文書の両方にアクセスできる場合だけ許可する。

### 7.3 監査

検索の計測の構造化ログ（`rag_search_audit`）に残す項目:

- `knowledge_base_ids`: 検索の範囲に使った ID の配列。
- `filter_keys`: `knowledge_base_ids` または `knowledge_base_id` を含める。
- 範囲の件数は応答の `diagnostics.knowledge_base_count` に返す。

ログへ出さない項目:

- query 本文。
- OCR 原文。
- ナレッジベース名・説明。
- raw tenant id / user id。
- 例外 message。

## 8. UI / UX

### 8.1 ナビゲーション

サイドナビの「ナレッジ構築」に、文書アップロード・文書インデックス・文書の分類・ナレッジベース・検索・回答プロファイルを置く（`frontend/src/components/layout/nav-config.ts`）。route は一覧が `/knowledge-bases`、詳細が `/knowledge-bases/:id`。

### 8.2 ナレッジベース一覧

`KnowledgeBaseManagementClient`。検索欄（名前・説明の部分一致）、状態の絞り込み（すべて / 有効 / アーカイブ済み）、一覧の表（名前・状態・文書・索引済み・更新日時・操作）、作成のフォームを持つ。行から詳細へ移る。アーカイブは確認ダイアログを出し、文書の削除ではないことを書く。empty / loading / error の表示は platform の `docs/ux-contracts/messaging.md` に従う。

### 8.3 作成・編集

作成は一覧の上のフォーム、編集は詳細の概要でその場の編集にする（#302）。詳細の「編集」（`ObjectActionBar`。
アーカイブ済みには出さない）で概要の名前・説明がフォームに変わり、`保存`（primary）/ `キャンセル` で閉じる。

- 名前と説明は必須（#521）。名前は最大 256 文字、説明は最大 2000 文字（作成と同じ）。空・空白だけは画面が欄の直下に
  `FieldError` を出して送らず、最初の不正な欄へフォーカスする。API も空・空白だけ・`null` の説明を 422 で拒否する
  （更新で説明を省略したときは変更しない）。検索・回答プロファイルも同じ。
- 説明が必須になる前に作った説明の空の KB・検索・回答プロファイルも一覧・詳細で読める。編集して保存するときに説明の入力を求める
  （変更がなくても閉じない）。
- DEFAULT は名前を読み取り専用にし、説明だけを送る。
- 同名（表記の違いを区別せず、アーカイブ済みを含む）の 409 は、名前の欄の下に理由を出す。その他の失敗はフォームの下の `FormStatus`。
- 変更があるときは離脱ガードで確認する。変更がなければ Esc でも閉じる。
- 構築設定（`adapter_config`）は API でも受け付けない（§6.1）。

### 8.4 ナレッジベース詳細

`KnowledgeBaseDetailClient`。tab は持たず、1 ページに次を並べる。アーカイブ済みの KB は読み取り専用（§6.1）。

- 概要: 名前・説明・状態と文書の数。「編集」でその場の編集になる（§8.3。`KnowledgeBaseEditor`）。
- 所属文書: 一覧（検索・ページング）と、文書の追加・外す（§6.2。外すのは文書の削除ではない）。
- 抽出する項目: 項目抽出の定義（§8.4.1a。`KnowledgeBaseExtractionFields`）。
- Wiki: Wiki の案内の構築と状態、「Wiki の図」（`KnowledgeBaseWiki`・`KnowledgeBaseGraphView`。[wiki-navigation.md](./wiki-navigation.md)）。

### 8.4.1 KB を選ぶ UI（#302、#578）

KB の選択は、共有 UI の検索できる選択部品（`SearchableMultiSelect` / `SearchableSelectField`。#578）で作る。
複数選択（検索・回答プロファイルの参照 KB・文書詳細の所属先は `KnowledgeBaseScopePicker`、アップロードの登録先）は
「検索欄 ＋ 候補の一覧（開いている間だけ）＋ 選択済みの chip」、文書インデックスの絞り込みは単一選択
（ボタンに選択中の名前を切らずに出し、押すと検索欄と候補の一覧が開く）。

候補の取得は `useKnowledgeBaseChoices`（`frontend/src/lib/queries.ts`）の 1 か所で決める。

- まず有効な KB の先頭 200 件（`KNOWLEDGE_BASE_LOCAL_FILTER_LIMIT` = 一覧 API の `limit` の最大値）を 1 回で取る。
  全件がそこに収まれば、検索は画面側で絞り込む（入力のたびに問い合わせない）。既定の KB を先頭に名前の順（3 製品で共通の
  名前の順 `compareNames`。記号 → 数字（数値の順）→ 英字 → かな → 漢字。#2753）で並べ、文書の最も多い KB に「最多」を付ける。
- 201 件以上なら、サーバー側の検索に切り替える（`GET /api/knowledge-bases?status=ACTIVE&q=`。名前・説明の部分一致）。
  1 回 100 件を取り、複数選択は「さらに表示」、単一選択は一覧の下端までのスクロールか最後の候補からの ↓ で続きを読む。
  全件をページ送りで読み切らない（旧 `useAllKnowledgeBases` は削除した）。候補はサーバーの順（DEFAULT → 更新の新しい順）。
- 検索語は部品の `SearchField` が確定した値（300ms・Enter・IME の変換の確定後）。親で遅延させない（UX 契約 page-archetypes.md の規則 7）。
- 文書のない KB も隠さない（作ったばかりの KB へ登録・所属させるため。右端の「0 文書」で分かる）。

選択済みの KB は `ids` で引き、候補のページに無くても chip（単一選択はボタン）に名前を出す。アーカイブ済みの KB は
「アーカイブ済み」、見つからない ID（存在しない・範囲外）は「見つかりません」を chip に添える（色だけに頼らない）。
文書インデックスで復元した絞り込みの KB が削除・アーカイブ済みなら、その条件だけ「すべて」に戻す。

### 8.4.1a 項目抽出の定義（#548）

項目抽出（「メタデータ/項目抽出」）で取り出す項目の定義は、KB ごとに持てる（`rag_knowledge_bases.extraction_fields`、
`GET` / `PUT /api/knowledge-bases/{id}/extraction-fields`）。KB の詳細の「抽出する項目」で編集する。
保存は、読んだときの `etag` を `If-Match` で送る（違えば 409。全体の既定の保存・戻す操作も同じ。D-7584）。

- KB に定義が無い（NULL）ときは、全体の既定（「取込・検索・回答設定 › 文書解析」の「解析後の処理」の項目の定義、
  `extraction-fields.json`）を使う。既存の KB はすべて NULL のため、既存環境の抽出は変わらない。
  全体の既定を一度も保存していない（ファイルが無い）環境は、標準の 4 項目（文書の種類・文書タイトル・発行日・作成日・
  発行元・作成部署。`STANDARD_FIELD_DEFINITIONS`）を全体の既定にする（#556）。保存した定義は 0 件でもそのまま使い、
  `GET /api/settings/extraction-fields` の `uses_standard` が「未保存で標準の項目を使っている」を示す。
  `DELETE /api/settings/extraction-fields`（画面の「標準の項目に戻す」）は保存した定義のファイルを消し、標準の項目に戻す。
  `PUT` の `fields: null` で全体の既定に戻す。空の定義（`fields: []`）は「この KB では項目を抽出しない」。
- 取込は、文書が属する有効な KB の定義を使う。**複数の KB に属する文書は、各 KB の定義（無ければ全体の既定）の
  和集合**で抽出する。同じ項目名（表記の違いを区別しない）は、作成の古い KB の定義（説明・型）を使う。
  所属する有効な KB が無い文書は全体の既定を使う（`resolve_field_definitions`）。
- 定義の検証は全体の既定と同じ（項目名は必須・重複不可・50 項目まで）。アーカイブ済みの KB は変更できない（409）。
- 定義を変えても既存の文書の抽出値は変わらない。次の取込（再解析）から効く（既存文書の再抽出は #550）。
  項目抽出のレイヤーの「作り直しが必要」（#550）は、文書ごとの今の定義（上と同じ解決。
  `layer_fingerprint.current_field_definitions`）と比べる。文書一覧では、層のある文書の所属 KB の定義を
  1 回の問い合わせ（`list_documents_extraction_field_sets`）で読む。

### 8.4.1b 項目抽出の実行（入力の予算・分割・統合・再開。#2720）

項目抽出の実行は文書レシピの工程（`IngestionPipeline._attach_extraction_fields`）が持つ。KB は項目の定義だけを持ち、
検索・回答プロファイルには取込の設定を置かない。分け方と統合の規則は `app/rag/field_extraction_units.py`。

- **入力の予算**: 既定のテキストモデルの「入力の上限（tokens）」（システム設定 › モデル）の
  `RAG_FIELD_EXTRACTION_INPUT_TOKEN_PERCENT`（既定 40%）から、毎回送る文（system の指示・抽出の指示・項目の定義・
  応答の JSON Schema）の見積もりと枠の余地（512）を引いた残りを、1 回の要求の本文の予算にする。token は platform の
  `estimate_input_tokens` で見積もる（tokenizer は持たない）。合成の入力の実測（2026-10-20、openai.gpt-oss-120b）で、
  まれな漢字が続く本文は実際の token が見積もりの約 1.8 倍、ふつうの日本語の文は見積もり以下だったため、残りの 60% を
  出力の枠と見積もりの誤差の余裕にする。項目の定義だけで予算が尽きる（本文の予算が 256 未満）ときは、取込を止めて
  項目の数・説明を減らすよう案内する。本文を黙って切り捨てない。
- **分割**: 解析の成果物の原文の要素（見出し・段落・表）の順に、予算に収まる単位へ詰める。予算を超える
  要素は行 → 文 → 文字の順に分け、Markdown の表は表頭（1・2 行目）を各部分に付け直す。2 つ以上に分けたときは、
  各単位の頭に「[文書の一部 i/n] 見出し: …」を付け、前の単位の末尾（予算の 10% まで）を重ねる（境界をまたぐ項目名と
  値のため）。重ねた範囲は単位の `overlap`、新しく読む範囲は `atoms` に分けて持ち、全要素がちょうど 1 回 `atoms` に
  入る。検索用の chunk・解析の segment とは目的と予算が違うため、境界・件数をそろえない。
- **応答の検証**: 応答の形 `{"fields": [...]}` を JSON Schema（`FIELD_EXTRACTION_RESPONSE_SCHEMA`）で渡し、Pydantic で
  外側を検証してから項目を 1 つずつ読む（定義外・空の値・同じ応答の中の重複は捨てる）。形が合わない応答は「出力の形の
  誤り」として共通の実行器が回数を絞って呼び直す。
- **統合**: 項目の定義は 1 項目 1 値（単値）。型ごとに正規化した値（幅・大文字小文字・空白をそろえる）で同じ値をまとめ、
  根拠（値が書かれた要素。見つからなければ単位）の数が多い値、同じなら文書の前にある値を採る。最後の値・confidence の
  高い値で置き換えない。値には書かれた要素（`source_element_id`）と頁を出典として付ける。違う値の候補が残った項目は
  実行結果の `conflict_fields`（名前だけ）に刻む。
- **実行結果**: `parser_artifacts.field_extraction_outcome` に `status`（completed / no_definitions / no_text）・`field_count`
  と、単位の数（`unit_count`・`succeeded_unit_count`・`reused_unit_count`・`failed_unit_count`・`skipped_unit_count`・
  `resplit_count`）・`candidate_count`・`conflict_fields` を刻む。
- **失敗の分類**: 共通の実行器（`pr_backend_core.bounded_calls`）の分類で分ける。入力の上限の超過（413・context の長さ・
  vLLM 系の `prompt length … exceeds the max_model_len`）は、その単位の予算を半分にして 3 回まで分け直す。分類できない
  400 は入力の上限の超過に読み替えない（「要求の誤り」）。429・一時的な 5xx・接続・時間切れは実行器が待って再試行し、
  使い切ったら間隔をあけて 1 回だけ呼ぶ。設定の誤り・権限・割り当ての使い切りは実行器が取込を止める。単位の失敗は分類
  （入力の上限の超過 / 出力の打ち切り / 応答の形 / 要求の誤り / 安全の拒否 / 一時的な障害 / 分類できない誤り）・HTTP の
  状態・単位の数だけで文言とログ（`field_extraction_unit_failed` / `field_extraction_failed`）を作り、応答の本文・例外の文・
  本文・値は出さない。1 つも成功しないうちに失敗したら残りの単位は呼ばない（同じ誤りをくり返さない）。
- **再開**: 成功した単位の結果を、抽出の成果物の置き場所（`RAG_EXTRACTION_ARTIFACT_PREFIX` の下の
  `<文書>/fields/<hash>.json`。文書の削除で消える）に保存する。名前は方式の版・モデル・項目の定義・指示・応答の形と
  単位の本文の hash で、どれかが変われば使い直さない。1 つでも失敗した単位があれば取込を止め、途中の結果は抽出結果に
  入れない（旧 active の成果物を保つ）。再実行では保存した単位を使い、失敗した単位だけを呼ぶ。
  `RAG_EXTRACTION_ARTIFACT_CACHE_ENABLED=false` なら保存しない。

### 8.4.2 アーカイブした KB と検索・回答プロファイルの参照（#302）

KB をアーカイブしても検索・回答プロファイルの `knowledge_base_ids` からは外さない（検索・回答プロファイルの設定を黙って変えない）。
アーカイブ済み・存在しない KB は検索されないため、検索・回答プロファイルの画面で警告する。

- API：検索・回答プロファイルの詳細は `knowledge_bases`（アーカイブ済みを含み `status` 付き）と `missing_knowledge_base_ids`、
  一覧・詳細は `archived_knowledge_base_count` / `missing_knowledge_base_count` を返す（tenant 内で解決。利用者の KB 範囲では絞らない）。
- 一覧：該当する検索・回答プロファイルがあれば `Banner`（warning）を出し、「参照 KB」列に `StatusBadge`（warning）「要確認」を付ける（アーカイブ済みの検索・回答プロファイルは除く）。
- 編集画面：`Banner` にアーカイブ済みの KB の名前と見つからない KB の ID を並べ、外して保存するよう案内する。すべてが該当するときは
  「結果が 0 件になる」ことも伝える。警告は下書き（選択中の KB）に合わせて更新し、外すと消える。
- アーカイブの確認ダイアログにも「参照している検索・回答プロファイルでも検索されなくなる」ことを書く。

### 8.5 アップロード画面

`UploadWorkspace` は、登録先のナレッジベースを複数選択で選ぶ（§8.4.1 の部品。アーカイブ済みは候補に出さない）。選ばないときの扱いは §6.3。

### 8.6 文書インデックス

`FileListClient` は、ナレッジベースの単一選択で一覧を絞り込む（§8.4.1。`GET /api/documents?knowledge_base_id=`）。文書の所属の変更は文書の詳細（`DocumentWorkspace` の `KnowledgeBaseScopePicker`。`PUT /api/documents/{document_id}/knowledge-bases`）で行う。

### 8.7 RAG 検索・チャット

RAG 検索・チャット・品質評価の画面はナレッジベースを直接は選ばず、検索・回答プロファイルを 1 つ選ぶ（`SearchAnswerProfileSelect`。#635）。その参照 KB が検索の範囲になる。ナレッジベースを直接指定する検索は API・MCP の `rag_search` の `knowledge_base_ids`（§6.5）。

### 8.8 アクセシビリティとレスポンシブ

UI 実装時の必須確認:

- 375px 幅で横スクロールしない。
- table はモバイルで重要列優先にする。必要なら行詳細展開を使う。
- すべての input/select/dialog/button に label または aria-label を付ける。
- icon-only button は tooltip と aria-label を持つ。
- keyboard だけで作成、編集、所属変更、検索実行ができる。
- focus ring を消さない。
- loading / empty / error / success state を platform の `docs/ux-contracts/messaging.md` に合わせる。
- button size / variant / 配置は platform の `docs/design-system/` と `docs/ux-contracts/buttons.md` に合わせる。

## 9. 実装の場所

- backend: `app/api/routes/knowledge_bases.py`（CRUD・所属・項目抽出の定義）、`app/api/routes/wiki.py`（KB の Wiki）、`app/api/routes/documents.py`（アップロード・文書の所属）、`app/schemas/knowledge_base.py`、`app/clients/oracle.py`（保存と検索の範囲の条件）。テストは `tests/test_knowledge_bases_api.py` と実 Oracle の `tests/test_knowledge_base_*_oracle*.py`。
- frontend: `src/components/knowledge-bases/`（一覧・詳細・選択の部品）、候補の取得は `src/lib/queries.ts` の `useKnowledgeBaseChoices`。e2e は `e2e/knowledge-base*.spec.ts`。
