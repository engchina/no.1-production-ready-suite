---
title: "NL2SQL システム設定 全機能テスト仕様・テストデータ"
version: 1.2.0
status: approved
owner: nl2sql
created: 2026-08-12
updated: 2026-12-07
---

# NL2SQL システム設定 全機能テスト仕様・テストデータ

## 1. 目的

本書は `Production Ready NL2SQL` のサイドナビ **システム設定**（3 製品共通の 5 画面）と **運用設定** のシステムテーブルを対象に、Markdown 版のテスト仕様、確認観点、テストデータ、アップロード用テストファイルをまとめたものです。

対象メニュー（並びと名前は `frontend/src/components/layout/nav-config.ts` と i18n の文言。サイドナビのセクションは `nav.section.settings`・`nav.section.operations`）:

| セクション | メニュー | 画面 URL | 主な対象 |
| --- | --- | --- | --- |
| システム設定 | OCI 認証 | `/settings/oci` | OCI config 読込、秘密鍵アップロード、認証保存、接続確認、Object Storage namespace 取得 |
| システム設定 | アップロード保存先 | `/settings/upload-storage` | local / OCI Object Storage 保存先切替、保存、入力検証 |
| システム設定 | モデル | `/settings/model` | OCI Enterprise AI / OCI Generative AI 設定、モデル一覧、接続テスト、テンプレート検証 |
| システム設定 | データベース | `/settings/database` | Oracle 接続設定、wallet upload / 自動取得、ADB start / stop、接続テスト |
| システム設定 | 外観と証明書 | `/settings/appearance` | light / dark / system theme 切替、localStorage 永続化 |
| 運用設定 | システムテーブル | `/settings/system-tables` | NL2SQL system table 状態確認、初期化、再作成、実行権限制御 |

このテスト仕様の対象外（サイドナビの別の項目。それぞれの自動テストが確かめる）:

| セクション | メニュー | 画面 URL | 確かめるテスト |
| --- | --- | --- | --- |
| 運用設定 | 監査ログ | `/settings/audit-logs` | `frontend/tests/e2e/audit-log.spec.ts`、共通の `platform/packages/system_settings_backend/tests/test_audit_log.py` |
| 運用設定 | 軌跡の記録 | `/settings/trace-recording` | `frontend/tests/e2e/trace-recording-settings.spec.ts`、`backend/tests/test_trace_body_api.py` |
| 運用設定 | チャットの添付 | `/settings/chat-attachments` | `frontend/tests/e2e/sql-chat-attachments.spec.ts`、`backend/tests/test_chat_attachments.py` |
| 運用設定 | 回答の注意書き | `/settings/answer-notice` | `backend/tests/test_answer_notice.py`（回答への表示は `frontend/tests/e2e/db-admin-chat.spec.ts`） |
| 運用設定 | Select AI Credential | `/settings/select-ai-credential` | `frontend/tests/e2e/nl2sql-system-settings.spec.ts`（Credential の作成）、`backend/tests/test_nl2sql_select_ai_credential_ops.py` |
| ユーザーとロール | API キー | `/settings/security/api-keys` | `frontend/tests/e2e/api-keys.spec.ts` |

対象外にする理由: この 6 画面は「システム設定」のセクションの外にあり（監査ログ・軌跡の記録・チャットの添付・回答の注意書き・API キーは 3 製品で共有する部品）、この文書の fixture（`docs/test-data/nl2sql-system-settings/`）はその API の応答を持たない。fixture の directory は `.gitleaksignore` が path で指すので動かさず、足りない画面は自動テストに任せる。

**確かめた範囲（2026-12-07、#6192）**: 3 章以降の全項目（SYS-COM・OCI・UPL・MOD・DB・ST・APP）の手順・期待結果を、今のコードと 1 件ずつ突き合わせた。突き合わせた先は、画面の部品（`platform/packages/system-settings/src/` の各画面と `nl2sql/frontend/src/components/settings/`）、画面の文言の辞書（共有の画面の `messages.ts` と `frontend/src/lib/i18n.ts`）、backend の API（`platform/packages/system_settings_backend/src/pr_system_settings/`・`app/security/permissions.py`）。表の「」で囲んだ画面の文言は、辞書の値と script で照らした（辞書に無い backend の文は `` ` `` で囲む）。画面を実際に操作してはいない。e2e の spec（`frontend/tests/e2e/` の下）が同じことを確かめる項目は、期待結果の末尾に spec の名前を書いた。

テストデータ配置先:

`docs/test-data/nl2sql-system-settings/`

## 2. 共通前提

