# 保管した platform の文書

> `platform/docs/` から保管（archive）へ移した文書の一覧。**今の仕様ではない。** 経緯をたどるときだけ読み、実装の根拠には今の仕様の文書（[../README.md](../README.md) の一覧）とコードを使う。
> 保管の基準と手順は [docs/agents/knowledge.md](../../../docs/agents/knowledge.md)「文書の大きさと保管」。本文は保管した時点のままで、文中の相対リンク・path・値は直していない（リンクは移す前の場所からの相対）。保管の理由は各文書の先頭の `reason` にもある。

| 文書 | 何の記録か | 保管の理由 | 保管した日 |
|---|---|---|---|
| [design-system-token-migration.md](./design-system-token-migration.md) | デザインシステムの引き渡し（基盤トークンの再設計。2026-09）のときの、移行の前の問題・移植の手順・実装前の確認事項・製品ごとの移行の作業（`design-system/README.md` と `ARCHITECTURE.md` §6 から切り出した） | 移行は終わり、互換層 `compat.css` は削除済み。今の構成は [design-system/README.md](../design-system/README.md) にある | 2026-12-07 |
| [design-system-initial-reference-implementation.md](./design-system-initial-reference-implementation.md) | 引き渡しのときの最初の参照実装（`Tabs` 〜 `AppShell` の React + インラインスタイルの jsx と props の宣言。`components-reference.md` の先頭から切り出した） | 今の部品（`.tsx` + Tailwind。アイコンは `LucideIcon`）と書き方・props が違う。今の参照は [design-system/components-reference.md](../design-system/components-reference.md) と `platform/packages/ui/src` | 2026-12-07 |
| [process-description-coverage.md](./process-description-coverage.md) | #3626 で確認・変更した処理の経過の工程名とモデルの用途の表示を、実装とテストへ対応づけた表 | 1 回の変更の記録。今の規則は [ux-contracts/run-history.md](../ux-contracts/run-history.md)「モデルの呼び出しの用途の表示」へ移した | 2026-12-07 |
