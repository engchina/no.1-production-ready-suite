---
id: D-7423
status: approved
decided: 2026-12-29
issue: 7423
guards:
  - rag/backend/tests/test_graph_candidate.py
  - rag/backend/tests/test_graph_source_evidence.py
  - rag/backend/tests/test_graph_diff.py
  - rag/backend/tests/test_graph_dispatch.py
---

# D-7423 Graph を構築するとき、Oracle に渡す写しの表記をそろえる

[D-7184](./D-7184-graph-extraction-settings.md) の「全角・半角・空白だけが違う名前もまとめない」のうち、全角・半角の部分を置き換える。

## 決定

- 構築と「差分を反映」で Oracle に渡す原文の写し（`<Graph の名前>_S`）だけ、検索の索引と同じ `fold_text`（NFKC・波線・ダッシュ・書式文字）でそろえる。
- 保存した原文・根拠の表示・hash・権限の確認は、原文のまま使う。質問も変えない。
- 空白の有無、大文字と小文字、略称・旧称が違う名前はまとめない。まとめるための設定も持たない。
- この決定の前に構築した Graph は、そのまま検索に使える。「差分を反映」は断り、「Graph を再構築」だけを出す（[D-7325](./D-7325-graph-diff.md) の「モデルを変えた後」と同じ扱い）。

## 理由

同じものが全角と半角で書かれていると、Oracle は別のエンティティにし、文書をまたいだ関係がつながらない。合成の 72 件の文書で比べると、表記がばらつく対象について 3 つの原文が要る質問で、必要な原文が上位 20 件に入る割合が、0.58 / 0.63 から 0.96 / 0.96 になった（構築を 2 回ずつ）。表記がそろった対象と、1 つの原文で答えられる質問の上位 3 件は変わらなかった。

## 採らなかった案

- 構築の後に、名前が近いエンティティをまとめる: Oracle の表を直接変えることになり、検索の結果と合わなくなる。
- `CREATE_KNOWLEDGE_GRAPH` の分割の `normalize`: 断片と原文の照合ができなくなる。
- 以前の Graph にも差分を反映する: 足した行だけ表記が変わり、今までつながっていた全角の名前が切れる。
- 質問の側もそろえる: 結果にはっきりした差が無かった。

## AI への指示

原文を Oracle の写しと同じ形に書き換えない。写しの本文の作り方（`graph_text`）を変えるときは、`GRAPH_TEXT_FORM` の名前も変える。変えないと、違う表記の行が 1 つの Graph に混ざる。

## 守るテスト

- `rag/backend/tests/test_graph_candidate.py` で、写しだけがそろうこと、hash が原文のままなこと、原文の表記の断片を断ることを確かめる。
- `rag/backend/tests/test_graph_diff.py` で、差分で足す行も同じ形になることを、`test_graph_dispatch.py` で、本文の渡し方が違う Graph に差分を反映しないことを確かめる。
- `rag/backend/tests/test_graph_source_evidence.py` で、そろえた後に文字が残らない本文は元のまま渡すことを確かめる。
