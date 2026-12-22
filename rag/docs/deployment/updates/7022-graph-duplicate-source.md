# 既存環境の更新手順（#7022 写しの文書の Graph を自分の原文から作る）

同じ内容の文書を別のナレッジベースにも取り込むと、後の文書は写しになる。写しが自分の索引を持つとき、Graph も通常の検索と同じく**写し自身の原文**を使うようにした（これまでは元の文書の原文）。

- **migration**: 無い。
- **公開済みの Graph**: 元の文書の原文から作った項目は、更新の後は**表示にも検索にも出ない**。下の対象のナレッジベースは作り直す。
- **公開待ち・実行待ちの構築**: 対象のナレッジベースのものは公開・開始できなくなる。取り消して作り直す。
- **訂正・非表示・手動の関係**: 原文の ID が変わるため、作り直した Graph に引き継がれない。必要なら更新の前に控える。

## 更新の前（旧版のまま）

対象のナレッジベース（自分の索引を持つ写しが属し、公開済みの Graph か終わっていない構築があるもの）を調べる。0 件なら、更新だけでよい。

```sql
SELECT DISTINCT m.knowledge_base_id
FROM rag_document_knowledge_bases m
JOIN rag_documents d ON d.document_id = m.document_id
JOIN rag_chunk_sets s ON s.document_id = d.document_id
WHERE d.duplicate_of_document_id IS NOT NULL
  AND d.superseded_by_document_id IS NULL
  AND s.is_active = 1 AND s.status = 'INDEXED'
  AND (EXISTS (SELECT 1 FROM rag_kb_graph_heads h
               WHERE h.knowledge_base_id = m.knowledge_base_id)
    OR EXISTS (SELECT 1 FROM rag_kb_graph_builds b
               WHERE b.knowledge_base_id = m.knowledge_base_id
                 AND b.state IN ('QUEUED', 'RUNNING', 'CANCELLING', 'REVIEW')));
```

対象の訂正・非表示・手動の関係を、Graph の画面で確かめて控える。

## 更新

1. [共通の更新手順](../../deployment.md) に従って更新する。
2. 対象のナレッジベースごとに、[構築して公開する](../../graph-operations.md#構築して公開する)の手順で作り直して公開する。全文書をモデルで抽出し直すので、利用料金がかかる。
3. 控えた訂正・非表示・手動の関係を入れ直す。

## 確認

対象のナレッジベースの Graph の画面に実体と関係が出る。Graph の合流を有効にしたプロファイルでチャットに質問し、診断に Graph の失敗が出ない。

## 戻し方

旧版に戻す。更新の後に作り直した Graph は、旧版では表示されないので、もう一度作り直す。
