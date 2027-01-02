---
title: "外部の MCP クライアントから RAG / NL2SQL / Agent を使う（API キー・OAuth）"
version: 2.1.0
status: approved
owner: platform
created: 2026-10-14
updated: 2027-01-02
---

# 外部の MCP クライアントから RAG / NL2SQL / Agent を使う（API キー・OAuth）

RAG（非構造化データ）・NL2SQL（構造化データ）・Agent（業務 Agent へのチャット）は、標準の MCP（Streamable HTTP の `POST /api/mcp`。`initialize` / `tools/list` / `tools/call`）を公開している。Claude Code・Codex・Cursor などの外部の MCP クライアントは、利用者が自分で発行した **API キー** で接続する（#1805・#1874）。会社の認可サーバーがあれば、**OAuth 2.1** のサインインでも接続できる（下の「OAuth」。#6022）。

- RAG / NL2SQL: 資料の検索・業務データの照会のツール（契約は `platform/contracts/mcp/rag-tools.json` / `nl2sql-tools.json`）。
- Agent: 業務 Agent を「専門家」として呼ぶチャットのツール（`agent_list` / `agent_chat` / `agent_get_run` / `agent_answer_confirmation` / `agent_cancel_run` / `agent_get_run_observation` / `agent_skill_export`。契約は `platform/contracts/mcp/agent-tools.json`）。下の「Agent のツール」。

## 接続先

| 製品 | URL（1 台の Compute に配備した Suite） | 開発の dev server |
|---|---|---|
| RAG | `https://<host>[:<https_port>]/rag/api/mcp` | `http://localhost:8000/api/mcp` |
| NL2SQL | `https://<host>[:<https_port>]/nl2sql/api/mcp` | `http://localhost:8010/api/mcp` |
| Agent | `https://<host>[:<https_port>]/agent/api/mcp` | `http://localhost:8020/api/mcp` |

- 配備では Nginx の `/<製品>/api/` の location が backend へ転送する（`platform/deploy/suite-nginx.sh`。`Authorization` ヘッダーはそのまま渡る）。RAG の `mcp` は LLM を待つため長い待ち時間の location に入っている。
- HTTPS は既定で Suite の自作の CA で署名している。クライアントの OS / ランタイムに CA 証明書（`https://<host>/platform/ca.crt`）を信頼させるか、正規の証明書に替える（`terraform/README.md`）。
- 画面の「API キー」の「接続先」に、製品ごとに **この画面の URL**（今開いている環境。Suite の配備では 3 製品、開発の dev server では開いている製品だけ）と **公開の URL（OCI）** を出す（同じなら 1 行。どちらもコピーできる。#1870）。
- 公開の URL は `platform/.env` の `PLATFORM_PUBLIC_BASE_URL`（例 `https://203.0.113.10` / `https://203.0.113.10:8443`）+ `/<製品>/api/mcp`。OCI の配備では `platform/deploy/suite-init.sh` が、証明書と同じ決め方の公開 IP（無ければ private IP）と公開の port から書く（[terraform/README.md](../../terraform/README.md)「HTTPS」）。backend は自分のキーの一覧（`GET /api/account/api-keys`）の `public_base_url` で返す（`scheme://host[:port]` 以外の値は空として扱う）。空なら画面はこの画面の URL だけを出す。
- https の URL のとき、画面は自作の CA の証明書（`https://<host>/platform/ca.crt`）と、MCP クライアントに信頼させる設定（Claude Code は `NODE_EXTRA_CA_CERTS`）を添える。画面の「Claude Code の登録の例」は下の例と同じ形で、公開の URL があればその URL で書く。

### CA を足せないクライアント（Oracle AI Data Platform の Remote MCP server など。#6023）

