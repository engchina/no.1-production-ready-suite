# 既存環境の更新手順（#7795 日本語の名前・説明を上限の字数まで保存する）

画面と API の上限は文字数なのに、DB の列の長さがバイト数だった。日本語は 1 文字 3 バイトなので、上限の 3 分の 1 を超えると保存が 500 で失敗していた。列を文字数に広げる。

- **RAG の migration**: `20270102_7795_character_length_columns`。名前・題の列を同じ数字の文字数に広げ、説明（2,000 字まで）は CLOB の列を足して今の値を写す。データは消さないので承認は要らず、**通常の更新（`suite-update.sh`）の中で当たる**。
- **当たるまでの見え方**: 未適用の間は、**RAG と Agent の画面がデータベースの更新の案内になる**（NL2SQL は止まらない）。手元の開発環境など `suite-update.sh` を使わない環境では、「システム設定 › データベース › RAG システムテーブル」の「作成・更新」を押すか、`python -m app.rag.system_schema_cli initialize` を実行する。
- **共通認証の表**（`PLATFORM_USERS`・`PLATFORM_ROLES`）: 表示名・所属・説明の列を文字数に広げる。3 製品のどれかの「作成・更新」で当たる。画面は止まらない。
- **一意の索引**: ナレッジベースと検索・回答プロファイルの名前の索引を、列を広げる間だけ外して同じ定義で作り直す。
- **残す列**: これまでの `RAG_KNOWLEDGE_BASES.DESCRIPTION`・`RAG_SEARCH_ANSWER_PROFILES.DESCRIPTION`・`RAG_LANGUAGE_PACK_RELEASES.CHANGE_NOTE` は消さない。更新の後は読み書きしない。
- **環境変数・API・上限の字数**: 変更は無い。NL2SQL のデータ権限の `scope_code` は、256 バイトを超えると 500 ではなく 422 になる。

## 更新

[共通の更新手順](../../deployment.md) に従い、3 製品を一緒に更新する（`suite-update.sh`）。

## 確認

1. `python -m app.rag.system_schema_cli check` が `status=ready` を返す。
2. 次の SQL が 0 行になる。

   ```sql
   SELECT table_name, column_name, char_length
   FROM user_tab_columns
   WHERE char_used = 'B'
     AND (table_name, column_name) IN (
       ('PLATFORM_USERS', 'DISPLAY_NAME'), ('PLATFORM_USERS', 'DEPARTMENT'), ('PLATFORM_USERS', 'GROUP_NAME'),
       ('PLATFORM_ROLES', 'DISPLAY_NAME'), ('PLATFORM_ROLES', 'DESCRIPTION'),
       ('RAG_KNOWLEDGE_BASES', 'NAME'), ('RAG_SEARCH_ANSWER_PROFILES', 'NAME'),
       ('RAG_SUPPORT_GUIDES', 'TITLE'), ('RAG_SUPPORT_GUIDE_REVISIONS', 'TITLE')
     );
   ```

3. 合成の日本語で、256 字の名前と 2,000 字の説明のナレッジベースを作り、開き直して同じ文が出る。

## 戻し方

3 製品を同時に前の版へ戻す。広げた列はそのままで動く。前の版は説明を前の列から読むので、**更新の後に作った・変えた説明は、前の版では空か更新の前の文になる**（CLOB の列には残る）。
