---
title: "デプロイメント"
version: 1.0.0
status: approved
owner: rag
created: 2026-06-14
updated: 2026-12-06
---

# デプロイメント

## ローカル開発

設定は2つの `.env` に分かれる（#211）。

| ファイル | 内容 | 変数名 |
|---|---|---|
| `platform/.env`（雛形 `platform/.env.example`） | 3製品共通の設定（OCI 認証・アップロード保存先・モデル・データベース）。システム設定画面の保存先。`model-settings.json` も同じディレクトリに置き、3製品で共有する | `PLATFORM_*` |
| `rag/backend/.env`（雛形 `rag/backend/.env.example`） | RAG 固有の設定（認証・文書解析・検索・回答・HuggingFace など）。「文書解析」画面で保存した解析エンジンと接続は同じディレクトリの `parser-settings.json`（`RAG_PARSER_SETTINGS_FILE`。#1701）に、「形式別の既定」画面の保存値は `file-type-defaults.json`（`RAG_FILE_TYPE_DEFAULTS_FILE`。#4732）に置き、共有の `model-settings.json` には書かない | `RAG_*` |

backend は 環境変数 → `platform/.env` → `backend/.env` の順に読む（環境変数が最優先）。共通 `.env` の場所は
`PLATFORM_ENV_FILE` で上書きできる（既定はリポジトリの `platform/.env`）。旧名（接頭辞のない名前や `HF_TOKEN` /
`HF_ENDPOINT`）は読まない。既存環境は「[既存環境の更新手順（#211）](./deployment/updates/211-shared-env.md)」で移行する。

```bash
cp ../platform/.env.example ../platform/.env   # リポジトリ root から見て platform/.env（初回だけ）
cd backend
cp .env.example .env
uv sync   # 外部 parser は services/parsers/<name> の独立サービスで動く(backend には載せない)。
          # 単一 adapter をローカルで試す場合のみ per-adapter extra(例: `uv sync --extra docling`)。
uv run uvicorn app.main:app --reload

cd ../frontend
npm ci
BACKEND_URL=http://localhost:8000 npm run dev   # BACKEND_URL 未指定なら /api は proxy せず 404（hermetic）
```

一括起動はリポジトリ root で `./rag/scripts/start-all.sh` を実行する。最初に backend の
`uv sync`（初回は Sudachi 辞書の構築を含む）が完了するまで待ち、その後に API を起動する。
`BACKEND_READY_TIMEOUT_SECONDS`（既定 300 秒）は API の `/api/health` の待機だけに適用され、
依存準備の時間は含まない。待つ間は `BACKEND_READY_PROGRESS_SECONDS`（既定 15 秒）ごとに経過を出し、
backend のプロセスが終了するか上限を過ぎたときだけ失敗にする（負荷の高い端末でも起動を待ち切る。#1935）。準備中も Ctrl+C で子プロセスをまとめて停止できる。

NL2SQL と同じく、起動の判定には DB の readiness ではなくアプリの `/api/health` を使う。
ADB が停止中でも API と画面は起動できる。DB を使う一覧・検索・取込は利用できず、
取込 worker の Oracle 接続エラーは DB 復旧まで出ることがある。起動スクリプトは ADB を起動しない。

企業プロキシを利用する場合は、起動するターミナルで HTTP / HTTPS のプロキシも有効にする
（SSH だけの設定は npm に適用されない）。frontend の起動スクリプトは OS の CA bundle（Ubuntu の
`/etc/ssl/certs/ca-certificates.crt`、無ければ Oracle Linux / RHEL の `/etc/pki/tls/certs/ca-bundle.crt`）を
`NODE_EXTRA_CA_CERTS` に設定し、OS に登録済みの企業 CA を npm の証明書検証にも使う。別の CA ファイルが必要なら `NODE_EXTRA_CA_CERTS` を明示する。
指定済みの値は上書きせず、`strict-ssl=false` や `NODE_TLS_REJECT_UNAUTHORIZED=0` は使わない。
ネットワークの規則で公開 npm registry が禁止されている場合は、組織の推奨 registry を
`npm_config_registry` で指定する。内部 registry を VPN で直接利用する構成では、そのホストを
`no_proxy` / `NO_PROXY` に加える。証明書の追加だけではアクセス制限は解消しない。

Python の依存準備にも同じ HTTP(S) proxy が必要。ローカルの `rag-parser-core` などの隔離 build は
`build-system.requires` の `hatchling` を別に解決するため、既存の venv があっても PyPI への接続が
必要になることがある。`Failed to resolve requirements from build-system.requires` と接続 timeout が
出た場合は、起動するのと同じ terminal で組織の proxy 設定を有効にする。利用者が
`~/proxy-switch.sh` を使う環境なら、次のように実行する（helper の無い環境では組織の設定を使う）。

```bash
source ~/proxy-switch.sh
proxy on
./rag/scripts/start-all.sh
```

依存準備だけを確認する場合は `./rag/scripts/start-backend.sh --prepare-only`。
接続の timeout は parser のコードのエラーとは区別し、build isolation や TLS 検証を無効にして
回避しない。起動スクリプトは指定済みの proxy を継承し、社内 proxy の宛先を固定しない。
ポートの掃除は TCP listener だけを停止し、health の問い合わせや接続側の client は停止しない。

backend から同じマシン・private network のサービス（前処理・parser・pipeline の stage・サービス管理の
health の確認）への HTTP は、`HTTP_PROXY` を設定していてもプロキシを通さない（#852。判定は
`pr_backend_core.internal_http`）。`scripts/start-backend.sh` も、既存の値を残したまま `NO_PROXY` /
`no_proxy` に `localhost,127.0.0.1,::1` を足して backend を起動する。以前はプロキシが 127.0.0.1 へ届けられず
`502 cannotconnect` を返し、未起動の pipeline の stage を「サービスの応答した失敗」と見て検索が止まっていた。
内部の宛先を名前（`127.0.0.1` 以外のホスト名）で設定する場合は、そのホストを `NO_PROXY` に加える。

### 前処理 / parser（uv の venv + systemd。#286）

前処理と parser はサービスごとの uv の venv（`uv sync --locked --no-dev --python 3.12`）で動くネイティブのプロセスで、
`127.0.0.1:<port>` だけで listen する。本番と同じく systemd の unit（`production-ready-rag-<service>.service`）で動かし、
「運用設定 › サービス管理」画面から起動 / 停止する。Docker は使わない。unit の定義は本番の `init_script.sh` と共通
（[`scripts/rag-systemd.sh`](../scripts/rag-systemd.sh)）。

配備（`init_script.sh`）は各 venv を先に uv の cache だけで同期し（`--offline`）、cache に足りない依存があるときだけ
配布元から取得する。直接の URL の依存（parser-unstructured の spaCy のモデルの wheel）は、cache にあっても uv が配布元に
確かめ直すため、配布元が応答しない間も依存の変わらない再配備が失敗しないようにしている（#4647）。
新しい Compute では cache が空なので `--offline` の同期は必ず失敗するが、これは想定どおりなので、`suite-init.log` には
「The uv cache does not have every dependency for ... (expected on a new Compute). Fetching them from the package index.」
の 1 行だけを出す（`Command failed` の行と uv のエラーは出さない。#6036）。配布元からの取得は 3 回まで再試行し、その失敗は今までどおり log に出す。

| サービス | ディレクトリ | port |
|---|---|---|
| preprocess-office-to-pdf / csv-to-jsonl / excel-to-jsonl | `services/preprocess/<name>` | 18010・18012・18013 |
| preprocess-word-to-jsonl（Word→JSONL。既定で配備・起動。#2457） | `services/preprocess/word_to_jsonl` | 18017 |
| parser-docling（既定の解析エンジン） | `services/parsers/docling` | 18020 |
| parser-unstructured（既定では配備しない。Docling が扱えない形式を取り込む場合） | `services/parsers/unstructured` | 18022 |
| parser-structured-records-jsonl（構造化レコード JSONL の解析エンジン。既定で配備・起動。#2457） | `services/parsers/structured_records_jsonl` | 18023 |
| parser-xml-tree-json（XML ツリー JSON の解析エンジン。既定で配備し、既定は停止。#2024・#2042・#2453） | `services/parsers/xml_tree_json` | 18021 |
| parser-oci-document-understanding（OCI Document Understanding。**準備中（ロードマップ）で配備しない**。#3374） | `services/parsers/oci_document_understanding` | 18028 |

音声・動画は取り込まない（アップロードで止める。#3369）。GPU の ASR の parser と、OCI Generative AI（Vision）の parser は
#2042 で削除した。ファイル準備の「PDF を画像として読み直す」（`preprocess-pdf-to-page-images`、18011）は #3347 で、
取込時の「PIIマスク」（`preprocess-pii-redact`、18016）は #3358 で削除した。

backend の URL 設定（`RAG_PARSER_*_SERVICE_URL` / `RAG_PREPROCESS_*_SERVICE_URL`）の既定はこの `127.0.0.1:<port>`。
`backend/.env` に以前の Docker Compose の service 名（`http://parser-docling:8000` など）が残っている場合は `127.0.0.1:<port>` に直す（#356 から読み替えない）。

1. OS のコマンドを入れる（開発の Ubuntu / WSL。使うサービスの分だけでよい。本番の Compute（Oracle Linux 9）では `init_script.sh` が dnf で
   `libreoffice-core` / `-writer` / `-impress` / `-calc`・`google-noto-sans-cjk-ttc-fonts` / `google-noto-serif-cjk-ttc-fonts`・`poppler-utils`・
   `tesseract` / `tesseract-langpack-eng` / `tesseract-langpack-jpn` を入れる。#1611）。

   ```bash
   sudo apt-get install -y --no-install-recommends \
     libreoffice-core libreoffice-writer libreoffice-impress libreoffice-calc fonts-noto-cjk \
     poppler-utils tesseract-ocr tesseract-ocr-jpn
   ```

2. systemd が PID 1 の環境（WSL2 は `/etc/wsl.conf` の `[boot] systemd=true`）では、unit と sudoers を登録する（`rag/` で実行）。
   venv を作り（docling・unstructured のモデルも取得してハッシュを検証する。どちらも解析の要求の時にはモデルを取得・修復しない。
   [services/parsers/docling/README.md](../services/parsers/docling/README.md)・[services/parsers/unstructured/README.md](../services/parsers/unstructured/README.md)）、unit を `/etc/systemd/system/` に、
   画面から操作する unit の `systemctl` / `journalctl` だけを現在のユーザーに許可する sudoers を
   `/etc/sudoers.d/production-ready-rag-services` に置き、初めて登録した unit を起動する（既定は停止の parser-xml-tree-json は
   登録だけして起動しない。使うときはサービス管理画面で起動する。#2453）。

   ```bash
   scripts/rag-services.sh install            # 前処理 4 つと既定の CPU parser（docling・structured-records-jsonl・xml-tree-json）
   scripts/rag-services.sh install --unstructured  # Unstructured（Docling が扱えない形式を取り込む場合）
   scripts/rag-services.sh status             # unit の状態
   scripts/rag-services.sh render /tmp/units  # 登録せずに unit と sudoers の中身だけ確かめる
   scripts/rag-services.sh uninstall          # unit と sudoers を消す
   ```

   backend を `PLATFORM_ENVIRONMENT=local`（明示指定）で起動すると、サービス管理画面の起動 / 停止が有効になる。
   起動は `systemctl enable --now`、停止は `systemctl disable --now` なので、PC を再起動しても最後に操作した状態に戻る。
   `install` を再実行しても、停止したサービスは停止のまま（コードを更新したときは起動中のものだけ再起動する）。

3. systemd が無い環境では、使うサービスだけ前面で起動する（Ctrl+C で停止。サービス管理画面の起動 / 停止は使えないが、
   状態は /health で表示される）。

   ```bash
   scripts/rag-services.sh run parser-docling
   ```

   Docling / Unstructured の venv の torch / torchvision は、PyTorch の CPU 版の index（`https://download.pytorch.org/whl/cpu`）
   から入れる（各 `pyproject.toml` の `[[tool.uv.index]]` と `[tool.uv.sources]`。#1650）。PyPI の Linux の torch は CUDA 版で
   triton・`nvidia-*` / `cuda-*` の wheel（docling で約 2.7GB）を依存に持つが、配備先の Compute と CI の runner は GPU を
   持たないので、lock に入れない。本番の `init_script.sh`・開発の `rag-services.sh`・CI は同じ lock から
   `uv sync --locked` で入れる（以前の `RAG_SERVICES_TORCH=cpu` の置き換えは無くした）。

### 既定の解析エンジン（Docling）で扱える形式と、それ以外の形式の取り込み方（#286）

既定の文書解析エンジン **Docling**（`parser-docling`。見出し・表・図の領域を持つレイアウト解析）は **PDF と画像だけ**を解析する。

| 形式 | 既定（Docling）のまま | 取り込み方 |
|---|---|---|
| PDF（`.pdf`）・画像（`.png` / `.jpg` / `.jpeg`） | 解析できる | そのまま「処理を開始」 |
| Word・PowerPoint（`.docx` / `.pptx`） | 解析できない | 処理レシピの「ファイル準備」で **Office→PDF** を選ぶ（PDF にしてから Docling で解析）か、「文書解析」で **Unstructured** を選ぶ |
| Excel（`.xlsx`） | 解析できない | 処理レシピの「ファイル準備」で **Excel→JSONL** を選ぶ（文書解析は構造化レコード JSONL）か、「文書解析」で **Unstructured** を選ぶ。**Office→PDF は Excel を変換しない**（#2470） |
| 旧形式の Office（`.doc` / `.ppt` / `.xls`） | 原本のままでは解析しない | 処理レシピの「ファイル準備」で変換を選ぶ（Word・PowerPoint は **Office→PDF**、Word は **Word→JSONL** も可、Excel は **Excel→JSONL**）。マクロは実行しない（LibreOffice は変換ごとのプロファイルでマクロを無効にし、Excel→JSONL は VBA を読まない）。変換を選ばずに始めると、ファイル準備を飛ばして案内を出す（#2470） |
| テキスト・Markdown・CSV・JSON・HTML（`.txt` / `.md` / `.markdown` / `.csv` / `.json` / `.html` / `.htm`） | 解析できない | 処理レシピの「文書解析」で **Unstructured** を選ぶ（XML ツリー JSON の形の `.json` は下の **XML ツリー JSON** を選ぶ） |
| 上の表にない形式（GIF・WEBP・TIF / TIFF・RST・ORG・TSV・JSONL・NDJSON・XML・XHTML・EML・MSG・マクロ付きとテンプレートの Office・ODT・RTF など） | アップロードできない（画面の選択と API の 415 で、変換の方法を添えて止める。#4730） | 表のいずれかの形式に変換してからアップロードする |
| HEIC / HEIF の画像（`.heic` / `.heif`）・EPUB（`.epub`） | アップロードできない（画面の選択と API の 415 で、変換の方法を添えて止める） | 画像は JPEG / PNG、EPUB は PDF に変換してからアップロードする |
| 音声・動画（`.mp3` / `.wav` / `.m4a` / `.flac` / `.ogg` / `.aac`・`.mp4` / `.mov` / `.webm` など、`audio/*` / `video/*`） | アップロードできない（画面の選択と API の 415 で止める。#3369） | 内容をテキストに書き起こしてからアップロードする |

- **HEIC / HEIF・EPUB・ODT・RTF の原本を解析する依存は入れない（#3351）。** Unstructured の解析サービスは `unstructured[all-docs]`
  ではなく、残す形式の extra（`pdf,image,docx,pptx,xlsx,csv,tsv,md`）だけを入れ、`pi-heif`（同梱の libheif / libde265 が LGPL-3.0。
  HEVC の特許の懸念もある）と `pypandoc-binary`（同梱の pandoc が GPL-2.0+）を `exclude-dependencies` で外す。unstructured の
  PDF・画像の解析が import する `pi_heif` は、`rag_parser_core.unstructured_compat` が何もしない stub で満たす（HEIC の opener を
  登録しないだけ）。

- Docling で解析できない形式は、**取込を始める前に止まる**。アップロードの結果に「このままでは取込を開始できません」と
  理由・対処を出し、処理レシピの「処理を開始」（文書一覧の一括取込を含む）は HTTP 409 で理由・対処を返す。自動で
  Unstructured へ振り分けない。判定は backend の `app/rag/parser_source_guard.py` の 1 か所で、ファイル準備が
  passthrough 以外（Office→PDF など形式が変わる）のときは変換後の形式で取込時に判定する。
- 処理レシピで Unstructured を選んだ文書は止めない。Unstructured の解析サービス（`parser-unstructured`）は**既定では配備しない**。
  - 本番: Terraform の stack で入力 `rag_enable_parser_unstructured` を有効にして再配備し、「運用設定 › サービス管理」で起動する。
  - 開発: `scripts/rag-services.sh install parser-unstructured`（または `--unstructured`）で登録する。
  - サービスが未配備・停止中のときは、止めたときの案内にその旨を添える。
- 全体の既定を Unstructured にする場合は「取込・検索・回答設定 › 文書解析」で選んで保存する（`RAG_PARSER_ADAPTER_BACKEND=unstructured`）。
- **XML ツリー JSON**（XML の要素の木を `tag` / `attr` / `children` の JSON にした文書のうち、対応する形のもの。
  `rag_parser_core.xml_tree_json`）は、Docling・Unstructured と同じ使用エンジンの 1 つ（`parser-xml-tree-json`。
  `RAG_PARSER_ADAPTER_BACKEND=xml_tree_json`。対応形式は `.json`）。「取込・検索・回答設定 › 文書解析」の既定か、文書の処理レシピの
  使用エンジンで XML ツリー JSON を選んだときだけ使い、形式を見て自動では回さない（#2042）。Docling のまま `.json` を取り込むと
  上の表のとおり取込前に止まる。XML ツリー JSON を選んで対応しない形の JSON を渡すと、扱えない旨のエラーで止まる。
- **構造化レコード JSONL**（ファイル準備の「CSV→JSON」「Excel→JSON」が作る構造化レコードの JSON Lines。
  `rag_parser_core.structured_records`）も同じ使用エンジンの 1 つ（`parser-structured-records-jsonl`。
  `RAG_PARSER_ADAPTER_BACKEND=structured_records_jsonl`）。選んだときだけ使い、形式を見て自動では回さない（#2457）。
  記録を 1 要素にし、検索用テキストの記録と記録の間に独立した行の `<<<JSONL_RECORD_BOUNDARY>>>` を置く（原文の同じ文字列は
  `<<<` + k 個の `\` + `JSONL_RECORD_BOUNDARY>>>` を k+1 個にする可逆のエスケープで区別する）。分割方式「固定分割」
  （`fixed_delimiter`）は、分割符の設定に関係なくこの境界で 1 記録 1 chunk にし（chunk size / overlap で再分割・結合しない）、
  シート・行・セル範囲・列の役割・記録の ID を chunk に残す。chunk の本文・索引・引用にマーカーは残らない。契約に合わない JSONL・
  1 要素の上限（8,000 字）を超える記録・境界の数が記録の数と合わない抽出は、黙って切らずに取込を止める。
- 分割の区切りの設定は 2 つある（#4733）。どちらも JSON の配列で、優先度順に試す。
  - `RAG_CHUNK_DELIMITER`（文書レシピの `chunk_delimiter`）: 分割方式 `fixed_delimiter` だけが使う。既定は `<<<JSONL_RECORD_BOUNDARY>>>` だけ。複数のときは 1 番目で必ず切り、その境界はまたがず、2 番目以降は chunk サイズを超えた断片だけに使って chunk サイズまで前からまとめる（overlap なし）。どの分割符でも切れない断片はそのまま 1 chunk にする。
  - `RAG_CHUNK_SEPARATORS`（環境変数だけ）: `structure_aware`・`recursive_character`・`small_to_big` が本文を切るときに使う。既定は `\n\n`・`\n`・`。`・`！`・`？`・`. `・`! `・`? `・`；`・`;` の順。chunk サイズ（親子階層は子の目標文字数）を超える本文だけを順に切る。`markdown_heading`・`page_level`・`fixed_delimiter`・`fixed_size` は使わない。
  - 文末の記号（`。！？`・英語の 3 つ・セミコロン 2 つ）は前の文に残す。`RAG_CHUNK_SEPARATORS` は使う 3 方式の `chunk_set_id` と再処理の案内に入るので、変えると（導入時も）それらの文書に再処理の案内が出る。再処理するまで今の chunk のまま。

自前のコードの `docker-compose.yml` / `docker-compose.dev.yml` と Dockerfile は #356 で削除した。以前の Docker の環境からの移行は
「[既存環境の更新手順（#286）](./deployment/updates/286-docker-compose-to-native.md)」を参照する。

### ローカル保存ディレクトリ(`PLATFORM_LOCAL_STORAGE_DIR`)

`PLATFORM_UPLOAD_STORAGE_BACKEND=local` の原本は `PLATFORM_LOCAL_STORAGE_DIR/objects/` に保存される。既定値は製品ごとに `/u01/data/<製品名>` で統一している(RAG: `/u01/data/production-ready-rag`、NL2SQL: `/u01/data/production-ready-nl2sql`、Agent: `/u01/data/production-ready-agent`)。

#### 旧既定値 `/u01/production-ready-rag` からの移行

以前の既定値は `/u01/production-ready-rag` だった。backend は**ファイルを自動で移動しない**。

- 共通 `.env`（`platform/.env`）などで `PLATFORM_LOCAL_STORAGE_DIR` を明示設定している環境は、そのまま従来のディレクトリを使い続ける。
- 以前の Docker Compose の配備の named volume `backend-local-storage` の中身は、#286 の移行で `/u01/data/production-ready-rag` へ写す(`model-settings.json` は #211 以降 `platform/` に置く)。
- `PLATFORM_LOCAL_STORAGE_DIR` 未設定(既定値)で起動し、旧ディレクトリにデータが残っている場合は、起動時に警告ログ `legacy_local_storage_dir_detected` を出す。旧ディレクトリが新ディレクトリへの symlink になっていれば警告は出ない。

旧ディレクトリの原本を引き続き参照するには、次のいずれかを行う(NL2SQL の `init_script.sh` と同じく、コピー後に旧ディレクトリを退避して symlink を張る)。

```bash
# 1) 旧ディレクトリを使い続ける
#    platform/.env に PLATFORM_LOCAL_STORAGE_DIR=/u01/production-ready-rag を設定して再起動する

# 2) 新ディレクトリへ移行する(backend を停止してから実行)
OLD=/u01/production-ready-rag
NEW=/u01/data/production-ready-rag
sudo install -d -m 0755 -o "$(id -un)" -g "$(id -gn)" "${NEW}"
cp -an "${OLD}/." "${NEW}/"   # -n: 新ディレクトリの既存ファイルは上書きしない
mv "${OLD}" "${OLD}.legacy-$(date +%Y%m%d%H%M%S)"
ln -s "${NEW}" "${OLD}"
```

移行後に backend を起動し、警告ログが出ないこと、既存文書のプレビュー / 再取込ができることを確認してから退避ディレクトリを削除する。
readiness の確認は `/api/ready` を使う。`oci_common`、`enterprise_ai`、`genai`、`oracle`、`object_storage` の設定グループを確認する。
`PLATFORM_ENVIRONMENT=production` では `audit_context_salt` も確認し、`RAG_AUDIT_CONTEXT_HASH_SALT` を必須にする。すべて `ok` のときだけ 200 になり、`missing`、`invalid`、`missing_credentials`、`wallet_not_found` が含まれる場合は 503 になる。

## 既存環境の更新手順

既存の環境を新しい版へ更新するときの手順（設定の移行・migration の適用・再処理など）は、Issue ごとの文書として [`deployment/updates/`](./deployment/updates/) に置く（#6141 で本書から分けた）。本書には一覧を持たない。

- **1 Issue 1 ファイル。** ファイル名は `<Issue 番号>-<英数字の短い名前>.md`（例: `5241-chunk-embeddings-table.md`）。複数の Issue をまとめた手順は最初の番号を使い、同じ番号の手順が複数あるときは名前で分ける。
- **新しい手順は、新しいファイルを足す。** 本書と既存のファイルには足さない（同じファイルを変える PR が重ならないようにする）。先頭の見出しは `# 既存環境の更新手順（#<Issue 番号> <何が変わるか>）` にする。
- **データを削除する migration を含む手順**は、下の「[既存環境の更新手順の共通の注意](#既存環境の更新手順の共通の注意データを削除する-migration619)」を先に読む。
- #6141 より前の手順は、分ける前の本文のまま移してある。文中の「上の」「下の」「この節」は分ける前の本書の中の位置を指すので、挙げている節の名前か Issue 番号で探す（「既存環境の更新手順の共通の注意」「本番構成」「運用パラメータ」などの常設の節は本書にある）。

探し方（repo の直下で）:

```bash
ls rag/docs/deployment/updates/ | sort -n                # Issue 番号の順に見る
ls rag/docs/deployment/updates/ | grep '^5241-'          # Issue 番号で探す
grep -l 'RAG_CHUNK_EMBEDDINGS' rag/docs/deployment/updates/*.md   # 設定・表・migration の名前で探す
```

## 既存環境の更新手順の共通の注意（データを削除する migration。#619）

システムテーブルの migration には、テーブルの DROP や行の DELETE で**データを削除するもの**がある（例: #596 の `20260930_005_retire_standard_engine_objects`）。削除したデータは元に戻せないため、次のようにしている。

- **更新は承認が無ければ止まる。** 未適用の migration にデータを削除するものがあると、`system_schema_cli initialize`・画面の「システム設定 > データベース > RAG システムテーブル」の「作成・更新」・`init_script.sh` の再実行は、DB を何も変えずに止まる（error code `SCHEMA_DESTRUCTIVE_MIGRATIONS_CONFIRMATION_REQUIRED`）。一覧と、削除されるデータ・前にすることの説明は `system_schema_cli status` の `pending_destructive_migrations` と、画面の警告に出る。削除しない migration だけが未適用のときは、今までどおり承認なしで更新する。未初期化の DB の初期作成（migration を実行せずに記録だけする）と、確認語で承認する全再作成も対象外。
- **テストは当てない。** 実 Oracle のテスト（`tests/conftest.py` の `oracle_db`）は、テストの開始時に未適用の migration を当てるが、データを削除する migration が未適用なら何も当てずに実 Oracle のテストを skip し、理由を出す。実 Oracle のテストは、共有の開発 DB ではなくテスト専用の schema で流すことを推奨する（`rag/AGENTS.md` の「テスト/検証方針」）。

データを削除する migration を当てる手順:

1. `system_schema_cli status` の `pending_destructive_migrations` で、削除されるデータを確かめる。
2. 残すデータを書き出す（各更新手順の書き出し。例: #596 は `app.rag.legacy_export`）。ADB の自動バックアップが有効で、保持期間の中にあることも確かめる（OCI コンソールの Autonomous AI Database の「バックアップ」）。手元の Oracle（コンテナなど）はバックアップが無いので、必要なら先に Data Pump などで書き出す。
3. 承認して更新する。CLI は `--allow-destructive` を付ける。画面は「作成・更新」の確認ダイアログで「削除して更新」を押す。

   ```bash
   cd /u01/aipoc/no.1-production-ready-suite/rag/backend
   sudo -u ragsvc HOME=/var/lib/production-ready-rag .venv/bin/python -m app.rag.system_schema_cli initialize --allow-destructive
   ```

`init_script.sh` は承認を付けずに `initialize` を実行する。データを削除する migration が未適用なら、WARNING を出して配備を続ける（backend は起動する）ので、上の手順で書き出してから適用する。

データを削除する migration を当てた DB では、消した表・列を読む前の commit へコードだけを戻すことはできない。配備の後の確認が言語資源の不適合で NG になったときも、コードを戻さず [言語資源の保存契約](./language-pack-current-contract.md)「契約に合わない保存済みの言語資源」の手順で直す。

### 書き出す前に消えたデータを、DB のバックアップから取り出す

削除した表は `PURGE` のため recyclebin にも無く、`FLASHBACK TABLE` では戻せない。ADB（Oracle Autonomous AI Database）なら、自動バックアップから過去の時点の**別の DB（クローン）**を作り、そこから必要な表だけを取り出す。元の DB をその時点へ戻す復元（in-place のリストア）は、3 製品が共有する schema 全体とその後の更新を巻き戻すので使わない。

1. 消えた時刻を確かめる。migration の適用時刻は `SELECT migration_name, applied_at FROM rag_schema_migrations WHERE migration_name = '<migration の名前>'` で分かる。
2. OCI コンソールで対象の Autonomous AI Database を開き、「クローンの作成」で「バックアップからのクローン」→「特定の時点」を選び、1. の時刻の少し前を指定する（自動バックアップの保持期間の中の時点だけ選べる）。クローンは別の料金がかかる。
3. クローンの Wallet を取得し、クローンに接続して表を書き出す。RAG の書き出しの CLI は接続先を環境変数で変えられる（例: クローン用の共通 `.env` を用意し、`PLATFORM_ENV_FILE=<そのファイル> uv run python -m app.rag.legacy_export --table rag_agent_memories --output <出力先>`）。必要な行を元の DB へ戻す場合は、戻す先の表（無くなった表は戻さない）と取り込み方を決めてから行う。
4. 取り出しが終わったらクローンを終了（削除）する。

## 本番構成

OCI Resource Manager の統合 Terraform stack（monorepo root の [`terraform/stack/`](../../terraform/README.md)、#217）は、選んだ製品を 1 台の Compute に入れ
（#1316）、NL2SQL / Agent と同じネイティブ配備（uv の venv + systemd + Nginx。#286）を作る。Docker は使わない。

3 製品は 1 台の Compute にセットで配備する（`platform/deploy/suite-init.sh` が `rag/init_script.sh` を呼ぶ。#1316。単独では配備しない）。下の表と次の点が違う。

- Compute の OS は Oracle Linux 9（#1611）。OS の package は dnf、firewall は firewalld、SELinux は enforcing のまま（repository は `usr_t`、
  frontend の dist は `httpd_sys_content_t`。`platform/deploy/suite-init.sh` の `configure_selinux`。[terraform/README.md](../../terraform/README.md)）。
- 実行ユーザーは NL2SQL / Agent と同じ `opc`（共通の `platform/.env`・Wallet・`~/.oci/config` を 3 製品で読み書きするため）。`ragsvc` は作らない
  （下の表と手順の `sudo -u ragsvc HOME=/var/lib/production-ready-rag` は `sudo -u opc` に読み替える）。sudoers は `opc` に同じ unit の操作を許可する。
- frontend は `FRONTEND_BASE_PATH=/rag/` で build し、Nginx の 1 つの site（suite）が `/rag/` で配信して `/rag/api/` を prefix を外して backend へ proxy する
  （SSE・MCP の長い timeout・ログインの上限・upload の上限は同じ）。RAG の `init_script.sh` は Nginx の site を書かない。
ADB（Oracle Autonomous AI Database）と Wallet も stack が用意し（NL2SQL / Agent と共有する）、RAG の system schema はアプリの CLI（`app.rag.system_schema_cli initialize`）で適用する。

| 構成要素 | 内容 |
|---|---|
| 実行ユーザー | 専用の system user `ragsvc`（home `/var/lib/production-ready-rag`）。リポジトリは `opc` の所有で、`opc` が git pull・uv sync・frontend の build を行う |
| Python | `uv python install 3.12`（`/opt/uv/python`。`ragsvc` も読める）。各サービスの venv は `uv sync --locked --no-dev --python 3.12` |
| backend | `production-ready-rag-backend.service`（gunicorn + UvicornWorker、`127.0.0.1:8000`、workers 2、`PLATFORM_ENVIRONMENT=production`、in-process の取込 worker は無効） |
| 取込 worker | `production-ready-rag-ingestion-worker.service`（`python -m app.rag.ingestion_worker`、`KillMode=mixed`、`RAG_INGESTION_QUEUE_SHUTDOWN_GRACE_SECONDS=60`、`TimeoutStopSec=90`。停止は下の「取込 worker の lease と停止」） |
| 前処理 / parser | `production-ready-rag-<service>.service`（サービスごとの venv の gunicorn、`127.0.0.1:<port>`）。対象は stack の `rag_services`（前処理 4 つ・parser-docling・parser-structured-records-jsonl・parser-xml-tree-json と、選べば parser-unstructured。準備中〔ロードマップ〕の parser-oci-document-understanding は配備しない。#3374）。parser-xml-tree-json は既定は停止で、初めて配備しても起動しない（#2453）。GPU の parser は配備しない |
| frontend | host の Node.js 24 で `platform` と `rag/frontend` を build し、Nginx が `rag/frontend/dist` を配信して `/api/` を backend へ proxy する |
| upload の上限 | Nginx の `client_max_body_size` は backend の `RAG_MAX_UPLOAD_BYTES`（`backend/.env`。既定 200 MiB）+ 10 MiB（MiB で切り上げ。Refs #306） |
| 設定 | `platform/.env`（`PLATFORM_*`）と `rag/backend/.env`（`RAG_*`）。どちらも `ragsvc` だけが読める 0600。OCI parser の unit は両方を EnvironmentFile で読む |
| サービス実行用 env | `rag/backend/service-runtime.env`（0600）。サービス管理が起動 / 再起動の前に HuggingFace 設定と実効 OCI Enterprise AI 設定を書き、前処理 / parser の unit が EnvironmentFile で読む |
| ログ | `/var/log/rag-init.log`、`journalctl -u production-ready-rag-<service>.service` |

### サービス管理画面と sudoers

画面の起動 / 停止 / 再起動 / ログは、backend（`ragsvc`）が次のコマンドだけを `sudo -n` で実行する。argv は固定で、
unit 名は backend のカタログの allowlist（前処理 / parser のうち配備したもの）で検証する（shell を通さない）。
backend・ingestion-worker の unit と、それ以外のコマンドは許可しない。状態は `systemctl show`（root 不要）と各サービスの `/health` で判定する。

```text
# /etc/sudoers.d/production-ready-rag-services（init_script.sh が生成。visudo -cf で検査してから 0440 で置く）
Cmnd_Alias RAG_SERVICE_CONTROL = /usr/bin/systemctl enable --now production-ready-rag-parser-docling.service, \
    /usr/bin/systemctl disable --now production-ready-rag-parser-docling.service, \
    /usr/bin/systemctl restart production-ready-rag-parser-docling.service, \
    /usr/bin/journalctl -u production-ready-rag-parser-docling.service -n 1000 --no-pager -o short-iso, \
    ...（配備した前処理 / parser の unit ごとに同じ 4 行）
ragsvc ALL=(root) NOPASSWD: RAG_SERVICE_CONTROL
```

- 起動 = `systemctl enable --now`、停止 = `systemctl disable --now`。利用者が最後に操作した状態を systemd の enable / disable で持ち、
  サーバーの再起動では enable の unit だけが起動する。再配備（`init_script.sh`）では、enable の unit は新しいコードで restart、
  disable の unit は停止のまま、初めての unit は起動する。stack で外したサービスの unit は止めて消す。
- 再起動（`systemctl restart`）は enable / disable を変えない。画面では稼働中・起動中・一部異常のサービスにだけ出す。
- ログは `journalctl` を 1000 行固定で取り、画面が求める行数に切り詰める（sudoers と argv を一致させるため）。
- 失敗の区別: unit が登録されていない → 404、sudoers の許可が無い・systemd が使えない → 503、`systemctl` の失敗 → 502。
  ログが 0 行（`-- No entries --`）は 200 で空の本文。
- 画面から起動 / 停止するには `RAG_SERVICE_CONTROL_ENABLED=true`（stack は true）。false のときは状態の表示だけ。

```bash
systemctl list-units --all 'production-ready-rag-*'
sudo journalctl -u production-ready-rag-parser-docling.service -f
sudo systemctl status production-ready-rag-backend.service
```

規模が大きくなった場合の推奨:

- Frontend / Backend: 同じネイティブ配備（uv の venv + systemd + Nginx）の Compute を増やし、OCI Load Balancer で振り分ける
  （自前のコードの Docker イメージは作らない。#286 / #356）。取込 worker は row lock で二重実行しないので、別の Compute に並べてよい。
- Storage: OCI Object Storage。
- DB: Oracle AI Database（対応バージョンは [terraform/README.md](../../terraform/README.md) の「Autonomous AI Database（全製品で共有）」）。RAG チャンクは `VECTOR(1536, FLOAT32)`。
- LLM/VLM: OCI Enterprise AI。
- Embedding/Rerank: OCI Generative AI。
- Observability: Prometheus、OpenTelemetry、Langfuse gateway。`RAG_TRACE_EXPORT_HTTP_ENDPOINT` を設定すると、脱機密化済み RAG span event を非同期 HTTP JSON で転送する。
- Secret: 共通 `.env`（`platform/.env`、`PLATFORM_*`）と `backend/.env`（`RAG_*`）から読み込む。
- Audit: `app.audit` の `rag_search_audit` / `rag_ingestion_audit` 構造化ログをログ基盤へ転送し、必要に応じて Oracle audit table に永続化する。利用者（production はログインしたユーザー、local は `X-User-ID`）と、local の `X-Tenant-ID` は raw 値を保存せず hash 化し（production は `X-Tenant-ID` を使わない。#225）、`RAG_AUDIT_CONTEXT_HASH_SALT` は `.env` から注入する。

backend は production entrypoint として Gunicorn + `uvicorn.workers.UvicornWorker` を使う（unit の ExecStart）。local 開発だけ `uvicorn app.main:app --reload` を使い、本番では `/api/ready` と golden set gate で昇格判定する。
frontend build は外部 font service に依存せず、CSS の日本語第一 font stack で表示する。これにより CI / build が Google Fonts などへの外向き通信に依存しない。

## リリース前チェック

Pull Request と `main` への push では `.github/workflows/ci.yml` が以下の品質門を実行する。ローカルで先に確認する場合も同じコマンドを使う。

backend:

```bash
cd backend
uv run ruff check .
uv run ruff format --check .
uv run mypy .
uv run pytest
uv run bandit -c pyproject.toml -r app
uv run pip-audit
```

frontend:

```bash
cd frontend
npm test
npm run build
```

配備スクリプト（`init_script.sh` と systemd の unit・sudoers）:

```bash
bash rag/scripts/tests/init-script-deployment.test.sh
```

frontend の lint / dependency audit / Playwright E2E は `../nl2sql/` と同じく CI では実行しない。UI/UX を変更した PR では以下をローカルで実行し、結果を PR の `検証結果` に記載する(型検査は `npm run build` の `tsc --noEmit` が CI 上でも走る)。

```bash
cd frontend
npm run lint
npm audit --audit-level=moderate
npm run test:e2e
```

RAG 品質:

```bash
cp evaluation/golden-set.example.json evaluation/golden-set.json
# document id と期待キーワードを対象環境に合わせて編集してから実行する
# 評価は job で動く（#390）。投入して返った job_id で、終わるまで状態を取得する。
curl -X POST http://localhost:8000/api/evaluation/jobs/run \
  -H 'Content-Type: application/json' \
  -d @evaluation/golden-set.json
curl http://localhost:8000/api/evaluation/jobs/<job_id>
```

CI / nightly / staging 昇格では curl ではなく評価 gate CLI を使い、レスポンス JSON を artifact として保存する。

```bash
cd backend
uv run python -m app.rag.evaluation_cli \
  ../evaluation/golden-set.json \
  --api-base-url https://<staging-host> \
  --output ../evaluation/evaluation-result.json \
  --trend-output ../evaluation/evaluation-trend.json

uv run python -m app.rag.search_load_cli \
  ../evaluation/search-load.example.json \
  --api-base-url https://<staging-host> \
  --output ../evaluation/search-load-result.json \
  --trend-output ../evaluation/search-load-trend.json

uv run python -m app.rag.file_processing_golden_cli \
  ../docs/evaluation/file-processing-golden-set.json \
  --output ../evaluation/file-processing-report.json

uv run python -m app.rag.parser_adapter_contract_cli \
  --output ../evaluation/parser-adapter-compatibility.json

# --strict と file-processing staging の strict は、選んだ adapter(Docling)の parser サービスが要る。
# 動いていなければ、別の端末で `scripts/rag-services.sh run parser-docling`(rag/ で)を起動しておく。
uv run python -m app.rag.parser_adapter_contract_cli \
  --strict \
  --manifest ../docs/evaluation/file-processing-golden-set.json \
  --source-kind pdf \
  --source-kind html \
  --source-kind email \
  --source-kind office \
  --source-kind image \
  --output ../evaluation/parser-adapter-compatibility-strict.json

uv run python -m app.rag.file_processing_staging_cli \
  ../docs/evaluation/file-processing-golden-set.json \
  --output ../evaluation/file-processing-staging-report.json \
  --cleanup \
  --parser-adapter-contract-strict
```

`evaluation/golden-set.example.json`、`evaluation/search-load.example.json` は API / CLI request schema に合うテンプレートとしてテストで検証する。運用する `evaluation/golden-set.json` には `thresholds` を含める。複雑文書の case では `expected_content_kind` と `expected_section_paths` を指定し、`content_kind_hit_rate` / `section_coverage` threshold で document-level recall だけでは拾えない表・図・コード・メール・章節 lineage の退化を止める。評価の `rag_overrides` では質問の言い換え・分解・回答の生成方式・根拠の前後から加える数・rerank の有無・RRF 定数・同じ group から足す child の上限・Oracle vector target accuracy を一時的に上書きし（query expansion・context window などの旧 standard のキーは #591 / #595 で削除した。複数の設定を一度に比べる設定比較の API は #2085 で削除した）、評価 CLI は `--api-base-url` から評価 job の API（`/api/evaluation/jobs/run`）に投入し、job の完了を待つ（`--api-url` に以前の同期 API の URL を渡しても job の API に読み替える。`app/rag/evaluation_cli.py`）。search load CLI は `cases`、`repeat`、`concurrency`、`thresholds` を受け取り、`/api/search` の client/server p50/p95、error rate、回答フローの工程ごとの p95（`diagnostics.answer.execution_steps` の工程名で集計。#595 で `diagnostics.stream_stage_timings` から変えた）を query / answer 原文なしで artifact 化する。file-processing golden CLI は local parser / chunk / citation 契約に加えて parser fallback、低信頼文書率、失敗 segment 率などの取込品質 metric を検証し、OCI Enterprise AI / Oracle / Object Storage を伴う確認が残る場合は `passed: true` でも `promotion_ready: false` と `promotion_blockers` を artifact に出す。parser adapter compatibility CLI は Docling / Unstructured がインストール済みの環境だけ実 adapter remap smoke を実行し、未導入・未選択 adapter は status として記録する。artifact は source kind、status、parser backend、schema count、source-kind contract reason code だけを含み、抽出本文は保存しない。PDF/image では page lineage、image では bbox/asset lineage、HTML/email/Office では semantic/header/slide/sheet/table lineage も contract として見るため、単に element が 1 件返っただけでは合格にしない。本番昇格判定では `passed` だけでなく `promotion_ready` を必ず確認し、`pending_staging_checks` や `extraction_page_coverage` などの staging 必須 threshold が残る場合は `rag-file-processing-staging` を実行するか、CI で `fail_on_file_processing_pending=true` を指定して失敗扱いにする。file-processing staging CLI は `report.passed` でも promotion blocker が残る場合は exit `1` を返すため、Object Storage artifact cache などの必須 runtime check が skip された環境を CI で止められる。`file-processing-trend` CLI は保存済みの trend baseline と current trend を比較し、table QA / page hit / bbox / preview addressability / fallback rate / ingestion p95 / blocker count の退化を exit `1` で止める。どの CLI も gate 失敗時は exit `1`、入力不備は exit `2` を返す。tenant 分離を検証する評価では `--tenant-id` / `RAG_EVALUATION_TENANT_ID` または `RAG_SEARCH_LOAD_TENANT_ID` を設定する。tenant/user の raw 値は CLI 出力に表示しない。GitHub Actions の `RAG Evaluation Nightly` workflow は `RAG_EVALUATION_API_BASE_URL` repository variable が未設定なら skip し、設定済みなら evaluation result/trend と search-load result/trend を同じ artifact としてアップロードする。search load だけを外す場合は `workflow_dispatch` の `search_load_path` を空文字にする。

`RAG Evaluation Nightly` は API base URL が未設定でも `parser-adapter-compatibility.json` と file-processing artifact を先に作る。adapter の可用性は backend の venv の package ではなく parser サービスの `/health` で判定する(contract CLI と file-processing staging CLI は `RAG_PARSER_READINESS_PROBE_ENABLED` の指定に依らず常に。#343 / #366)。通常実行では parser サービスを起動しないため、選択済み adapter(既定は Docling)が `missing` でも status を記録するだけで gate を失敗にしない(実行環境が見つかった adapter の fallback / schema remap 失敗、選択した adapter の feature flag が OFF の設定矛盾は blocking のまま)が、`run_file_processing_staging=true` かつ `require_real_world_file_processing_manifest=true` の production staging では workflow が strict adapter contract を自動的に有効化する。単独 smoke を厳格化したい場合は `workflow_dispatch` で `parser_adapter_contract_strict=true` を指定して同じ経路を使える。strict では選択済み adapter の parser サービスに到達できる必要があり、未達は blocking failure になる(backend の venv に parser の extra は入れない)。そのため strict のときだけ、workflow は job の中で Docling の parser サービスを起動する(#366): `scripts/rag-services.sh sync parser-docling` で venv を作り(lock の torch は CPU 版。#1650)、`scripts/rag-services.sh run parser-docling` を背景で動かして `http://127.0.0.1:18020/health` が ok になるまで待ってから gate を実行し、最後に止める。サービスのログは artifact の `parser-docling-service.log` に残す。Docling のモデル(`~/.cache/docling`・`~/.cache/huggingface`)は docling の `uv.lock` を key に `actions/cache` で持ち、uv の cache は setup-uv が backend と docling の `uv.lock` を key に持つ(`uv cache prune --ci` 後)。strict でも Unstructured は選択されない(status は `ignored` で blocking にならない)ため起動しない。ローカルの実測(空のキャッシュ)は、sync とモデルの取得で約 60 秒、`run` の再 sync と起動で約 11 秒、strict gate で約 30〜40 秒(マシンの負荷が高いときは、それぞれ約 160 秒・約 45 秒・約 180 秒)。golden manifest の strict は、Docling の PDF 2 件と画像 1 件の schema remap を検証し、Docling が扱わない Office / HTML / email は `unsupported`(blocking にしない)として記録する。Office / HTML / email の adapter を strict で検証するのは、Unstructured を選んだときの follow-up。strict が有効な場合、workflow は parser adapter contract CLI へ `--manifest ../${file_processing_manifest_path}` と `--strict`、file-processing staging CLI へ `--parser-adapter-contract-strict` を渡す。必要に応じて `parser_adapter_contract_source_kinds=pdf,html,email,office,image` のように対象 source kind を絞る。strict mode は CLI の `--strict` と同じく adapter backend を `auto` 相当にし、Docling / Unstructured の feature flag を有効化した runtime snapshot で、manifest の `fixture_root` と `adapter_schema_remap=true` が付いた `cases[].fixture` を case 単位に実 package へ通して schema remap を検証する。file-processing staging でも同じ strict settings を preflight、実 ingestion/search client、`adapter_contract_coverage` artifact に使うため、runtime が local のままなのに adapter contract だけ合格する状態を避ける。`parser-adapter-compatibility.json` と staging payload の `parser_adapter_contract` は fixture root / fixture file name / case id を hash label に置き換えるため、非機密 real-world manifest を使っても CI artifact から顧客文書名を読めない。`--preflight-only` でも strict 時は同じ manifest fixture contract を実行し、installed/active だけで schema remap 証跡がない adapter を先に止める。production 昇格では synthetic golden manifest だけでなく、`staging_dataset_policy` 付きの非機密 real-world manifest を `file_processing_manifest_path` に指定し、`fixture_kind=real_world`、`data_sensitivity=non_sensitive`、`reviewed_for_public_ci=true`、`staging/` fixture 隔離を manifest validation で通す。workflow の `require_real_world_file_processing_manifest` は既定 true で、staging 実行時に `rag-file-processing-staging --require-real-world-policy` を渡すため、synthetic-only manifest は real OCI / Oracle client 作成前に失敗する。staging payload の `staging_dataset_policy` は manifest 合規件数に加えて `executed_real_world_case_count`、`executed_compliant_real_world_case_count`、`missing_executed_source_kinds`、`missing_executed_scenarios` も返すため、real-world case を宣言しただけで本実行から漏れた場合は promotion blocker になる。`file_processing_trend_baseline_path` / `file_processing_staging_trend_baseline_path` を指定すると、current trend と baseline trend を比較し、`file-processing-trend-regression.json` / `file-processing-staging-trend-regression.json` を artifact に保存する。staging trend 比較では `promotion_ready` だけでなく、adapter contract の scenario set / passed scenario / missing scenario / blocking scenario、backend/source passed pair、backend/scenario passed pair、backend/source/status bad count、backend/source passed count、warning code count、blocking failure reason count、executed real-world case 数、compliant executed case 数、実行済み source kind / scenario 数、missing executed source/scenario、execution error count の退化も blocker にする。package missing、adapter fallback、fixture missing、schema remap empty、trend regression などの blocking failure が残れば workflow を失敗させる。full matrix では Docling/email・Office・HTML のような非 routing 対象 pair は `unsupported` として記録するだけだが(source kind ごとの adapter の候補は、対応形式の正本 `rag_parser_core.capabilities.ADAPTER_CAPABILITIES` が宣言する backend に絞る。Docling は PDF と画像だけ。#366)、CLI で `--strict --backend docling --source-kind email` のように backend/source を明示した場合は虚偽の対応表明として blocking failure にする。

## 運用パラメータ

- `RAG_CHUNK_SIZE` / `RAG_CHUNK_OVERLAP`: 通常の構造認識・再帰文字・固定長では、既定の 800 / 120 から評価する。親子階層（small-to-big）はこの 2 つを使わず、どの解析の結果でも `RAG_CHUNK_CHILD_TARGET_CHARS` などの 5 項目で分割する([rag_poc から移植した機能のガイド](./rag-engine.md#設定一覧))。設定可能範囲は chunk size が 200-32,000 文字、overlap が 0-8,000 文字で、overlap は chunk size 未満にする。
- 見出し単位・ページ単位では、見出し/ページを第一境界として保つため 32,000 / 0 を推奨する。32,000 文字は長大な単位だけを同じ境界内で再分割する安全上限であり、chunk を常に大きくする目標値ではない。[Cohere Rerank 4](https://docs.oracle.com/en-us/iaas/Content/generative-ai/cohere-rerank-4-0.htm) の context は 32,000 token だが、文字数上限と token 上限は同一ではない。
- `RAG_CONTEXT_GROUP_MAX_CHUNKS`: 回答フローが、根拠の child と同じ `chunk_group_id` の兄弟 chunk を文脈（small-to-big）に足す上限（1〜20、既定 4）。根拠の前後から足す child の数は `RAG_NEIGHBOR_CHILD_COUNT`（[rag-engine.md の設定一覧](./rag-engine.md#設定一覧)）。旧 standard の context の設定（`RAG_CONTEXT_WINDOW_CHARS`・`RAG_CONTEXT_DIVERSITY_LAMBDA`・`RAG_CONTEXT_GROUP_EXPANSION_ENABLED`・`RAG_CONTEXT_NEIGHBOR_WINDOW`・`RAG_CONTEXT_COMPRESSION_*`）と `RAG_QUERY_EXPANSION_*`・`RAG_STREAM_REALTIME_ENABLED` は #595 で削除した（[既存環境の更新手順（#595）](./deployment/updates/595-remove-standard-answer-flow.md)）。
- `RAG_MIN_SIMILARITY`: recall を落としすぎないよう、評価セットで確認して調整する。
- `RAG_RETRIEVAL_QUERY_LIMIT` / `RAG_RERANK_MAX_DOCUMENTS_PER_REQUEST`: 検索経路（ベクトル・全文）ごとに取得する件数（既定 100・5〜200。取得した候補は重複を除いてすべて rerank に渡す。#5443・#5829。比較は [retrieval-budget-evaluation.md](./retrieval-budget-evaluation.md)）と、rerank の 1 回の要求の候補数（既定 1000。OCI は 1001 件で 400 を返すため、超える候補は分けて送る。#4114）。
- `RAG_RETRIEVAL_MAX_CANDIDATES_PER_DOCUMENT`: 検索経路ごとの候補（rerank の前）に 1 つの文書が占める数の上限（既定 0 = 上限なし・0〜200。#5854）。細かく分割した文書が取得件数を占め、別の文書の chunk が候補に入らないときに使う。上限があるときは取得件数の 4 倍を DB から取り、上限を超えた文書の chunk の代わりに次の順位の別の文書の chunk を入れて取得件数に切る（別の文書で埋めきれなければ外した chunk を戻す）。原生方式・個別 SQL 方式の両方で効き、頁に絞った検索（業務ガイドの手順など）と Wiki の検索には掛けない。画面は取込・検索・回答設定 › 検索方法 › 回答の検索と生成の「1 つの文書から取る検索候補の上限」。外した数は回答の診断の `candidate_fusion` の `candidates_per_document` に残る（[rag-engine.md](./rag-engine.md)「候補の集め方と文書ごとの候補の上限」）。既存の環境は値を足さなくてよい（無ければ上限なしで今と同じ）。
- `RAG_RRF_K`: hybrid retrieval の Reciprocal Rank Fusion 定数。小さいほど上位 rank を強く優先する。golden set で keyword/vector の寄与と citation 安定性を確認して調整する。
- `RAG_EMBEDDING_CACHE_ENABLED` / `RAG_EMBEDDING_CACHE_MAX_ENTRIES` / `RAG_EMBEDDING_BATCH_SIZE`: backend process 内で OCI Generative AI embedding 結果を LRU cache する。cache key は本文そのものではなく、model id、input type、dimension、本文 SHA-256 から作る。batch 内や連続検索で同じ query/chunk が出た場合は miss だけを OCI へ送る。miss は最大 96 件かつ合計 100,000 文字の先に達した単位で OCI embedding request に分割し、返却順を元入力順へ戻す。単一入力は 100,000 文字を超えると拒否し、本文を暗黙に切り詰めない。[Cohere Embed 4](https://docs.oracle.com/en-us/iaas/Content/generative-ai/cohere-embed-4.htm) の 128k token は、実 API の応答では入力 1 件ごとの上限として検証される（超えると HTTP 400 の `inputs[i] is too long`。#2467）。文字数の予算はこれとは別の保守的な保護値である。OCI はサービスの高負荷を HTTP 400（`high load`）でも返すため、embedding はこれを一時的な不可用として再試行し、再試行ではバッチを最大 8 分割して小さい要求で送る。空の入力（OCI は HTTP 400 で拒否する）は送る前に止める。再試行しても失敗したら、応答本文・入力本文を残さずに、HTTP status・サービスのエラーコード・理由・バッチの位置・件数・文字数・UTF-8 の byte 数（token 数の上限の見積もり）を job のエラーと構造化ログ `embedding_request_failed` に残す。worker 間共有はしないため、容量と batch size は worker 数、メモリ、OCI payload limit、p95 latency を見て調整する。`MAX_ENTRIES=0` は無効化と同じ。
- `RAG_RERANK_CACHE_ENABLED` / `RAG_RERANK_CACHE_MAX_ENTRIES`: backend process 内で OCI Generative AI rerank 結果を LRU cache する。cache key は query/document 原文ではなく SHA-256、model id、top_n、document 順序から作る。候補順や top_n が変わると別 cache entry になる。頻出 FAQ / 評価実行 / 再検索の p95 latency と OCI 呼び出し数を見て調整する。`MAX_ENTRIES=0` は無効化と同じ。
- `RAG_ANSWER_TIMEOUT_SECONDS`: LLM を呼ぶ回答生成（`/api/search`・`/api/search/stream`・チャットの送信・MCP・品質評価の 1 ケース）の通しの timeout（既定 1200 秒。#5862。取込・検索・回答設定 › 検索方法の「回答の検索と生成」で 150 / 300 / 600 / 1200 秒から選ぶ。`.env` は 150〜1200 秒。#375 / #383 / #1425 / #5280。分割読取・参照の補充で LLM を複数回呼ぶので、LLM 1 回の timeout の上限 600 秒とは別に持つ。外側の待ち時間は最大の 1200 秒に合わせる）。agentic（検索の計画・multi_hop の再分解）を使う検索・回答プロファイルでは LLM を最大 3 回呼ぶため、推論型のモデルの p95 latency × 呼び出し回数より長くする。画面は SSE を打ち切らず、`/api/search` の非ストリームは 1230 秒、Nginx（`platform/deploy/suite-nginx.sh` が生成する回答生成・評価・MCP・業務ガイドを試すの `location`。#1597）は 1260 秒待つ（backend の 504 と理由が画面に届くよう、外側ほど長くする）。
- 品質評価（golden set）は job（`/api/evaluation/jobs/run`。#390）で動く。1 ケースを `RAG_ANSWER_TIMEOUT_SECONDS` で打ち切り、時間切れになった工程をケースの結果（`error_stage` と `error_message`）に残して次のケースへ進む。job 全体は、投入時の回答の回数（ケース × 往復）× `RAG_ANSWER_TIMEOUT_SECONDS` と `RAG_EVALUATION_JOB_TIMEOUT_SECONDS`（最小値。既定 3600 秒、60〜86400）の大きいほうで打ち切り（86400 秒を超えない。#1430。推論型のモデルでは 1 回の回答が数分かかるため、固定の上限では問の数に応じて打ち切られる）、残りのケースは実行せずに失敗（`error_type=EvaluationTimeBudgetExceeded`）として結果を返す。job の上限は job の `time_limit_seconds` で返し、画面は「全体の上限 N 分」として出す。画面は job の状態を 2 秒ごとに取得して進捗（終わったケースの数 / 全体・実行中のケース・経過時間）を出し、取り消しもできる。評価 CLI は job の終わりを `RAG_EVALUATION_TIMEOUT_SECONDS`（未指定なら job の上限 + 300 秒）まで待ち、超えたら job を取り消す。
  - job は投入を受けた backend のプロセスの中で動き、状態は `rag_evaluation_jobs` に保存する（Gunicorn の別の worker に状態の取得・取り消しが届いても同じ結果になる）。backend の停止・再起動では実行中の job を失敗にし（別のプロセスは引き継がない）、プロセスが落ちて heartbeat が 120 秒途絶えた job も、次の状態の取得で失敗にする。同時に実行できる job は 2 件まで（全プロセスの合計）。終わった job は自動では消さない（#3235。以前は 7 日で消していた。結果は評価 artifact の `rag_evaluation_runs` にも残る）。
  - 結果の Excel は、アップロードした Excel がある job はそのファイルのケースの行（`case_id` の行番号で決める）の右に結果の列を足し、回答の本文は `trace_id` で回答の記録から読む（#4212）。元の Excel が無い・読めない job は結果だけのファイルにする（応答の見出し `X-Evaluation-Results-Source` が `uploaded` / `generated`）。
  - ケースが終わるたびに結果を `rag_evaluation_job_case_results` に 1 行保存する（#4208。回答の診断は外す）。job が失敗・取り消しになったら、保存した行を `partial_result` で返し、画面と Excel に終わったケースまでを出す（合否は判定しない）。
  - 以前の同期の `/api/evaluation/run` は、外部から直接呼ぶ利用のために残している。評価全体を 1200 秒で打ち切り、Nginx は 1260 秒待つ（#383・#5280）。
- `RAG_SEARCH_TIMEOUT_SECONDS`（品質評価の 1 ケースの上限、既定 30 秒）は #383 で削除した。品質評価の 1 ケースも `RAG_ANSWER_TIMEOUT_SECONDS` で打ち切る。既存の `rag/backend/.env` に残っていても読まれない（害はない）ので、次に編集するときに消す。
- `RAG_ORACLE_VECTOR_TARGET_ACCURACY`: Oracle AI Vector Search の問い合わせ側 `FETCH APPROX ... WITH TARGET ACCURACY`。既定は 95。staging / golden set で召回率とレイテンシを見ながら調整する。
- `RAG_ORACLE_POOL_MAX`: backend（と取込 worker）の Oracle の接続 pool の上限。既定は 16（#1490 で 4 から変更）。回答の検索は 1 問の中で、検索文をまとめた vector の SQL と keyword の SQL を並行に読み（#1498。以前は検索文ごとに 2 本）、前後の文脈・参照先などは順に読むため、1 問で使う接続は 2 本程度。同時に答える問の数 × 2〜4 を目安にする。接続は要るときに 1 本ずつ増え、ADB の session の上限（3 製品で共有）を超えないようにする。
- `RAG_ORACLE_POOL_MIN`: backend（API）の起動時に開いておく Oracle の接続の数（接続 pool の min。#1498）。既定は 4。起動直後の問で接続の作成（1 本 0.5〜1 秒）を待たないよう、起動時に pool を作り、あわせて vector index の検索の設定（target accuracy）を解決しておく（起動は待たせない）。`RAG_ORACLE_POOL_MAX` より大きければ `RAG_ORACLE_POOL_MAX` にする。取込の job のプロセスは 1 本から始める（このプロセスの数だけ ADB の session を開いたままにしない）。
- `PLATFORM_OCI_ENTERPRISE_AI_ENDPOINT` / `PLATFORM_OCI_ENTERPRISE_AI_LLM_PATH` / `PLATFORM_OCI_ENTERPRISE_AI_VLM_PATH`: OCI Enterprise AI の OpenAI-compatible gateway endpoint と LLM/VLM path。endpoint は入力どおり使い `{endpoint}{path}` を呼ぶ（path は補わない。#1440）ので、`https://inference.generativeai.<region>.oci.oraclecloud.com/openai/v1` のように `/openai/v1` まで書く（OpenAI 互換 API は `https://api.deepseek.com/v1` のように API の base URL まで）。Enterprise AI は `PLATFORM_OCI_ENTERPRISE_AI_API_KEY` による Bearer 認証で呼び出し、staging smoke で VLM/LLM 契約を確認する。Enterprise AI の model deployment / gateway response は `prediction(s)`、`output(s)`、`inference_response`、OpenAI 風 `choices`、JSON 文字列 envelope を正規化してから Pydantic schema / text 抽出へ進める。
- `PLATFORM_OCI_ENTERPRISE_AI_SECONDARY_ENDPOINT` / `_SECONDARY_PROJECT_OCID` / `_SECONDARY_API_KEY`: OCI Enterprise AI のセカンダリ接続（#533。任意。設定するときは Endpoint URL と API key が必須、Project OCID は任意。#5546）。登録モデルごとに接続を選び、回答はテキストのモデルの接続、VLM 抽出・図の読み取りは既定の Vision モデルの接続で呼ぶ。詳細は `platform/README.md` の「OCI Enterprise AI のプライマリ接続・セカンダリ接続・ターシャリ接続・クォータナリ接続」。
- `PLATFORM_OCI_ENTERPRISE_AI_TERTIARY_ENDPOINT` / `_TERTIARY_PROJECT_OCID` / `_TERTIARY_API_KEY`: ターシャリ接続（#786。任意）。OpenAI / OpenAI 互換 API 向けで、設定するときは Endpoint URL と API key が必須、Project OCID は OCI Enterprise AI に使うときだけ入れる。呼び出しは Responses API（`/responses`）。
- `PLATFORM_OCI_ENTERPRISE_AI_QUATERNARY_ENDPOINT` / `_QUATERNARY_API_KEY`: クォータナリ接続（#5546。任意）。Anthropic Claude の Messages API 向けで、API key が必須、Endpoint URL は任意（空なら Anthropic の公式の API）。RAG はこの接続のモデルを共通の部品 `pr_anthropic_messages`（公式の SDK `anthropic`）で呼ぶ（回答・評価・Wiki・取込の画像の読み取りなど、ほかの接続と同じ経路。要求と応答の写し方は `rag_parser_core.anthropic_responses`）。画像は JPEG・PNG・GIF・WebP だけを送れ、PDF などのファイルの VLM 抽出には使えない。構造化出力の schema の数・文字列・件数の制約は API に送らず（項目の説明に移す）、応答を Pydantic で確かめる。回答の停滞の検出（streaming の event の間隔）は使わない。
- `PLATFORM_OCI_ENTERPRISE_AI_VLM_INPUT_MODE`: Enterprise AI VLM への入力搬送方式。`auto` は画像を inline data URL、PDF など非画像を `/files` 経由にする。`files_api` は画像も含めて VLM 入力を明示的に `/files` へアップロードし、`file_id` を `/responses` payload へ渡す。`inline_image` は画像だけ inline で送り、PDF/Office fallback など非画像は設定変更を促して停止する。`API パス` は通常 `/responses` のままにし、`/files` は endpoint から自動生成する。
- 回答フローの LLM の再試行は、1 回の呼び出しにつき最大 5 回（初回を含め最大 6 回）。通信・stream の失敗、不正な構造化出力、出力の上限での送り直しは内外のループで同じ枠を共有する。すべての送り直しで、1 / 2 / 4 / 8 / 16 秒を上限とする full jitter（0〜上限の乱数）で待つ。`Retry-After` があれば指定された待ちを下限にして jitter を加え、回答全体の期限内で待てない場合や取消後は送信しない。構造化したエラーが認証・権限・要求の誤りや quota の使い切りを示すときは、stream の失敗でも同じ要求を送り直さない。Embedding の通信再試行も最大 5 回、Rerank の既定も最大 5 回で、同じ jitter の待ちを使う。Rerank の明示設定は維持する。
- 出力の上限（Responses payload の `max_output_tokens`。#1719）: 共通の LLM / VLM の出力の上限の環境変数は持たず、「システム設定 › モデル」の登録モデルごとの「出力の上限（tokens）」（`max_output_tokens`。既定 32768。入力の上限以下）を使う。送る値は platform の `enterprise_ai_output_token_budget`（モデルの出力の上限と入力の上限の小さい方）で、テキストの呼び出し（回答・要約など）はテキストのモデル、VLM 抽出・図の読み取りは Vision のモデルの値。回答フロー（rag_engine）は回答の上限（`ANSWER_MAX_TOKENS`。既定 32768）とモデルの値の小さい方を送り、出力の上限で未完了なら 2 倍（モデルの値まで）にして 1 回、それでも未完了（広げられないときを含む）なら推論の量を 1 段下げて（high → medium → low。low は下げない）1 回だけ送り直す（#2023。未完了のたびに log の `llm_incomplete_response` に理由・上限・推論の量・使った token を WARNING で残す）。送り直しても未完了なら、画面（RAG 検索・チャット）・MCP・品質評価に「回答が長くなり出力の上限に達して途中で止まりました」の種類の文と直し方（出力の上限を大きくする・推論の量を下げる・質問を分ける）を返し、trace_id・エラー種別・工程・理由・出力の状況は「詳細」に出す。`status=incomplete` / `reason=max_output_tokens` は、理由・出力の上限・使った出力（うち推論）の token を添えた取込エラー / 回答の失敗として利用者に返す。推論のあるモデルは推論の token も出力の上限に数える。
- `RAG_PDF_SEGMENTATION_ENABLED` / `RAG_PDF_MAX_PAGES_PER_SEGMENT` / `RAG_PDF_MAX_SEGMENTS` / `RAG_PDF_SEGMENT_PARSE_CONCURRENCY`: PDF をページの段（既定 10 ページ。最大 300 段）に分け、段ごとに解析サービス（Docling・Unstructured・外部の解析 API）を呼ぶ（#2001。2 段以上の PDF だけ。OCI の解析サービス〔Document Understanding・Vision〕と PDF 以外は原本全体を 1 回で解析する）。段ごとに 待機中 → 処理中 → 完了 / 失敗 と抽出結果（段の artifact。`<RAG_EXTRACTION_ARTIFACT_PREFIX>/<文書>/segments/<段>.json`）を残し、失敗・中断・再起動の後の再実行は、成功した段の artifact（段の PDF と解析・前処理の設定の鍵と、解析の出力の版〔`EXTRACTION_ARTIFACT_SCHEMA_VERSION`〕が同じもの）を使って残りの段だけを解析する（解析の出力を変える修正の配備の後は、解析からの再処理で段を解析し直す。#4577）。段が失敗したら、始めていない段は「取消済み」にして止める。すべての段が終わったら、ページの順に 1 つの抽出結果にまとめ（ページ番号・ID・`layout_records` を原本のページにそろえ、Docling の見出しの階層は原本全体の record から作り直す）、文書全体を整える（PDF のしおりに当たる見出しの深さ・ページの境目で切れた段落・リスト・表の続き。[#2001 の更新手順](./deployment/updates/2001-pdf-segment-parsing.md)）。段を同時に解析する数は `RAG_PDF_SEGMENT_PARSE_CONCURRENCY`（1〜4。既定 1 = 順番）。上げるときは解析サービスの CPU・メモリを確かめる。
- `RAG_PAGE_CONTINUATION_GEOMETRY_ENABLED` / `RAG_PAGE_CONTINUATION_RIGHT_EDGE_TOLERANCE` / `RAG_PAGE_CONTINUATION_INDENT_TOLERANCE` / `RAG_PAGE_CONTINUATION_WIDTH_DIFFERENCE_RATIO`: ページの境目の段落の続きの判定で、PDF の文字の層の行の位置（前の段落の最後の行が右端まで届く・次の段落の最初の行に字下げが無い・幅が近い）も確かめる（#2273。既定 true / 1.0 / 0.5 / 1.0。右端と字下げは行の高さの倍数、幅の差は狭いほうの幅の倍数）。文字の層の無いページ・縦書き・回転したページは文の終わりの規則だけで判定する。
- `RAG_PARSER_ADAPTER_BACKEND`: 任意の外部 parser adapter 選択。`local` は本プロジェクト標準 parser のみ、`auto` は有効化済み adapter を source-aware に選ぶ。PDF は `docling` → `unstructured`、画像は `unstructured` → `docling` → `dots_ocr`、Office/HTML は `docling` → `unstructured`、email は `unstructured`、単純 text/markdown/csv/json は local parser を優先する。`docling` / `unstructured` / `dots_ocr` を明示するとその adapter を優先するが、現行 adapter 実装が扱えない source では `*_adapter_source_unsupported` warning を残して標準 parser / Enterprise AI fallback へ戻す。adapter 出力は必ず `StructuredExtraction` / `DocumentElement` / citation metadata へ再マップし、Oracle AI Database、OCI Enterprise AI、OCI Generative AI Cohere の確定スタックは変更しない。
- `RAG_PARSER_DOCLING_ENABLED` / `RAG_PARSER_UNSTRUCTURED_ENABLED`: Docling / Unstructured adapter の feature flag。**外部 parser は services/parsers/<name> の独立サービスへ切り出した**ため、backend の venv と `scripts/start-backend.sh` は parser 依存を同期しない(`uv sync` は lean)。各 parser のバージョンは各サービスの pyproject(`docling` / `unstructured[pdf,image,docx,pptx,xlsx,csv,tsv,md]`。pi-heif・pandoc は入れない。#3351)で固定する。parser ごとに依存が大きく異なり独立して upgrade したいことが、サービス分離の理由。backend は取込時に各サービスへ HTTP 委譲し、サービス未達なら標準 parser / Enterprise AI fallback へ戻して `*_adapter_service_unreachable` を warning に出す。`RAG_PARSER_<name>_SERVICE_URL` で URL、`RAG_PARSER_SERVICE_TIMEOUT_SECONDS` で timeout、`RAG_PARSER_READINESS_PROBE_ENABLED` で readiness の /health 問い合わせを制御する。設定と導入状態は `GET /api/settings/parser-adapters` と `rag-file-processing-staging --preflight-only` の `parser_adapters` で確認する。schema remap smoke の実行証跡は必要時に `python -m app.rag.parser_adapter_contract_cli` で確認し（画面と API からは #492 で削除）、通常の readiness 取得では重い fixture parse を走らせない。両方の出力には `parser_adapter_scorecard` も含まれ、readiness と file-processing golden/staging 指標から推奨 backend を機械可読に返す。外部 adapter を staging metrics で推奨するには retrieval recall、table QA、page hit、element lineage、fallback rate の中核証拠が必要で、不足時は `adapter_metric_evidence_incomplete` を warning として返し local fallback を優先する。file-processing staging では selected adapter が未導入の場合、`parser_adapter_preflight` を失敗させ、実 OCI / Oracle client 作成前に停止する。明示 adapter が staging 指標で local fallback 未満の場合も `parser_adapter_scorecard_mismatch` を promotion blocker として返す。staging payload の `parser_adapter_source_routes` は `source_kind` ごとの `candidate_order`、`attempted_order`、`active_order`、`selected_backend`、warning を返し、PDF / image / Office / HTML / email / text の routing が CI artifact として監査できる。音声・動画はアップロードで止めるため(#3369)、routing の source kind に持たない。
  - Unstructured adapter は対応する runtime では `include_page_breaks=true`、PDF/画像では `strategy=auto` と `infer_table_structure=true` を要求する。adapter 関数の signature を見て未対応 kwargs は渡さないため、古い Unstructured API でも不要な fallback を増やさない。
  - 外部 adapter の block metadata に `parent_id` / `section_path` / heading level が含まれる場合は `DocumentElement.parent_id` / `section_path` へ再マップする。metadata が不足する場合も title block の reading order から section stack を補完し、citation / chunk lineage を保持する。
  - 外部 adapter が `FigureCaption` / `TableCaption` を parent_id なしで返す場合は、reading order 上の直前 figure / table へ parent-child lineage を補完する。figure caption は同一 chunk の `dependency_edges` へ入り、table caption も `content_kind=table` として filter / citation lineage に残す。
  - 外部 adapter の table `cells` / `table_cells` が row / col / text / bbox / span / confidence を持つ場合は `ExtractionTableCell` へ保持する。caption text より cell structure を優先して chunk text を作るため、table QA と table cell review が flat markdown だけに依存しない。
  - 外部 adapter の `Formula` / `Equation` block は `latex` / `formula` / `mathml` などの metadata から本文を復元し、`DocumentElement(content_kind=equation)` と chunk metadata の `equation_format` に残す。公式 block が `text` を持たない場合でも検索・citation から落とさない。
  - 外部 adapter の bbox は `x/y/width/height`、`x/y/w/h`、`left/top/right/bottom`、`xmin/ymin/xmax/ymax` などを `DocumentElement.bbox` / `ExtractionTableCell.bbox` / `ExtractionAsset.bbox` の `xyxy` へ正規化し、要素 chunk では `bbox_coordinate_mode` / `bbox_unit` も metadata に残す。preview overlay / citation jump / table cell review は adapter 固有の座標 key に依存しない。
  - 外部 adapter の `Image` / `Picture` / `Figure` block は `DocumentElement(content_kind=figure)` だけでなく `ExtractionAsset` にも昇格し、chunk metadata へ `asset_id` を残す。figure citation から asset export / preview audit へ辿れるようにする。
- `RAG_PARSER_DOTS_OCR_*`: 外部で運用する GPU の解析エンジン（任意。既定は使わない。この stack は配備しない）。Dots.OCR は OpenAI 互換 API を backend が直接呼ぶ。
  - **許可（ライセンス）の確認（#1329）**: 有効にする前に、利用者側の法務で次を確かめる。この repo は解析エンジンを同梱・配備せず、HTTP で呼ぶだけで、許可の義務は解析エンジンを運用する側に掛かる。

    | 解析エンジン | コードの許可 | モデルの重みの許可（Hugging Face の model card、2026-10-09 確認） |
    |---|---|---|
    | Docling（既定） | MIT | — |
    | Dots.OCR | MIT（GitHub は `studio-dots-ai/dots.ocr` へ移動） | MIT（`dots-studio/dots.ocr`、後継の `dots-studio/dots.mocr`。旧名 `rednote-hilab/*` は転送される） |

- `GET /api/documents/{document_id}/recipes/{recipe_id}/extraction-export?format=json|markdown|html|chunks`: レシピの保存済み extraction を JSON / Markdown / escaped HTML / chunk view として返す API。`chunks` は embedding を含めず、HTML は原本 HTML を実行せず escaped review source として返す。`download=true` を付けると同じ本文を `Content-Disposition: attachment`（ファイル名は `<文書名>_レシピ<N>.md|.html|.json`、chunk は `<文書名>_レシピ<N>_chunks.json`）で返す（#561）。文書の詳細の「抽出エクスポート」（Markdown / HTML / JSON のダウンロード・コピー）と「Chunk / Citation」（chunk の JSON のダウンロード）、CI artifact、parser adapter 比較の確認に使う。原本再解析や外部 parser の直接呼び出しは行わない。
  - `tables[].cells` がある表は safe `<table>` として再構成し、`data-table-id` / row / col / bbox lineage を保持する。cells がない旧 extraction は escaped `<pre>` に fallback する。
  - `assets[]` は Markdown / HTML 監査 view に `asset_id` / kind / page / bbox / alt text として表示する。HTML export では asset 実体や Object Storage path を埋め込まず、escaped text と `data-asset-id` / `data-kind` / `data-page` / `data-bbox` のみを返す。
  - `DocumentChunkView.metadata` と `RetrievedChunk.metadata` は recursive JSON metadata を保持できる。`element_ids`、`dependency_edges`、table row group、bbox などの lineage は配列/オブジェクトのまま返せるため、chunk preview / citation jump / CI artifact が文字列 split に依存しない。
- `rag-file-processing-staging` の promotion gate は、実測 metrics の合否に加えて中核閾値の弱体化も検査する。`table_qa_accuracy`、`page_hit_accuracy`、`retrieval_recall`、bbox / section / dependency / parser fallback 系の閾値が基準より緩い場合は `promotion_threshold_too_loose` で昇格を止める。
- `rag-file-processing-staging` の metrics は staging gate の実測値に加えて、local contract で証明済みの `parser_routing_accuracy`、`parser_warning_taxonomy_coverage`、`reading_order_consistency`、`table_structure_fidelity`、`visual_chunk_metadata_completeness` などを同じ artifact に統合する。これにより OCI / Oracle が必要な gate と local parser/chunker で十分検証できる gate を分離しつつ、promotion 判定は 1 つの metrics payload で完結する。
- file-processing staging の通常実行 payload には `chunk_template_scorecard` も含まれる。manifest の `expected_chunk_template` と staging/golden metrics を使い、`pdf_layout` / `office_slide` / `office_sheet` / `markdown_by_heading` / `html_semantic` / `email_thread` / `table_preserve_rows` / `ocr_page` などの template 健康度を評価する。`chunk_block_integrity`、`chunk_contextual_coherence`、`chunk_size_compliance` などの core 指標が低い場合は `chunk_template_scorecard_blocked` を promotion blocker として返す。さらに template ごとの expected / measured case count、covered / missing source kinds、covered / missing scenarios を artifact に残し、ある template の未測定を別 template の良好な aggregate 指標で隠さない。
- `RAG_INGESTION_QUEUE_STARTUP_RECOVERY_ENABLED` / `RAG_INGESTION_QUEUE_STARTUP_DRAIN_LIMIT` / `RAG_INGESTION_QUEUE_STALE_RUNNING_SECONDS` / `RAG_INGESTION_QUEUE_WORKER_CONCURRENCY` / `RAG_INGESTION_JOB_MAX_ATTEMPTS`: 永続化済み取込 job の起動時回復、stale RUNNING 判定、同時実行数、最大試行回数を制御する。同時実行数は全体の枠（`RAG_INGESTION_QUEUE_WORKER_CONCURRENCY`）と重い段の上限（`RAG_INGESTION_QUEUE_HEAVY_PHASE_CONCURRENCY`）の 2 つで、どちらも既定は `auto`（Compute の vCPU の数から決める。#2027。#2015 の固定の 4 から変えた）。vCPU は取込の worker が使える CPU の数（`os.sched_getaffinity`、無ければ `os.cpu_count`。OCI の Flex では OCPU × 2）で、全体は `max(2, vCPU − 2)`（上限 16）、重い段（ファイル準備・抽出）は `max(1, (vCPU − 2) // 3)`（全体を超えない）。例: 4 vCPU → 全体 2・重い段 1、8 vCPU → 6・2、16 vCPU → 14・4。3 製品の backend・Nginx・解析サービスに CPU を残すためで、Docling の 1 回の解析が複数のスレッドで CPU を使い、2 OCPU の Compute で解析サービスが 375% の CPU を使って load average が vCPU の 2 倍になったことによる。重い段だけを CPU の数で絞り、図の説明（Vision）・Embedding など LLM の応答待ちが多い軽い段（Chunk 作成・索引）は全体の枠の残りで並べる（段ごとの枠 / bulkhead。重い段が全体の枠を埋めて軽い段が後ろで待ち続けないようにする）。重い段の枠は、job の中の解析の区間（解析サービス・図表の読み取り・文書全体の整理）の間だけ持ち、その後の見出しの階層の推定・項目抽出（OCI Enterprise AI の応答待ち）の間は返して全体の枠だけで数える（#2702。job の中で枠を返すと worker が次の文書の解析を始める。子プロセスで動かす job は pipe で親の worker へ知らせる）。項目抽出の LLM の同時の呼び出しは、1 つの job で 1 呼び出し（段の実行器の上限）× 全体の枠までになる。数を書けばその値（1〜16）を使い、両方に数を書くときは重い段 ≤ 全体にする（超えると起動時に設定のエラー。全体だけ数を書いたときの auto の重い段は全体で頭打ち）。決めた値・元の vCPU・auto かどうかは起動時のログ（`ingestion_worker_started` の `concurrency` / `heavy_phase_concurrency` / `vcpu` / `worker_concurrency_auto` / `heavy_phase_concurrency_auto`、in-process の worker は `ingestion_inprocess_worker_enabled` にも）に出る。Compute のメモリが足りない（解析サービスが OOM で再起動する）ときは重い段を、Enterprise AI の 429 が増えるときは全体を数で下げ、`systemctl restart` で取込の worker を起動し直す。取る順番は、文書（その取込の最初の段の投入）の古い順で、続きの段（Chunk 作成・索引）を新しい文書の最初の段より先に取る（深さ優先 / パイプライン。#2027）。投入の順（FIFO）では、自動進行の次の段の job がキューの末尾に付き、一括投入の全件が 1 段ずつそろって進んでいた（最初の文書が検索できるまで全件の処理時間がかかった）。続きの段の繰り上げは最大 `RAG_INGESTION_QUEUE_PIPELINE_PRIORITY_WINDOW_SECONDS`（既定 3600 秒）で、それより前から待っている job は追い越さない（新しく投入した文書が始まらないままにならない。`0` なら投入の順）。同じ時刻なら後の段を先に取る。順番の式は `app/clients/oracle.py` の `ingestion_dispatch_order_sql` の 1 か所。worker の空きを待つ job は、文書の詳細の工程・見出しのバッジ・文書インデックスの状態列に「〈工程〉の順番待ち」と、この取る順番で前にある job の数・待っている段の枠（重い段は重い段の上限、軽い段は全体の枠）を出す（人の確認待ちとは分ける。#2026）。前の件数も同じ式（`list_ingestion_queue_positions`）で数え、重い段の job は前にある重い段の job だけ、軽い段の job は前にある軽い段の job だけを数える（重い段の上限に達した worker は重い段を除いて軽い段を取るため）。表示の同時実行数は 1 つの worker の値で、worker のプロセスを増やしたときの合計ではない。QUEUED/RUNNING job は `/api/documents/ingestion-jobs/{job_id}/cancel` で `CANCELLED` にできる。job の状態遷移（cancel・完了・失敗）は遷移元の status を条件にした UPDATE で行い、cancel 済み job を `SUCCEEDED` / `FAILED` で上書きせず、完了済み job を `CANCELLED` で上書きしない（後者は 409）。cancel API は job の状態だけを変え、文書・レシピの status は cancel を検知した worker が戻す（レシピの job はレシピ行だけを戻し、文書の status には触れない）。取り消した job の次工程は自動投入しない。`/api/documents/ingestion-jobs/{job_id}/retry` は、レシピの job なら同じレシピの job として再投入し、他のレシピの出力は初期化しない（#305）。実行中の Enterprise AI / Oracle 呼び出しを強制中断するものではないため、外部 timeout と stale recovery も併用する。`RAG_INGESTION_QUEUE_STALE_RUNNING_SECONDS` は heartbeat の無い `RUNNING` 行だけに使う（heartbeat のある行は下の lease の TTL。#357）。取込中に Oracle の接続が一時的に切れた場合（python-oracledb の `is_session_dead` / `isrecoverable`。`DPY-4011` など）は、`attempt_count < RAG_INGESTION_JOB_MAX_ATTEMPTS` なら文書・レシピの status を工程の前に戻して job を `QUEUED` に戻し、再実行する（使い切ったら `FAILED`）。DB の transaction も、commit の前に接続が切れた場合だけ新しい接続で 1 回やり直す。ログ（`ingestion_job_failed` / `ingestion_job_requeued_transient_db_error` / `oracle_transaction_retry` / `oracle_rollback_failed`）には `oracle_error_code` と `full_code` を出す（#341）。
- `RAG_INGESTION_QUEUE_HEARTBEAT_INTERVAL_SECONDS` / `RAG_INGESTION_QUEUE_LEASE_TTL_SECONDS` / `RAG_INGESTION_QUEUE_SHUTDOWN_GRACE_SECONDS`（取込 worker の lease と停止。#357）:
  - worker はプロセスごとに一意の識別子（`host:pid:乱数`）を持ち、job の claim で lease を取る（`rag_ingestion_jobs.lease_owner` / `heartbeat_at`）。
    実行中は `HEARTBEAT_INTERVAL_SECONDS`（既定 15 秒）ごとに、自分の lease の `RUNNING` job の `heartbeat_at` を更新する。heartbeat は親の worker が打つ（process isolation の子は打たない）。
  - stale の回復（worker の起動時と、アイドル時に `RAG_INGESTION_QUEUE_RECOVERY_INTERVAL_SECONDS` ごと）は、heartbeat が `LEASE_TTL_SECONDS`（既定 90 秒。間隔の 3 倍以上）を超えて途絶えた job だけを戻す。
    自分の lease の job は戻さない。`heartbeat_at` の無い行（lease 導入前の行）は従来どおり `RAG_INGESTION_QUEUE_STALE_RUNNING_SECONDS` で判定する。job の長さは、下の進捗の停滞と全体の上限（`RAG_INGESTION_JOB_STALL_TIMEOUT_SECONDS` / `RAG_INGESTION_JOB_SUBPROCESS_TIMEOUT_SECONDS`）だけで切る。
    戻す UPDATE にも同じ条件を入れるため、回復の途中で heartbeat が打たれた job や完了した job は戻さない。
    heartbeat の時刻（claim の時点を含む）と TTL の判定は DB の時計（`SYSTIMESTAMP`）で行うため、worker を別の host で動かしても host の時計のずれに左右されない（#359）。
  - 完了・失敗・一時的な DB エラーでの再キューと、取り消しの後始末（文書・レシピの status の戻し）は、自分の lease の job のときだけ行う（#359）。
    heartbeat が TTL を超えて途絶え、別の worker が claim し直した後の古い実行の結果は捨て、文書・レシピも変えずに `ingestion_job_stale_result_discarded`（`job_id` / `lease_owner` / `discarded_status` / `current_status` / `current_lease_owner`）を warning で出す。
    古い実行は、工程の途中の取り消しの確認でも lease を失ったことを検知して止まる。
  - dispatch は、同じ文書の別の job が `RUNNING` の `QUEUED` job（claim できない）と、自分が実行中の job を除いて古い順に取る。先頭の claim できない job で後ろの job が止まらない。
  - 停止（SIGTERM / SIGINT）では新しい job を取らず、実行中の job の完了を `SHUTDOWN_GRACE_SECONDS`（既定 60 秒）まで待つ。終わらなければ子プロセスを止め（SIGTERM、10 秒で SIGKILL）、自分の lease の `RUNNING` job を `QUEUED` に戻す。
    claim で増やした attempt は戻し（停止は job の失敗ではない）、文書・レシピの status は stale の回復と同じく工程の前へ戻す（レシピの job はレシピ行だけ）。子の runner（`app.rag.ingestion_job_runner`）も SIGTERM で job の実行を取り消し、後始末をして終了コード 143 で終わる。
  - API プロセス内の worker（`INPROCESS_WORKER_ENABLED=true`。ローカル開発の `uvicorn --reload` など）は停止を待たせないため grace 0 で、実行中の job の子をすぐ止めて `QUEUED` に戻す。
  - systemd の worker unit は `KillMode=mixed`（SIGTERM は main process だけに送り、子は worker が止める）で、`TimeoutStopSec`（90 秒）を grace（unit で 60 秒に固定）+ 子の停止待ち 10 秒 + 戻す DB の処理より長くしている。grace を変えるときは `init_script.sh` の `WORKER_SHUTDOWN_GRACE_SECONDS` / `WORKER_TIMEOUT_STOP_SEC` を一緒に変える（テストで照合する）。
- `RAG_EVALUATION_CONCURRENCY`（品質評価で同時に実行するケースの数の上限。既定 2、1〜8。#2004）: ケースを評価ケースの順に始め、結果はケースの順のまま返す（1 ケースの往復と判定は順に行う）。回答・判定が 429（流量の制限）で失敗したら、`Retry-After` を守って評価の全体で待ち、並行の数を半分（最小 1）にして送り直す（5 回まで。送り直しは新しい trace id で記録する）。時間切れ・5xx などは回答の中の再試行のあとのケースの失敗のまま（送り直さない）。割り当ての使い切り・401・403・OCI の 404 `NotAuthorizedOrNotFound`・404（モデルが無い）・TLS の証明書の誤りは、残りのケースを始めずに評価を止め、直す所を job の失敗の理由に出す。1 は 1 件ずつ（#2004 より前と同じ）。
- `RAG_VISION_CONCURRENCY` / `RAG_NAVIGATION_SUMMARY_CONCURRENCY` / `RAG_EMBEDDING_CONCURRENCY` / `RAG_AI_CALL_BACKOFF_MAX_SECONDS` / `RAG_AI_CALL_FINAL_RETRY_DELAY_SECONDS` / `RAG_AI_CALL_FAIL_JOB_ON_ITEM_ERROR`（取込の AI の呼び出しの並行と再試行。#2002）:
  - 取込の図・表の説明（Vision）・ナビゲーション要約・Embedding（と、文書ごとに 1 回の項目抽出・検索のリランク）は、共通の部品 `pr_backend_core.bounded_calls` の上限つきの並行の実行器を通して呼ぶ。段ごとの同時の呼び出しの上限は Vision 4・ナビゲーション要約 4・Embedding 2（既定）。Vision は同じページの図・表を順番に読み（後の図の prompt は同じページの前の図の説明を含むため）、違うページを並べる。結果の順番・内容（図・項目・chunk・Embedding の入力の順）は順番に呼んだときと同じ。
  - エラーは種類に分けて扱う（HTTP status・例外の型・OCI / openai の SDK の例外・応答の本文）。429（流量の制限）は `Retry-After` を守って**同じ段の呼び出し全体で待ち**、並行の数を半分（最小 1）にして成功が続くと上限まで戻す（AIMD）。502 / 503 / 504・接続の誤り・時間切れは指数の backoff と full jitter（上限 `RAG_AI_CALL_BACKOFF_MAX_SECONDS`）で再試行し、続けば（既定 10 回）呼び出しを止めて時間をおいて試す（circuit breaker。回復しなければ止める）。500 は 2 回まで、出力の形の誤り（JSON・schema の不一致・空の応答）は 2 回まで、401 は 1 回だけ再試行する。割り当ての使い切り（429 の quota）・403・OCI の 404 `NotAuthorizedOrNotFound`・404（モデルが無い）・501 / 505・TLS の証明書の誤りは再試行せず、残りの呼び出しをせずに取込を止め、直す所（IAM policy・モデルの設定など）を文書の失敗の理由に出す。400・安全のための拒否はその件を記録して飛ばす。413・context の長さの超過は入力を小さくして（Vision は画像の解像度を半分、要約は入力を短く）やり直す。再試行の総数には予算（最初の 10 回 + 成功の数の 20%）がある。
  - 再試行を使い切った件は、段の最後に `RAG_AI_CALL_FINAL_RETRY_DELAY_SECONDS`（既定 30 秒）待ってからもう一度呼ぶ。それでも失敗した件は記録して続ける（Vision は「説明できなかった図」として要素に理由を残す）。`RAG_AI_CALL_FAIL_JOB_ON_ITEM_ERROR=true` で、その件があれば取込を失敗にする。
  - 再試行は実行器だけが受け持つ（SDK の再試行は切る: OCI Enterprise AI の openai SDK は `max_retries=0`、OCI Generative AI の SDK は `NoneRetryStrategy`）。`PLATFORM_OCI_ENTERPRISE_AI_MAX_RETRIES` は、実行器を通さない呼び出し（回答の生成・接続確認など）の SDK の再試行の回数のまま。
  - 待っている間も job の進捗（`progress_json` の `calls`。待ちの理由・残りの秒数・今の並行の数・再試行の数）を 10 秒ごとに更新するため、#2003 の停滞の検出は待ちを停滞と数えない。再試行ごとに種類・回数・待ちの時間をログ（`bounded_call_retry`）に出す。
  - **Vision を段ごとに解析と並べる（流水線）**: PDF を段ごとに解析するとき（#2001）、段の解析が終わるとその段の図・表の Vision を始め、次の段の解析と重ねる（解析は解析サービスの CPU、Vision は VLM の応答待ちなので重ねられる）。段の図は 1 段ずつ読み（段の中は上の並行の上限で並べる）、応答は取込の作業ディレクトリの checkpoint に残す。すべての段の後の全体の読み取り（文書全体の整理・まとめた抽出結果への書き戻し）は同じ入力の応答を使い、VLM を呼び直さない（描いたページも使い回す）。段ごとの応答は段の artifact（`<RAG_EXTRACTION_ARTIFACT_PREFIX>/<文書>/vision/<段>.json`。文書の削除で一緒に消える）にも残し、失敗・中断の後の再実行は済んだ段の図を呼び直さない（応答の鍵は入力の画像・prompt・モデルの hash なので、入力の変わった図は読み直す）。文書の詳細の「抽出の進み具合」は、解析の途中から「図・表の説明（Vision）: N / M 件（説明の済んだ段 K / S）」と、並べて説明している段・API の待ちの理由（「API の制限のため N 秒待っています」など）を出す。
  - Vision の並行の上限（`RAG_VISION_CONCURRENCY`）は、文書解析の画面の「解析後の処理」の「図・画像を AI で読み取る」の「図・表の読み取りの最大同時実行数」でも変えられる（`backend/.env` に保存する）。
- `RAG_INGESTION_JOB_STALL_TIMEOUT_SECONDS` / `RAG_INGESTION_JOB_SUBPROCESS_TIMEOUT_SECONDS`（取込 job の止め方。process isolation の子。#2003）:
  - 停滞（既定 7200 秒）: 親の worker は heartbeat の間隔（`RAG_INGESTION_QUEUE_HEARTBEAT_INTERVAL_SECONDS`）で job の行の進捗（`progress_json`。解析のページ・図・表の説明の件数と更新時刻。#1999）を読み、
    進捗を出す段の途中でこの秒数変わらなければ子を止めて job を失敗にする。進んでいる job は止めない。
    進捗を出さない段（抽出の前のファイル準備、抽出の後の分割・埋め込み・索引）では停滞を判定せず、それぞれの呼び出しの timeout と全体の上限に従う。
    進捗を読めない間（DB の一時的な失敗）は進んだとも止まったとも決めない（`ingestion_job_progress_read_failed` を warning で出す）。
  - 停滞の時間は、進捗を変えずに続きうる 1 回の呼び出し（再試行を含む）の最長より長くする。起動時に検証し、短ければ直す設定の名前を出して起動を止める。
    対象は解析サービス（`RAG_PARSER_SERVICE_TIMEOUT_SECONDS` × `RAG_HTTP_SERVICE_RETRY_ATTEMPTS` + 待ち。配備の unit は 1230 秒で約 6170 秒）、
    Document Understanding（`RAG_OCI_DOCUMENT_UNDERSTANDING_TIMEOUT_SECONDS`）、Vision の LLM（`PLATFORM_OCI_ENTERPRISE_AI_TIMEOUT_SECONDS` × (`PLATFORM_OCI_ENTERPRISE_AI_MAX_RETRIES` + 1)）。
  - 全体の上限（既定 86400 秒、設定できる上限 604800 秒〔7 日〕）: 進んでいても、これを超えたら止める保険。1 文書 1,000 図を 1 件 60 秒で順に読んでも足りる長さ。
  - 失敗の文言（job と文書の `error_message`。画面に出る）は、停滞（「取込の進捗が … 進まなかったため止めました」）と全体の上限（「取込が全体の上限（…）を超えたため止めました」）を分け、
    最後に進んだ段・件数（例「図・表の説明 120 / 232 件」）と、長くする設定の名前を出す。
  - worker が SIGKILL などで後始末できずに止まった場合は、lease の TTL 後に他の（または再起動した）worker が回復する。
- `RAG_INGESTION_QUEUE_DEDICATED_WORKER_ENABLED` / `RAG_INGESTION_QUEUE_INPROCESS_WORKER_ENABLED` / `RAG_INGESTION_QUEUE_POLL_INTERVAL_SECONDS`: 取込実行を API の event loop から切り離す専用ワーカー機構。`DEDICATED_WORKER_ENABLED=false`(既定)では従来どおりリクエスト後のバックグラウンドタスクで取込を実行する。`true` にすると API はキュー投入のみ行い、`app.rag.ingestion_worker.IngestionQueueWorker` がキュー(`rag_ingestion_jobs`)を `claim_ingestion_job` の row lock 付きで消費する。`INPROCESS_WORKER_ENABLED=true`(既定)なら同じ API プロセスの lifespan 内でワーカーを起動するため単一プロセスでも完結する。**ただし in-process ワーカーは Gunicorn worker プロセスごとに 1 つ起動するため、`WEB_CONCURRENCY>1` だと実効同時取込数が `WEB_CONCURRENCY × RAG_INGESTION_QUEUE_WORKER_CONCURRENCY` まで増え、OCI/Oracle を過負荷にし得る**(row lock で二重実行はしないが総並行数が乗算される)。in-process ワーカーを使う場合は `WEB_CONCURRENCY=1` にするか、API では `INPROCESS_WORKER_ENABLED=false` にして取込を別プロセスへ切り出すこと。別プロセスへ切り出す場合は `python -m app.rag.ingestion_worker` を別途起動する(本番は systemd の `production-ready-rag-ingestion-worker.service`)。起動時には `ingestion_inprocess_worker_enabled` warning ログで多重化の注意を出す。重い解析・PDF 分割・base64・チャンク・graph index・埋め込みなどの CPU/同期処理は取込・検索とも `asyncio.to_thread` でワーカースレッドへ退避し、event loop を塞がない。ワーカーは複数同時起動しても row lock により同一 job の二重実行が起きないため、worker のプロセスを増やして水平スケールできる。`POLL_INTERVAL_SECONDS` は QUEUED ジョブのポーリング間隔で、同一プロセス内の enqueue は即時起床通知で待たずに拾う。
- `PLATFORM_OCI_ENTERPRISE_AI_LLM_PAYLOAD_TEMPLATE` / `PLATFORM_OCI_ENTERPRISE_AI_VLM_PAYLOAD_TEMPLATE`: Enterprise AI gateway ごとの request shape が標準 payload と異なる場合にだけ設定する JSON object template。文字列 placeholder は `${prompt}` / `${context}` / `${mime_type}` / `${data_base64}`、object placeholder は `"${messages}"` / `"${parameters}"` / `"${response_format}"` / `"${structured_extraction_schema}"` のように完全な文字列値として置く。未設定なら標準 payload を使い、VLM には upload metadata の MIME type を渡す。
- `PLATFORM_OCI_ENTERPRISE_AI_LLM_RESPONSE_PATH` / `PLATFORM_OCI_ENTERPRISE_AI_VLM_RESPONSE_PATH`: Enterprise AI gateway の response が既知 envelope ではなく独自の深い JSON 構造に包まれる場合だけ指定する JSON Pointer。例: `/payload/results/0/generated/text`、`/payload/results/0/document`。未設定なら既知 envelope を自動判定する。
- backend の Gunicorn の worker 数・timeout: `init_script.sh` が作る unit（`production-ready-rag-backend.service`）の
  `--workers 2 --timeout 60 --graceful-timeout 30 --keep-alive 5`。worker 数は Compute の CPU、OCI / Oracle の p95 latency、
  同時実行数から決める。Uvicorn の worker では Gunicorn の `--timeout` は worker の生存確認で、1 件の request の長さ（`RAG_ANSWER_TIMEOUT_SECONDS` まで）を打ち切らない。
- `RAG_TRACE_EXPORT_HTTP_ENDPOINT`: 空なら構造化ログ + Prometheus のみ。設定時は `rag.trace_span` event を OpenTelemetry / Langfuse gateway へ非同期 POST する。query 本文、context 本文、OCR 原文、prompt、例外 message は送らない。
- `RAG_TRACE_EXPORT_HTTP_BEARER_TOKEN` / `RAG_TRACE_EXPORT_HTTP_TIMEOUT_SECONDS` / `RAG_TRACE_EXPORT_QUEUE_SIZE`: trace export の認証、送信 timeout、queue 上限。queue full や送信失敗は `rag_trace_export_dropped` / `rag_trace_export_failed` として記録し、RAG request は失敗させない。
- `RAG_RATE_LIMIT_ENABLED`: 高コスト API の app 内 limiter。外部 API Gateway / Ingress limiter と併用できる。
- `RAG_RATE_LIMIT_WINDOW_SECONDS`: fixed-window limiter の窓幅。
- `RAG_RATE_LIMIT_SEARCH_REQUESTS` / `RAG_RATE_LIMIT_EVALUATION_RUNS` / `RAG_RATE_LIMIT_UPLOADS` / `RAG_RATE_LIMIT_INGEST_REQUESTS`: tenant/user hash 単位の窓内上限。OCI / Oracle / LLM の quota と業務ピークに合わせて調整する。
- `X-RAG-Allowed-Document-Ids` / `X-RAG-Allowed-Category-Names`: `PLATFORM_AUTH_MODE=local` のときだけ使う、認証ゲートウェイまたはアプリケーション権限層が認可済み scope として backend へ付与する request header（`production` ではログインした利用者の権限から範囲を決め、この header は使わない。#214）。backend は raw 値を監査ログへ出さず、document 一覧、詳細、chunk count、retrieval に deny-by-default の scope filter として適用する。外部クライアントから直接信頼しない。

安全チェックを含むリリースは、コード展開後に `uv run python -m app.rag.chat_history_sanitization --dry-run --format json` を実行し、Oracle バックアップを取得してから `--apply` する。適用後は `rag_guardrail_findings_total` の `guardrail_backend_unavailable` / `prompt_injection` / `low_groundedness` と阻止率を監視する。CLI は冪等で、原文の別バックアップをアプリ DB 内には作成しない。

履歴の浄化は会話全体の検査を終えてから更新する。OCI Guardrails が利用できないなど、検査を完了できない会話は本文・状態・警告を更新せず、その会話のメッセージ数を `failed` に数える。`failed` が 1 件以上なら CLI は終了コード 1 を返す。OCI の設定・接続が回復してから再実行する（#2879）。

## OCI へ切り替えるときの順序

原生 hybrid 索引の削除情報の整理、失敗時の再試行と状態確認は [索引整理の運用](./native-index-maintenance.md) を参照してください。

1. Oracle AI Database に document / chunk / audit tables を作成する。まず backend の venv（`rag/backend`）または CI runner で `uv run python -m app.rag.oracle_schema --output ../artifacts/oracle-schema.sql --manifest-output ../artifacts/oracle-schema.manifest.json` を実行し、DDL 成果物と manifest の hash / statement 数をレビューする。既存 DB を現行 DDL 契約へ寄せる場合は `uv run python -m app.rag.oracle_schema --migration --output ../artifacts/oracle-schema-migration.sql --manifest-output ../artifacts/oracle-schema-migration.manifest.json` を実行し、migration artifact をレビューして適用する。V3 の構築 artifact(`rag_chunk_sets`、`rag_document_extractions`、`rag_artifact_layers`、`rag_kb_chunk_set_bindings`、`rag_chunks.chunk_set_id`)を既存データへ反映する場合は、あわせて `uv run python -m app.rag.variant_backfill_cli --format sql --checks-only --output ../artifacts/variant-backfill-checks.sql` と `uv run python -m app.rag.variant_backfill_cli --format json --output ../artifacts/variant-backfill.manifest.json` を生成し、同じ CLI が出す runbook（`uv run python -m app.rag.variant_backfill_cli`。既定の出力は Markdown）の acceptance を staging artifact として保存する。生成 SQL は document table に `content_sha256`、`file_size_bytes`、`duplicate_of_document_id`、`tenant_id_hash` を含め、`content_sha256` と `tenant_id_hash, status, uploaded_at` に索引を作る。chunk table は `VECTOR(1536, FLOAT32)`、HNSW ベクトル索引(`COSINE`、目標精度 `95`、neighbors `32`、efconstruction `500`)、`tenant_id_hash`、`document_id + chunk_index`、`chunk_set_id + chunk_index` 用索引を含め、retrieval で tenant 条件、request access scope 条件、KB serving chunk_set 条件を必ず適用できるようにする。audit table は query 本文、OCR 原文、tenant/user id の raw 値を保存せず、hash、request id、trace id、guardrail code、検索件数・citation 件数、設定 fingerprint、error type を保存する（旧 standard の検索・context の内訳の列は #595 以降は既定値。既存の監査の行を変えないため列は残す。#596）。レビュー済み SQL を SQLcl や管理された migration 手順で適用してから次へ進む。

2. `ObjectStorageClient` の OCI Object Storage SDK 実装を有効化する。`PLATFORM_OBJECT_STORAGE_REGION` / `PLATFORM_OBJECT_STORAGE_NAMESPACE` / `PLATFORM_OBJECT_STORAGE_BUCKET` を設定し、保存 URI が `oci://namespace/bucket/key` になり、取得時に namespace / bucket 不一致を拒否することを staging で確認する。取込前に Object Storage から取得した bytes が document table の `file_size_bytes` / `content_sha256` と一致することも確認する。
3. `OracleClient` の python-oracledb pool、vector search、keyword search、document/chunk persistence、同じ chunk group の兄弟 chunk の取得を有効化する。`PLATFORM_ORACLE_USER` / `PLATFORM_ORACLE_DSN` / `PLATFORM_ORACLE_PASSWORD` または `PLATFORM_ORACLE_WALLET_DIR`（Thick mode では `PLATFORM_ORACLE_CLIENT_LIB_DIR/network/admin`）に配置した wallet を設定する。`INGESTING` / `ERROR` への状態遷移では該当 document の chunk/index 行と古い抽出結果を削除し、検索対象は `INDEXED` に限定する。staging では `VECTOR_DISTANCE`、`FETCH APPROX ... WITH TARGET ACCURACY`、Oracle Text `CONTAINS`、document 別 chunk count、`chunk_index` window による同一 document 前後 chunk 取得、`INDEXED` 文書が hybrid search の citation に含まれることを確認する。
4. `OciGenAiClient` の embedding / rerank は OCI Generative AI Inference SDK 実装を使う。staging では `PLATFORM_OCI_CONFIG_FILE` / profile / region / compartment / model id、Cohere Embed v4 の 1536 次元、Cohere Rerank v4 fast の返却件数・候補 index 範囲・index 重複なし・finite score を確認する。
5. `OciEnterpriseAiClient` は `PLATFORM_OCI_ENTERPRISE_AI_ENDPOINT`、`PLATFORM_OCI_ENTERPRISE_AI_API_KEY`、既定のテキストモデル・既定の Vision モデル（画面の「モデル」、または `PLATFORM_OCI_ENTERPRISE_AI_DEFAULT_TEXT_MODEL`・`PLATFORM_OCI_ENTERPRISE_AI_DEFAULT_VISION_MODEL`。#499）、`PLATFORM_OCI_ENTERPRISE_AI_LLM_PATH`、`PLATFORM_OCI_ENTERPRISE_AI_VLM_PATH` を使って Enterprise AI endpoint を呼び出す。標準 payload で合わない model deployment / gateway は `PLATFORM_OCI_ENTERPRISE_AI_LLM_PAYLOAD_TEMPLATE` / `PLATFORM_OCI_ENTERPRISE_AI_VLM_PAYLOAD_TEMPLATE` で request shape を差し替え、response envelope が独自の場合は `PLATFORM_OCI_ENTERPRISE_AI_LLM_RESPONSE_PATH` / `PLATFORM_OCI_ENTERPRISE_AI_VLM_RESPONSE_PATH` で候補 node を指定する。staging ではまず `uv run python -m app.rag.enterprise_ai_probe --surface both --dry-run` で URL、template 使用有無、response path 使用有無、payload key / shape、JSON byte 数を確認し、その後 `uv run python -m app.rag.enterprise_ai_probe --surface both` で LLM/VLM を直接呼び出す。probe は回答本文や OCR 本文を出さず、text 文字数・element 件数だけを artifact に残す。ここで Bearer 認証、timeout/retry、VLM の MIME type / 構造化抽出 JSON schema、LLM の citation-grounded 生成 payload、response parsing を実 endpoint で確認する。VLM response は `StructuredExtraction` へ検証し、LLM response は空 text を fail fast する。
6. staging にデプロイし、`/api/ready` の checks がすべて `ok` になることを確認する。production 昇格時は `PLATFORM_ENVIRONMENT=production` にして、追加 checks の `audit_context_salt` も `ok` にする。Oracle は `PLATFORM_ORACLE_USER` / `PLATFORM_ORACLE_DSN` に加えて `PLATFORM_ORACLE_PASSWORD` または `PLATFORM_ORACLE_WALLET_DIR`（Thick mode では `PLATFORM_ORACLE_CLIENT_LIB_DIR/network/admin`）に存在する Wallet が必要。
7. staging 環境でまず `uv run python -m app.rag.staging_smoke --preflight-only` を実行する。OCI/Oracle 接続設定、Enterprise AI LLM/VLM 設定、Cohere embedding/rerank 設定、`PLATFORM_UPLOAD_STORAGE_BACKEND=oci`、Object Storage namespace/bucket がそろっていることを JSON の `checks` で確認する。preflight 失敗時は外部依存へ接続せず、secret 値も出力しない。
8. preflight が `ok=true` なら `uv run python -m app.rag.staging_smoke` を実行する。Object Storage put/get、Oracle document 作成、Enterprise AI VLM、chunking、embedding、Oracle indexing、hybrid search、Enterprise AI LLM 生成を 1 回通し、作成した smoke document が citation に含まれることを確認する。既定 query は一意な `SMOKE-...` marker の原文引用を要求し、検索は新規 `document_id` に限定される。既定 query では LLM 回答にも marker が含まれない場合に `stage=rag_answer_marker` で失敗する。JSON 出力の `ok`、`marker`、`query`、`answer_contains_marker`、`trace_id`、`chunk_count`、`citation_count`、`cleanup`、`diagnostics`（`config_fingerprint`、回答フローの実行記録 `diagnostics.answer.execution_steps` など）を保存し、staging gate の artifact にする。既定では evidence として作成物を保持し、`cleanup` は `skipped` になる。DB/Object Storage を汚したくない一時確認では `uv run python -m app.rag.staging_smoke --cleanup` を使い、成功・失敗どちらでも作成済み Oracle document/chunk と Object Storage object の削除 status を確認する。失敗時は preflight の `checks` または本実行の `stage` / `cause_type` を見て、Object Storage、Oracle、取込（VLM・chunking・embedding・索引）、検索と回答（`rag_search`）、回答の確認（`rag_answer_marker`）のどこで止まったかを切り分ける。回答フローの中の工程は `diagnostics.answer.execution_steps` で確かめる。query を変える場合は `--query "確認用キーワード {marker} を要約してください"` のように `{marker}` placeholder を残す。
9. golden set 評価と負荷試験を通してから production へ昇格する。

## 共通ログ（JST）

API / worker の stderr、Nginx JSON access、共有 tail / export の契約と保持・権限確認は [共通ログ仕様](../../platform/docs/logging-standard.md) に従う（#858）。`scripts/tail-logs.sh` で製品の unit を読む。既存 Compute の Nginx は共有 template の反映と `nginx -t` が必要。実ホストの保持値は変更前に確認する。
