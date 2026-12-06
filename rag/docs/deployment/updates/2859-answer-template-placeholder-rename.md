# 回答テンプレートの placeholder の改名（#2859）

schema の更新で `20261021_001_answer_prompt_placeholders` を適用すると、保存済みの
`vlm_answer` の `{{images}}` は `{{answer_context}}`、`{{image_metadata}}` は
`{{evidence_metadata}}` になります。指示本文と更新時刻は保持し、画像読み取り専用の
`image_retrieval` は変更しません。schema の更新と backend の更新を合わせて行ってください。
ファイルに保存する SDK の構成では、`prompts/vlm_answer.txt` をバックアップしてから同じ
placeholder を置き換えます。旧名を実行時に展開する互換処理はありません。
