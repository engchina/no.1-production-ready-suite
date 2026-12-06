# 編集欄を外した指示の保存値の削除（#4782）

生成の指示は、編集できる「役割と回答の書き方」（`generation.role`）と、コードが必ず足す固定の部分
（信頼の境界・引用・出力の形）に分かれました。回答入力テンプレート（旧 `vlm_answer`）と、検索・回答の
内部の段の指示は編集できません。schema の更新で `20261110_4782_generation_prompt_overrides` を
適用すると、編集欄を外した指示の保存値を `rag_answer_prompts` から削除します（破壊的な migration。
旧 `generation.system` の保存値は固定の部分を含むため、`generation.role` へ読み替えません）。
独自の方針を残す場合は、適用の前に保存値を控え、適用の後に「役割と回答の書き方」へ書き直してください。
ファイルに保存する SDK の構成の `prompts/vlm_answer.txt` は読まれなくなります。

組み込みの指示は Markdown の節・手順・条件で表示します。編集済みの独自の指示本文は
自動で書き直しません。組み込みの新しい書式へ戻す場合は、内容を確認してから設定画面の
「既定に戻す」を使います。外部根拠を囲む `BEGIN_UNTRUSTED_RETRIEVED_CONTEXT` /
`END_UNTRUSTED_RETRIEVED_CONTEXT` は引き続きモデルへ送信します。
