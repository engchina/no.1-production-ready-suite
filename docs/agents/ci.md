---
title: "CI とローカルの検証の範囲"
version: 4.1.0
status: approved
owner: platform
created: 2026-10-18
updated: 2026-12-29
---

# CI とローカルの検証の範囲

> 扱う範囲: CI の job と workflow・必須 check・テストの書き方（並列・実 Oracle・スタブ）・Python の版と整形・ローカルの検証の範囲・不具合の局所検証からフルフローへ進む順序。root の [AGENTS.md](../../AGENTS.md) の目次から読み、root の規則と同じ強さで守る（規則を変えるときはこのファイルを直す）。
> 正本: `.github/workflows/ci.yml`（冒頭のコメントと各 job）と、そこから呼ぶ workflow・script。

## CI

- PR と `main` の push で `.github/workflows/ci.yml` が動き、`changes` job が**変更のあった製品の job だけ**を動かす（platform の frontend / backend の分け方と、全製品を動かす変更の規則は `ci.yml` の冒頭）。製品のテストが platform の別の側のファイルを読むなら、`changes` の filter にそのファイルを足す。
- 必須 check は **`CI OK`** だけ（skip は成功扱い）。**job を追加したら `ci-ok` の `needs` に足し、すべての job に `timeout-minutes`（通常 10〜15 分、e2e は実測の倍程度）を付ける。**
- PR の e2e は約 1 分の smoke と、差分に影響を受ける spec（`e2e-impact`。smoke の spec は重ねず、全件なら smoke を飛ばす）。全件は `e2e-nightly.yml` が毎晩実行する。キャッシュの方針は `ci.yml` の platform の節のコメント。
- **PR の e2e は desktop が全件、375px（mobile）の project は画面幅に依存する test（`@responsive` の tag と、名前の括弧で `mobile` / `375px` を前提にするもの）だけ**（`ci.yml` の `E2E_MOBILE_SCOPE=responsive`。#1582）。nightly とローカルは両方の project で全件。
- **実ブラウザーと Oracle の検査**（#6955）は、各製品の Browser ジョブで、通常の Oracle 検査とは別の使い捨ての Oracle Free に schema を作る。製品の frontend・backend、共通部、検査処理の変更時に、Chromium から実際にログインし、HTTP 経由で操作する。合成アカウントと固定のモデル応答を使い、ブラウザーの API は差し替えない。Agent は 3 製品の backend を起動する。Linux で再現するときは `.github/workflows/oracle-integration.yml` の browser 用の手順に従う。ローカルの設定を上書きしないよう `ORACLE_ENV_FILE` は専用の一時ファイルにする。migration 後に NL2SQL は `bash scripts/browser_integration/reader.sh <一時ファイル>` で照会専用の利用者を作り、各製品は `bash scripts/browser_integration/run.sh <製品> <一時ファイル> <画像の出力先>` で検査する。検査後はコンテナと一時ファイルを破棄する。
- **製品間の HTTP 検査**（#6954）は `Suite / MCP HTTP` が各製品の backend、共有 backend、MCP 契約、スキル、検査処理の変更時に実行する。API キーの発行と一覧は合成利用者の実応答を共有画面の型で検査する（#6966）。HTTP 検査と `scripts/test-pyramid.py` の実行前に Node.js 24 と `platform/` での `npm ci --ignore-scripts --no-audit --no-fund` が必要。3 製品の `backend` でそれぞれ `uv sync --locked --dev --python 3.12` を済ませ、repo 直下で `agent/backend/.venv/bin/python -m pytest -q scripts/http_integration/test_http.py` を実行する（Linux）。製品ごとに独立したプロセスとループバックの空きポートを使う。認証と HTTP は実装を通し、業務データ・外部モデルは合成のものに限定する。実 DB は下記の別ジョブで確認する。起動失敗、サーバーの未処理例外、実行 0 件と skip は失敗にする。
- #6962 の夜間検査は 3 製品を Chromium と Firefox で検査する。375px でログイン前後の横あふれと axe の WCAG 2.0〜2.2 A・AA の serious / critical を確認する。再現は対象 frontend で `./node_modules/.bin/playwright install --with-deps firefox` を実行し、上記のブラウザー検査に `BOUNDARY_ENGINE=firefox` を付ける。workflow の `engine` は既定で chromium。
- 実 HTTP の `test_parallel_access_and_recovery` は 6 並行で 180 件を送り、利用者の権限別の根拠を照合する。p95 と処理件数は参考値。Linux で予熱後と終了時の資源を比較する短時間の検査で、暫定許容増加は各プロセスの常駐メモリ 64 MiB、ファイル記述子 4、ソケット 2、スレッド 4、共有一時ファイル 0。
- **実 Oracle の結合テスト**（Oracle AI Database Free。 `.github/workflows/oracle-integration.yml`）は、3 製品を毎晩実行する。PR と main では DB 層と各製品の `backend/tests/**/*.py` の変更で該当製品を、共通の検査処理の変更で全製品を実行する。DB 層の追加時は `ci.yml` の filter も確認する。各 backend で実行するファイルは repo 直下から `python3 scripts/oracle_inventory.py rag`（または `agent` / `nl2sql`）で確認できる。新しい実 DB 用の環境変数や専用環境のテストを追加するときは分類とテストを更新する。
- **実 Oracle のテストは skip のまま成功にしない**（#1595）。RAG は `RAG_TEST_REQUIRE_ORACLE=1` を設定する。分割前に全対象ファイルの収集を確認し、分割後は `.github/scripts/pytest-skip-gate.py` が JUnit の実行数、成否、xfail、skip と理由を報告する。実行 0 件、失敗、未許可の skip は失敗とする。NL2SQL の専用環境の 2 件だけは名前と理由を照合する。混在ファイルには単体テストも含むため、ジョブの実行数を DB に接続した件数として扱わない。
- **RAG の実 Oracle 結合テストは、独立した runner / DB container の 2 shard で全件を分担する。** 収集した node ID の安定した hash で配分し、各 shard で migration の冪等確認と skip gate を実行する。同じ schema 内は既存の `xdist_group("oracle")` で直列に保つ（cleanup が他のテストの行を消すため）。所要時間は job の各 step と `--durations=20` で確認する。標準 image 用の disk cleanup は RAG だけで行う。
- 製品横断の評価（`suite/evaluation`）は `Suite / Evaluation`、platform の採点の部品（`platform/packages/evaluation_scoring`）は `Platform / evaluation_scoring` が確かめる（部品の変更では使う側の `RAG / Backend`・`Suite / Evaluation` も動く。#3240）。suite のテストが読む platform の契約・製品の評価セットは `changes` の `suite_evaluation` の filter に足す。RAG の job（`RAG / Engine`・`RAG / Backend`）は、契約のうち RAG が読むもの（`rag_contracts`: `rag-tools.json`・RAG の出力の合成の例 `fixtures/rag-tool-outputs.json` と、Agent の回答の節の事例を除く `answer-passages`）の変更でだけ動く。RAG のテストが新しい契約を読むなら `rag_contracts` に足す（Agent・NL2SQL の契約を読まないことは `rag/backend/tests/test_product_boundaries.py`、Agent が RAG・NL2SQL・suite の内部に依存しないことは `agent/backend/tests/test_product_boundaries.py` が確かめる）。
- OCI / Oracle / LLM を呼ぶ層は CI では決定論スタブ / 録画応答でテストし、実サービスは手動 / ステージングで確かめる。
- backend の pytest は CI で並列（`-n auto`）に実行する。**テストは並列でも直列でも通るように書く**（`tmp_path`・`parametrize` の `ids=`・差し替えられる待ち・`xdist_group`。[backend-standard.md](../../platform/docs/backend-standard.md)「テストの並列実行」）。
- `pip-audit` はその backend の `uv.lock` / `pyproject.toml`（か `ci.yml`）が変わったときだけ、`bandit` は毎回。`npm audit` は PR では実行しない。全件は `dependency-audit-nightly.yml` が毎晩（pip-audit と、4 つの `package-lock.json` の `npm audit --include=dev --audit-level=high`。ビルドとテストの開発依存も対象にする。high 以上で失敗する（#6886））。
- **依存の manifest / lock（`package.json`・`package-lock.json`・`uv.lock`・`pyproject.toml`）か workflow・composite action を変えた PR は、`Dependency review` が追加・更新した依存の脆弱性（high 以上で失敗）と license を確かめる**（#1588）。
- CodeQL（python・javascript-typescript・actions）は `codeql.yml` が毎週の schedule と手動だけで実行する（PR では実行しない。#1594）。
- **schedule の workflow を足したら `ci-failure-issue.yml` の `workflows` にも足す**（nightly の失敗も Issue になる）。job の時間切れ（cancelled）も Issue になる（#1586）。
- runner は `runs-on: ubuntu-24.04`（`ubuntu-latest` は使わない。#1587）。本番の Compute の OS は Oracle Linux 9 だが、GitHub に Oracle Linux の runner が無いので ubuntu-24.04 を使い、OS の差は `oraclelinux:9` の container の job（`Suite / Oracle Linux 9`。配備のスクリプトの変更時）で確かめる（#1611）。
- main の push の CI は commit ごとに実行し、続けて merge しても前の run を取り消さない（PR だけ古い run を取り消す。#1585）。main の CI（push・毎日の schedule・手動）は、main で最後に成功した CI の commit からの変更で job を選ぶ。Dependabot の自動 merge（`GITHUB_TOKEN`）は push の CI を起動しないので、毎日の schedule で確かめる（#1609）。
- secret 検出は `.gitleaks.toml` / `.gitleaksignore`（書き方は `.gitleaks.toml` の冒頭）。誤検知は fingerprint 単位で `.gitleaksignore` に理由付きで除外する。
- Dependabot は 3 製品の backend（uv）・frontend（npm）、platform の package（uv・npm。lock だけを上げる）、RAG のサービス、actions を対象にする。公開から 5 日の `cooldown` を置き、npm は monthly（lock の変更は e2e の全件になる）、security updates は entry ごとの group にまとめる。patch / minor は `CI OK` の後に自動 merge される。major・一式の更新・group PR の失敗の扱いは `.github/dependabot.yml` の冒頭。
- **Python は 3.12 に固定する**（全 `pyproject.toml` の `requires-python = ">=3.12,<3.13"`、直下の `.python-version` は `3.12`。uv は project の中で直下の `.python-version` を読まないため、上限は `requires-python` で掛ける）。版を変えるときは `pyproject.toml`・`uv.lock`・CI の `python-version`・各製品の `init_script.sh` の `uv python install` / `--python` を同じ PR でそろえる。
- Python の整形は `ruff format`（black は使わない。CI は `uv run ruff format --check .`）。整形だけの commit は `.git-blame-ignore-revs` に載せる。pre-commit（`.pre-commit-config.yaml`）は gitleaks、commit する backend のファイルへの `ruff format --check` / `ruff check`、`check-docs.py check`（毎回）、stage した差分の AI のレビュー（`.github/scripts/pre-commit-ai-review.sh`。指示は [review-rules.md](./review-rules.md)。指摘を表示するだけで commit は止めない。`claude` の CLI が無ければ何もしない。差分は外へ送るので、gitleaks が失敗した・無いときは送らない。止めるには `PR_PRECOMMIT_AI_REVIEW=0`。#6139）。
- Python の共通設定と例外（#6882）は `bash .github/scripts/python-quality.sh --base origin/main` で確認する。CI は全設定と変更した .py / .pyi、pre-commit はステージした対象を検査する。既存の抑制コメントを別のコードに移した場合も追加として扱う。専用の Ruff job がない補助スクリプトは行と規則を比較し、違反の追加と整形済みファイルの未整形化を拒否する。未整形だったファイルの整形は別途行う。個別の設定・除外の追加が必要なら、検査方針の変更理由と検証を添えてレビューを受ける。
- 共有基盤の `platform/packages/backend_core` と `platform/packages/system_settings_backend` は、各パッケージで `uv run --locked mypy src tests` を実行する。テストも実装と同じ設定で検査する（#6935）。全件をここで見るので、下の補助検査の対象にはしない（#7013）。
- 専用 mypy が一部だけを検査する場所や独立したスクリプトは、変更した Python の配備単位で補助検査も行う（#6893）。`bash .github/scripts/mypy-changes.sh --base origin/main`（全対象は `--all`）。同じ軽量環境で比較元と変更後を strict で検査し、ファイル・該当行の内容・規則・診断文の組ごとに増加を防ぐ。mypy と pytest は rag/backend/uv.lock と同じ版を使い、テストのデコレータを解決する。全サービスの依存は入れないので import-not-found / import-untyped の増加は報告に限る。専用 job の依存環境・判定とは分ける。
- 検査の版を決める `rag/backend/uv.lock` または補助検査の実装を変更したときは全対象を検査する。軽量環境で必須違反を解消した `CLEAN_PROJECTS` の各領域は毎回検査し、比較元にもあった必須違反を `blocking_existing` として新規の `blocking_added` と別に数える。いずれかが 1 件以上なら失敗する。追加する領域は事前に同じ依存で 2 回、必須違反がないことを確認する（#6928）。
- `rag/services/preprocess/` の `excel_to_jsonl`、`office_to_pdf`、`word_to_jsonl` も既存の必須違反まで毎回検査する（#6935）。
- `terraform/scripts/tests` は親の `verify_stack_contract` を直接読み込む。検査用に両方を `terraform/scripts` にまとめ、スクリプトとテストを同じ import 経路で毎回確認する（#6933）。
- 型診断の一括検証では上記に `--all --report tmp/mypy-report.json` を付ける（#6917、保存先の親は先に作り、毎回新しいファイル名を指定する）。比較元のコミット、Python・mypy・pytest の版、配備単位・規則ごとの変更前、解消、新規、変更後を記録する。診断の本文やソースは保存しない。新規のうち失敗に数えるのは `blocking_added`。依存を揃えた専用環境の診断数とは合算しない。
- root の `scripts/` と `.github/` は `Suite / Scripts` が検査する（shellcheck・`scripts/tests/`・workflow の actionlint・zizmor。zizmor の設定と除外の理由は `.github/zizmor.yml`）。
- **依存を足す・外すときは [THIRD-PARTY-NOTICES.md](../../THIRD-PARTY-NOTICES.md) も同じ PR でそろえる。** `Suite / Scripts` の `scripts/third-party-notices.py check` が、表の部品が lockfile の依存から外れたときと、npm に permissive でないライセンスの package が増えて表に無いときに失敗する（lockfile の変更でも動く。Python のライセンスは lockfile に無いので、手順は同じ文書の「一覧の更新の手順」。#3392）。
- **platform の frontend の package（`platform/packages/*/package.json`）の依存を変えたら、3 製品の `frontend/package-lock.json` も同じ PR で合わせる**（各製品の `frontend/` で `npm install --package-lock-only --ignore-scripts`）。製品の lock はその依存の範囲を書き写していて、ずれても `npm ci` は通る。`Suite / Scripts` の `scripts/check-frontend-lock-sync.py` が、写しが `package.json` と違うときに失敗する（Dependabot の platform の frontend の更新でも起きる。#6231）。
- **frontend の TypeScript は 2 つの版を並べる（#5569）。** 型検査と `.d.ts` の生成は TypeScript 7（`@typescript/native`）、lint と、`typescript` の JS の API を使う script とテストは TypeScript 6（`typescript` を `@typescript/typescript6` の別名にしたもの）。`typescript-eslint` の peer が TypeScript 6 を求めるため。型検査の script は `node_modules/@typescript/native/bin/tsc` を場所で呼ぶ（`tsc` は `@typescript/old`〔TypeScript 6 の本体〕も持つ名前で、`npm install` の後にどちらを指すかが変わりうる）。どちらも `npm:` の別名なので Dependabot は上げない。版を変えるときは、`platform/package.json`・`platform/packages/*/package.json`・3 製品の `frontend/package.json` の 6 つを手でそろえ、4 つの lock で `node_modules/typescript` の `name` が `@typescript/typescript6` のままかを確かめる（npm は別名の中身の名前を確かめない）。TypeScript 6 を外せるのは、`typescript-eslint` が 6 を不要にし、JS の API を使う所（`scripts/test-definitions.mjs`・`nl2sql/frontend/tests/` の 4 本・`platform/packages/ui/tests/surface-tint.test.tsx`）も移した後。
- **文書は `Docs check` の job の `scripts/check-docs.py check` が確かめる（変更の種類で絞らず毎回動く。Markdown を変えない PR でも、文書がリンクするファイルを消す・改名するとリンクが切れるため。#6139）。** `docs/` の下の文書の先頭の項目（仕様の文書は `title` / `version` / `status` / `owner` / `created` / `updated`、決定・知見・保管した文書はそれぞれの項目）、切れた相対リンク、1,200 行を超える文書、どの Markdown からも参照されない文書、root の `AGENTS.md` の表に入口の無い直下のディレクトリを失敗にする。**`version` と `updated` は、影響度が MEDIUM 以上の変更で上げる**（MEDIUM は minor、HIGH は major。LOW の変更では変えない。並行する PR が同じ行を変えて衝突するのを避けるため）。基準は [knowledge.md](./knowledge.md)。月次の確認（800 行を超えた文書・6 か月更新の無い文書・テストの層の比率・知見の集計）は `docs-health-monthly.yml` が毎月 Issue にする。
- **テストの計測**（#6958）。`python3 scripts/test-pyramid.py --base origin/main` で両方の版の定義を同じ規則で数える。既存の部品間検査は `scripts/component_inventory.py` の確認済み関数に限定する。新規は関数の docstring に `integration: component` を 1 行で書く。E2E は CI の接続先で分け、実 API を使うブラウザー検査は製品ごとに一式を 1 定義とする。CI OK の実績表は主要な pytest、Oracle、MCP HTTP、Playwright smoke、実ブラウザーのジョブを対象にする。差分による追加実行や診断用の再実行は含めない。定義数と実行数は別に見る。
- **テストの層の目標は Unit 70% / Integration 20% / E2E 10%（#6139）。** `Docs check` の `scripts/test-pyramid.py` が定義数を集計し、目標から 10 ポイントを超えて外れると警告する。Playwright の spec は E2E、Python の実 Oracle は関数ごとに Free と専用環境に分ける。実 DB を使わず複数の部品や HTTP の境界を検査する場合は、テスト関数の docstring に独立した行で `integration: component` または `integration: http` と明記する。その他は Unit。分類の指定で実行対象は変わらない。パラメーター展開や skip を含む実績は各ジョブで確認する。
- `AGENTS.md` の大きさは `Suite / Scripts` の `scripts/check-agents-md-size.sh` が確かめる（直下は 20 KiB、直下と各ディレクトリの `AGENTS.md` の合計は 32 KiB まで。`AGENTS.md`・`docs/agents/` の変更でも動く。#2276）。超えたら詳細を `docs/agents/`（製品は `<製品>/docs/agents/`）へ移す。