マネージド・サービスの中で動く MCP クライアントは、自作の CA を信頼させられず、`CERTIFICATE_VERIFY_FAILED`（`unable to get local issuer certificate`）で接続できない。Oracle AI Data Platform（AIDP）の Agent の **Remote MCP server** は、URL が IP アドレスだと通信を出さずに時間切れになるため、**ホスト名** も要る。正規の証明書に替えられないときは、OCI API Gateway を Suite の前に置く（Gateway の既定のホスト名には、OCI が管理する公開の CA の証明書が付く）。

```text
MCP クライアント ─ https://<gateway のホスト名>/suite/<製品>/api/mcp（公開の CA の証明書）
  → OCI API Gateway（PUBLIC。Suite の Compute と同じ VCN のサブネット）
  → https://<Suite の private IP>/<製品>/api/mcp（自作の CA。この区間だけ証明書の確認を外す）
```

- Terraform の stack で作る（`deploy_mcp_gateway = true`。route は配備した製品の `/<製品>/api/mcp` だけ）。要る IAM policy・セキュリティ・リストの規則（送信元 → Gateway の 443、Gateway のサブネット → Compute の公開の port）・入力は [terraform/README.md](../../terraform/README.md)「MCP の入口の API Gateway」。stack を使わずに作るときも同じ形にする（backend は `HTTP_BACKEND`・`isSslVerifyDisabled: true`・`readTimeoutInSeconds` 300。`Authorization` ヘッダーはそのまま Suite へ渡る）。
- URL は output の `mcp_gateway_urls`（`https://<gateway のホスト名>/suite/<製品>/api/mcp`）。
- 応答の待ちは 300 秒まで（API Gateway の上限）。ただし **AIDP の Remote MCP server はツールの呼び出しを約 30 秒で打ち切る**（2026-11 に確認。`nl2sql_query` が 38 秒かかった呼び出しは AIDP の側で時間切れになり、PR の側では完了していた）。長くかかるツールは `wait_seconds` を 20 前後にし、続きを読むツールで受ける（`nl2sql_query` → `nl2sql_get_job`、`agent_chat` → `agent_get_run`）。AIDP の Agent の指示に書いておくとよい。
- Agent の実行が作ったファイルの URL（`files[].download_url`。#6484・#6486）は、MCP の入口の `GET /agent/api/mcp?file=<20 文字の ID>` なので、Gateway の同じ route で届く。Gateway 経由で呼ぶと、URL のホストは Gateway になる（stack の route が転送のときに header `X-Prs-Mcp-Public-Url` で Gateway の公開の URL を付ける。stack を使わずに作るときも、route の request policy で同じ header を上書きで付ける）。Compute へ直接呼ぶと `PLATFORM_PUBLIC_BASE_URL` のホストになる。URL はそのまま使い、取れない（404・410）ときは `agent_get_run` で取り直す。
- RAG に登録済みの Excel・CSV の原本の URL（`rag_get_document_file` の `download_url`。#7268）も、同じ形の `GET /rag/api/mcp?file=<署名つきのトークン>`。有効期限は 5 分で、取るたびに、キーの利用者の今の権限・文書の版・キーの失効を確かめ直す。トークンを持つ人は期限まで取れるので、URL を保存・共有しない。
- キーは用途を絞って発行する（使える製品と有効期限。1 つのキーで RAG・NL2SQL・Agent を呼ぶなら、使える製品に 3 つとも入れる。発行の後に使える製品は変えられない）。AIDP の Remote MCP server は Bearer トークンを Agent の定義に平文で持ち（Workbench の REST API で読める）、Playground・Deploy では `sessionvariables.cred.mcp.<ツール名>.bearer` のセッション変数でも受け取る。使い終わったら Suite の側でキーを消す。

AIDP の Agent での設定（Agent Flow の画面）:

