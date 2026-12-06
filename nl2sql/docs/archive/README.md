# NL2SQL の保管した文書

> 1 回きりの点検・移行・調査の記録を、保管の時点のまま置く（基準と手順は [docs/agents/knowledge.md](../../../docs/agents/knowledge.md)「文書の大きさと保管」）。**今の仕様ではない。** 今の仕様は [NL2SQL の文書の一覧](../README.md) の文書を読む。
> 本文は保管の時点のまま直さない（古い記述も記録として残す）。本文の中の相対リンクは、移す前の場所（`nl2sql/docs/`）からの path のまま。

| 文書 | 何の記録か | 保管の理由 | 保管した日 |
|---|---|---|---|
| [ai-utilization-action-review.md](./ai-utilization-action-review.md) | AI 活用の 4 画面（SQL 生成・SELECT SQL を実行・SQL から質問を生成・実行履歴）のボタンごとの再点検と、直した 5 件（2026-09-11） | 1 回きりの点検の記録で、今の仕様の判断に使わない（参照元が無い） | 2026-12-06 |
| [monorepo-server-migration.md](./monorepo-server-migration.md) | 稼働中の Compute を、単独 repo の配置から monorepo の配置へ 1 回だけ移す手順書（2026-09-25） | 1 回きりの移行の手順で、前提の実行ユーザーと製品ごとの Nginx site は今の配備に無い（今の手順は [compute-operations.md](../compute-operations.md)） | 2026-12-06 |
| [no1-sql-assist-gap-audit.md](./no1-sql-assist-gap-audit.md) | 旧版（Gradio の SQL 支援ツール）の機能を今の構成へ移した対応表と、Wallet の自動取得の移し方（2026-06-22） | 1 回きりの対応表で、記録の時点の記述が今の動作と合わない所がある（`.xls` の取り込み・Wallet の取得の手順）。今も正しい Wallet の規則は [backend-standard.md](../../../platform/docs/backend-standard.md)「Wallet の取得と設置」へ移した | 2026-12-06 |
| [ontology-playground-study.md](./ontology-playground-study.md) | 外部のオントロジー作成の道具の調査（構築の経路・表現・質問の接地）と、採る点・採らない点（2026-07-23） | 1 回きりの調査の記録。採否の結論は [reference-rag-projects.md](../reference-rag-projects.md) へ移した | 2026-12-06 |
| [operations-action-review.md](./operations-action-review.md) | 「改善・運用」の 5 画面のボタンごとの確認と、直した 8 件（2026-09-11） | 1 回きりの確認の記録で、今の仕様の判断に使わない（参照元が無い） | 2026-12-06 |
| [system-settings-action-review.md](./system-settings-action-review.md) | システム設定の 6 画面のボタンごとの確認と、直した 7 件（2026-09-11） | 1 回きりの確認の記録で、今の仕様の判断に使わない（参照元が無い） | 2026-12-06 |
