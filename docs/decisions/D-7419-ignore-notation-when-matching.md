---
id: D-7419
status: approved
decided: 2026-12-29
issue: 7419
guards:
  - platform/packages/backend_core/tests/test_text_match.py
  - platform/packages/ui/tests/text-match.test.ts
---

# D-7419 検索・照合・重複の検査は、3 製品と画面で同じ形にそろえて比べる

## 決定

- **同じとみなす**: 全角と半角（NFKC）、大文字と小文字、空白の有無、波線（〜 と ～）、ダッシュ（‐ と -）、目に見えない書式文字。
- **区別する**: ひらがなとカタカナ、長音の「ー」とハイフン、濁点の有無。
- **そろえるのは、比べる・探す・重複を調べるときだけ。** 保存する原文、画面の表示、モデルと MCP に渡す質問、生成した SQL の値、DB の値、ID・hash・パスワード・DB の識別子は変えない。
- 使うのは共通の形だけ: Python と SQL は `pr_backend_core.text_match`、画面は `@production-ready/ui` の `normalizeForMatch`・`matchesQuery`・`matchesAllTerms`。製品ごとに書かない。
- チャットの「会話の履歴」の検索も同じにする（#7301 の「全角と半角は区別する」を変えた）。
- 表記だけが違うナレッジベース名・検索・回答プロファイル名・文書の分類の名前（#7989）は、重複として登録・改名を断る。NL2SQL の業務プロファイル名は半角の英数字だけなので、今の検査のまま。既にある名前は変えない。表記だけが違う 2 つがあれば、書いたとおりの名前を先に当てる。
- 用語集の置き換え先は、表記だけが違っても質問に付ける（DB の値の表記を伝えるため）。

## 理由

- そろえる・そろえないが場所ごとに違い、同じ語でも画面によって結果が変わった。全角の名前が、そのとおりに入力しても 0 件になる検索があった。
- Oracle でも XQuery の `normalize-unicode` で Python と同じ結果になり、19,000 行の検索で `LOWER` との差は 1 割ほどだった。

## 採らなかった案

- 保存する値をそろえる: 原文と違う文字を画面と引用に出すことになる。
- そろえた値の列を別に持つ: 書き込みのたびに合わせる必要がある。今の件数では速さの利点が無い。
- ひらがなとカタカナ、長音の有無も同じとみなす: 別の語が当たる。

## AI への指示

- 検索・絞り込み・名前の照合を足すときは、`casefold()`・`toLowerCase()`・`LOWER(...) LIKE` を書かず、共通の形を使う。
- `match_key_sql`・`match_contains_sql` は `VARCHAR2` の列だけに使う。XQuery は 4,000 バイトを超えた分をエラーなしで無視するので、CLOB と長い本文には使わない。
- 生成する SQL の条件（DB の値）と Graph の名寄せ（D-7184）は、この決定に入らない。

## 守るテスト

- 共通の見本 `platform/packages/backend_core/tests/text_match_samples.json` を、Python と画面のテストが両方読む。