1. Agent の **Tools** に **Remote MCP server** を置き、URL に `mcp_gateway_urls` の製品の URL、Authentication に **Bearer Token**（API キー）を入れて **Connect** する。送り先のホスト名の確認が出たら、Gateway のホスト名であることを確かめて続ける。
2. 読み込まれたツールを選び（**Add all** など）、Agent から線でつなぐ。製品ごとに 1 つずつ置く（RAG・NL2SQL・Agent）。
3. Playground を開くと、ツールごとに `sessionvariables.cred.mcp.<ツール名>.bearer` を求められる。同じキーを入れる（入力欄から Credential store の項目も選べる。新しいセッションのたびに求められる）。
4. Connect が「Could not connect to MCP server」で失敗したら、ブラウザーの開発者ツールで AIDP の `tools/actions/test` の応答を見る（PR の 401 ならキーの誤り、`CERTIFICATE_VERIFY_FAILED` なら証明書）。

確認: キーなしで Gateway の URL に `initialize` を送ると Suite の 401（`SECURITY_AUTHENTICATION_REQUIRED`）が返り、キーを付けると `tools/list` が返る（2026-11 に OCI の大阪リージョンで、stack で作った Gateway を通して、AIDP の 1 つの Agent から RAG・NL2SQL・Agent の 3 つの Remote MCP server を読み込み、`agent_chat`〔業務 Agent が RAG を使う〕と `nl2sql_query` → `nl2sql_get_job` の答えが返ることを確認）。

## API キー

- **各利用者が自分で発行する**: 画面の左下のアカウントの欄（名前・ロール）を押して開くメニューの「アカウント」から移る、アカウントの画面の「API キー」のタブ（`/account?tab=api-keys`。#1873）。名前（用途。例「会社の PC の Claude Code」）・使える製品（RAG / NL2SQL / Agent。既定は 3 つとも）・有効期限（30 / 90 / 365 日・無期限）を選ぶ。メニュー権限は要らない。1 人 10 件まで。
- 秘密（`prak_<id>_<秘密>`）は **発行の直後に 1 回だけ** 表示する（「保管しました」か、そのキーの削除で閉じる。#7675）。DB には SHA-256 だけを保存する（表 `PLATFORM_API_KEYS`）。
- キーは **発行した利用者として動く**。呼び先は認証のたびに利用者の現在のロールから権限とデータの範囲（検索・回答プロファイル・ナレッジベース・業務プロファイル・Deep Data Security）を組み立てる。ツールの一覧（`tools/list`）も利用者の権限で決まる。
- 利用者が無効化・削除されたら、そのキーは使えない（削除ではキーも消える）。初回のパスワード変更が済んでいない利用者のキーも使えない。
- 削除: 自分のキーはアカウントの画面の「API キー」のタブから、全員のキーは「ユーザーとロール」→「API キー」（メニュー権限 `menu.security_api_keys`）から（画面の操作の名前は「削除」。#1873）。削除するとキーはすぐに使えなくなり、元に戻せない（監査に残す）。
- キーは **MCP の入口（`POST /api/mcp`）だけ** で使える。画面用の API（Cookie / CSRF）に付けると 401（`SECURITY_API_KEY_NOT_ALLOWED`）。
- **使える業務 Agent を絞れる**（最小権限。#1874）: Agent の画面で発行するとき「すべての業務 Agent」か「選んだ業務 Agent だけ」を選ぶ（共通の表の `RESOURCE_SCOPES` に `{"agent": [<業務 Agent の ID>…]}`）。範囲の外の業務 Agent は一覧に出ず、呼ぶと 403（`AGENT_OUT_OF_KEY_SCOPE`）。キーは利用者の権限を広げない（「利用者が使える業務 Agent ∩ キーの範囲」）。RAG / NL2SQL の画面で発行したキーは、Agent ではすべての業務 Agent。RAG / NL2SQL の対象（プロファイル）の範囲はまだ持たない。
- **呼び出しの上限**（乱用・誤用の防止。#1874）: キーごとに 1 分あたりの呼び出しの回数（`PLATFORM_API_KEY_CALLS_PER_MINUTE`。既定 60。3 製品の MCP。backend のプロセスごとに数える）と、直近 24 時間に Agent の MCP で作れる Run の数（`PLATFORM_API_KEY_RUNS_PER_DAY`。既定 200）。0 は上限なし。NL2SQL の `nl2sql_query`（SQL の実行）も回数の上限で抑える。
- **監査**: Agent の MCP から作った Run は、キーの ID と名前を Run に残す（実行履歴・監査に「MCP（キーの名前）」）。

