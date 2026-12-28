# 既存環境の更新手順（#7340 解析サービス用の env ファイルの廃止）

RAG のサービス管理は、解析・前処理のサービスを起動・再起動するたびに、OCI Enterprise AI の接続と API key を `rag/backend/service-runtime.env` に書いていた。読むサービスが無いので、書くのをやめ、systemd の unit からも外した。文書の解析・前処理の結果と、backend からのモデルの呼び出しは変わらない。

- **migration**: 無い。画面は止まらない。
- **環境変数**: `RAG_SERVICE_RUNTIME_ENV_FILE` は読まなくなった。`.env` に残っていても起動する。
- **モデルの設定を変えた後**: 解析サービスの再起動は要らない。

## 更新

[共通の更新手順](../../deployment.md) に従う。OCI Compute では `sudo platform/deploy/suite-update.sh` の後の `sudo platform/deploy/suite-restart.sh` が、unit を書き直し、残っている `service-runtime.env` を消して、起動中のサービスを再起動する。

`rag/scripts/rag-services.sh` で unit を作った環境では、`rag/scripts/rag-services.sh install` を実行してから、`rag/backend/service-runtime.env` を消す（`install` が unit を書き直し、起動中のサービスを再起動する）。

## 確認

リポジトリの直下で実行する。1 つ目は「No such file or directory」、2 つ目は 0 件になる。

```bash
sudo ls rag/backend/service-runtime.env
```

```bash
sudo grep -l 'service-runtime.env' /etc/systemd/system/production-ready-rag-*.service | wc -l
```

## 戻し方

旧版を配備し直す。旧版の unit は、このファイルが無くてもサービスを起動する。ファイルは、サービス管理で起動・再起動したときに旧版が作り直す。
