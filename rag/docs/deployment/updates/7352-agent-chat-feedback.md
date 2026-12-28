# 既存環境の更新手順（#7352 Agent のチャットの評価を RAG / NL2SQL へ送る）

Agent のチャットで付けた評価が、回答に使った RAG と NL2SQL のフィードバックにも入る。評価には「Agent がそのまま返した・書き直した・まとめた」の印が付く。

- **migration**: `20261228_7352_feedback_agent_answer` が `RAG_CITATION_FEEDBACK` に `AGENT_ANSWER` を足す（空のまま。2 回当ててもよい）。NL2SQL は実行履歴の JSON に入るので migration は無い。
- **適用の前に動かないもの**: RAG のシステムテーブルが「更新が必要」になり、RAG と Agent の画面が「作成・更新」の案内で止まる。
- **MCP**: 足したのは任意の引数（`rag_chat` の `model_id`・`use_answer_style`、`nl2sql_query` の `model_id`）と、一覧に出ない評価のツール 2 つ。今までの呼び出しの結果は変わらない。`nl2sql_query` と `nl2sql_get_job` の結果に `model_notice`（選んだモデルを使わなかった理由）が増え、`schema_version` は 6 になる。
- **設定**: 新しい設定は無い。
- **配備の順**: 3 製品を一緒に更新する（`suite-update.sh`）。Agent だけが新しい間は、評価は Agent に残り、`undelivered` に届かなかった製品が入る。

## 更新

[共通の更新手順](../../deployment.md) に従う。再配備が RAG のシステムテーブルを更新するので、手での適用は要らない。適用できなかったときは、「運用設定 › システムテーブル」の「作成・更新」か、`rag/backend` で `.venv/bin/python -m app.rag.system_schema_cli initialize` を実行する。

## 確認

1. `rag/backend` で `.venv/bin/python -m app.rag.system_schema_cli status` が `ready` になる。
2. Agent のチャットで資料を調べる質問をして評価を付けると、次の件数が 1 増える。

   ```sql
   SELECT COUNT(*) FROM rag_citation_feedback WHERE agent_answer IS NOT NULL;
   ```

## 戻し方

3 製品を同時に旧版へ戻す。足した列は残してよい。旧版は印を読まないので、Agent が書き直した・まとめた回答への評価も、登録済みQ&A に反映できるように見える。反映させないなら、戻す前に次で消す（Agent の評価は残る）。

```sql
DELETE FROM rag_citation_feedback WHERE agent_answer IN ('rewritten', 'combined');
COMMIT;
```