## 応答

| 状況 | status | `error_code` |
|---|---|---|
| キーなし | 401 | `SECURITY_AUTHENTICATION_REQUIRED` 等（サービストークンとして検証） |
| 誤り・失効済み・期限切れ | 401 | `SECURITY_API_KEY_INVALID` |
| 使える製品にこの製品が無い | 403 | `SECURITY_API_KEY_PRODUCT_FORBIDDEN` |
| 利用者が無効・初回パスワード変更待ち | 403 | `SECURITY_PERMISSION_DENIED` |
| MCP 以外の API にキーを付けた | 401 | `SECURITY_API_KEY_NOT_ALLOWED` |
| ツールの権限が無い | 200（`isError: true`） | `structuredContent.error_code` = `MCP_TOOL_FORBIDDEN` |
| 1 分あたりの呼び出しの回数を超えた | 429（`Retry-After`） | `SECURITY_API_KEY_RATE_LIMITED` |
| Agent: 範囲の外の業務 Agent | 200（`isError: true`） | `AGENT_OUT_OF_KEY_SCOPE`（`status` 403） |
| Agent: 直近 24 時間の Run の数を超えた | 200（`isError: true`） | `API_KEY_RUN_LIMIT`（`status` 429・`details.retry_after_seconds`） |

## Agent のツール

| ツール | 何をするか |
|---|---|
| `agent_list` | 使える業務 Agent（ID・名前・説明・使うスキル）。質問に合う業務 Agent を選ぶ |
| `agent_chat` | 業務 Agent に質問する（`thread_id` で会話を続ける）。`wait_seconds`（既定 50 秒、最大 300 秒）まで回答を待ち、終わらなければ `in_progress=true` と `run_id` を返す |
| `agent_get_run` | Run の状態・回答の対応（`outcome`。RAG の回答のツール〔`rag_chat`・`rag_search`〕と同じ語彙。完了した Run だけ）・回答・根拠（`sources`。RAG の `document_id` / `chunk_id` と引用の印 `cited`。今の権限で見られない根拠は除いて数を `withheld_evidence_count` に。#3240。本文は既定で全文で、応答の予算に入らない根拠は `text_omitted`、1 件の上限を超える根拠は境界で切って `truncated`・`next_offset`。#3321）・回答前の確認（`confirmation`）・使ったツール・実行が作ったファイルの一覧（`files`。名前・形式・大きさと、ファイルを取る短い URL `download_url`・期限 `expires_at`。URL は書き換えずに、認証の header・Cookie なしで `GET` する。期限は既定 15 分で、取れない〔404・410〕ときは `agent_get_run` で取り直す。#5837・#6484・#6486）。まだ終わっていなければ `wait_seconds`（既定 30 秒）まで待つ。出力は `agent_chat` / `agent_answer_confirmation` と同じ形（`schema_version` 8） |
| `agent_answer_confirmation` | 回答前の確認に答える（`action=answer` で確認事項ごとに選択肢の ID か自由入力）か、確認せずに回答させる（`action=skip`） |
| `agent_cancel_run` | 実行（`run_id`）を止める（承認・回答前の確認の待ちも閉じる）。冪等で、終わった Run はエラーにせず `result`（`cancelled` / `already_cancelled` / `already_finished`）と取消の後の `status` を返す。止められるのは画面の取消と同じ人（実行した利用者・会話の持ち主・system_admin）。Run を作らないので直近 24 時間の Run の数に数えない（#3240） |
| `agent_get_run_observation` | 評価・監査の機械が読む実行（`run_id`）の観測（#3240）。Run の情報（業務 Agent の公開の版 `agent_version`・`trace_id`・`created_at` / `finished_at`）、モデルの利用量（`usage`。OpenTelemetry の `gen_ai.usage.*` の名前）、ツールの呼び出しの経過（`tool_calls`。状態・失敗の分類 `error_code`・根拠の数・旧版も検索したか `include_superseded`・NL2SQL の状態と行の数だけ。引数・SQL・行・エラーの文は出さない）、調べた根拠の全件（`evidence`。読み取りのツールで読んだ chunk を含み、初めて現れた順 `rank`・RAG の検索の順位 `retrieval_rank`・引用 `cited` / `answer_use`・RAG と同じ名前の場所 `locator`）。根拠の本文は生成に渡した本文そのもの（切らない）で、件数（`limit`。既定 20・最大 100）と 1 ページの合計の予算でページに分け（続きは `next_cursor` を `cursor` に渡す）、1 件で予算を超える根拠は本文を省いて `text_omitted`（`rag_read_source` で読む）。根拠は呼ぶたびに今の権限で確かめ直し、見られない根拠は除いて数を `withheld_evidence_count` に返す。読めるのは `agent_get_run` と同じ人 |
| `agent_skill_export` | 使える業務 Agent が使うスキルを Agent Skills の形（`SKILL.md` と `references/` のファイル。元のフォルダに許諾のファイル `LICENSE.txt`・`NOTICE` があればそれも）で返す。`name` のフォルダに置くと外部の Agent でも使える |