- UI 表示言語は日本語を前提にする。
- 管理者ロール `SYSTEM_ADMIN` または同等の権限で検証する。
- 実 OCI OCID、秘密鍵、DB パスワード、wallet は使用しない。本文書の fixture はすべてダミー値である。
- 実接続テストは、検証環境の `.env` / OCI / Oracle ADB が設定済みの場合のみ成功を期待する。未設定環境では失敗メッセージと復旧導線を確認する。
- 設定保存系 API は環境設定ファイルや runtime 設定へ反映されるため、ローカルまたは検証用環境で実施する。
- Playwright では `docs/test-data/nl2sql-system-settings/mock-responses/` の JSON を API mock として使用できる。
- ファイルアップロード試験では `oci/` と `database/` 配下の fixture を使用する。

## 3. 共通 UI / 非機能テスト

| ID | 観点 | 手順 | 期待結果 | テストデータ |
| --- | --- | --- | --- | --- |
| SYS-COM-001 | サイドナビ導線 | 「システム設定」を展開して 5 メニュー（「OCI 認証」「アップロード保存先」「モデル」「データベース」「外観と証明書」）を、「運用設定」を展開して「システムテーブル」を、順にクリックする | URL とページの見出し（「OCI 認証設定」「アップロード保存先」「モデル設定」「データベース設定」「外観と証明書」「システムテーブル管理」）が一致し、サイドナビの選択状態が移る（e2e: `system-tables.spec.ts`〔システムテーブル〕） | - |
| SYS-COM-002 | ローディング | API 応答を遅延させる | 経過時間つきの読み込み表示とカードの形の Skeleton が出て、読み込みが終わるまで入力・操作できない（e2e: `nl2sql-system-settings.spec.ts`〔データベース〕・`system-tables.spec.ts`） | `mock-responses/*.json` |
| SYS-COM-003 | API エラー | 各画面の初回の GET を 500 応答にする | 画面にエラーの文（API の `detail` があればその文）と「再試行」が出て、取得できるまで入力欄は出ない。再試行で取得できれば編集できる（e2e: `nl2sql-system-settings.spec.ts`〔OCI 認証・モデル〕） | `mock-responses/system-tables-failed.json` |
| SYS-COM-004 | 権限制御 | 対象のメニュー権限（`menu.settings_oci`・`menu.settings_upload_storage`・`menu.settings_model`・`menu.settings_database`・`menu.settings_appearance`・`menu.settings_system_tables`）の無いロールでアクセスする | 権限の無いメニューはサイドナビに出ず、直接開くと権限なしの画面へ移る（閲覧だけの権限は無い。旧 action 権限の `settings.*.view` / `settings.*.manage` は同じ `menu.settings_*` へ正規化される）（e2e: `security-rbac.spec.ts`〔外観と証明書〕・`system-tables.spec.ts`〔システムテーブル〕） | - |
| SYS-COM-005 | 秘密情報マスク | 設定取得後に画面と DevTools の Network / log を確認する | GET の応答と画面に API key・DB password・wallet password・private key の本文が出ない（保存済みかは「保存済み」「未設定」で示す）。DB password は「DB パスワードを表示」を押したときだけ `POST /api/settings/database/password/reveal` で取得して欄に出す（e2e: `nl2sql-system-settings.spec.ts`） | `mock-responses/*.json` |
| SYS-COM-006 | 入力保持 | 入力途中にバリデーションエラーを発生させる | 入力値が消えず、エラーの欄に `aria-invalid` とエラーの文が付き、最初のエラーの欄へフォーカスが移る | `api/*.json` |
| SYS-COM-007 | キーボード操作 | Tab / Shift+Tab / Enter / Space で操作する | フォーカス順が自然で、主要ボタン・toggle がキーボードで操作できる | - |
| SYS-COM-008 | モバイル幅 | 375px 幅で各ページを開く | 横スクロールが必要な表以外で文字やボタンが重ならず、ページが横にはみ出さない | - |

## 4. OCI 認証

対象 API:

- `GET /api/settings/oci`
- `PATCH /api/settings/oci`
- `POST /api/settings/oci/config/read`
- `POST /api/settings/oci/config/test`
- `POST /api/settings/oci/key-file`
- `POST /api/settings/oci/object-storage/namespace`
- `PATCH /api/settings/oci/object-storage`

画面は「OCI 認証設定」と「Object Storage」の 2 枚のカード。OCI 設定ファイルのパス（`~/.oci/config`）・OCI プロファイル（`DEFAULT`）・秘密鍵の保存先（`~/.oci/oci_api_key.pem`）は固定で、画面からは変えられない。

