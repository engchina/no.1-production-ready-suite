---
id: D-7199
status: approved
decided: 2026-12-25
issue: 7199
guards:
  - rag/backend/tests/test_graph_credential_api.py
  - rag/backend/tests/test_graph_http.py
  - rag/backend/tests/test_graph_limits.py
  - rag/frontend/e2e/graph-credential.spec.ts
  - rag/frontend/e2e/graph-build-settings.spec.ts
  - rag/frontend/e2e/graph-search.spec.ts
---

# D-7199 Graph の認証情報は 1 つのままにし、使えるかどうかと直し方を画面に出す

## 決定

- Graph の構築と質問の検索は、同じ `RAG_OCI_CRED` 1 つを使う。画面の説明にも「構築と検索」と書く。
- 「Graph Credential」に「接続を確認」を置く。押したときだけ、DB の中から短い固定の文を 1 回埋め込む。抽出モデルは呼ばない。毎回、新しい DB の接続で確かめる。
- システム権限 `CREATE PROPERTY GRAPH` の不足は、ほかの DB の問題と分け、「Graph の構築」の設定画面に権限の名前を出す。「Graph Credential」の画面には出さない（認証情報では直らないため）。
- 質問の検索の失敗は、認証情報が原因と確かめられたときだけ、そう書く。「Graph Credential」を開ける人には導線を、開けない人には「システム管理者に連絡して…」を出す。原因が分からない失敗は、これまでの文のままにする。

## 理由

Oracle は認証情報を作るときに鍵を確かめないので、鍵が違っても「作成済み」と出ていた。質問の検索も同じ認証情報を使うことが画面に無く、検索が失敗しても原因にたどり着けなかった（#7199）。

## 採らなかった案

- 検索用の認証情報を別に持つ: 同じ OCI の利用者と鍵を 2 か所で管理することになる。
- 画面を開くたび、または定期的に確認する: 押していないのに利用料がかかる。
- 抽出モデルまで確認する: 費用と時間がかかる。
- 使い回しの接続で確認する: 前の鍵を覚えていて、誤った鍵でも成功と出る（開発の ADB で確認）。

## AI への指示

- 上の採らなかった案を再提案しない。
- 失敗の原因は、Oracle のメッセージの文ではなく番号と `USER_CREDENTIALS` で見分ける。文は応答とログに出さない。

## 守るテスト

- `rag/backend/tests/test_graph_credential_api.py`: 1 回だけ埋め込むこと、新しい接続を使うこと、結果の見分け、メッセージを出さないこと、権限（D-7199）
- `rag/backend/tests/test_graph_http.py`: 認証情報が原因と確かなときだけそう書くこと（D-7199）
- `rag/backend/tests/test_graph_limits.py`: 権限の不足を別の理由にすること（D-7199）
- `rag/frontend/e2e/graph-credential.spec.ts`・`graph-build-settings.spec.ts`・`graph-search.spec.ts`: 押すまで確認しないこと、結果と直し方、権限の名前、権限に合わせた導線（D-7199）