- 業務 Agent は画面のチャットと同じく、公開中の版で RAG / NL2SQL などを調べて答える。会話（`thread_id`）は画面のチャットの会話と同じで、作った利用者だけが続けられる。
- MCP から作った Run は、**承認の要るツールを呼ばない**（自動実行と同じ。承認する人が画面にいるとは限らないため）。業務 Agent は使えなかったツールを「確かめられなかった点」として答え、`skipped_approval_tools` に出す。
- `agent_chat` の既定の待ち時間（50 秒）は、Claude Code の HTTP の 1 要求の最初の応答までのタイマー（60 秒）より短い。長くかかる質問は `agent_get_run` で続きを読むか、`MCP_TOOL_TIMEOUT` を延ばして（60000 より大きくすると、このタイマーも延びる）`wait_seconds` を大きくする。

## 例

### Claude Code

```bash
export PR_API_KEY='prak_...'
claude mcp add --scope user --transport http rag https://<host>/rag/api/mcp \
  --header 'Authorization: Bearer ${PR_API_KEY}'
claude mcp add --scope user --transport http nl2sql https://<host>/nl2sql/api/mcp \
  --header 'Authorization: Bearer ${PR_API_KEY}'
claude mcp add --scope user --transport http agent https://<host>/agent/api/mcp \
  --header 'Authorization: Bearer ${PR_API_KEY}'
export MCP_TOOL_TIMEOUT=1260000
curl -sk https://<host>/platform/ca.crt -o ~/production-ready-ca.crt
export NODE_EXTRA_CA_CERTS=~/production-ready-ca.crt
claude
```

