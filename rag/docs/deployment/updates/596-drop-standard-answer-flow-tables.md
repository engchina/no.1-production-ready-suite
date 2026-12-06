# 既存環境の更新手順（#596 標準の回答フローのテーブルの削除）

#595 で標準の回答フロー（`standard`）のコードを削除した後、#596 で、それだけが使っていたデータベースのオブジェクトを片付けた。システムテーブルの更新（migration `20260930_005_retire_standard_engine_objects`）が次を行う。あるものだけを消し、無ければ何もしない（冪等）。

- **削除するテーブル**: `rag_prompt_versions`（system prompt の版）・`rag_generation_settings`（回答スタイルの設定）・`rag_agent_memories`（Agent Memory）。index・制約はテーブルと一緒に消える（sequence は持っていない）。システムテーブルの全再作成でも、残っていれば消す。
- **削除する行**: `rag_role_permissions` のメニュー権限 `menu.settings_grounding` / `menu.settings_generation` / `menu.settings_agentic`（#595 から読み込み時に捨てていた値。共通のロール管理の権限昇格の判定が生の値を読むため、行も消す）。

## 残すもの

- **`rag_answer_records.answer_engine` の列**: 保存済みの回答の記録（履歴）が、どの回答の方式で作られたかを表す。新しい記録には常に同じ値を書く。
- **監査 `rag_search_audit` の標準の回答フローの内訳の列**（`memory_plan_id`・`agent_memory_*` など）: 既存の監査の行を変えないため残し、今は既定値を書く。
- **文書構造索引の構築（`rag_graph_*`）と navigation の要約の取り込み**: ナレッジベースの関係図と文書詳細が使う（関係情報のうち、読む経路の無かった claims / community summary の表は #621 で削除した）。

## 手順

**システムテーブルを更新すると、3 つのテーブルの行は戻せない。** `rag_agent_memories` は更新の前に書き出す。`init_script.sh` の再実行と画面の「システム設定 > データベース > RAG システムテーブル」の更新も、システムテーブルを更新する（`init_script.sh` は `system_schema_cli initialize` を実行する）ので、書き出してから行う。この migration はデータを削除するので、#619 から更新は承認（CLI の `--allow-destructive`・画面の確認ダイアログ）が無ければ止まる（上の「既存環境の更新手順の共通の注意」）。

1. #596 の版のコードを取得する（`git pull` など）。まだ backend の再起動・`init_script.sh` の再実行・システムテーブルの更新はしない。
2. `rag_agent_memories` を書き出す。書き出しの CLI（`app.rag.legacy_export`）は標準ライブラリと既存の Oracle 接続だけを使うので、取得したコードを今の venv で実行できる（import のエラーになる場合は、先に backend の venv を `uv sync --locked --no-dev` で更新する。Compute ではリポジトリの所有者 `opc` で実行する）。テーブルが無い環境では何も書かずに `"status": "table_missing"` を出して終わる。`rag_prompt_versions`・`rag_generation_settings` も残したい場合は、`--table` を変えて同じように書き出す。

   ```bash
   # OCI Compute（init_script.sh で配備した環境）
   cd /u01/aipoc/no.1-production-ready-suite/rag/backend
   sudo -u ragsvc mkdir -p /var/lib/production-ready-rag/exports
   sudo -u ragsvc HOME=/var/lib/production-ready-rag .venv/bin/python -m app.rag.legacy_export \
     --table rag_agent_memories --output /var/lib/production-ready-rag/exports/rag_agent_memories.jsonl

   # ローカル
   cd rag/backend
   uv run python -m app.rag.legacy_export --table rag_agent_memories --output ~/rag-exports/rag_agent_memories.jsonl
   ```

   出力は 1 行 1 レコードの JSON Lines（列名は小文字、日時は ISO 8601、CLOB は文字列、JSON の列は object、`embedding` は数値の配列）。書き終えてから出力先に置くので、途中で失敗したときは出力先にファイルを残さない。記憶の本文など利用者の入力を含むので、ファイルは所有者だけが読める権限（600）で作る。保管と削除は運用の規則に従う。標準出力の `row_count` が DB の件数（`SELECT COUNT(*) FROM rag_agent_memories`）と合うことを確かめる。
3. backend と frontend を再起動する（`init_script.sh` を再実行する場合は、手順 4 もあわせて行われる）。削除するテーブルはもう使わないので、システムテーブルを更新する前でも動く。
4. システムテーブルを更新する。データを削除する migration なので承認を付ける（#619）。画面の「システム設定 > データベース > RAG システムテーブル」からでもよい（「作成・更新」の確認ダイアログで「削除して更新」を押す）。

   ```bash
   cd /u01/aipoc/no.1-production-ready-suite/rag/backend
   sudo -u ragsvc HOME=/var/lib/production-ready-rag .venv/bin/python -m app.rag.system_schema_cli initialize --allow-destructive
   ```

5. `system_schema_cli status` が `ready` で、`retired_objects` と `pending_versions` が空であることを確かめる。
