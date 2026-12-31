---
id: D-7500
status: approved
decided: 2026-12-31
issue: 7500
guards:
  - platform/packages/system-settings/tests/file-dropzone.test.tsx
  - nl2sql/backend/tests/test_nl2sql_quality_evaluation_workbook.py
  - nl2sql/frontend/tests/e2e/quality-evaluation.spec.ts
  - rag/frontend/e2e/evaluation-suite.spec.ts
  - agent/frontend/e2e/evaluation.spec.ts
---

# D-7500 ファイルを選ぶ欄は、3 製品で 1 つの部品と 2 つの形にする

## 決定

- ファイルを選ぶ欄は共有の `FileDropzone` 1 つ。形は 2 つだけ持つ。
  - **大きい枠（既定）**: 中身を読み込むファイル（Excel・CSV・SQL・文書）。
  - **1 行の枠（`variant="compact"`）**: 中身を見ない鍵・証明書（PEM・Wallet・CA 証明書）。
- 大きい枠の並びは「欄の名前と、その右のテンプレート（用語集・共通ルールはエクスポート）→ 1 行の説明 → 枠（形式・行数・サイズの上限）→ 閉じた『列構成と記入ルール』」。該当が無い画面では、その部分を出さない。
- クリアは、選んだときだけ欄の名前の右に出す。
- NL2SQL の「品質評価」の Excel も、RAG と同じく選んだ時点で検証する。誤りは場所と内容の表、無ければ読み込んだケースと実行見込みを出す。検証は何も保存しない。
- Agent は、評価セットの編集画面で同じ枠を使う。評価ケースを置き換える前の確認は残す。
- 行数・件数・サイズの上限の値は変えない。NL2SQL の表への取り込みの行数は、設定（`NL2SQL_CSV_IMPORT_MAX_ROWS`）で変わるので枠に出さない。
- **対象外**: チャットの添付（会話の入力欄の一部）。

## 理由

利用者の決定（2026-12-31）。同じ「ファイルを渡す」操作の形・テンプレートの場所・説明の場所が画面ごとに違った。NL2SQL の評価は、開始を押すまで Excel の誤りが分からなかった。

## 採らなかった案

- 鍵・証明書も大きい枠にする: 設定の欄が縦に伸び、中身の説明も上限も書くことが無い。
- Agent の「品質評価」の最初の画面にも Excel の欄を置く: Agent の入力は評価セットで、置き場所が 2 つになる。

## AI への指示

- 製品に別のアップロードの枠を作らない。中身を読み込むファイルには `compact` を使わない。

## 守るテスト

`guards` の D-7500 のテスト。部品の並び・上限の表示・クリアの出し方と、NL2SQL の検証（行・列を返し、評価を作らない）、3 製品の品質評価の画面を確かめる。
