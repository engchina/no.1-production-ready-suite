---
id: D-7639
status: approved
decided: 2027-01-01
issue: 7639
guards:
  - platform/packages/backend_core/tests/test_ai_queue.py
  - rag/packages/rag_engine/tests/test_llm_retry_budget.py
  - nl2sql/backend/tests/test_enterprise_ai_client.py
  - agent/backend/tests/test_enterprise_ai_output_tokens.py
---

# D-7639 AI の API が混み合っているときは、失敗にせず順番を待たせる

## 決定

- **利用者が待つモデルの呼び出しが流量の制限（429）になったら、失敗にせず、順番を待ってから送り直す。** 3 製品とも同じ部品（`pr_backend_core.ai_queue`）を通す。
- **待ちは process の中の全体で共有する。** 1 つが 429 を受けたら全体で待ち、同時に送る数を半分に下げ、成功が続いたら戻す。送る順番は先に来た順。混んでいないときは何も変えない。
- **待っている間は、処理の経過に「順番待ち（AI の API が混み合っています）」と出す。**
- **1 回の呼び出しの待ちの合計は 180 秒まで。** 超えたら、今までと同じ案内で失敗にする。
- 一括の処理（取り込み・品質評価など）は、件の単位で待つ今の仕組み（`bounded_calls`）のまま。二重に待たせない。

## 理由

利用者の決定（2027-01-01）。10 人が同時に使うと、上限に当たったチャットと検索の多くが失敗で終わった。呼び出しごとに短い間隔で送り直すと、全員が送り続けて上限に当たり続ける。

## 採らなかった案

- 呼び出しごとの再試行を増やす: 混雑を長引かせ、順番も決まらない。
- 同時の利用者の数を最初から制限する: 混んでいないときまで待たせる。
- 製品の間で順番を共有する: DB か外の仕組みが要る。process ごとに 429 を見て下げれば足りる。

## AI への指示

- 利用者が待つモデルの呼び出しを足すときは `queued` / `queued_async` を通す。429 を呼ぶ側や SDK で重ねてやり直さない（`waits_for_turn` で分ける）。
- 待っても処理できる量は増えない。待ちが続くなら、契約の上限の引き上げを案内する。

## 守るテスト

- `platform/packages/backend_core/tests/test_ai_queue.py`（全体で待つこと・先に来た順・同時の数・待ちの上限・取消・一括の処理では待たないこと）
- `rag/packages/rag_engine/tests/test_llm_retry_budget.py`（やり直しの枠を使わずに待ち、期限と取消で止まること）
- `nl2sql/backend/tests/test_enterprise_ai_client.py`・`agent/backend/tests/test_enterprise_ai_output_tokens.py`（製品の呼び出しが待ってから答えること。Agent は Run の予算を二重に使わないこと）
