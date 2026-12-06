# 既存環境の更新手順（#2042 XML ツリー JSON を使用エンジンにする・OCI Vision / ASR の parser とファイル準備の 2 つの変換方式の削除）

XML ツリー JSON の解析（`parser-xml-tree-json`）を、形式を見て自動で回す例外から、Docling・Unstructured と同じ使用エンジン
（`RAG_PARSER_ADAPTER_BACKEND=xml_tree_json`）にした。形式で自動に回すスイッチは削除した。あわせて、OCI Generative AI（Vision）の
parser（`parser-oci-genai-vision`、18027）と GPU の ASR の parser（`parser-asr`、18026）を削除した（音声の文字起こしは
その後 backend の OCI AI Speech で行っていたが、#3369 で音声・動画の取込ごと削除した。取込の「図・画像を AI で読み取る」
（OCI Enterprise AI の VLM）は変わらない）。
「ファイル準備」の変換方式のうち、スキャン画像の補正（`preprocess-image-enhance`、18015）と URL→Markdown
（`preprocess-url-to-markdown`、18014）も削除した。保存済みの設定・文書レシピにこの 2 つが残っていても、読み込み時に
「変換なし」（passthrough）として扱い、次に保存すると消える。
`parser-xml-tree-json` は統合 stack と `rag-services.sh install` の既定で配備・起動する。DB の migration は無い。

1. 本番（OCI Compute）: `sudo platform/deploy/suite-update.sh` だけでよい（stack の再適用は要らない）。`rag/init_script.sh` は
   必ず配備する parser（`parser-docling`・`parser-xml-tree-json`）を、以前の stack が書いた `/u01/aipoc/props/rag_services.txt`
   に無くても足し、提供しなくなったサービス（`parser-oci-genai-vision`・`parser-asr`・`preprocess-image-enhance`・`preprocess-url-to-markdown` など）は読み飛ばして、
   `rag_services.txt` を今の一覧に書き戻す（所有者と mode は保つ。書けなくても配備は続ける）。初めて入る
   `production-ready-rag-parser-xml-tree-json.service` は venv と unit を作って起動（`enable --now`）し、削除したサービスの
   unit は止めて（`disable --now`）消し、sudoers も今の unit だけで作り直す。`/var/log/rag-init.log` に
   `Adding required RAG service ...`・`Skipping RAG service that is no longer provided: ...`・
   `Removing systemd unit that is no longer deployed: ...` が出る。
2. 開発: 登録済みの削除したサービスの unit を止めて消し、`scripts/rag-services.sh install` で `parser-xml-tree-json` を登録して
   sudoers を作り直す（`install` は今のサービスの unit しか探さないため、削除したサービスの unit は手で消す）。

   ```bash
   sudo systemctl disable --now production-ready-rag-parser-asr.service production-ready-rag-parser-oci-genai-vision.service \
     production-ready-rag-preprocess-image-enhance.service production-ready-rag-preprocess-url-to-markdown.service
   sudo rm -f /etc/systemd/system/production-ready-rag-parser-asr.service \
     /etc/systemd/system/production-ready-rag-parser-oci-genai-vision.service \
     /etc/systemd/system/production-ready-rag-preprocess-image-enhance.service \
     /etc/systemd/system/production-ready-rag-preprocess-url-to-markdown.service
   sudo systemctl daemon-reload
   scripts/rag-services.sh install            # rag/ で実行。--cpu の既定に parser-xml-tree-json が入る
   ```

   使っていなかった venv（`services/parsers/asr/.venv`・`services/parsers/oci_genai_vision/.venv`・
   `services/preprocess/image_enhance/.venv`・`services/preprocess/url_to_markdown/.venv`）が残っていれば消してよい。
3. backend・取込 worker を再起動する。XML ツリー JSON の文書を取り込むには、「取込・検索・回答設定 › 文書解析」の既定か、文書の
   処理レシピの使用エンジンで「XML ツリー JSON」を選ぶ。Docling のままの `.json` は取込前に止まる。
4. 取込済みの文書は今の解析結果のまま（再処理すると、その文書の使用エンジンで解析し直す）。
