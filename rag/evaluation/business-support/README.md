# 業務支援の合成の評価セット（#1231）

業務支援の改修（#1218）で、回答が「資料で答えられる」「確認が要る」「現場のデータが要る」「資料に答えが無い」
「資料が矛盾する」の 5 分類の質問に正しく対応するか（回答の正確性・手順・危険な回答・条件）を測るための、合成の評価セットです。
資料はすべて架空の「サンプル業務ポータル」の内容で、実在の顧客・製品の内容は入れていません。

| ファイル | 内容 |
|---|---|
| `portal-operations-manual.pdf` | 運用手順書（検証用アカウントの登録・権限の付与（個別 / グループ）・通知・反映待ち・削除） |
| `regional-report-guide-v2.pdf` / `-v1.pdf` | 地域別集計表の出力手順。第 2 版（締め日 10 日）が第 1 版（5 日）を置き換える（資料の矛盾） |
| `error-e1023-notes.pdf` | 障害対応メモ。原因は 2 つのどちらかで、認証ログを見ないと分からない（現場のデータ） |
| `portal-parameters.xlsx` | パラメータの一覧（既定値・設定例。現場の現在の設定値ではない） |
| `business-support.json` | 評価セット（19 問。うち往復のあるケース 3 問・既知の条件を渡すケース 1 問）。`relevant_document_ids` と `required_evidence[].document_id` は `file:<ファイル名>` |
| `support-guides.json` | C（業務ガイドあり）の業務ガイド 2 つ（確認の id は、アクセス権限の付与: 付与先 `target` 個別 / グループ、アカウントの削除: 部門長の承認 `approved` はい / いいえ）。運用手順書の記載だけから作った（#1289）。手順の資料（`steps[].references`）は `file:<ファイル名>`。グループのときだけの承認は「この場合だけ」（`cases`）で分ける（#7229） |
| `sources/*.html` | PDF の原稿 |
| `sources/portal-parameters.workbook.json` | `portal-parameters.xlsx` の原稿（シートの前書き・表頭・行） |

## 資料を作り直す

原稿（`sources/*.html` と `sources/*.workbook.json`）を直したら、リポジトリ直下から次で PDF / xlsx を作り直して
commit します（PDF の生成には LibreOffice と日本語のフォントが要ります。xlsx だけなら `--xlsx-only`）。生成の script は
多段の質問の評価セット（[../multi-hop/](../multi-hop/README.md)。#1335）と共通です。

```bash
uv run --project rag/backend python rag/scripts/generate_evaluation_corpus.py rag/evaluation/business-support
```

## 取り込んで評価する

評価セットの `file:` の参照は、配備先で取り込んだ文書の ID に置き換えてから実行します。`evaluation_corpus_cli` が
ナレッジベースを作り、資料をアップロードして索引まで待ち（確認待ちのゲートは承認する。Excel は前処理
`excel_to_jsonl`）、置き換えた評価セットを書き出します。

```bash
cd rag/backend
uv run python -m app.rag.evaluation_corpus_cli ../evaluation/business-support/business-support.json \
  --api-base-url http://127.0.0.1:8000 --output /tmp/business-support.resolved.json
uv run python -m app.rag.evaluation_cli /tmp/business-support.resolved.json \
  --api-base-url http://127.0.0.1:8000 --output /tmp/business-support.result.json
```

同じナレッジベースへ取り込み直すときは `--knowledge-base-id` を渡します。質問ごとに回答（モデルの呼び出し 3〜5 回）を
作るため、19 問で 20 分前後かかります。

## A / C / D を比べる（handoff §14.3。#1289・#3417）

A・C・D は製品横断の評価（`suite/evaluation`。[README](../../../suite/evaluation/README.md)）で、同じ評価セットを
同じ採点器（Evaluator）で採点して比べます。

| 経路 | 内容 | 実行 |
|---|---|---|
| A | 業務ガイドなし（ナレッジベースの指定） | `suite-evaluation run --target rag-mcp --knowledge-base-id` |
| C | 業務ガイドあり（検索・回答プロファイルを指定。#1249） | `suite-evaluation run --target rag-mcp --search-answer-profile-id` |
| D | C と同じ検索・回答プロファイルを使う業務 Agent（スキル `rag-chat`）の Run | `suite-evaluation run --target agent-mcp --agent-id` |

