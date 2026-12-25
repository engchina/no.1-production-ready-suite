---
id: D-7197
status: approved
decided: 2026-12-25
issue: 7197
guards:
  - agent/backend/tests/test_pdf_tool.py
  - agent/backend/tests/test_pdf_convert.py
---

# D-7197 PDF は Word・PowerPoint の作成部品で作ったファイルを変換して作る

## 決定

- PDF は、`docx_create`（A4 縦の文書）か `pptx_create`（横長のスライド）で作ったファイルを LibreOffice で変換して作る。体裁は Word・PowerPoint 版と同じにする。
- 「PDF で」と頼まれたら PDF だけを渡す。Word・PowerPoint も頼まれたときだけ、元のファイルも渡す。
- 変換するのは、同じ実行の `docx_create`・`pptx_create` が作ったファイルだけ。添付・Sandbox の出力は変換しない。
- 承認は要らない。画面はダウンロードだけにする。ツールは MCP に公開しない。
- パスワード・透かし・電子署名・PDF/A・タグ付き PDF は作らない。既存の PDF の加工（結合・分割など）は別の機能にする（#7198）。

## 理由

- 表・グラフ・日本語の体裁の作り込みと、業務データの表を値のまま写す仕組みを、そのまま使える。
- 外から来たファイルを、Agent のサーバーの LibreOffice で開かずに済む。

## 採らなかった案

- `reportlab`・HTML テンプレートで PDF を直接作る（体裁を二重に作り込むことになる）。
- モデルが PDF を作るコードを書く（体裁が毎回変わりうる。値の写し間違いがありうる）。

## AI への指示

- 変換してよいファイルの出所を、MIME や拡張子だけで決めない（Sandbox も .docx・.pptx を出力できる）。

## 守るテスト

- `agent/backend/tests/test_pdf_tool.py`: PDF だけ・両方の渡し方、出所の違うファイルを断る、失敗したら元のファイルを残す、承認なしで完了する。
- `agent/backend/tests/test_pdf_convert.py`: 時間切れ・取消で子の process まで止める、秘密を渡さない、字体の埋め込みを確かめる。