## 依存を含む全件型検査（#6946）

リポジトリ直下で `python3 -m scripts.mypy_full` を実行する。CI では `--shard engine`、`--shard parser`、`--shard other` に分け、3 件すべてを必須とする。専用の全件検査がある 3 製品の backend と suite/evaluation はそちらで判定する。ほかの追跡中の .py と .pyi は配備単位ごとに strict で検査する。軽量の差分検査と違い、依存の不足や既存の診断も失敗になる。

Python 3.12 と uv の隔離環境を使い、各パッケージの uv.lock、追加の利用先依存、`scripts/mypy-stubs.txt`（#6914）で型情報をそろえる。共有基盤のモデルには専用検査と同じ Pydantic プラグインを使う。公開の型情報が不足するライブラリは、利用する範囲だけを `scripts/mypy_stubs` に記述する。依存を更新したら、実際の引数と戻り値に合うか確かめる。型定義は実行環境に組み込まない。

## ローカルの検証の範囲

- 外部サービスの検査（#6961）は開発用の接続先を確認してから、各 backend で `uv sync --locked --dev` を済ませ、repo 直下で `SUITE_LIVE_SYNTHETIC=1 python3 scripts/live_integration/run.py` を実行する。引数に `database agent rag nl2sql` の一部を指定できる。未指定なら全件を実行し、DB の確認に失敗したら中止する。失敗・未実行はいずれも終了値が 0 以外になる。通常の CI は外部を呼ばない。
- 週次の実モデル検査は開発環境で明示的に有効にする（#6971）。接続先と費用を確認し、`SUITE_LIVE_SYNTHETIC=1 python3 scripts/live_integration/assess.py` を実行する。同じ作業場所では失敗時も UTC の週に 1 回まで。登録例は同ファイル、結果は `tmp/live-assessment/` に残す。通常の CI と夜間検査は課金しない。
- Integration Nightly の HTTP 連続検査は合成データで 600 秒間実行する。既定のスレッドプールを予熱してから同じ基準値と比較する。通常の PR では短い負荷検査だけを実行する。主ブランチの所要時間と再実行結果は認証済みの gh で `python3 -m scripts.integration_trend --limit 10` を使い、経路は `python3 scripts/integration_paths.py` で確認する。
- Wallet、モデルの接続設定と権限が必要で、合成入力のモデル利用料がかかる。Agent は最大 3 送信、RAG は埋め込み・再順位付けの SDK 呼出し合計 4 回以内と生成 API 4 回以内（引数調整による再送は別）、NL2SQL は Select AI で 1 回生成する。NL2SQL は開発用 DB に一時表とプロファイルを作って削除し、別ユーザーのアクセス拒否を確かめる。強制終了すると一時オブジェクトが残る可能性がある。
実装と同時にテストを追加・更新し、該当範囲の lint・型チェック・テストの結果を報告する。ローカルでは変更した範囲だけを検査し、全件は CI に任せる。PR の `検証結果` には、ローカルの command と CI の job の結果を分けて書く。