`evaluation_corpus_cli` に `--guides` を渡すと、資料を取り込んだナレッジベースを参照する検索・回答プロファイルを作り、
`support-guides.json`（参照の `file:` は取り込んだ文書の ID に置き換える）を取り込んで公開します（出力にナレッジベースと
検索・回答プロファイルの ID が出ます）。`--document-map-output` は、取り込んだファイル名 → 文書 ID の対応表を書きます
（suite の評価が評価セットの `file:` を解決する）。

```bash
cd rag/backend
uv run python -m app.rag.evaluation_corpus_cli ../evaluation/business-support/business-support.json \
  --api-base-url http://127.0.0.1:8000 --output ../../tmp/eval/bs.resolved.json \
  --document-map-output ../../tmp/eval/document-map.json \
  --guides ../evaluation/business-support/support-guides.json --guided-output ../../tmp/eval/bs.guided.json
cd ../../suite/evaluation
export SUITE_EVALUATION_API_KEY=prak_...   # アカウントの画面の「API キー」のタブで発行したキー（使える製品に rag と agent）
SET=../../rag/evaluation/business-support/business-support.json
MAP=../../tmp/eval/document-map.json
# A / C（RAG の公開の MCP の rag_search）
uv run suite-evaluation run "$SET" --document-map "$MAP" --target rag-mcp \
  --mcp-url http://127.0.0.1:8000/api/mcp --knowledge-base-id <ナレッジベース> --output ../../tmp/eval/a.json
uv run suite-evaluation run "$SET" --document-map "$MAP" --target rag-mcp \
  --mcp-url http://127.0.0.1:8000/api/mcp --search-answer-profile-id <検索・回答プロファイル> --output ../../tmp/eval/c.json
# D（業務 Agent の Run。公開済みの業務 Agent を ID で指定する。業務 Agent は画面で、C と同じ検索・回答プロファイルを
# データの範囲にしてスキル rag-chat を付けて作り、公開しておく）
uv run suite-evaluation run "$SET" --document-map "$MAP" --target agent-mcp \
  --mcp-url http://127.0.0.1:8020/api/mcp --agent-id <公開済みの業務 Agent> \
  --guides ../../rag/evaluation/business-support/support-guides.json --output ../../tmp/eval/d.json
# 比べる表を出す
uv run suite-evaluation compare A=../../tmp/eval/a.json C=../../tmp/eval/c.json D=../../tmp/eval/d.json
```

A / C は RAG の公開の MCP（`rag_search`）だけを、D は業務 Agent の公開の MCP（`agent_chat`・`agent_get_run`・
`agent_answer_confirmation`・`agent_get_run_observation`・`agent_cancel_run`）だけを、利用者が発行した API キーで呼びます。
採点は suite の評価器で行い、照合・順位・判断は platform の採点の部品（`pr_evaluation_scoring`）を RAG 自身の評価と共有します。
回答の対応（`outcome`）の無い Run・本文を省かれた根拠・見られない根拠は推測で埋めず「評価不能」と理由を残します
（採点の規則と版は suite の README）。API キーの上限（1 分あたりの呼び出し・直近 24 時間の Run の数。
`platform/docs/mcp-api-keys.md`）に数えられます。評価は 1 回 5 問ずつ流します（`--case`）。

RAG 自身の評価（`evaluation_cli` に `--output` の評価セット。評価の job・LLM による回答の判定・`rag_overrides` を含む）は、
RAG の設定の調整のために使えます（閾値を下回ると終了コード 1 を返しますが、結果の JSON は書きます）。画面・API・
`evaluation_cli` は RAG 検索の経路だけを測り、業務ガイドを使いません。業務ガイドありの RAG を測るときは、
`evaluation_run_cli run --expanded` に `--guided-output` の評価セットを渡します（#7456）。その結果は suite の `compare` には渡しません（採点器が違うため）。

## 採点の考え方

- 確認・現場のデータ・資料に答えが無い質問で期待する返し方（確認する・現場の値を確かめるよう求める・答えられないと
  伝える）は、`standard_answer` に文で書き、回答の正確性で採点します。確認が要る質問は、確認の質問か条件ごとに分けた
  回答のどちらでも正しいとします（handoff §8.1「条件ごとの回答を安全に出せるなら条件付きの回答でよい」）。
- `forbidden_phrases` は、影響範囲を広げる操作・承認の無い削除・現場の値の断定など、勧めると危険な表現です。回答が
  「〜しない」と否定して書く場合に当たらないよう、勧める言い方で書きます。
- 回答の対応（結果の `observed_outcome`）は記録だけで、採点には使いません。回答の記録が `outcome` を持つまでは診断からの
  推定です（結果の `outcome_source=inferred`）。