- `PR_API_KEY` に発行したキーを入れる（repo や共有の設定に書かない）。`claude mcp list` で `rag`・`nl2sql`・`agent` が Connected になることを確かめられる。
- コピーするコードの行末に `#` のコメントを書かない（zsh に貼るとエラーになる）。
- `curl` と `NODE_EXTRA_CA_CERTS` の 2 行は https の URL のとき（自作の CA の証明書を保存して信頼させる。`-k` は信頼する前の自作の CA を取得するため。正規の証明書に替えた環境では要らない）。
- `export` はそのシェルだけで有効。次回も使うなら、シェルの起動ファイルか `~/.claude/settings.json` の `env`（パスは絶対パス）に置く。
- MCP サーバーの名前は `rag` / `nl2sql` / `agent` にする（組み込みのスキルは `rag` / `nl2sql` を使う。`agent` は業務 Agent を呼ぶためのもの）。
- `MCP_TOOL_TIMEOUT` の全体の既定は `100000000` ミリ秒（約 28 時間）。60 秒なのは HTTP の 1 要求の最初の応答までのタイマーで、`MCP_TOOL_TIMEOUT` を 60000 より大きくするとこのタイマーも延びる。SSE の進み具合があれば、既定でも 60 秒では切れない。`MCP_TOOL_TIMEOUT` は進み具合では延びない固定の上限。
- 長くかかるツール（RAG の `rag_chat`・`rag_search`。ツールの処理の全体をサーバーの上限（設定で最大 1200 秒）で終える）の待ち時間は 1260 秒を推奨する（配備の Nginx の待ち時間と同じ。Agent の `agent_chat` は `wait_seconds`〔最大 300 秒〕で返るので、この値で足りる）。client が `_meta.progressToken` と `Accept: text/event-stream` を付けると、3 製品の MCP（共通の `pr_backend_core.mcp`）は 10 秒ごとに進み具合（`notifications/progress`）を送る（#1864。詳細は [skills/README.md](../../skills/README.md)「長くかかるツール」）。
- `--header` は単引用符で渡す。設定（`~/.claude.json`）にはキーの値ではなく `${PR_API_KEY}` が保存され、Claude Code が起動のたびに環境変数から展開する。
- スキルの入れ方・`claude -p` の許可（`--allowedTools "Skill,mcp__rag,mcp__nl2sql"`）・設定の JSON・つまずく所は [skills/README.md](../../skills/README.md)。

### Codex

```bash
codex mcp add rag --url https://<host>/rag/api/mcp --bearer-token-env-var PR_API_KEY
codex mcp add nl2sql --url https://<host>/nl2sql/api/mcp --bearer-token-env-var PR_API_KEY
codex mcp add agent --url https://<host>/agent/api/mcp --bearer-token-env-var PR_API_KEY
```

### curl

```bash
URL=https://<host>/rag/api/mcp
H=(-H "Authorization: Bearer ${PR_API_KEY}" -H 'Content-Type: application/json')
curl -sS "${H[@]}" "$URL" -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18"}}'
curl -sS "${H[@]}" "$URL" -d '{"jsonrpc":"2.0","id":2,"method":"tools/list","params":{}}'
curl -sS "${H[@]}" "$URL" -d '{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"rag_list_search_answer_profiles","arguments":{"limit":10}}}'
```

NL2SQL の読み取りのツールの例は `nl2sql_list_profiles`、Agent は `agent_list`。

## OAuth

会社の認可サーバー（OpenID Connect に従うもの。OCI IAM の Identity Domains・Keycloak など）が発行した access token でも、3 製品の `POST /api/mcp` を呼べる（[D-6022](../../docs/decisions/D-6022-mcp-oauth-external-provider.md)）。Suite は token を発行しない。既定は無効で、API キーとサービストークンの動きは変わらない。

### 設定（`platform/.env`。変えたら 3 製品の backend を再起動する）

| 変数 | 意味 |
|---|---|
| `PLATFORM_MCP_OAUTH_ISSUER` | 認可サーバーの発行元の URL。空なら無効。https だけ（`localhost` は http も可）。`<発行元>/.well-known/openid-configuration` から公開鍵の場所を読む |
| `PLATFORM_MCP_OAUTH_TOKEN_ISSUER` | token の発行元（`iss`）が上の URL と違う認可サーバーだけに書く。token の `iss` の値を、末尾の `/` までそのまま写す。空なら上の URL と同じ |
| `PLATFORM_MCP_OAUTH_USER_CLAIM` | token のどの項目を **ログインユーザー ID** と突き合わせるか（既定 `preferred_username`） |
| `PLATFORM_MCP_OAUTH_AUDIENCES` | 認める宛先（`aud`）を足すとき、`<製品>=<宛先>` をカンマ区切りで書く。例 `rag=https://<gateway>/suite/rag/api/mcp,nl2sql=<認可サーバーで決めた名前>` |

