---
id: D-6273
status: approved
decided: 2026-12-09
issue: 6273
guards:
  - rag/backend/tests/test_vision_prompt_editing.py
  - rag/backend/tests/test_prompt_overrides_6273_vision_migration.py
  - rag/backend/tests/test_answer_prompts.py
---

# D-6273 図・画像の読み取りで編集できる指示は 2 つだけ・固定の部品は 1 つの欄で示す

## 決定

図・画像の読み取りで利用者が編集できる指示は、入力テンプレート（`image_retrieval`）と共通の読み取り指示（`picture_description.rules`）の 2 つだけにする。system・対象（図 / 表）の指示・周辺の画像と記録・原ファイルの図形の読み方・出力形式は、コードの固定の指示にする。保存値は読まず、`PUT` / `DELETE /api/settings/answer-prompts/{key}` は 422 を返す。

設定画面では、段の読み取り専用の部品を処理の順に 1 つの読み取り専用の欄へまとめ、部品ごとに「━━ 部品の名前（使う条件） ━━」の見出しを付ける（生成の段など、ほかの段も同じ）。

固定にした 6 つの key（`picture_description.system`・`.picture`・`.table`・`.contextImage`・`.contextRecords`・`.sourceShapes`）の保存済みの上書きは、データを消す migration `20261209_6273_vision_prompt_overrides` で消す（D-619 により承認が要る）。

## 理由

固定にした部品は、システムが付ける入力（target_highlight の枠・metadata の key・接続線の座標）の契約と 1 対 1 で対応する。利用者が書き換えると契約と食い違い、読み取りが崩れても画面からは分からない。利用者の方針は共通の読み取り指示に書けば足りる（#4782 の `drop-uneditable-prompt-overrides` と同じ扱い）。部品ごとの読み取り専用の欄が並ぶと、何を編集できるかが分かりにくい。

## 採らなかった案

- 例の metadata で送る全文を組み立てて 1 つの欄に示す: 実際の入力ごとに部品の有無が変わるので、例の全文は実際に送る文と一致しない。部品と使う条件を示す方が正確。
- 固定にした部品の保存値を残し、読まないだけにする: 使われない値が残り、画面・API と DB の内容が食い違う。

## AI への指示

- 固定にした部品を編集できるように戻さない。戻す要求が出たら、この決定を変える Issue（影響度 HIGH）を先に作る。
- プロンプトの部品を編集できなくするときに触る場所は `docs/knowledge/playbook/ACE-6288-1.md`。
- 既存の環境の更新は [6273 の更新手順](../deployment/updates/6273-vision-fixed-prompt-parts.md)。

## 守るテスト

- `rag/backend/tests/test_vision_prompt_editing.py`（編集できるのは `picture_description.rules` だけ・固定の部品は 422・残った保存値は送る文を変えない）
- `rag/backend/tests/test_prompt_overrides_6273_vision_migration.py`（migration が 6 つの key の行だけを消す）
- `rag/backend/tests/test_answer_prompts.py`（読み取り専用の key は 422・知らない key は 404）