| ID | 機能 | 手順 | 期待結果 | テストデータ |
| --- | --- | --- | --- | --- |
| OCI-001 | 初期表示 | OCI 認証ページを開く | 「OCI 認証設定」のカードに「OCI 設定ファイルのパス」「OCI プロファイル」「ユーザー OCID」「テナンシ OCID」「フィンガープリント」「リージョン」「秘密鍵」と「保存」「接続テスト」、「Object Storage」のカードに「Object Storage ネームスペース」「Object Storage リージョン」と「保存」が表示される（e2e: `nl2sql-system-settings.spec.ts`） | `mock-responses/oci-settings.success.json` |
| OCI-002 | config 読込成功 | サーバーの `~/.oci/config` に `oci/config.valid` を置き、「OCI 設定ファイルのパス」の横の「config から反映」を押す | `DEFAULT` profile の user / tenancy / fingerprint / region が欄に反映され、「OCI config を読み込みました。」が通知される（保存はしない）（e2e: `nl2sql-system-settings.spec.ts`） | `oci/config.valid`、`api/oci-config-read.request.json` |
| OCI-003 | config 欠落 | サーバーの `~/.oci/config` に `oci/config.missing-fields`（tenancy・region が無い）を置き、「config から反映」を押す | 読み取れた user / fingerprint だけが反映され、tenancy・リージョンの入力済みの値は消えない。どの項目も読み取れない config では、backend が 422 を返し欄の下にエラーが出る（`指定した profile から OCI config 項目を読み取れませんでした。`） | `oci/config.missing-fields` |
| OCI-004 | 秘密鍵アップロード成功 | 「秘密鍵」の欄で `.pem` ファイルを選択またはドロップする | 選んだ時点でアップロードされ、「秘密鍵ファイルをアップロードしました。」が通知され、「秘密鍵を読み込みました」が表示される（サーバーの中の保存先は画面に出さない。#6301）（e2e: `nl2sql-system-settings.spec.ts`） | `oci/oci_api_key.pem` |
| OCI-005 | 秘密鍵拡張子エラー | `.txt` を選択する | 「.pem または .key ファイルを選択してください。」が出て、API が呼ばれない | `oci/oci_api_key.invalid.txt` |
| OCI-006 | 認証設定保存 | user / fingerprint / tenancy / region を変更して「OCI 認証設定」の「保存」を押す | PATCH payload（`user`・`fingerprint`・`tenancy`・`region`）が送信され、「OCI 認証設定を保存しました。」が通知され、保存後の値が表示される。必須の欠落・形式の誤り（`ocid1.user.` / `ocid1.tenancy.` で始まらない・fingerprint の形）は保存前に欄のエラーで止まり、PATCH は送られない（e2e: `nl2sql-system-settings.spec.ts`〔検証〕） | `api/oci-settings.patch.json` |
| OCI-007 | 接続確認成功 | config/key ありの状態で「接続テスト」を押す | 保存済みの設定で確認し（入力中の値は送らない）、成功の結果パネルに「確認段階」の 4 段階（「設定の形式」「鍵の読み取り」「リージョン到達」「認証（API 応答）」）がすべて「成功」で出る。所要時間と profile / region などの詳細も出る（e2e: `nl2sql-system-settings.spec.ts`） | `mock-responses/oci-config-test.success.json` |
| OCI-008 | 接続確認失敗 | key 不正または OCID 不正で「接続テスト」を押す | 失敗の結果パネルに、失敗した段階（「失敗」）と後の段階（「未実施」）、「確認ポイント」（次の対処・不足項目・権限の問題）が出る（e2e: `nl2sql-system-settings.spec.ts`） | `mock-responses/oci-config-test.failed.json` |
| OCI-009 | Namespace 取得 | 「Object Storage リージョン」を選び、「Object Storage ネームスペース」の横の「取得」を押す | 取得した namespace が欄（読み取り専用）に入り、「Object Storage namespace を取得しました。」が通知される。リージョンが未選択なら取得せず欄のエラーになる（e2e: `nl2sql-system-settings.spec.ts`） | `api/oci-namespace.request.json` |
| OCI-010 | Object Storage 共通設定保存 | region を変更し、OCI-009 で namespace を取得して「Object Storage」のカードの「保存」を押す | `PATCH /api/settings/oci/object-storage`（`object_storage_region`・`object_storage_namespace`）が送信され、「Object Storage 設定を保存しました。」が通知される。アップロード保存先画面でも同じ値が表示される（e2e: `nl2sql-system-settings.spec.ts`） | `api/oci-object-storage.patch.json` |

