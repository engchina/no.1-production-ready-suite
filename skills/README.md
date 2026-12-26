# 組み込みのスキル（Agent Skills）

Production Ready RAG・NL2SQL の MCP を使って調べるスキルと、Agent の業務 Agent がファイルを作るスキル。組み込みの Agent が読み、MCP を使うスキルは Claude Code・Codex などの外部の Agent にも入れられる（形式は [Agent Skills](https://agentskills.io) の `<name>/SKILL.md`）。

| スキル | 使う MCP サーバー | 使う場面 |
|---|---|---|
| [`rag-chat`](./rag-chat/SKILL.md)（RAG チャット） | `rag` | 社内の資料に、RAG のチャットと同じ流れ（登録済み Q&A・業務ガイド・根拠の拡張）で答える。RAG の回答をそのまま返す |
| [`rag-search`](./rag-search/SKILL.md)（RAG 検索） | `rag` | 社内の資料を基本の検索（登録済み Q&A・業務ガイド・根拠の拡張なし）で調べる。RAG の回答をそのまま返す |
| [`rag-chat-and-data`](./rag-chat-and-data/SKILL.md)（RAG チャット＋データ） | `rag`・`nl2sql` | 資料（`rag_chat`）と業務データの両方が要る調査。RAG の回答と業務データの値を合わせて答える |
| [`rag-search-and-data`](./rag-search-and-data/SKILL.md)（RAG 検索＋データ） | `rag`・`nl2sql` | 資料（`rag_search`）と業務データの両方が要る調査 |
| [`structured-data-query`](./structured-data-query/SKILL.md)（構造化データ照会） | `nl2sql` | 業務データの件数・金額・一覧を SQL で照会する |
| [`deep-research`](./deep-research/SKILL.md)（深い調査） | `rag` | 質問を小さい問いに分け、検索（`rag_search`）と原文の確認を繰り返して、1 つの回答にまとめる（#7265）。Agent の組み込みの業務 Agent では、手順の一覧（`task_steps_write`）も画面に出す（#7266。外部の Agent では使わない） |
| [`xlsx-create`](./xlsx-create/SKILL.md)（Excel 作成） | なし（Agent の業務 Agent のツール `xlsx_create`） | 利用者の依頼に応じて Excel のファイル（.xlsx。グラフを含む）を新しく作る。**Agent の業務 Agent だけで使える**（#5837） |
| [`docx-create`](./docx-create/SKILL.md)（Word 作成） | なし（Agent の業務 Agent のツール `docx_create`） | 利用者の依頼に応じて Word のファイル（.docx。グラフを含む）を新しく作る。**Agent の業務 Agent だけで使える**（#5837） |
| [`pptx-create`](./pptx-create/SKILL.md)（PowerPoint 作成） | なし（Agent の業務 Agent のツール `pptx_create`） | 利用者の依頼に応じて PowerPoint のファイル（.pptx。グラフを含む）を新しく作る。**Agent の業務 Agent だけで使える**（#5837） |
| [`markdown-create`](./markdown-create/SKILL.md)（Markdown 作成） | なし（Agent の業務 Agent のツール `markdown_create`） | 利用者の依頼に応じて Markdown のファイル（.md。表・コードブロック・脚注・Mermaid の図を含む）を新しく作る。**Agent の業務 Agent だけで使える**（#5867） |
| [`pdf-create`](./pdf-create/SKILL.md)（PDF 作成） | なし（Agent の業務 Agent のツール `docx_create`・`pptx_create`・`pdf_create`） | 利用者の依頼に応じて PDF のファイル（.pdf。A4 の文書か横長のスライド）を新しく作る。**Agent の業務 Agent だけで使える**（サーバーに LibreOffice と日本語の字体があるとき。#7197） |
| [`pdf-edit`](./pdf-edit/SKILL.md)（PDF 編集） | なし（Agent の業務 Agent のツール `pdf_edit`） | 会話に添付された PDF か、同じ会話で作った PDF を、結合・分割・ページの抜き出し・削除・並べ替え・回転・文字の透かしで加工する。**Agent の業務 Agent だけで使える**（透かしは、サーバーに LibreOffice と日本語の字体があるとき。#7198） |
| [`command-run`](./command-run/SKILL.md)（コマンドの実行） | なし（Agent の業務 Agent のツール `sandbox_run`） | 計算・集計・変換・添付ファイルの加工・コードの確認を、隔離された環境（OCI の Sandboxes）で実行する。**Agent の業務 Agent だけが使える**（管理者が「実行環境」で Sandbox をオンにしているとき） |
| [`document-review`](./document-review/SKILL.md)（資料レビュー） | 業務 Agent のツール `chat_attachment_list` など（会話の添付を読む） | 添付の資料を観点に沿って読み、指摘と改善案を表で返す。**Agent の業務 Agent だけで使える**（#7265） |
| [`data-analysis`](./data-analysis/SKILL.md)（データ分析） | 業務 Agent のツール `sandbox_run` と、会話の添付を読むツール | 添付の Excel・CSV をプログラムで集計し、対象の行数・除いた行・計算の方法を添えて、同じ値の表とグラフで示す。**Agent の業務 Agent だけで使える**（管理者が「実行環境」で Sandbox をオンにしているとき。#7267） |
| [`registered-files`](./registered-files/SKILL.md)（登録済みの資料） | `rag` | 質問が名前で指定した登録済みの資料を探し、全文を読むか、Excel・CSV をプログラムに渡す。資料レビュー・データ分析と一緒に付けて使う。**Agent の業務 Agent だけで使える**（#7268） |
| [`aidp-agent`](./aidp-agent/SKILL.md)（AI Data Platform の Agent） | なし（Agent の接続 `aidp` のツール `send_message`。A2A） | Oracle AI Data Platform に配備した Agent にテキストの依頼を送り、その応答で答える。**Agent の業務 Agent だけで使える**。Oracle AI Data Platform を配備した構成（`PLATFORM_AIDP_OCID` がある）にだけ登録され、接続 `aidp` に Agent の endpoint の URL を設定するまでは使えない（#5932） |

RAG だけのスキル（`rag-chat`・`rag-search`）は metadata の `production-ready-final-answer-tools` に回答のツールを宣言し、組み込みの Agent はそのツールの回答（登録済み Q&A の候補・業務ガイドの確認を含む）をそのまま Run の回答にする（回答の書き方は RAG の検索・回答プロファイルで設定する）。

`xlsx-create`・`docx-create`・`pptx-create`・`markdown-create`・`pdf-create`・`pdf-edit` が使うツール（`xlsx_create`・`docx_create`・`pptx_create`・`markdown_create`・`pdf_create`・`pdf_edit`）は Agent の中にだけあり、MCP サーバーでは提供しない。Agent の組み込みの業務 Agent では「ファイル作成アシスタント」（この 6 つだけ。内容は会話と添付から取る）がこの 6 つを使い、どの形式で作るかはモデルが選ぶ。「調査・分析アシスタント」は、この 6 つに深い調査・資料レビュー・データ分析・登録済みの資料・コマンドの実行を足したもの（#7265・#7267・#7268）。ほかの組み合わせは、利用者が業務 Agent にスキルを選ぶ。plugin で外部の Agent に入っても、そこでは使えない（`compatibility` に書いてある）。`aidp-agent` が使う `send_message` も Agent の中の接続（A2A）のツールで、外部の Agent では使えない。`xlsx-create`・`docx-create`・`pptx-create` は [anthropics/skills](https://github.com/anthropics/skills) の `skills/xlsx`・`skills/docx`・`skills/pptx`（Apache License 2.0）の指針を元にしており、`markdown-create` は [K-Dense-AI/claude-scientific-skills](https://github.com/K-Dense-AI/claude-scientific-skills) の `skills/markdown-mermaid-writing`（Apache License 2.0。元の出典は SuperiorByteWorks-LLC/agent-project）と [github/awesome-copilot](https://github.com/github/awesome-copilot) の Markdown の instructions（MIT License）を元にしている。`pdf-create` は `docx-create`・`pptx-create` の指針を元にしている。許諾の全文（`LICENSE.txt`。MIT License の全文は `NOTICE`）と出典・変更点（`NOTICE`）をそれぞれのフォルダに置く。

このディレクトリは Claude Code の plugin `production-ready-skills`（[`.claude-plugin/plugin.json`](./.claude-plugin/plugin.json)）でもあり、repo 直下の [`.claude-plugin/marketplace.json`](../.claude-plugin/marketplace.json)（marketplace `production-ready-suite`）が配る。

## 外部の Agent（Claude Code）で使う

用意するもの:

- RAG・NL2SQL・Agent の画面の左下のアカウントの欄から開くアカウントの画面の「API キー」のタブで発行した自分のキー（使える製品に RAG と NL2SQL を選ぶ）。キーの扱い・応答は [platform/docs/mcp-api-keys.md](../platform/docs/mcp-api-keys.md)。
- 接続先: `https://<host>/rag/api/mcp` と `https://<host>/nl2sql/api/mcp`（開発の dev server は `http://localhost:8000/api/mcp` と `http://localhost:8010/api/mcp`）。
- 業務 Agent に質問するなら Agent の `https://<host>/agent/api/mcp`（開発は `http://localhost:8020/api/mcp`。キーの使える製品に Agent を選ぶ）。下の「業務 Agent を専門家として呼ぶ」。

### 1. スキルを入れる

```bash
claude plugin marketplace add https://github.com/engchina/no.1-production-ready-suite.git --sparse .claude-plugin skills
claude plugin install production-ready-skills@production-ready-suite
claude plugin list   # production-ready-skills@production-ready-suite が enabled
```

- Claude Code の中では `/plugin marketplace add …` と `/plugin install production-ready-skills@production-ready-suite`。入れた後に始めたセッションから使える（今のセッションは `/reload-plugins`）。
- `--sparse .claude-plugin skills` で clone を 2 つのディレクトリに絞る（1 MB 未満）。付けないと monorepo 全体（約 72 MB）を clone する。
- 1 行の `claude plugin install production-ready-skills --marketplace engchina/no.1-production-ready-suite` でも入る（monorepo 全体を clone する。`owner/repo` の形は SSH（`git@github.com:…`）で clone したので、SSH の鍵が無い環境では上の https の URL を使う）。
- スキルの名前には plugin の名前が前に付く（`production-ready-skills:rag-chat`）。質問に合うスキルは Claude Code が `description` から選ぶので、名前を書かなくてよい。
- 更新は `claude plugin marketplace update production-ready-suite` の後に `claude plugin update production-ready-skills@production-ready-suite`。

### 2. MCP を設定する

スキルは MCP サーバーの名前を **`rag` と `nl2sql`** として書いているので、この名前で登録する（Claude Code ではツールが `mcp__rag__rag_search` などになる）。

```bash
export PR_API_KEY='prak_...'   # 発行したキー（シェルの起動ファイルや secret の管理に置き、repo に書かない）
claude mcp add --scope user --transport http rag https://<host>/rag/api/mcp \
  --header 'Authorization: Bearer ${PR_API_KEY}'
claude mcp add --scope user --transport http nl2sql https://<host>/nl2sql/api/mcp \
  --header 'Authorization: Bearer ${PR_API_KEY}'
claude mcp list   # rag・nl2sql が ✔ Connected
```

- `--header` は **単引用符** で渡す。`${PR_API_KEY}` のまま設定（`~/.claude.json`）に保存され、Claude Code が起動のたびに環境変数から展開する（キーの値を設定ファイルに書かない）。二重引用符だと、シェルが展開したキーの値がそのまま保存される。環境変数が無いと `claude mcp list` が `Missing environment variables: PR_API_KEY` と出す。
- 設定の JSON（プロジェクトの `.mcp.json`・`claude --mcp-config <file>`）で書くときも同じ形にする:

```json
{
  "mcpServers": {
    "rag": {
      "type": "http",
      "url": "https://<host>/rag/api/mcp",
      "headers": { "Authorization": "Bearer ${PR_API_KEY}" }
    },
    "nl2sql": {
      "type": "http",
      "url": "https://<host>/nl2sql/api/mcp",
      "headers": { "Authorization": "Bearer ${PR_API_KEY}" }
    }
  }
}
```

### 3. 質問する

```bash
export MCP_TOOL_TIMEOUT=1260000
claude
```

`MCP_TOOL_TIMEOUT` は MCP のツールの待ち時間（ミリ秒）。長くかかるツール（`rag_chat`・`rag_search`）の待ち時間は、下の「長くかかるツール」を参照。

非対話（`claude -p`）では、MCP のツールとスキルの使用を許可して渡す:

```bash
claude -p "経費の精算の申請期限はいつまでですか？期限を過ぎた場合の扱いも含めて、社内の規程で確かめて出典を示してください。" \
  --allowedTools "Skill,mcp__rag,mcp__nl2sql"
```

- 検索・回答プロファイル（RAG）・業務プロファイル（NL2SQL）は、質問に名前を書かなくてよい。スキルが推薦のツール（`rag_recommend_search_answer_profile`・`nl2sql_recommend_profile`）で質問に合うものを選ぶ。候補が違う資料に割れたときは、候補の名前を挙げてどれで調べるかを聞き返すので、選んで答える。決まっているときは名前を書くと確実（例「検索・回答プロファイル『社内規程』の資料で調べてください。…」）。

### つまずく所

| 症状 | 原因と対処 |
|---|---|
| `rag_chat`・`rag_search` が 60 秒で `The operation timed out.` | HTTP の 1 要求の最初の応答までのタイマーが 60 秒（進み具合の SSE が届いていれば、既定でも 60 秒では切れない）。`rag_chat`・`rag_search`（回答を作る）は 20 秒〜2 分かかることがある（上限は設定で最大 1200 秒）ので、`MCP_TOOL_TIMEOUT=1260000` を `~/.claude/settings.json` の `env` に置く。60000 より大きくすると、このタイマーも延びる（下の「長くかかるツール」） |
| スキルは選ばれるが MCP のツールが呼ばれない・見つからない | MCP サーバーの名前が `rag` / `nl2sql` でない（`production-ready-rag` など）。名前を合わせて登録し直す |
| `claude -p` でツールが使われずに終わる | 非対話では許可の確認ができない。`--allowedTools "Skill,mcp__rag,mcp__nl2sql"` を渡す |
| 401 `SECURITY_API_KEY_INVALID` / 403 `SECURITY_API_KEY_PRODUCT_FORBIDDEN` | キーの誤り・削除・期限切れ、または使える製品にその製品が無い（[応答の一覧](../platform/docs/mcp-api-keys.md#応答)） |
| HTTPS で証明書のエラー（`UNABLE_TO_VERIFY_LEAF_SIGNATURE`） | 配備の既定の自作の CA を信頼させる: `~/.claude/settings.json` の `env` に `NODE_EXTRA_CA_CERTS`（ダウンロードした ca.crt の絶対パス。CA は `https://<host>/platform/ca.crt`）を置き、新しいセッションを始める（CA は起動のときにだけ読まれる）。シェルの環境変数（`~/.bashrc`）は Claude デスクトップ版では読まれない |
| `Missing environment variables: PR_API_KEY`（ターミナルでは動き、Claude デスクトップ版で失敗する） | デスクトップ版は `~/.bashrc` を読まないので、`headers` の `${PR_API_KEY}` が展開できない。キーのファイルを読む `headersHelper` で登録し直す（[README の手順](../README.md#claude-code-から-rag--nl2sql--agent-を使うmcp-とスキル)）。確かめるのは `env -i HOME="$HOME" PATH="$PATH" claude mcp list` |
| プロファイルを聞き返される・違うプロファイルで答える | 推薦の候補が違う資料に割れた・当たりが無い。候補から選ぶか、質問にプロファイルの名前を書く（`rag_recommend_search_answer_profile` は利用者が使えるプロファイルの資料を 1 回検索して決める） |
| スキルが出ない | `claude plugin list` で enabled か確かめ、新しいセッションを始める（今のセッションは `/reload-plugins`） |

開発の `*_AUTH_MODE=local` では、キーを付けない要求もローカル利用者として通る（`claude mcp list` の Connected だけではキーを確かめられない）。キーが使われたかは画面の「API キー」の最終利用日時で確かめる。

### 長くかかるツール

- `rag_chat`・`rag_search` は回答を作るので、モデルを 1 回以上呼ぶ（回答文の生成。根拠が長いときは分割して読む）。#1864 の計測（`openai.gpt-oss-120b`、代表の 9 問）では 1 回 18〜112 秒（平均 47 秒）。ツールの処理の全体（登録済み Q&A の照会・プロファイルの自動の選択・回答・根拠の整形）をサーバーの上限（設定で最大 1200 秒、既定 600 秒。`RAG_ANSWER_TIMEOUT_SECONDS`）の 1 つの期限で終え、超えると `isError: true`（`HTTP_504`）を返す。
- **推奨の待ち時間は 1260 秒**（`MCP_TOOL_TIMEOUT=1260000`）。サーバーの上限（設定で最大 1200 秒）より長くし、時間切れはサーバーのエラー（どの工程で切れたか付き）で受け取る。配備の Nginx の待ち時間（1260 秒）と同じ。
- **Claude Code の待ち時間**: `MCP_TOOL_TIMEOUT` の全体の既定は `100000000` ミリ秒（約 28 時間）。60 秒なのは HTTP の 1 要求の最初の応答までのタイマーで、`MCP_TOOL_TIMEOUT` を 60000 より大きくするとこのタイマーも延びる。SSE の進み具合があれば、既定でも 60 秒では切れない。`MCP_TOOL_TIMEOUT` は進み具合では延びない固定の上限。
- **進み具合の通知（progress）**: client が `tools/call` に `_meta.progressToken` を付け、`Accept` に `text/event-stream` を含めると、応答は SSE になり、10 秒ごとと工程が変わるたびに `notifications/progress`（`message` は「経過 30 秒: 根拠確認（1回目）」の形）を送ってから結果を送る。進み具合を受けて待ち時間を延ばす client（MCP の SDK の `resetTimeoutOnProgress`）なら、待ち時間が短くても切れない。

## 業務 Agent を専門家として呼ぶ（Agent の MCP）

業務 Agent（画面で作った、社内の資料・業務データを調べて答える Agent）を、外部の Agent からチャットのツールで呼べる（#1874）。スキルは要らない。MCP サーバーの名前は `agent` にする。

```bash
claude mcp add --scope user --transport http agent https://<host>/agent/api/mcp \
  --header 'Authorization: Bearer ${PR_API_KEY}'
claude -p "業務 Agent の一覧を確かめ、経理の業務 Agent に今月の経費の精算の期限を聞いてください。" \
  --allowedTools "mcp__agent"
```

- ツールは `agent_list` → `agent_chat`（`thread_id` で続き）→ 確認が返ったら `agent_answer_confirmation` → 終わっていなければ `agent_get_run`。詳細は [platform/docs/mcp-api-keys.md](../platform/docs/mcp-api-keys.md#agent-のツール)。
- キーで使える業務 Agent を絞るときは、Agent の画面でキーを発行する（「選んだ業務 Agent だけ」）。

## 画面で作ったスキルを外部の Agent に入れる

Agent の画面の「スキル」で、スキルの操作の「Agent Skills の形で書き出す」を選ぶと、`<name>/SKILL.md`（と `references/`）の zip を保存できる（#1874。API は `GET /api/skills/{skill_id}/export`、MCP では `agent_skill_export`）。組み込みのスキルはこのフォルダと同じ内容になる。

```bash
unzip sales-report.zip -d ~/.claude/skills/   # Claude Code の個人のスキル（~/.claude/skills/<name>/SKILL.md）
```

- `name` はスキルの ID から作る（小文字・数字・ハイフン。仕様に合わない文字はハイフンにする）。画面の名前・使う MCP のツール・タグは `metadata` の `production-ready-*` に入る（Agent に入れ直すときも同じ形で読める）。
- スキルは MCP サーバーの名前 `rag` / `nl2sql` を前提にするので、上の「MCP を設定する」と同じ名前で登録する。

## Codex で使う

```bash
codex mcp add rag --url https://<host>/rag/api/mcp --bearer-token-env-var PR_API_KEY
codex mcp add nl2sql --url https://<host>/nl2sql/api/mcp --bearer-token-env-var PR_API_KEY
codex mcp list
```

キーは環境変数 `PR_API_KEY` から読む（`~/.codex/config.toml` には変数の名前だけを書く）。スキルは `skills/<name>/` をフォルダごと Codex のスキルのディレクトリに写す（置き場所は Codex の文書に従う）。

## スキルを変えるとき

- 書き方は [docs/agents/prompts.md](../docs/agents/prompts.md)（プロンプト（LLM への指示・skill・ツールの説明）の書き方）と [agent/docs/agent-control-plane-design.md](../agent/docs/agent-control-plane-design.md)。検証は `agent/backend/tests/test_skill_md_spec.py`（`skills-ref` と、本文の識別子が MCP の契約にあること）。
- Agent の業務 Agent のツール（`control-plane:<ツール>`）を使うスキルは、本文の識別子がそのツールの定義（引数・結果）にあることを同じテストが確かめる。第三者の資料を元にするスキルは、許諾の全文（`LICENSE.txt`）と出典・変更点（`NOTICE`）をスキルのフォルダに置き、[THIRD-PARTY-NOTICES.md](../THIRD-PARTY-NOTICES.md) の「repo の中の第三者の内容」に足す（書き出しの zip にも入る）。
- 外部の Agent へ配った後に内容を変えたら、[`.claude-plugin/plugin.json`](./.claude-plugin/plugin.json) の `version` を上げる（Claude Code は `version` ごとに plugin を cache するため、上げないと `claude plugin update` で新しい内容が入らない）。
