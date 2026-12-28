# 既存環境の更新手順（#7007 HuggingFace 設定の廃止）

運用設定の「HuggingFace 設定」の画面・API・権限と、`RAG_HUGGINGFACE_TOKEN`・`RAG_HUGGINGFACE_ENDPOINT` を削除した。文書解析のモデルは配備のスクリプトが取得し、サービスは取得済みのモデルだけを読む（`HF_HUB_OFFLINE=1`）。画面の値はどちらにも使われていなかったので、文書解析・モデルの取得・検索・回答の動きは変わらない。使うモデルはすべて公開されていて、token は要らない。

- **migration**: `20261222_7007_retire_huggingface_settings` は `RAG_ROLE_PERMISSIONS` から `menu.settings_huggingface` を削除する。破壊的の印があり、**承認つきの更新が済むまで RAG と Agent の画面は使えない**。
- **権限**: この権限だけを持つロールは、開ける画面が無くなる。必要なら別の権限を付ける。

## 更新の前

token を保存していた場合は、平文の写しを残さないために、先に `rag/backend/.env` から `RAG_HUGGINGFACE_TOKEN`・`RAG_HUGGINGFACE_ENDPOINT` の行を消す。`suite-restart.sh` は実行のたびに `.env` を配備の元（props）へ写し、前の写しを `recovery/<時刻>/` に残すので、後から消すと写しに残る。

## 更新

[共通の更新手順](../../deployment.md) に従い、「作成・更新」で破壊的な変更を承認する。OCI Compute では `sudo platform/deploy/suite-update.sh` の後に次を実行し、`sudo platform/deploy/suite-restart.sh` で確かめる。

```bash
sudo -u ragsvc HOME=/var/lib/production-ready-rag .venv/bin/python -m app.rag.system_schema_cli initialize --allow-destructive
```

旧版は token を `rag/backend/service-runtime.env` にも `HF_TOKEN` として書いた。#7340 より前の版では、更新だけでは消えないので、サービス管理で「有効」なサービスを 1 つ再起動して書き直す（ほかの値も今の設定で書き直される）。#7340 以降は、[再配備がファイルごと消す](./7340-remove-service-runtime-env.md)。以前の更新で作られた `recovery/` の写しに残ることもある。token をほかで使っていなければ、HuggingFace の側で無効にするのが確実。

## 確認

運用設定に「HuggingFace」が無く、次がどちらも 0 になる（1 つ目はリポジトリの直下で実行する。#7340 以降はファイルが無いので「No such file or directory」になる）。

```bash
sudo grep -c '^HF_' rag/backend/service-runtime.env
```

```sql
SELECT COUNT(*) FROM rag_role_permissions WHERE permission_code = 'menu.settings_huggingface';
```

## 戻し方

旧版のアプリケーションに戻せば、画面と API は使える。適用後に戻すときは、必要なロールにこの権限を付け直し、`.env` の値を入れ直す。新しい版へもう一度更新する前に、適用の記録からこの migration の行を消す。残したままだと、付け直した権限の行が消えず、そのロールを保存できない。

```sql
DELETE FROM rag_schema_migrations WHERE migration_name = '20261222_7007_retire_huggingface_settings';
COMMIT;
```