## 5. アップロード保存先

対象 API:

- `GET /api/settings/upload-storage`
- `PATCH /api/settings/upload-storage`
- `POST /api/settings/upload-storage/test`（「接続を確認」。OCI Object Storage の bucket と権限を、保存せずに確かめる）

| ID | 機能 | 手順 | 期待結果 | テストデータ |
| --- | --- | --- | --- | --- |
| UPL-001 | local 初期表示 | ページを開く | 「保存先」のカードに「アップロード原本の保存先」（「ローカルディレクトリ」が選択済み）と「ローカル保存ディレクトリ」が表示される（e2e: `nl2sql-system-settings.spec.ts`） | `mock-responses/upload-storage-local.success.json` |
| UPL-002 | local 保存 | 「ローカルディレクトリ」を選び、ローカル保存ディレクトリを入力して「保存」 | local path が保存され、bucket 未設定でも「保存しました」が通知される。保存中は入力と重複の保存ができない（e2e: `nl2sql-system-settings.spec.ts`） | `api/upload-storage-local.patch.json` |
| UPL-003 | OCI 保存 | 「OCI Object Storage」を選び、Object Storage リージョンを選んでバケットを入力して「保存」 | ネームスペースは OCI 認証設定の値（読み取り専用）が使われる。保存の前に backend が bucket と書き込み・読み取り・削除の権限を確かめ、通れば保存して「保存しました」。bucket が無い・権限が無いときは 422 で保存せず、確かめられなかった（接続できない・時間切れ）ときは保存して操作の下に警告を出す | `api/upload-storage-oci.patch.json` |
| UPL-004 | bucket 名検証 | 不正文字を含む bucket 名で保存 | 保存が止まり、バケットの欄に「英数字、ハイフン、アンダースコア、ドットで入力してください。」が出る | `upload-storage/invalid-bucket.json` |
| UPL-005 | namespace 名検証 | OCI 認証設定のネームスペースが空の状態で、「OCI Object Storage」を選んで「保存」。不正な namespace は API へ直接 PATCH する | 画面では保存が止まり、「OCI 認証設定で Object Storage ネームスペースを設定してください。」が出る（ネームスペースの欄は読み取り専用で入力できない）。API への不正な namespace は 422（e2e: `nl2sql-system-settings.spec.ts`〔画面〕） | `api/upload-storage-oci-invalid-namespace.patch.json` |
| UPL-006 | backend 切替保持 | local → OCI → local に切り替える | 各入力値が消えず、保存 payload は local のとき `backend`・`local_storage_dir`・`object_storage_bucket`、OCI のときそれに `object_storage_region`・`object_storage_namespace` を加えたものになる | `api/*.json` |
| UPL-007 | DB/OCI 未設定時 | OCI 認証のリージョン・ネームスペースが未設定の mock で開き、「OCI Object Storage」を選ぶ | 保存先設定画面自体は開け、「OCI Object Storage を使うには、リージョンとネームスペースの設定が必要です。」と「OCI 認証設定を開く」が出る。未保存の入力があるときは移動の前に破棄を確認する（e2e: `nl2sql-system-settings.spec.ts`） | `mock-responses/upload-storage-local.success.json` |

## 6. モデル

対象 API:

- `GET /api/settings/model`
- `PATCH /api/settings/model`
- `POST /api/settings/model/test`

画面は「OCI Enterprise AI」（接続のタブ・Endpoint URL・Project OCID・API key）、「登録モデル」（モデルの一覧と既定のモデル）、「OCI Generative AI」（埋め込み・リランク）の 3 枚のカードで、カードごとに「保存」する。画面に無い項目（API path・VLM 入力方式・payload template・response path・timeout・retry）は保存済みの値をそのまま送る（MOD-007〜010 は API で確かめる）。

