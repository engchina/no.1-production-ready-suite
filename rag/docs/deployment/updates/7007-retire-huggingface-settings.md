# 既存環境の更新手順（#7007 HuggingFace 設定の廃止）

運用設定の「HuggingFace 設定」の画面・API・権限と、`RAG_HUGGINGFACE_TOKEN`・`RAG_HUGGINGFACE_ENDPOINT` を削除した。文書解析のモデルは配備のスクリプトが取得し、サービスは取得済みのモデルだけを読む（`HF_HUB_OFFLINE=1`）。画面の値はどちらにも使われていなかったので、文書解析・モデルの取得・検索・回答の動きは変わらない。使うモデルはすべて公開されていて、token は要らない。

- **migration**: `20261222_7007_retire_huggingface_settings` は `RAG_ROLE_PERMISSIONS` から `menu.settings_huggingface` を削除する。破壊的の印があり、**承認つきの更新が済むまで RAG と Agent の画面は使えない**。
- **権限**: この権限だけを持つロールは、開ける画面が無くなる。必要なら別の権限を付ける。

## 更新

[共通の更新手順](../../deployment.md) に従い、「作成・更新」で破壊的な変更を承認する。OCI Compute では `sudo platform/deploy/suite-update.sh` の後に次を実行し、`sudo platform/deploy/suite-restart.sh` で確かめる。

```bash
sudo -u ragsvc HOME=/var/lib/production-ready-rag .venv/bin/python -m app.rag.system_schema_cli initialize --allow-destructive
```

`rag/backend/.env` に `RAG_HUGGINGFACE_TOKEN`・`RAG_HUGGINGFACE_ENDPOINT` の行が残っていても読まない。token を保存していた場合は行を削除し、ほかで使っていなければ HuggingFace の画面で token を無効にする。

## 確認

運用設定に「HuggingFace」が無く、次が 0 になる。

```sql
SELECT COUNT(*) FROM rag_role_permissions WHERE permission_code = 'menu.settings_huggingface';
```

## 戻し方

旧版のアプリケーションに戻せば、画面と API は使える。適用後に戻すときは、必要なロールにこの権限を付け直し、`.env` の値を入れ直す。新しい版へもう一度更新する前に、適用の記録からこの migration の行を消す。残したままだと、付け直した権限の行が消えず、そのロールを保存できない。

```sql
DELETE FROM rag_schema_migrations WHERE migration_name = '20261222_7007_retire_huggingface_settings';
COMMIT;
```
