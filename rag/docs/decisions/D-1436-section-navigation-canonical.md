---
id: D-1436
status: approved
decided: 2026-10-11
issue: 1436
guards:
  - rag/backend/tests/test_section_chunk_map.py
  - rag/packages/rag_engine/tests/test_section_expansion.py
---

# D-1436 章節ナビゲーションを章節の正本にし、chunk・embedding と切り離す

## 決定

文書の「章節ナビゲーション」（人の編集を含む）を章節の正本にする。章節を直しても chunk・embedding・ベクトル索引は作り直さず、章節と chunk の対応だけを決め直す（#1438）。回答は、当たった chunk を含む章節から親の章節へ段階的に広げて文脈に入れる（コードの既定は有効。全体設定で切り替える）。Agent（MCP）も同じ章節を読む。

## 理由

複数のページにまたがる章節を回答に使えず、長い文脈は切り詰めるだけだった（#1436）。章節の編集は何度でも起こるので、編集のたびに再分割・再 embedding を走らせない。

## 採らなかった案

- 章節の編集に合わせて chunk を作り直す。
- chunk の分割の見出しを章節の正本にする。

## AI への指示

- 章節の保存・抽出規則の変更の経路に、chunk・embedding・ベクトル索引を書き換える処理を足さない。
- 広げる段の数・入力の上限・止める条件の値は、この決定の後に変わっている（#5812・#5820）。値は今のコードと `rag/docs/` を正とし、この決定は「正本」と「切り離し」と「段階的に広げる」ことだけを定める。

## 守るテスト

- `rag/backend/tests/test_section_chunk_map.py::test_saving_or_resetting_sections_rebuilds_only_the_map`（D-1436）
- `rag/packages/rag_engine/tests/test_section_expansion.py`（D-1436。章節から親の章節へ広げる）