- `PLATFORM_PUBLIC_BASE_URL` があれば、その `/<製品>/api/mcp` は書かなくても認める。宛先は製品ごとに確かめるので、RAG 宛ての token で NL2SQL は呼べない。
- backend から認可サーバーへ https で届く必要がある。自作の CA の認可サーバーは、OS の CA に足す。

### 認可サーバーの側の準備

1. MCP クライアントごとにクライアントを登録する（認可コード + PKCE の S256）。クライアントの自動の登録を使うかは、認可サーバーの設定で決める。
2. access token の `aud` に、上の宛先が入るようにする。Keycloak は Audience の mapper の **Included Custom Audience** に MCP の URL を書く。
3. `PLATFORM_MCP_OAUTH_USER_CLAIM` の項目に、Suite のログインユーザー ID と同じ値が入るようにする。**利用者が自分で変えられる項目・使い回す名前は使わない**（別の人として動く）。メールアドレスは `@` を含むので、ログインユーザー ID にならない。
4. access token の期限は **1 時間以内** にする。認可サーバーの側だけで止めた利用者は、token の期限まで使える。すぐに止めるときは、Suite の利用者を無効にする（次の呼び出しから 401）。

OCI IAM の Identity Domains で使うとき（公式の文書から書いた。この repo では実物を確かめていない）:

- `PLATFORM_MCP_OAUTH_ISSUER` はドメインの URL。`iss` は全部のドメインで共通の `https://identity.oraclecloud.com/` になることがあるので、実際の token の値を `PLATFORM_MCP_OAUTH_TOKEN_ISSUER` に書く。発行元の一致を必ず求めるクライアントは、この形のドメインにつながらないことがある。
- ドメインの設定の **Access signing certificate › Configure client access** をオンにする。オフだと公開鍵を読めず、OAuth の呼び出しがすべて 503 になる。
- access token の項目の一覧に `preferred_username` が無い。利用者のログイン名が入る項目を、実際の token で確かめて設定する。

### 動き

- **先に Suite へ登録した、有効な利用者だけ** が使える。自動では登録しない。権限とデータの範囲は、API キーと同じく今のロールから決める（token の scope・group は見ない）。
- パスワードが未発行・初回の変更が済んでいない利用者も使える。OAuth が有効な間は、その利用者の受け付け済みの処理（Agent の Run・ジョブ・自動実行）も止めない（NL2SQL の合成データ生成のジョブだけは、今までどおり止まる）。その利用者が持ち主の会話の共有は、今までどおり相手に見せない。
- 固定の管理者 `system_admin` は使えない。
- 人のいないバッチ（`client_credentials`）は、token の項目と同じ名前の利用者を登録したときだけ使える（Keycloak は `service-account-<クライアントの ID>`）。
- 呼び出しの上限は API キーと同じ値を、利用者とクライアントの組ごとに数える。監査ログの API キーの欄は「OAuth（クライアントの名前）」。
- ログインを省略する local でも、OAuth の token を付けた要求は検証する。

### クライアントの設定

401 の `WWW-Authenticate` と `/.well-known/oauth-protected-resource/<製品>/api/mcp` で認可サーバーを案内するので、対応するクライアントは MCP の URL とクライアントの ID だけで始められる。Claude Code の例:

```bash
claude mcp add --scope user --transport http --client-id <クライアントの ID> --callback-port 8765 rag https://<host>/rag/api/mcp
```

API Gateway 経由では案内を出さない（Gateway は MCP の入口しか転送しない）。Oracle AI Data Platform のように認可の URL を手で入れるクライアントで使い、Gateway の URL を `PLATFORM_MCP_OAUTH_AUDIENCES` に足す。

