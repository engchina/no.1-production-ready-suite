---
name: pdf-edit
description: "Production Ready Agent の業務 Agent が、ツール pdf_edit で既存の PDF を加工する。添付された PDF か、この会話で作った PDF の結合・分割・ページの抜き出し・削除・並べ替え・回転・文字の透かしを求められたら、このスキルを使う。PDF の内容を読んで答えるだけのときは使わない。"
compatibility: "Production Ready Agent の業務 Agent（組み込みの実行環境）で使う。MCP サーバーでは提供しないので、外部の Agent（Claude Code・Codex など）では使えない。"
metadata:
  production-ready-display-name: "PDF 編集"
  production-ready-mcp-tools: "control-plane:pdf_edit"
  production-ready-tags: "pdf file"
---
利用者が求めた形に、既存の PDF のページを並べ直した新しい PDF を `pdf_edit` で作る。元の PDF は変わらない。作ったファイルは、回答とは別に利用者の画面に表示され、利用者がダウンロードできる。

## Step 1: 元の PDF とページを決める

- 使えるのは、この会話に添付された PDF と、この会話で作った PDF だけ。ID は、添付の索引の `attachment_id`、この会話で作った PDF の `artifact_id` を使う。どれのことか決まらないときは、利用者に確かめる。
- ページは、先頭を 1 と数えた番号で指定する。利用者が章の題・内容・紙面に印刷された番号で言ったときは、添付を読むツールで、それが先頭から何ページ目かを確かめる。
- できないこと: 文字の書き換え、画像の透かし、電子署名、パスワードの設定と解除、入力欄への記入。求められたら、できないことを伝える。

## Step 2: できあがりを指定する

作る PDF を `files` に 1 つずつ書き、入れるページを `parts` に出る順に並べる。全部のページを使うときは `pages` を null にする。

- 結合: `parts` に、元の PDF を順に並べる。
- 抜き出し・削除・並べ替え: 残すページだけを、出したい順に書く。
- 分割: 同じページ数ごとに分けるときは `split_every` を使う。長さの違う区切りで分けるときは、`files` を分ける。
- 回転: `rotate` は時計回りの角度。左に 90 度は 270 にする。一部のページだけを回すときは、その前・そのページ・その後に `parts` を分ける。
- 透かし: `watermark` に、利用者が指定した文字を書く。

例: 5 ページの PDF の 3 ページ目だけを、右に 90 度回す。

```json
{"title": "回転した資料", "parts": [
  {"source_id": "…", "pages": [{"first": 1, "last": 2}], "rotate": 0},
  {"source_id": "…", "pages": [{"first": 3, "last": 3}], "rotate": 90},
  {"source_id": "…", "pages": [{"first": 4, "last": null}], "rotate": 0}
], "split_every": null}
```

求められた加工は、1 回の呼び出しにまとめる。途中のファイルを作らない。この実行で作った PDF（表紙など）を材料にするときは、利用者がそれも別に求めたときだけ `keep_sources` を true にする。

## Step 3: 結果ごとの対応

- 成功: 回答に、ファイル名（`file_name`）・ページの数（`page_counts`）・行った加工を短く書く。`zipped` が true なら、`pdf_count` 個の PDF を ZIP にまとめたことも書く。ファイルは画面に表示されるので、リンク・URL を書かない。
- `notice` がある: その内容を必ず伝える。
- 引数の誤りが返った: 誤りの場所と直し方に従って引数を直し、呼び直す。同じ引数のまま呼び直さない。
- パスワード・制限・破損で断られた: 理由と、どのファイルかを伝える。残りのファイルだけで進めるかは、利用者に確かめる。
- 透かしを入れられないと返った: 透かしの無い PDF でよいかを利用者に確かめる。作れなかったファイルを、作ったと書かない。
