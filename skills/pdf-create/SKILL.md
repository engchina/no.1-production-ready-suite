---
name: pdf-create
description: "Production Ready Agent の業務 Agent が、ツール pdf_create で PDF のファイル（.pdf）を新しく作る。利用者が PDF での出力（報告・説明・手順の文書、発表の資料など）を求めたら、このスキルを使う。業務データの照会で取得した表は、値を打ち直さずに参照で写す。"
compatibility: "Production Ready Agent の業務 Agent（組み込みの実行環境）で使う。サーバーに LibreOffice と日本語の字体があるときだけ、ツール pdf_create が渡る。MCP サーバーでは提供しないので、外部の Agent（Claude Code・Codex など）では使えない。"
license: "Apache-2.0（全文は LICENSE.txt。出典と変更点は NOTICE）"
metadata:
  production-ready-display-name: "PDF 作成"
  production-ready-mcp-tools: "control-plane:docx_create control-plane:pptx_create control-plane:pdf_create"
  production-ready-tags: "pdf file"
---
利用者が求めた内容を、`docx_create` か `pptx_create` でファイルにしてから、`pdf_create` で PDF（.pdf）にする。作ったファイルは、回答とは別に利用者の画面に表示され、利用者がダウンロードできる。

`pdf_create` がツールの一覧に無いときは、PDF をいま作れないことを利用者に伝え、Word か PowerPoint のファイルでよいかを確かめる。

## Step 1: 文書かスライドかを決める

- 報告・説明・手順のように読んでもらうものは、`docx_create` で A4 縦の文書にする。
- 発表・投影に使うもの、利用者がスライドを求めたものは、`pptx_create` で横長のスライドにする。
- できるのは、内容から新しい PDF を作ることだけ。既存の PDF の結合・分割・回転・透かしは、`pdf_edit` がツールの一覧にあればそれで行い、無ければできないことを伝える。添付された Word・PowerPoint などをそのまま PDF に変えることを求められたら、できないことを伝える。添付の内容を読んで新しい PDF にまとめることはできる。

## Step 2: 元のファイルを作る

- ファイルに入れる内容は、この実行で確かめたもの（取得した表・資料の根拠・会話と添付の内容）だけにする。まだ無い内容は、先にほかのツールで取得する。
- 題・章立て・順・グラフの種類に利用者の指定があれば、そのとおりにする。PDF のファイル名は `title` から付くので、内容が分かる短い題にする。
- 文書は `blocks` に、スライドは `slides` に、出る順に並べる。スライドは 1 枚で伝えることを 1 つにする。
- 業務データの照会で取得した表は、`table` の `source` で参照する。値は取得した結果からそのまま写されるので、打ち直さない。取得した表に無い小さい表だけを `rows` に書く。
- 単位は値に付けず列の見出し（`header`）に書き、数値の列には `format` を付ける。年・コード・ID のように計算に使わない番号の列は `text` にする。
- PDF は受け取った人が直せない。表の出所・抽出の条件・基準日のように、読む人が値を使うのに要ることは本文に書く。スライドの `notes` は PDF に入らない。

## Step 3: PDF にする

- 元のファイルができたら、結果の `file.artifact_id` を `pdf_create` に渡す。
- 利用者が PDF だけを求めたときは、`keep_source` を false にする。Word・PowerPoint のファイルも求めたときだけ true にする。

## Step 4: 結果ごとの対応

- 成功: 回答に、ファイル名（`file.file_name`）・ページの数（`page_count`）・主な構成を短く書く。ファイルは画面に表示されるので、リンク・URL・文書の全文を回答に書かない。`source_kept` が false のときは、元のファイルを渡したと書かない。
- 引数の誤りが返った: 誤りの場所と直し方に従って引数を直し、呼び直す。同じ引数のまま呼び直さない。
- `pdf_create` が失敗した: 元の Word か PowerPoint のファイルは残っている。PDF を作れなかったことと理由を伝え、残っているファイルの名前を書く。作れなかったファイルを、作ったと書かない。
