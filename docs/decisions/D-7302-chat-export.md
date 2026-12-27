---
id: D-7302
status: approved
decided: 2026-12-27
issue: 7302
guards:
  - platform/packages/system_settings_backend/tests/test_chat_export.py
  - platform/packages/ui/tests/chat-download-menu.test.tsx
  - rag/backend/tests/test_chat_export.py
  - nl2sql/backend/tests/test_chat_export.py
  - agent/backend/tests/test_chat_export.py
  - rag/backend/tests/test_deleted_conversations_oracle.py
---

# D-7302 会話と回答は、本人が画面で見ている範囲だけを Word・Excel で保存する

## 決定

- 4 つのチャット（RAG・NL2SQL・NL2SQL の DB 管理・Agent）に、会話全体と 1 つの回答の「ダウンロード」（Word / Excel）を置く。
- 保存した内容をそのまま書き出し、モデルは使わない。Excel は 1 つの回答を 1 行にし、回答の書式の記号は原文のまま残す。
- 書き出せるのは会話の持ち主だけ。system_admin でも他の利用者の会話は 404（D-3244）。削除した会話も 404（D-7300）。閲覧だけの会話にはボタンを出さない。
- 会話全体は、画面に出している分岐だけを入れる（D-7236）。
- 参照元は画面と同じ権限の処理を通す。権限の無くなった資料は名前を出さず、件数だけを書く。参照元に書くのは回答が引用した資料だけで、引用が 1 件も無い回答は参照元を書かない（検索で AI に渡しただけの資料で補わない）。まとまり（親）だけを引用した資料は引用した資料に数える。引用したかを記録していない古い RAG の回答だけは、渡した資料を全件書く。
- 本文に引用の印が無かった RAG の回答（画面が「本文と根拠を対応付けられませんでした」を出すもの）は、AI に渡しただけの資料を参照元にせず、画面と同じ注意を書く。根拠の成果物が無い Agent の回答も、画面と同じく参照元を書かない。
- 会話を開き直したときに回答に付いて見える案内（安全チェックの注意・ジョブと DB 管理チャットの警告・使わなかった添付・記録されなかった出力の項目）は、「注意: 」を付けて画面と同じ文で入れる。質問に付く案内と、作成した直後だけ見える診断の案内は入れない。
- SQL の結果の行・ツールの結果の表・グラフ・図は入れない。添付と作成したファイルは名前だけを書く。
- 監査ログには操作と対象の ID だけを残す（D-7231）。

## 理由

会話の内容を資料に使えることが要件になった（#7302）。画面で見えないものをファイルで渡すと、権限の確認を迂回する。

## 採らなかった案

- 製品ごとに書き出しを作る: 書式・式の無害化・ファイル名の扱いが製品でずれる。
- 画面の内容をブラウザーで Word・Excel にする: 権限の確認と監査ログを通らない。
- 失敗・停止した回答にも 1 つの回答の「ダウンロード」を出す: 保存する本文が無い（会話全体には理由を入れる）。

## AI への指示

- ファイルを作る処理は `pr_system_settings.chat_export`、ボタンは `ChatDownloadMenu` を使い、製品は中身だけを渡す。
- チャットに新しい表示（個人用・権限で隠すものなど）を足すときは、書き出しにも同じ規則を通す。

## 守るテスト

- 先頭の `guards`
- 画面: `rag/frontend/e2e/chat-branches.spec.ts`・`nl2sql/frontend/tests/e2e/sql-chat-branches.spec.ts`・`nl2sql/frontend/tests/e2e/db-admin-chat.spec.ts`・`agent/frontend/e2e/chat-branches.spec.ts`
