# 回答テンプレートの読み方の差し込み（#4712）

`{{reading_rules}}` は回答テンプレートの必須の差し込み項目です。schema の更新で
`20261109_4712_answer_prompt_reading_rules` を適用すると、保存済みの `vlm_answer` の
`{{answer_context}}` の前に `{{reading_rules}}` が足されます。指示の本文は保持します。
schema の更新と backend の更新を合わせて行ってください。ファイルに保存する SDK の構成では、
`prompts/vlm_answer.txt` をバックアップしてから同じ位置に足します。実行時の互換処理はありません。
