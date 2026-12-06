# 既存環境の更新手順（#2099 品質評価の設定比較の名残の列の削除）

#2088 で品質評価の設定比較を削除した後も DB に残っていた、設定比較だけが使った列・索引と job の種類を消した。画面・API の
挙動は変わらない（#2088 の後のコードはどれも読み書きしていない）。

1. システムテーブルを更新する（migration `20261016_001_retire_evaluation_compare`）。設定比較の job の行
   （`rag_evaluation_jobs.kind = 'compare'`）を削除し、`kind` の CHECK を `'run'` だけにし、列
   `rag_evaluation_jobs.current_experiment_id`・`rag_evaluation_runs.best_experiment_id` と索引
   `rag_evaluation_runs_best_experiment_idx` を削除する（あるときだけ。何度当てても同じ）。**データを削除する migration
   なので、承認（CLI の `--allow-destructive`・画面の確認ダイアログ）が要る**（上の「既存環境の更新手順の共通の注意」）。
   評価の結果（`rag_evaluation_runs` の行と `result_json`）は残る。設定比較の job の記録が要るときだけ、更新の前に
   `rag_evaluation_jobs` を書き出す。
2. backend の更新との順序は問わない（更新の前のコードも、消す列・値を使っていない）。
