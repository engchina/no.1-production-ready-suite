---
id: D-7445
status: approved
decided: 2026-12-30
issue: 7445
guards:
  - nl2sql/backend/tests/test_nl2sql_ontology_router.py
  - nl2sql/backend/tests/test_guardrail_entry_order.py
---

# D-7445 「SQL 生成」の画面に「回答前の確認」を置かない

## 決定

- 「SQL 生成」の画面は、質問を確かめずに SQL を生成する。「回答前の確認」のボタン・確認のカードと、画面専用の API（`/query-sessions/*`・`/ontology/profile-recommendations/*`）は持たない。
- `POST /jobs` は、送られた要件・確認の session を使わない。
- チャットと MCP（`nl2sql_query` の `requirement_session_id`・`answer`・`skip_clarification`、`nl2sql_cancel_requirement`）の SQL の生成前の確認は残す。
- 業務プロファイルの「回答前の確認」の設定（曖昧な質問の扱い・上限）は残す。チャットと MCP が使う。
- 保存済みの確認の session を消すコードは作らない。

## 理由

利用者の決定。画面では生成した SQL と結果をその場で見て、質問を直して作り直せる。チャットは会話の中で確かめるので残す。

## 採らなかった案

- チャットの確認も消す: あいまいな質問を、確かめずに推測した SQL で答えることになる。
- ボタンだけ消して API を残す: 使われないコードと権限の境界が残る。

## AI への指示

- 「SQL 生成」の画面に、生成の前の確認を戻す提案をしない。

## 守るテスト

- 先頭の `guards`
