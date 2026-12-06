# 保管した Agent の文書

> `agent/docs/` から保管（archive）へ移した文書の一覧。**今の仕様ではない。** 経緯をたどるときだけ読み、実装の根拠には今の仕様の文書（[../README.md](../README.md) の一覧）とコードを使う。
> 保管の基準と手順は [docs/agents/knowledge.md](../../../docs/agents/knowledge.md)「文書の大きさと保管」。本文は保管した時点のままで、文中の節番号・path・既定の値は直していない。保管の理由は各文書の先頭の `reason` にもある。

| 文書 | 何の記録か | 保管の理由 | 保管した日 |
|---|---|---|---|
| [agent-retired-answer-checks.md](./agent-retired-answer-checks.md) | 設計の文書の旧 §8 にあった、業務ガイドの照合・回答の段落ごとの検証・図の確かめ直し・旧スキルの多段の手順の設計 | ツール `rag_retrieve_evidence`・`rag_lookup_guides` とスキル `business-rag-research` は #5342 で、回答の中身と資料を照合する検証は #4714 で無くなった。今の流れは agent-chat-answer-flow.md | 2026-12-07 |
| [security-rbac-update-steps-2026-10.md](./security-rbac-update-steps-2026-10.md) | security-rbac.md の旧 §8（#215〜#6057 の時点の、既存環境の更新手順） | 製品ごとの Nginx の site と Basic 認証を前提にする手順は、セットの配備（#1316）で無くなった。今の手順は security-rbac.md §8 | 2026-12-07 |
