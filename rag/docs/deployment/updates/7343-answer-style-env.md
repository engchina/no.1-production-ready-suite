# 既存環境の更新手順（#7343 回答の書き方の全体の設定を `.env` へ）

「利用者に合わせた回答の書き方」（#7304）を使うかの設定を、「モデル設定」の画面から `rag/backend/.env` の `RAG_ANSWER_STYLE_ENABLED` へ移した。**既定はオフからオンに変わる。** 画面で保存した値は引き継がない。本人のスイッチの既定はオフのままで、本人がオンにするまで回答は変わらない（[D-7343](../../../../docs/decisions/D-7343-answer-style-env-switch.md)）。

- **環境変数**: `RAG_ANSWER_STYLE_ENABLED`（既定 `true`）を足した。書かなければオン。
- **画面**: 「モデル設定」の「回答の書き方」のカードを消した。オフのときは、「アカウント」の「回答の書き方」のタブが出ない。
- **API**: `/api/settings/answer-style` を消した。`/api/auth/me` に `answer_style_enabled` を足し、`/api/account/answer-style` の応答から `available` を消した。
- **表**: `PLATFORM_ANSWER_STYLE_SETTINGS` は使わず、新しい環境では作らない。既存の環境の表は自動で消さない（残しても動作に影響しない）。
- **権限**: 変えていない。

## 更新

1. 使わない環境では、更新の前に `rag/backend/.env` に `RAG_ANSWER_STYLE_ENABLED=false` を足す。
2. #7304 の版で一度オンにし、その後「モデル設定」でオフに戻していた環境だけ、オフの間の質問を材料にしないように、**旧版の RAG の backend を止めてから**、共通認証の表を持つ DB ユーザーで次の SQL を流す。

   ```sql
   UPDATE PLATFORM_ANSWER_STYLES SET COLLECT_FROM = SYS_EXTRACT_UTC(SYSTIMESTAMP) WHERE ENABLED = 1;
   COMMIT;
   ```

3. [共通の更新手順](../../deployment.md) に従って更新し、backend を起動する（この変数は、backend の起動のときに読む）。

使わなくなった表を消すときは、戻さないと決めた後に次の SQL を流す。

```sql
DROP TABLE PLATFORM_ANSWER_STYLE_SETTINGS PURGE;
```

## 確認

1. 「モデル設定」に「回答の書き方」のカードが出ない。
2. 「アカウント」に「回答の書き方」のタブが出て、スイッチはオフになっている（本人がオンにしていれば、オンのまま）。
3. `RAG_ANSWER_STYLE_ENABLED=false` にして再起動すると、タブが出ず、保存した内容も回答に使わない。

## 戻し方

使うのをやめるだけなら、`RAG_ANSWER_STYLE_ENABLED=false` にして backend を再起動する。旧版へ戻すと、機能の設定は表の値（画面で保存した値。無ければオフ）に戻る。表を消していたら、「システムテーブル」の「作成・更新」で作り直す。