| ID | 機能 | 手順 | 期待結果 | テストデータ |
| --- | --- | --- | --- | --- |
| MOD-001 | 初期表示 | モデル設定ページを開く | 「OCI Enterprise AI」「登録モデル」「OCI Generative AI」の 3 枚のカードと、それぞれの「保存」、登録モデルの一覧と「既定のテキストモデル」「既定の画像対応モデル」、埋め込み・リランクのモデルが表示される（e2e: `nl2sql-system-settings.spec.ts`） | `mock-responses/model-settings.success.json` |
| MOD-002 | Enterprise AI 保存 | 「OCI Enterprise AI」で Endpoint URL・Project OCID を変えて「保存」、「登録モデル」でモデルの一覧・既定のテキストモデル・既定の画像対応モデルを変えて「保存」 | PATCH payload が送信され、それぞれ「OCI Enterprise AI 接続設定を保存しました。」「登録モデルを保存しました。」が通知される。保存しなかったカードの未保存の入力は残る（e2e: `nl2sql-system-settings.spec.ts`） | `api/model-settings.patch.json` |
| MOD-003 | API key 更新 | 新しい API key を入力して「OCI Enterprise AI」の「保存」 | API key 本文は応答や画面に出ず、欄に「保存済み」が表示される（`has_api_key` が true）（e2e: `nl2sql-system-settings.spec.ts`） | `model/model-settings.valid.json` |
| MOD-004 | API key clear | 「保存済み API key を削除する」をオンにして保存 | 保存後 `has_api_key` が false になり、「未設定」が表示される（e2e: `nl2sql-system-settings.spec.ts`） | `api/model-settings-clear-api-key.patch.json` |
| MOD-005 | モデル追加/削除 | 「登録モデル」の「追加」で行を足し、「モデルを削除」で確認する | 追加した行が保存 payload に含まれる。削除は「このモデルを削除しますか？」で確認し、「キャンセル」なら残り、「削除」で一覧から消える（保存するまで確定しない）（e2e: `nl2sql-system-settings.spec.ts`） | `model/model-settings.valid.json` |
| MOD-006 | 既定のモデルの整合性（#499） | モデル ID の変更・削除、「画像入力に対応」の切替と、既定の画像対応モデル / 既定のテキストモデルの関係を見る | ID の変更には既定が追従する。既定に選んだモデルの削除・画像入力の対応のオフ・画像入力に対応したモデルがない状態は、保存前にフィールドのエラーで止まり、API も 422 で拒否する。既定のテキストモデルも必須で、未選択の保存は「既定のテキストモデルを選択してください。」で止まる（#566）（e2e: `nl2sql-system-settings.spec.ts`） | `model/model-settings.invalid-default-model.json` |
| MOD-007 | VLM 入力モード | 画面には欄が無い。`PATCH /api/settings/model` で `enterprise_ai.vlm_input_mode` に `auto` / `files_api` / `inline_image` を送り、GET で確かめる。その後、画面の「登録モデル」で「保存」する | API の保存値が GET に反映される。画面の保存は保存済みの `vlm_input_mode` を変えずに送る（`auto` / `files_api` / `inline_image` 以外は 422） | `api/model-settings.patch.json` |
| MOD-008 | JSON テンプレート検証 | 画面には欄が無い。不正な JSON template の payload を `PATCH /api/settings/model` に送る | 422 で保存されず、`payload template は JSON object で入力してください。` が返る | `model/model-settings.invalid-payload-template.json` |
| MOD-009 | response path 検証 | 画面には欄が無い。`/` で始まらない response path の payload を `PATCH /api/settings/model` に送る | 422 で保存されず、`response path は / で始まる JSON Pointer で入力してください。` が返る | `model/model-settings.invalid-response-path.json` |
| MOD-010 | timeout / retry 境界 | 画面には欄が無い。timeout 0 / 601、max_retries 6 の payload を `PATCH /api/settings/model` に送る | 422 のバリデーションエラーになる（timeout は 0 より大きく 600 以下、max_retries は 0〜5） | `model/model-settings.invalid-timeout-retries.json` |
| MOD-011 | embedding 次元固定 | 画面の「Embedding 次元」を見る。embedding_dim を 1536 以外にした payload を `PATCH /api/settings/model` に送る | 画面の「Embedding 次元」は 1536 の読み取り専用で変えられない。API は 422 で保存しない | `model/model-settings.invalid-embedding-dim.json` |
| MOD-012 | Enterprise text test | 「画像入力に対応」がオフの登録モデルの「テスト」を押す | `target_type=enterprise_text` で呼ばれ、success / failed が結果領域に表示される | `api/model-test-enterprise-text.request.json` |
| MOD-013 | Enterprise vision test | 「画像入力に対応」がオンの登録モデルの「テスト」を押す | `target_type=enterprise_vision` で呼ばれ、結果領域に表示される（e2e: `nl2sql-system-settings.spec.ts`） | `api/model-test-enterprise-vision.request.json` |
| MOD-014 | Embedding test | 「埋め込みモデル ID」の「テスト」を押す | 結果の詳細で次元 `1536` が確認できる（e2e: `nl2sql-system-settings.spec.ts`） | `api/model-test-embedding.request.json` |
| MOD-015 | Rerank test | 「リランクモデル ID」の「テスト」を押す | rerank success / failed の結果が表示される（e2e: `nl2sql-system-settings.spec.ts`） | `api/model-test-rerank.request.json` |

