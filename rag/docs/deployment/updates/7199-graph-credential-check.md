# 既存環境の更新手順（#7199 Graph Credential の「接続を確認」）

「Graph Credential」の画面から、認証情報が使えるかを確かめられるようにした。

- **migration・設定**: 無い。
- **API**: `POST /api/settings/graph-credential/check` を足した（権限は `menu.settings_graph_credential`）。`GET /api/settings/graph-policy` の `reasons` に `MISSING_PROPERTY_GRAPH_PRIVILEGE` を足した。これまでは `DATABASE_UNAVAILABLE` に含めていた。`POST /api/graph/search` は、認証情報が原因の失敗で `error_code` に `GRAPH_CREDENTIAL_UNAVAILABLE` を返す（503）。

## 更新

[共通の更新手順](../../deployment.md) に従って、backend と frontend を同時に更新する。認証情報の作り直しと Graph の再構築は要らない。

## 確認

運用設定の「Graph Credential」で「接続を確認」を押すと、「OCI に接続し、埋め込みモデルを利用できました。」と出る。

## 戻し方

旧版の backend と frontend に同時に戻す。保存したデータは変わらない。
