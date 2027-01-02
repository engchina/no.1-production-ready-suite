---
id: D-7694
status: approved
decided: 2027-01-02
issue: 7694
guards:
  - platform/packages/ui/tests/result-table.test.tsx
  - nl2sql/backend/tests/test_result_date_types.py
  - nl2sql/backend/tests/test_result_date_types_oracle_live.py
  - nl2sql/backend/tests/test_nl2sql_db_admin_management.py
  - agent/backend/tests/test_xlsx_workbook.py
---

# D-7694 結果の表の日付と日時の見せ方

## 決定

- **画面と CSV は `2026-11-05`、`2026-11-05 13:45:00` にする。** スラッシュは使わない。
  - 列ごとに、取得した行の値がすべて 0 時なら日付だけにする。
  - 秒未満は、値があるときだけ出す。
  - 時差つきの値は `+09:00` を残す。時間帯は変換しない。
- **Excel は日付のセルにする。** 時差つきの値と 1900 年より前の値は、Excel の日付にできないので文字にする。Agent が作る Excel も同じ。
- **API と MCP の値は ISO 8601 のまま変えない。** 見せ方は読み手が決める。backend は、日付・日時の列の型を `column_metadata[].data_type` で渡す。
- 型の無い列は、日付の形の文字でも変えない。

## 理由

利用者の決定（2027-01-02）。`2026-11-05T00:00:00` は業務の利用者に読みにくく、時刻を持たない日付にも時刻が付く。

## 採らなかった案

- 日付の形の文字を正規表現で見つけて直す: 文字の列まで変わる。
- 生成した SQL に `TO_CHAR` を足す: 利用者の SQL と値の型が変わる。
- 時差つきの列を driver の値のまま使う: python-oracledb は時差の無い `datetime` を返し、時差が失われる。地域名の時間帯（`Asia/Tokyo`）は DPY-3022 で読めない。
- `outputtypehandler` で文字として受け取る: driver が元の型で受け取った後に文字にするので、上の 2 つとも直らない（4.0.2 の thin mode の実装と実 DB で確かめた）。

## AI への指示

- 結果の表の日付を、画面の時刻の部品（`DISPLAY_DATE_TIME`・`parseApiDateTime`）で整形しない。DB の値の時間帯が変わって見える。
- 利用者の SELECT は `execute_query_keeping_time_zone` で実行する。時差つきの列が返ったときだけ、外側の SELECT の `TO_CHAR` で DB に文字へ変換させて読み直す。画面・履歴に出す SQL は変えない。
- 列の名前と型は、cursor の `description` ではなく、この関数が返す記述から作る（読み直した後の cursor の列は位置の名前と文字の型になる）。
- **制約**: 副問い合わせに入れられない SELECT（`FOR UPDATE`・順序の `NEXTVAL` など）は、書かれたとおりに読む。時差つきの列の時差は付かず、地域名の時間帯は DPY-3022 の失敗のまま。

## 守るテスト

`guards` のテスト。整形と CSV、列の型、時差の残る取得（実 Oracle）、Excel のセルの型を確かめる。