## 7. データベース

対象 API:

- `GET /api/settings/database`
- `PATCH /api/settings/database`
- `POST /api/settings/database/test`
- `POST /api/settings/database/wallet`
- `POST /api/settings/database/wallet/download`
- `POST /api/settings/database/password/reveal`（「DB パスワードを表示」のときだけ）
- `GET /api/settings/database/adb`
- `POST /api/settings/database/adb/settings`
- `POST /api/settings/database/adb/start`
- `POST /api/settings/database/adb/stop`
- `GET /api/settings/database/aidp`（Oracle AI Data Platform の連携の情報。読み取り専用。#5931）
- `GET /api/schema/owners`

画面は上から「Autonomous Database 管理」（リージョン・ADB OCID〔`platform/.env` の値。読み取り専用〕・「保存」「起動」「停止」「ADB の最新情報を取得」）と「データベース設定」のカード（見出しの右に「OCI から Wallet を再取得」）。

| ID | 機能 | 手順 | 期待結果 | テストデータ |
| --- | --- | --- | --- | --- |
| DB-001 | 初期表示 | データベース設定ページを開く | 「Autonomous Database 管理」の下に「データベース設定」があり、「データベースユーザー」「データベースパスワード」「接続セキュリティ」「Wallet（ZIP）」「サービス名 / DSN」「Wallet パスワード」と「保存」「DB 接続テスト」が表示される。ADB の稼働状態は見出しの横の状態（例: 「起動済み」）で出る（e2e: `nl2sql-system-settings.spec.ts`） | `mock-responses/database-settings.success.json`、`mock-responses/adb-available.json` |
| DB-002 | 必須入力 | user / dsn を空にして「データベース設定」の「保存」 | 保存されず、「データベースユーザーを入力してください。」と、サービス名 / DSN の欄のエラー（候補があるときは「サービス名 / DSN を選択してください。」）が表示される | `api/database-settings.patch.json` |
| DB-003 | password 保存 | password を入力して「データベース設定」の「保存」 | password 本文は応答に出ず、欄に「保存済み」が表示される（`has_password` が true） | `api/database-settings.patch.json` |
| DB-004 | password clear | 「保存済みパスワードを削除する」をオンにして保存 | 保存後 `has_password` が false になり、「未設定」が表示される | `api/database-settings-clear-password.patch.json` |
| DB-005 | wallet password 保存/clear | Wallet パスワードを入力して保存し、次に「保存済み Wallet パスワードを削除する」をオンにして保存 | 1 回目は `wallet_password` を送り、2 回目は `clear_wallet_password` を送る。`has_wallet_password` の true/false が切り替わる（e2e: `nl2sql-system-settings.spec.ts`） | `api/database-settings.patch.json` |
| DB-006 | wallet upload 成功 | 「Wallet（ZIP）」で ZIP wallet を選択またはドロップする | 選んだ時点でアップロードされ、「Wallet ZIP をアップロードしました: {fileName}」（`{fileName}` は選んだファイルの名前）が通知され、Wallet の状態とサービス名の候補が更新される（e2e: `nl2sql-system-settings.spec.ts`） | `database/wallet-valid.zip` |
| DB-007 | wallet 拡張子エラー | `.txt` を選択する | 「ZIP 形式の Wallet ファイルを選択してください。」が出て、API が呼ばれない | `database/not-wallet.txt` |
| DB-008 | wallet 内容不足 | 必須ファイル不足 ZIP をアップロード | backend が 400 を返し、Wallet の欄に API の文（`Wallet ZIP に … が含まれているか確認してください。`）が表示される | `database/wallet-missing-required.zip` |
| DB-009 | wallet 自動取得 | 接続セキュリティが Wallet mTLS で Wallet が未設定、ADB OCID と region がある状態でページを開く | ページを開くたびに 1 回だけ OCI から Wallet を自動取得し、成功時は「Oracle Wallet を OCI から取得し、サーバーへ設定しました。」が通知される。失敗時は OCI 認証・ADB OCID・IAM 権限の確認を促す文と「再試行」が出る。ADB OCID が無いときは自動取得せず手動アップロードを案内する（e2e: `nl2sql-system-settings.spec.ts`） | `api/adb-settings.request.json` |
| DB-010 | DB 接続成功 | 「DB 接続テスト」を押す | 入力中の値で接続を確かめ、成功の結果パネルに `Oracle AI Database への接続に成功しました。`、所要時間、確認時刻が表示される（e2e: `nl2sql-system-settings.spec.ts`） | `mock-responses/database-test.success.json` |
| DB-011 | DB 接続失敗 | 不正 dsn / password で「DB 接続テスト」を押す | 失敗の結果パネルに、Oracle のエラーの要約、詳細の `oracle_error_codes`、「確認ポイント」（Wallet・サービス名・認証情報などの確認の手順）が表示される（e2e: `nl2sql-system-settings.spec.ts`） | `mock-responses/database-test.failed.json` |
| DB-012 | ADB 情報更新 | 「ADB の最新情報を取得」を押す | ADB の情報だけを読み直す（設定の保存と Wallet の取得はしない。#6257）。見出しの横の状態が更新され、Toast「最新の状態に更新しました。」が出る（読み取りだけの操作なので「操作履歴」には残さない。#6454）。「保存」は ADB の設定を保存して情報を取り直し（「操作履歴」に「設定を保存し、データベース情報を取得しました。」）、使える Wallet が無ければ OCI から取得する。「データベース設定」の見出しの「OCI から Wallet を再取得」は、使える Wallet があっても OCI から取り直して置き換える（`force=true`）。ADB OCID は `platform/.env` の値をそのまま読み取り専用で表示する（e2e: `nl2sql-system-settings.spec.ts`） | `mock-responses/adb-available.json` |
| DB-013 | ADB start | 停止済み（`STOPPED`）の状態で「起動」を押す | ADB の設定を保存してから start API が呼ばれ、「Autonomous Database を起動しています」が出る。起動中（`STARTING`）の間はボタンが loading で、状態を定期的に取り直し、「起動済み」になると戻る。「操作履歴」に backend の文（`データベース '<名前>' の起動を開始しました。`）が残る（e2e: `nl2sql-system-settings.spec.ts`） | `mock-responses/adb-stopped.json` |
| DB-014 | ADB stop | 起動済み（`AVAILABLE`）の状態で「停止」を押す | 確認のダイアログは出さず、ADB の設定を保存してから stop API が呼ばれ、「Autonomous Database を停止しています」が出て状態が更新される。「停止」は起動済みのときだけ押せる（e2e: `nl2sql-system-settings.spec.ts`） | `mock-responses/adb-available.json` |

