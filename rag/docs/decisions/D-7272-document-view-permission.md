---
id: D-7272
status: approved
decided: 2026-12-26
issue: 7272
guards:
  - rag/backend/tests/test_document_view_permission.py
  - rag/backend/tests/test_document_view_permission_oracle.py
  - rag/frontend/e2e/document-view-permission.spec.ts
---

# D-7272 文書を読むだけの権限を足し、読み取りと変更の区別を 1 つの表で持つ

## 決定

- 「文書の閲覧」（`rag.documents.view`）で許すのは、文書の一覧・詳細・プレビュー・原本のダウンロードだけ。見える文書は、今までどおりロールに割り当てたナレッジベースの中だけ。
- 閲覧だけで使える API は、`backend/app/security/permissions.py` の `DOCUMENT_VIEW_ROUTES` だけに書く。ここに無い文書の API は 403 にする。
- 「文書インデックス」（`menu.file_list`）などの今の権限は、閲覧を含む変更の権限のまま変えない。「文書の閲覧」を既存のロールに自動で付けない。
- 画面は「文書インデックス」を共用する。閲覧だけの利用者には、変更の操作と処理の情報（レシピの設定・工程・抽出の結果など）を、無効にして並べずに出さない。

## 理由

文書を読むだけの利用者にも、登録・再処理・削除までできる権限を渡す必要があった。

## 採らなかった案

- 「文書インデックス」の権限を、閲覧と変更に分け直す: 既存のロールのできることが変わる。
- 閲覧だけの画面を別に作る: 同じ一覧を 2 か所で直すことになる。
- 今の権限の `implies` に「文書の閲覧」を入れる: 既存のロールの権限の一覧が変わる。API は今の権限をそのまま認めるので要らない。
- 引用のカードが使う読み取りの API（chunk・切り抜き・図など）もまとめて許す: 閲覧の画面が使わないものまで開く。

## AI への指示

- 文書の API を足したら、`test_document_view_permission.py` の「見られる / 403」のどちらかに書く。迷ったら 403 にする。
- 読み取りか変更かの判定を、個別の route の中に書かない。
- 閲覧の画面から、`DOCUMENT_VIEW_ROUTES` に無い API を呼ばない。

## 守るテスト

- `test_document_view_permission.py`: 文書の API が漏れなく分類されていること、閲覧だけで 403 になること、既存の権限が変わらないこと、範囲の外の文書が無い文書と同じ応答になること、原本のダウンロードの記録
- `test_document_view_permission_oracle.py`: 実 DB で、範囲の外の文書が一覧にも ID の指定にも出ないこと
- `document-view-permission.spec.ts`: 画面に変更の操作が出ず、閲覧の API だけを呼ぶこと
