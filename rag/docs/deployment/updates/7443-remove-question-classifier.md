# 既存環境の更新手順（#7443 質問分類モデル管理と業務プロファイルの自動判定を消す）

NL2SQL の「質問分類モデル管理」、「SQL 生成」の「プロファイルを自動判定」、「フィードバック管理」の「学習候補で確認」を消した。migration は無く、画面は止まらない。

## 消えるもの

- 画面と、API の `/api/nl2sql/classifier*`・`/api/nl2sql/recommend-profile`。
- 権限の「質問分類モデル管理」。この権限だけを持つロールは、使える画面が無くなる。ほかの権限は変わらない。

## 残るもの

- チャットの業務プロファイルの推薦（MCP の `nl2sql_recommend_profile`）。質問と業務プロファイルの語の重なりだけで選ぶ。
- フィードバックと管理者レビュー。

## 手で消せるもの

訓練データ（質問の写し）と学習済みのモデルは、`NL2SQL_STATE_DOCUMENTS` に残る。新しい版は読まず、フィードバックを消しても一緒には消えない。要らなければ、前の版へ戻さないと決めた後に消す。

```sql
DELETE FROM NL2SQL_STATE_DOCUMENTS
 WHERE COLLECTION = 'classifier_examples'
    OR (COLLECTION = 'singletons' AND ENTITY_ID = 'classifier_artifact');
COMMIT;
```

## 更新

[共通の更新手順](../../deployment.md) に従って更新する（`suite-update.sh`）。

## 確認

- 「改善・運用」に「質問分類モデル管理」が無い。
- 「SQL 生成」で業務プロファイルを選び、質問から SQL を作れる。

## 戻し方

前の版へそのまま戻せる。残した訓練データとモデルを、前の版がまた読む。