## 8. システムテーブル

対象 API:

- `GET /api/settings/database/system-tables`
- `POST /api/settings/database/system-tables/initialize`

| ID | 機能 | 手順 | 期待結果 | テストデータ |
| --- | --- | --- | --- | --- |
| ST-001 | ready 状態 | ページを開く | 状態「初期化済み」、「存在テーブル / 必須テーブル」と「存在オブジェクト / 必須オブジェクト」が応答の件数（fixture では `27 / 27`・`51 / 51`）、適用済みの migration が表示される。「管理オブジェクトの詳細を表示」を開くと、応答の管理オブジェクト（テーブル・索引・シーケンス）が種類と状態つきで表示される（e2e: `system-tables.spec.ts`） | `mock-responses/system-tables-ready.json` |
| ST-002 | missing 状態 | missing response を返す | 状態「未初期化」と案内「主要テーブルがまだありません」が出て、「作成・更新」で作成できる（e2e: `system-tables.spec.ts`） | `mock-responses/system-tables-missing.json` |
| ST-003 | partial / outdated 状態 | 一部 object 不足または version 遅れを返す | 状態「一部不足」/「更新必要」が出る。管理オブジェクトの詳細で不足した table / index / sequence（「不足」）、または未適用・不一致の migration version が分かる（e2e: `system-tables.spec.ts`） | `mock-responses/system-tables-partial.json`、`mock-responses/system-tables-outdated.json` |
| ST-004 | 初期化 | 「作成・更新」を押す（`recreate=false`） | 実行中は「作成・更新」「すべて再作成」「最新情報を取得」が押せず、`operation_state` が running の間は状態を定期的に取り直す。終わると「システムテーブルを初期作成しました。」（既存の更新なら「システムテーブルを更新しました。」）が通知され、状態が「初期化済み」になる（e2e: `system-tables.spec.ts`） | `api/system-tables-initialize.request.json` |
| ST-005 | 再作成確認 | 「実行確認語」が未入力または誤入力のまま「すべて再作成」を見る | 「すべて再作成」は押せず（状態は「未入力」/「不一致」）、API が呼ばれない（e2e: `system-tables.spec.ts`） | - |
| ST-006 | 再作成成功 | 「実行確認語」に `RECREATE_NL2SQL_SYSTEM_TABLES` を入力して「すべて再作成」 | 状態が「確認済み」になって押せるようになり、`recreate=true` と確認語の payload が送られ、完了後に「システムテーブルをすべて再作成しました。」（e2e: `system-tables.spec.ts`） | `api/system-tables-recreate.request.json` |
| ST-007 | 実行中 polling | running response を返す | 状態の横に「操作中」が出て、操作ボタンが押せず、ボタンの行の下に「{operation}を実行中」（`{operation}` は「作成・更新」など）と経過が出る。状態の取り直しが続き、終われば戻る（e2e: `system-tables.spec.ts`） | `mock-responses/system-tables-running.json` |
| ST-008 | 失敗履歴 | failed response を返す | 「前回の操作が完了していません」と前回のエラー（`last_error_code`・詳細）、再取得して「作成・更新」で再試行する案内が表示される | `mock-responses/system-tables-failed.json` |
| ST-009 | 権限なし | `menu.settings_system_tables` の無いロールで `/settings/system-tables` を開く | サイドナビに出ず、直接開くと権限なしの画面へ移る。状態の取得（GET）と初期化（POST）の API も 403（旧 action 権限 `settings.database.sql_execute` は `menu.admin_sql`・`menu.settings_system_tables` へ正規化される）（e2e: `system-tables.spec.ts`〔画面〕） | `mock-responses/system-tables-ready.json` |
| ST-010 | DB 未接続 | GET が DB unavailable（503）を返す | 画面全体が落ちず、カードに「データベースに接続できません」と「再試行」が出る（Oracle のエラーの原文とデータベース設定へのリンクは出さない）。再試行で取得できれば状態の表示に戻る（e2e: `system-tables.spec.ts`） | `mock-responses/system-tables-failed.json` |

