---
id: D-5922
status: approved
decided: 2026-11-27
issue: 5922
guards: []
---

# D-5922 辿って広げる図は Cytoscape.js の共有画布、表のカードの図は React Flow

## 決定

ノードを辿って広げる探索の図（RAG の Wiki の図、NL2SQL の概念図の「全体」）は、`@production-ready/ui/graph-explorer` の共有画布（Cytoscape.js と fcose の配置）で描く。操作は Neo4j Browser / Bloom を基準にそろえる（力の配置、隣接の展開、詳細は画布の外、種類ごとの色と凡例、関係の種類の絞り込み、ドラッグ、範囲選択、右クリック）。表のカードと線で読む図（NL2SQL の物理 ER と SQL の接地の経路）は `@production-ready/ui/graph`（React Flow）のままにする。

## 理由

React Flow の固定の配置（同心円・格子）では、250 を超えるノードで線が重なり、名前を読める縮尺で収まらなかった（#5922）。探索の図と、表を読む図では要る操作が違う。

## 採らなかった案

- 探索の図を React Flow のまま描く（#5922 より前）。
- Neo4j の描画の library を入れる: 操作の基準として学ぶだけにする。
- 縮めたときに節点の名前を拡大して読ませる: 密な図で名前が重なった（#5957）。
- 開いた直後に全体を収める: 名前が 1 つも読めない縮尺になった（#5973）。

## AI への指示

- 探索の図を製品に直接描かず、共有画布を使う。図の色はデザインシステムのトークンを使う（`platform/docs/design-system/ARCHITECTURE.md`）。

## 守るテスト

- なし（library の選定は `ARCHITECTURE.md` の規定で、この決定だけを確かめるテストは特定していない）
