# 既存環境の更新手順（#7269 Excel を既定の設定のまま取り込めるようにする）

`RAG_PARSER_STRUCTURED_RECORDS_JSONL_ENABLED` の既定を `false` から `true` にした。Excel・CSV の形式別の既定
（Excel→JSONL・CSV→JSONL と構造化レコード JSONL）が、設定を足さなくても効く。migration は無い。
解析のサービス `parser-structured-records-jsonl` は、以前から必ず配備して起動している。

1. 本番（OCI Compute）: `sudo platform/deploy/suite-update.sh` で再配備する。開発は backend と取込 worker を再起動する。
2. 「取込・検索・回答設定 › 形式別の既定」の Excel と CSV の行に「全体の既定に従います」の理由が出ていなければ終わり。
3. 理由が出ているときは、保存済みの設定に無効の値が残っている（保存済みの値は変えない）。次のどちらかで残る。
   - `backend/.env` に `RAG_PARSER_STRUCTURED_RECORDS_JSONL_ENABLED=false` がある（以前の `.env.example` を写した環境）。
     行を消すか `true` にして、backend と取込 worker を再起動する。
   - 以前に「文書解析」で使用エンジンを保存した（`backend/parser-settings.json` の `structured_records_jsonl_enabled` が `false`）。
     「形式別の既定」の Excel の行で「Excel→JSONL」、CSV の行で「CSV→JSONL」を選び、どちらも「構造化レコード JSONL」と
     「固定分割」にして保存する。

無効のまま使う環境は、何もしなければ今の動きのまま（Excel・CSV は全体の既定に従う）。

変わる動き: 形式別の既定を保存していない環境では、これから取り込む・再処理する Excel・CSV が 1 行 1 chunk になる。
`backend/.env` で全体の解析エンジンを Unstructured にしていて、Excel・CSV を Unstructured で取り込んでいた環境も同じ
（今のまま使うなら、2 つの行を「全体の既定に従う」で保存する）。取り込み済みの文書は、再処理するまで変わらない。
