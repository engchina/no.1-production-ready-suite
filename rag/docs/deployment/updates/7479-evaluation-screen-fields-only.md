# 既存環境の更新手順（#7479 品質評価を画面で使う項目だけにする）

RAG の品質評価から、画面で使えない項目と同期の API を消す。消えるデータは無い。過去の評価・テストセットはそのまま開ける。

- **migration**: 無い。
- **消える API**: 同期の `POST /api/evaluation/run`。外部から呼んでいれば、「品質評価」の画面か `POST /api/evaluation/jobs/run` に替える。
- **無視される項目**: 評価の要求の `top_k`・`filters`・`knowledge_base_ids`・`thresholds`・`suite`・`rag_overrides` と、ケースの `split`・`reasoning_type`・`hops`・`category`・`include_superseded`・`conditions`・`turns`・`answerable`・`required_answer_points`・`required_conditions`。送ってもエラーにならず、使われない。評価は、選んだ検索・回答プロファイルと設定画面の値で動く。
- **画面**: 「質問の種類ごとの結果」の表が無くなる（Excel から実行した評価では元から出ない）。分けて集計するときは Excel の「分類」に書く。
- **Nginx**: `/api/evaluation/run` 用の長い待ち時間の設定が外れる。`suite-update.sh` が設定を作り直す。
- **設定**: 新しい設定は無い。

## 更新

[共通の更新手順](../../deployment.md) に従い、3 製品を一緒に更新する（`suite-update.sh`）。

## 確認

1. 「品質評価」で Excel を選んで評価を実行でき、指標と全体の判定が出る。
2. 「過去の評価」から、更新の前の評価を開ける。

## 戻し方

3 製品を同時に前の版へ戻す。データは変わっていない。
