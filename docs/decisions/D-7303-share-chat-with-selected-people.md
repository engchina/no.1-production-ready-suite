---
id: D-7303
status: approved
decided: 2026-12-27
issue: 7303
guards:
  - rag/backend/tests/test_chat_visibility.py
  - nl2sql/backend/tests/test_nl2sql_ai_use_visibility.py
  - agent/backend/tests/test_admin_operates_others.py
  - platform/packages/system_settings_backend/tests/test_chat_sharing.py
  - platform/packages/system_settings_backend/tests/test_chat_sharing_masking.py
  - rag/backend/tests/test_shared_chats.py
  - nl2sql/backend/tests/test_shared_chats.py
  - agent/backend/tests/test_shared_chats.py
  - agent/backend/tests/test_chat_sharing_oracle_live.py
  - rag/backend/tests/test_deleted_conversations_oracle.py
---

# D-7303 「AI 活用」のデータは本人と system_admin が見て、会話だけは選んだ人に見せられる

[D-3244](./D-3244-system-admin-view-and-operate-only.md) を置き換える。変えたのは、会話の持ち主が選んだ人にだけ閲覧専用で見せられる点だけで、「見え方の基本」は D-3244 の規則をそのまま引き継ぐ。

## 決定

### 見え方の基本（D-3244 から引き継ぐ）

「AI 活用」の下の機能で、system_admin は全員のデータを見られ、運用の操作（停止・取り消し・削除、Agent の承認待ちの判断と再開）ができる。新しい実行・内容を足す操作（続きの質問・SQL の実行と再実行・確認や明確化への回答・評価・会話の名前の変更）は持ち主だけで、system_admin でも他の利用者のデータには 403。それ以外の利用者は自分のデータだけで、他人のデータは 404。3 製品で同じ規則にし、判定は `pr_system_settings.auth.visibility` の 1 か所に置く。

### 会話の共有

- 対象は RAG・NL2SQL・Agent のチャット。NL2SQL の DB 管理チャットと、業務 Agent の「試す」は対象にしない。
- 「チャットの共有」の権限（`rag.` / `nl2sql.` / `agent.chat.share`。既定ではだれにも付けない）を持つ人が、自分の会話を、選んだ人（1 つの会話に 50 人まで）にだけ見せる。選べるのは、その会話の対象（検索・回答プロファイル・業務プロファイル・業務 Agent）でチャットを使える人だけ。
- 見せるのは、共有した時に持ち主が画面に出していた分岐の、終わった最後の往復まで。その後の質問・別の分岐は見せない。人を足しても範囲は進まず、「共有を更新」だけで進む。
- 写しは作らず、どこまで見せるかの印だけを持つ。読むたびに次を全部確かめ、1 つでも欠けたら 404 にする: 選ばれている・見る人が今もその対象のチャットを使える・持ち主が有効で「チャットの共有」と対象の権限を今も持つ・会話が残っている。
- 受け取った人は閲覧だけ。質問・評価・名前の変更・削除・ダウンロード・再共有はできない（会話のほかの API は 404 のまま）。
- 回答の本文は見せる。本文に書かれた表とグラフも、本文として見える（Agent が NL2SQL の結果を本文に書いた表も同じ）。相手がその資料やデータの権限を持つかは確かめないので、共有の前に、持ち主に確かめてもらう。
- 根拠の抜粋と原本は、見る人の権限で読むたびに判定してサーバーで除き、件数だけを伝える。本文からも、次を毎回サーバーで除くか伏せる: 見られない資料の出典の行（根拠の記録が無い行は、会話で見られる資料の名前だけを書いた行を残す。会話の資料を全部見られる人には、知らないファイルの名前を書いた行だけを除く）・読めなかった資料と章節の名前を並べる節・会話の根拠のうち見られない資料の名前。拡張子を省いて書いた名前は、ふつうの言葉と区別できないので、文の中には残る。
- 処理の経過・ツールの結果・作ったファイル・添付・NL2SQL の回答の結果の表・失敗の理由は、だれにも見せない。
- 個人用の資料を使った会話は、別の分岐で使っただけでも共有できない。使ったかを確かめられないときも共有できない。共有の後に使ったときは、更新も人の追加もできない（前に見せた範囲はそのまま）。Agent は、会話が使った資料を後から確かめられないので、RAG を使った会話は、使った人が個人用の資料を一度でも登録していれば共有できない（D-7274 の MCP の回答と同じ、止める側の規則）。
- system_admin も、他の利用者の会話は共有・更新・取り消しできない（403）。自分の会話は共有できる。
- 共有・更新・取り消しは監査ログに残す。会話の名前と本文は残さない。

## 理由

利用者の決定（2026-12-27）。同じ質問の結果を同僚に確かめてもらう手段が、画面の写しかファイルしか無い。写しは渡した後に取り消せず、権限の無い資料の抜粋も渡ってしまう。

## 採らなかった案

- 共有した時点の写しを持つ: 会話の削除・保存期間・根拠の権限の変更が、写しには効かない。
- 会話の取得の API を、共有された人にも開ける: 経過・添付・書き出しなど、会話の ID を受け取る API の全部で除く項目を決めることになり、API を足したときに漏れる。
- リンクを知っている人への共有・所属ごとの指定・共同編集・期限・通知: 今回の範囲に入れない。
- system_admin が他の利用者のデータに本人と同じ操作をする・本人として操作する仕組み: D-3244 で採らなかったまま。

## AI への指示

- system_admin に、他の利用者の会話・実行へ内容を足す操作を開けない。調べ直すときは system_admin が自分の会話で再現する。
- 運用の操作は操作した人を記録し、持ち主を変えない。#3244 より前に入った発言・実行は消さない。
- 見え方・操作・共有の判定を製品ごとに書かず、`visibility` の関数と `pr_system_settings.chat_sharing` を使う（`docs/agents/shared-features.md`）。
- 回答の本文に、資料の名前を書く節や文をコードで足すときは、共有した会話で除けるかを確かめる（`chat_sharing.masking`。節の見出しは `platform/contracts/answer-passages/vocabulary.json` の `unread_section_titles`）。
- 会話に新しい表示を足しても、共有した会話には自動では出さない。見せるなら、見る人の権限で判定できることを確かめてから `GET /shared-chats/{conversation_id}` の応答に足す。
- 共有された会話を、会話の検索・「自分の会話」の一覧・system_admin の「すべての会話」に混ぜない。

## 守るテスト

- 先頭の `guards`
- 画面: 3 製品の `chat-branches.spec.ts`（NL2SQL は `sql-chat-branches.spec.ts`）の「#7303」、`platform/packages/system-settings/tests/chat-sharing.test.tsx`