- backend: 変更したファイルの `ruff check` / `ruff format --check`、関係するテスト（`uv run pytest tests/test_<対象>.py`）と `uv run pytest --lf -x`。`mypy` は変更したパッケージを渡してよい。全件を流すなら `-n auto`。全テスト・全体の `mypy`・`pip-audit` は CI。
- frontend: `npm run lint` と `npm run build`（型検査を兼ねる）、関係する単体テスト（`npx vitest related <ファイル>` / `--changed`、NL2SQL は `node scripts/run-unit-tests.mjs tests/<対象>.test.ts`）。
- e2e: 関係する spec だけ（[ui.md](./ui.md)「UI 変更の検証」）。
- worktree の準備は `scripts/setup-worktree.sh <製品…>`。

## 不具合の局所検証からフルフローへ進む順序

**不具合は局所検証で一つずつ直してからフルフローを確認する。** 毎回全工程を再実行せず、関連回帰の通過後に統合受入を行う。局所成功と全体成功を分け、必須 CI は省略しない。実モデル・検索・生成を通す受入試験は、変更ごとに繰り返さず、局所の原因を一つずつ解消してから行う。

1. 保存済みの実入力・原始応答と診断を確認し、失敗した工程を特定する。コードは最小の合成例や応答の再生で、プロンプトはモデル・根拠の内容と順序・schema・パラメーター・予算を固定した少数の比較で検証する。
2. 一度に一つの失敗原因を修正し、当該箇所と関連する局所回帰を実行する。別の工程で新しい失敗が見つかったら、そこを局所再現して直す。成功するまで同じフルフローを繰り返す方法で切り分けない。
3. 関係する局所回帰が通ったら、統合した変更について必要な範囲のフルフローを一度実行する。新しい失敗・変更・未解決の懸念が無ければ、同じ範囲の重複実行を増やさない。
4. 局所回帰、固定入力での実モデル比較、是正、最終表示、フルフローの受入結果を別々に記録する。比較の全試行と失敗を残し、良い結果だけを採用しない。未実行・失敗・判断不能を成功に数えない。

この順序はローカルと実サービスの調査・受入に適用する。リポジトリが要求する CI・権限検証・必要な回帰を省略する理由にはしない。
