# 既存環境の更新手順（#7340 解析サービス用の env ファイルの廃止）

RAG のサービス管理は、解析・前処理のサービスを起動・再起動するたびに、OCI Enterprise AI の接続と API key を `rag/backend/service-runtime.env` に書いていた。読むサービスが無いので、書くのをやめ、systemd の unit からも外した。文書の解析・前処理の結果と、backend からのモデルの呼び出しは変わらない。

- **migration**: 無い。画面は止まらない。
- **環境変数**: `RAG_SERVICE_RUNTIME_ENV_FILE` は読まなくなった。`.env` に残っていても起動する。
- **モデルの設定を変えた後**: 解析サービスの再起動は要らない。

## 更新

[共通の更新手順](../../deployment.md) に従う。OCI Compute では `sudo platform/deploy/suite-update.sh` だけでよい。中で呼ぶ `rag/init_script.sh` が、unit を書き直し、残っている `service-runtime.env` を消して、起動中のサービスを再起動する。

`rag/scripts/rag-services.sh` で unit を作った環境では、次の順に行う。

1. backend を新しい版で起動し直す（旧版の backend は、サービス管理の操作でファイルを作り直す）。
2. `rag/scripts/rag-services.sh install` を実行する。unit を書き直し、起動中のサービスを再起動する。Unstructured を登録している環境では、`rag/scripts/rag-services.sh install --unstructured` も実行する。
3. `rag/backend/service-runtime.env` を消す。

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