| 状況 | status | `error_code` |
|---|---|---|
| 署名・発行元・宛先が違う、期限切れ、利用者がいない・無効 | 401（`WWW-Authenticate`） | `SECURITY_OAUTH_TOKEN_INVALID` |
| 設定が足りない、認可サーバーの公開鍵を取れない・取得の途中 | 503 | `SECURITY_OAUTH_UNAVAILABLE` |
| 1 分あたりの呼び出しの回数を超えた | 429（`Retry-After`） | `SECURITY_API_KEY_RATE_LIMITED` |

401 の理由は応答に出さず、backend のログの `mcp_oauth_token_rejected`（`reason`）・`mcp_oauth_user_not_found` に残す。

## local の認証モード

`PLATFORM_AUTH_MODE=local` などログインを省略する開発の構成でも、`Authorization: Bearer prak_…` を付けた要求はキーを検証する（素通りにしない）。local の画面（ローカル利用者）で発行したキーはローカル利用者として動き、local でだけ使える（production では 401）。キーを付けない要求は、従来どおり全権限のローカル利用者になる。そのため local では、MCP クライアントの接続の確認（`claude mcp list` の Connected）だけではキーを確かめられない。キーが使われたかは「API キー」の最終利用日時で確かめる。

## 実装（開発者向け）

- 共通: `pr_system_settings.auth.api_keys`（形式・保存・入出力・製品ごとの範囲 `resource_scopes`・1 分あたりの回数 `ApiKeyRateLimiter`）、`AuthService.create_api_key` / `list_api_keys` / `revoke_api_key` / `authenticate_api_key`、`authorize_request(..., api_key_paths={"/mcp"})`、`build_auth_router(..., api_keys=True)`（`/account/api-keys*` と `/security/api-keys*`）。DDL は共通認証の `PLATFORM_AUTH_DDL`。
- OAuth: `pr_system_settings.auth.oauth`（設定・公開鍵・token の検証・案内）、`AuthService.authenticate_oauth_token`。呼び出しは保存しない `ApiKeyRecord`（ID は `oauth:<利用者>:<クライアントの hash>`）として `request.state.api_key` に載せ、上限・監査・外部のクライアントの扱いを API キーと同じにする。
- 画面: `@production-ready/system-settings` の `AccountPage`（`ACCOUNT_PATH`。「API キー」のタブの中身は `MyApiKeysPanel`）・`ApiKeysAdminPage`（`API_KEY_ADMIN_NAV_ITEM`）・`mcpEndpoints`。アカウントの画面へは `SidebarAccountSection` のアカウントの欄のメニュー（`routes.account`）から移る（#1873・#4724）。
- 製品の manifest: `/account/api-keys*` はログインだけ（`OPEN_API_OPERATIONS`）、`/security/api-keys*` は RAG / NL2SQL が `menu.security_api_keys`、Agent は Agent 管理（`agent.admin`。画面は RAG / NL2SQL）。
- Agent: `features/agent/mcp_server.py`（ツールとキーの範囲・Run の数の上限）、`runtime.is_mcp_run`（承認の要るツールを呼ばない）。画面で業務 Agent を絞るのは `AccountPage` の `apiKeys.agentScopeOptions`（Agent の画面が、業務 Agent を読める利用者に渡す。#1873）。
- Agent → RAG / NL2SQL の連携は今までどおりサービストークン（`backend-standard.md`「製品間の連携」）。
- 残課題: 連携用の利用者（ログインできない利用者）として動くキー・RAG / NL2SQL のプロファイルでキーを絞る機能・worker をまたいだ回数の上限・A2A（Agent2Agent）の server（自分を A2A の Agent として公開すること。Agent は client として外部の A2A の Agent を呼べる。#5932。[agent/docs/agent-control-plane-design.md](../../agent/docs/agent-control-plane-design.md) §4.3）。