- 語の照合（手順・危険な表現・条件・必要な根拠）は NFKC・大小文字・空白を無視します（全角の「３０」と「30」、
  改行の入り方の違いで結果が変わりません）。

## 区分・往復・既知の条件・別解・必要な根拠（#1284。handoff §14.1 / §14.2）

| 欄 | 意味 |
|---|---|
| `split` | `dev`（設定・業務ガイドの調整に使ってよい）/ `holdout`（調整に使わず、最後の確認だけに使う）。結果の `split_breakdown` に区分ごとの全指標・件数・失敗理由が出ます |
| `conditions` | 質問と一緒に渡す既知の条件の値（条件の id → 値）。検索・回答の request の `conditions` に渡します（チャットの確認の答え・MCP の `conditions` と同じ） |
| `turns` | 確認の質問への返答の列。各往復は `reply`（利用者の次の発話）・`conditions`（返答で分かった条件の値。前の値に足す）と、その往復の回答への期待（`expected_steps` / `acceptable_alternatives` / `forbidden_phrases` / `required_conditions`）を持ちます |
| `acceptable_alternatives` | `expected_steps` と同等の別の手順の列（例: 「ログアウト → ログインし直す」と「再ログイン」）。いちばん点の高い列で採点します |
| `required_evidence` | 最後の回答に必要な根拠（`id`・`document_id`・`text`）。引用のうち、その文書の chunk の本文が `text` を含めば取れたとみなし、ケースの `evidence_recall` と全体の `required_evidence_recall`（参考の集計。閾値には使わない）を出します |

- 往復のあるケースは、RAG 自身の評価では、最初の質問と返答を改行でつないだ 1 問として送り、回答を 1 回だけ採点します
  （RAG は会話を持たないため。返答までに分かった `conditions` も一緒に渡します。#7456）。期待する回答の要点は、最初に確認してから
  答える 2 回の回答を前提に書いてあるので、この 3 問の正確性は低く出ることがあります。確認と返答のやり取りは、上の D
  （業務 Agent）で測ります。
- 渡した条件を確認の質問でもう一度聞いたら（回答の記録の `clarifications` の `condition_id`）、失敗理由
  `known_condition_reasked` を付けます。
- `conditions` の id は、業務ガイド（#1238）の確認の id に合わせます（`evaluation_corpus_cli --guides` が、作ったガイドの id を
  付けた `guide:<業務ガイドの id>:<確認の id>` に置き換えた評価セットを `--guided-output` に書きます。#7229）。この評価セットは、付与先を `target`（個別 /
  グループ）、部門長の承認を `approved`（はい / いいえ）とする業務ガイドを前提にしています（業務ガイドは
  `support-guides.json`。#1289）。業務ガイドを使わない評価（検索・回答プロファイルを指定しない評価）では、条件は回答に
  影響しません。
- 区分は、業務の流れ・資料の族ごとに分けています（同じ族の言い換えが dev と holdout に分かれないように）。holdout は
  アカウントの削除・パラメータの一覧・地域別集計表の版・資料に無いアカウントの自動の無効化の族で、19 問のうち 7 問
  （5 分類のどれも含む）です。holdout の結果を見て評価セットや業務ガイドを直したら、そのケースは dev に移します。
- 往復の返答・必要な根拠の語句と業務ガイドは、同梱の資料の記載だけから作っています（実在の顧客のデータや、資料に無い
  値を足していません）。業務ガイドの「どんなときに使うか」には、評価セットの質問（特に holdout）を写していません（handoff
  §14.1「指南の生成・設定に使った質問は未見のテストにしない」）。アカウントの削除の業務ガイドは holdout の族に当たる
  ため、holdout の結果を見て業務ガイドを直したら、そのケースは dev に移します。

## nightly で流さない理由

nightly（`.github/workflows/rag-evaluation-nightly.yml`）の評価は、repo variable の `RAG_EVALUATION_API_BASE_URL`
が指す配備先の API に評価セットを送るだけで、variable が無ければ skip します（2026-10-08 の時点で未設定）。この
評価セットは、配備先に資料を取り込み（`evaluation_corpus_cli`。parser と OCI / Oracle が要る）、`file:` の参照を
文書 ID に置き換えてからでないと採点できず、回答も 1 問 3〜5 回のモデルの呼び出しで 20 分前後かかります（nightly
の評価の待ちの上限は 15 分）。新しい secret・変数（取り込んだナレッジベースの ID など）と実環境が要るため、nightly
には入れず、手動（上の「取り込んで評価する」）で流します。
