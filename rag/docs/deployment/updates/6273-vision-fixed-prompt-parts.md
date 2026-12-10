# 既存環境の更新手順（#6273 図・画像の読み取りの固定の指示の保存値を消す）

図・画像の読み取りで編集できる指示を、入力テンプレート（`image_retrieval`）と共通の読み取り指示（`picture_description.rules`）の 2 つに絞った。system・対象（図 / 表）の指示・周辺の画像と記録・原ファイルの図形の読み方は、システムが付ける入力（target_highlight の枠・metadata の key・接続線の座標）の契約と対応するので、コードの固定の指示にした（#4782 の `drop-uneditable-prompt-overrides` と同じ扱い）。画面では、固定の指示と出力形式を送る順に 1 つの読み取り専用の欄で示す。

- **migration**: `20261209_6273_vision_prompt_overrides` が、`rag_answer_prompts` から次の `PROMPT_KEY` の行を消す。データを消すので破壊的の印があり、承認つきの更新（[deployment.md](../../deployment.md) の「既存環境の更新手順の共通の注意」）が要る。**承認するまで、RAG の画面はシステムテーブルの更新の案内で止まる。**
  - `picture_description.system`
  - `picture_description.picture` / `picture_description.table`
  - `picture_description.contextImage` / `picture_description.contextRecords` / `picture_description.sourceShapes`
- **影響**: 既定のままの環境では、LLM へ送る文は変わらない。上の 6 つを編集していた環境だけ、次の取込から既定の指示で読み取る（解析済みの文書は再解析するまで変わらない）。消した文は新しい編集欄へ写さない。独自の方針を残すなら、適用の前に控え、適用の後に「共通の読み取り指示」へ書き直す。編集できる key が減るため、既定のままでもプロンプトの版（`prompt_version`。回答の provenance・評価の manifest）の値が一度変わる（LLM へ送る文は同じ）。
- **API**: `PUT` / `DELETE /api/settings/answer-prompts/{key}` に、画面に読み取り専用で出す部品の key（上の 6 つ・`picture_description.contract`・`generation.fixed` など）を送ると 422。知らない key は今までどおり 404。
- **手順**:
  1. 編集した文を残すなら、適用の前に書き出す（例: `SELECT prompt_key, content FROM rag_answer_prompts WHERE prompt_key LIKE 'picture\_description.%' ESCAPE '\'`）。
  2. 本番（OCI Compute）は `sudo platform/deploy/suite-update.sh` の後に次を実行する（画面は「システム設定 › データベース › RAG システムテーブル」の「作成・更新」で承認する）。

     ```bash
     sudo -u ragsvc HOME=/var/lib/production-ready-rag .venv/bin/python -m app.rag.system_schema_cli initialize --allow-destructive
     ```

  3. `sudo -n ./platform/deploy/suite-restart.sh --no-build` で再起動と確認を行う（`rag schema OK`）。
- **確かめ方**: 適用の後、次の件数が 0 になる。

  ```sql
  SELECT COUNT(*) FROM rag_answer_prompts
  WHERE prompt_key LIKE 'picture\_description.%' ESCAPE '\' AND prompt_key <> 'picture_description.rules';
  ```

- **設定**: 変更なし。
- **決定**: [D-6273](../../decisions/D-6273-vision-fixed-prompt-parts.md)。
