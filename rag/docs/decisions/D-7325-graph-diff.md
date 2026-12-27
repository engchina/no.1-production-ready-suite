---
id: D-7325
status: approved
decided: 2026-12-27
issue: 7325
guards:
  - rag/backend/tests/test_graph_diff.py
  - rag/backend/tests/test_graph_publication.py
  - rag/backend/tests/test_graph_build_worker.py
  - rag/backend/tests/test_graph_overview.py
  - rag/backend/tests/test_graph_delete.py
  - rag/backend/tests/test_system_schema_manager.py
  - rag/frontend/e2e/graph-settings.spec.ts
---

# D-7325 変わったファイルだけを「差分を反映」で Graph に反映する

[D-7164](./D-7164-graph-official-search.md) のうち、「毎回その KB の全文書を抽出し直す」と、`dml_maintenance` を使わないことを置き換える。ボタンを押したときだけ変えること、KB をまたいで抽出の結果を使い回さないことは変えない。

## 決定

- 追加・更新・削除したファイルは、「差分を反映」を押したときにまとめて反映する。自動では反映しない。変わっていないファイルは抽出し直さない。
- Graph は `dml_maintenance => TRUE` で作り、KB ごとの原文の写しの表に足す・消すことで反映する。`ADD_SOURCE` / `REMOVE_SOURCE` は使わない。取り込みのジョブは 1 分間隔。
- 使用中の Graph を直接変える。途中の状態と、一部だけの反映を受け入れる。失敗したファイルの名前を示し、「再試行」と「再構築」を出す。
- 構築設定かモデルを変えた後と、この決定より前に作った Graph では、理由を示して「再構築」だけを出す。以前の Graph は自動で移さない。
- 反映の途中で取り消す操作は置かない。
- 構築履歴に「全体」「差分」の種類と、差分の件数（追加・削除・更新）を出す。
- 関係とその説明は、公開した版だけを出す。原文は、その人が読めるものなら反映の途中でも出る。写しの行の番号は使い回さず、関係の説明は公開のときに根拠と一緒に写したものを使う。
- 実体と関係の説明が、残った原文だけから作り直されるまで公開しない。作り直しに失敗したら公開せず、「再試行」と「再構築」に任せる。
- システムテーブルの全再作成は、管理表より先に Graph を消す。使っていない残りから消し、消せない Graph か実行中の構築があれば、使用中の Graph と管理表を残して止める。この製品が作ったと確かめられないものは消さない。

## 理由

1 件の変更でも全文書を抽出し直すと、料金と時間が KB の大きさに比例してかかる。Oracle の側の関係の説明は、同じ関係を述べる新しい原文を取り込むと書き直される。公開した根拠だけで権限を確かめると、読めない原文の内容が説明から出るので、説明も版ごとに写す。原文を消した後も、作り直しが終わるまで（`SUMMARY_STATE` が `DIRTY` の間）、説明には消した原文の内容が残る。抽出の失敗が 1 件でもあると `kg_status` では見分けられないので、この列で決める。

## 採らなかった案

- 文書が変わったら自動で反映する。
- 写しの Graph を作り、反映が全部成功してから替える（全文書の抽出が要る）。
- ファイルごとに `ADD_SOURCE` / `REMOVE_SOURCE` を呼ぶ。
- 途中まで足した行を消して、反映を取り消す（始まった抽出は止まらない）。

## AI への指示

何が反映済みかは、履歴ではなく写しの表で決める。写しの行の番号を使い回す変更、Oracle の側の関係の説明をそのまま見せる変更、説明の作り直しを待たずに公開する変更をしない。自動の反映を再提案しない。

## 守るテスト

- `rag/backend/tests/test_graph_diff.py` で、変わった行と失敗した行だけを新しい番号で入れ直すこと、繰り返しても余分に変えないこと、終わりの判定（説明の作り直しを待つこと）を確かめる。
- `rag/backend/tests/test_graph_publication.py` で、差分の後は新しい版だけが Graph の名前を持つこと、関係の説明を写すことを確かめる。
- `rag/backend/tests/test_graph_delete.py` と `test_system_schema_manager.py` で、全再作成の前に Graph を消すこと、消せなければ管理表を残すことを確かめる。
- `rag/backend/tests/test_graph_build_worker.py` で、差分が失敗しても使用中の Graph を回収しないことを確かめる。
- `rag/backend/tests/test_graph_overview.py` で、差分を使えない理由を確かめる。
- `rag/frontend/e2e/graph-settings.spec.ts` で、画面の状態ごとのボタンと理由、取り消しが無いことを確かめる。
- 実機は `rag/backend/tests/graph_worker_oracle_check.py`（手で流す。モデルを呼ぶ）。