## 9. 外観と証明書

外観と証明書の画面の配色テーマは backend API を呼ばず、`localStorage` の `production-ready-nl2sql.ui` に保存される。画面には「HTTPS の証明書」のカード（CA の証明書のダウンロード）もある（このテスト仕様の項目は無い）。

| ID | 機能 | 手順 | 期待結果 | テストデータ |
| --- | --- | --- | --- | --- |
| APP-001 | 初期表示 | 外観と証明書のページを開く | 「配色テーマ」に「ライト」「ダーク」の 2 つのボタンだけが表示され、保存値が無ければ「ライト」が選択済み（`aria-pressed`）（e2e: `nl2sql-system-settings.spec.ts`） | `appearance/theme-light.localstorage.json` |
| APP-002 | ダーク切替 | 「ダーク」を押し reload | `html` に `dark` の class が付き、reload 後も維持され、localStorage に `theme: "dark"` が残る（e2e: `nl2sql-system-settings.spec.ts`） | `appearance/theme-dark.localstorage.json` |
| APP-003 | OS の配色に追従しない | 「ライト」を押し、OS preference を dark に mock する。以前の保存値 `theme: "system"` で開く | OS が dark でも `html` に `dark` の class が付かない。以前の `"system"` はライトとして読み、「ライト」が選択済み（e2e: `nl2sql-system-settings.spec.ts`、単体: `platform/packages/ui/tests/ui-store-migration.test.ts`。#6255） | `appearance/theme-legacy-system.localstorage.json` |
| APP-004 | API 非依存 | Network tab を監視しながら切替 | theme 切替で settings API が呼ばれない | - |
| APP-005 | サイドバー状態との共存 | sidebarCollapsed / collapsedSections を含む保存値で開く | theme と sidebar 状態が同じ storage key 内で維持される | `appearance/theme-legacy-system.localstorage.json` |

## 10. 推奨 Playwright fixture 利用例

```ts
import { test, expect } from "@playwright/test";
import modelSettings from "../../docs/test-data/nl2sql-system-settings/mock-responses/model-settings.success.json";

test("モデル設定を表示できる", async ({ page }) => {
  await page.route("**/api/settings/model", async (route) => {
    await route.fulfill({ json: modelSettings });
  });

  await page.goto("/settings/model");
  await expect(page.getByRole("heading", { name: "モデル設定" }).first()).toBeVisible();
  await expect(page.locator("#genai-embedding-model")).toHaveValue("cohere.embed-v4.0");
});
```

## 11. 後片付け

- 実 DB / OCI 接続を使った場合は、検証後にダミー secret が runtime 設定へ残っていないことを確認する。
- `wallet-valid.zip` をアップロードした検証環境では、wallet 配置ディレクトリを検証用に限定する。
- ADB stop/start は共有環境では実行しない。mock または専用 ADB で検証する。
- システムテーブル再作成は既存データを削除または上書きする可能性があるため、必ず空の検証 DB で実行する。
