---
id: D-7354
status: approved
decided: 2026-12-28
issue: 7354
guards:
  - platform/packages/backend_core/tests/test_answer_style.py
  - platform/packages/system_settings_backend/tests/test_answer_style.py
  - platform/packages/system-settings/tests/answer-style.test.tsx
  - platform/packages/system-settings/tests/account-page.test.tsx
  - rag/packages/rag_engine/tests/test_answer_style.py
  - rag/backend/tests/test_answer_style.py
  - rag/backend/tests/test_answer_style_oracle.py
  - rag/backend/tests/test_mcp_rag_chat.py
  - agent/backend/tests/test_answer_feedback.py
  - rag/backend/tests/test_audit_events.py
  - rag/backend/tests/test_security_api.py
  - rag/frontend/e2e/answer-style.spec.ts
---

# D-7354 利用者ごとのプロファイルは本人が書き、チャットで RAG が書く回答の書き方だけに使う

> [D-7349](./D-7349-answer-style-from-shared-chat.md) を置き換えた。変えたのは、本人の質問から自動で作って更新するのをやめ、本人が書く形だけにした点。ほかの規則は D-7349 から全部引き継ぐ。

## 決定

- 1 人に 1 つ、500 文字までのプロファイル（担当業務・よく使う用語・好む説明の詳しさ）を持つ。
- **使うのは、本人がチャットで送った質問に RAG が書く回答だけ。** 対象は、共通のチャットから Agent が呼ぶ `rag_chat`。最後の生成の system prompt に、書き方の Step を 1 つ足す。検索・質問の補完・根拠の選択・事実の判断・安全チェックには渡さない。
- **Agent と NL2SQL の生成には渡さない。** SQL・ツールの選択と回答の文を同じ生成が書くので、渡すと SQL やツールの選択が人によって変わりうる。Agent は「本人の書き方を使う」という印だけを `rag_chat` に渡し、プロファイルの本文は受け取らない。画面の欄と API も、RAG だけに置く。
- **`rag_chat` の印は、Agent のサービストークンで、利用者がチャットで送った質問のときだけ効く。** 外部のクライアントの API キー・品質評価の Run では使わない。印が無ければ使わない。
- **モデルの呼び出しは増やさない。** 回答の生成は 1 回のまま（D-4714 を保つ）。モデルの外に処理を足さない（D-5154 を保つ）。
- RAG の中でも、品質評価・上の印が無い MCP・再実行・RAG 検索の画面・登録済みQ&A・定型の回答では使わない。
- **機能を使うかは、`rag/backend/.env` の `RAG_ANSWER_STYLE_ENABLED` だけで決める（既定はオン）。** 画面と API に設定を置かない。オフの間は、アカウントの画面に「回答の書き方」のタブを出さず、オフである案内も出さない。保存した内容は残すが、使わない。
- **本人のスイッチの既定はオフ。** 両方がオンのときだけ使う。
- **プロファイルは本人が書く。質問から自動で作らず、更新もしない。** 利用者の質問は材料として集めない。自動で作っていたときの文は、本人の文としてそのまま残る。
- 見て、直して、消せるのは本人だけ（system_admin も見られない）。利用者を消すと一緒に消える。監査ログは操作の種類だけを残す。
- 実行の記録・軌跡にはプロファイルの本文を残さない。渡した呼び出しでは、モデルが返した思考の本文も残さない（思考がプロファイルを引用しうるため）。
- プロファイルは参考のデータとして渡す。中に指示の形の文があっても、引用・根拠・安全・言語の規則が優先する。

## 知っておくこと

**効き方は業務 Agent で変わる。** RAG の回答をそのまま返す業務 Agent（`rag-chat` など）では、書き方がそのまま出る。Agent が回答をまとめ直す業務 Agent では、最後の文は Agent のモデルが書くので、書き方が残るとは限らない。

**同じ会話の 2 問目からは、書き方が間接に検索へ届きうる。** 表示した回答は会話の履歴に入り、次の質問の補完の入力になる。プロファイルそのものは渡さないが、書き方で変わった回答の文は、補完した質問を変えうる。1 問目の検索・根拠は、オンとオフで同じ。

## 理由

書き方の好みを毎回質問に書かなくて済むようにする。一方で、好みが検索に入ると、同じ質問の答えが人によって変わり、品質評価でも測れない。RAG は検索・根拠の選択と、最後の回答の文が別の生成なので、文だけに渡せる。

自動の更新の材料は、RAG のチャットで送った質問だけだった（D-7349）。RAG のチャットを消すと（#7354）、材料が無くなる。共通のチャットの質問を使うには、会話が Agent にあるため、会話の削除・個人用の資料を使った会話・本人が書いたままの質問かを、製品をまたいで確かめる仕組みが要る。自分についての文を質問から作ることへの不安もあるので、本人が書く形だけを残す。

本人のスイッチの既定をオフにするのは、書き方が変わる理由を、本人が知ってから始めるため。

機能全体の設定は、配備のときに決めて、運用中はほとんど変えない。画面に置くと、本人の設定と同じ名前の設定が 2 か所に並び、どちらが何の設定か分かりにくい。使うかを本人が選べるので、機能全体の既定はオンでよい。

## 採らなかった案

- 機能全体のスイッチを画面に置く（D-7304 ではモデル設定。アカウントの同じタブに移す案も）: 上の理由。
- オフの間もタブを出し、使えない理由を案内する: 利用者には変えられない設定なので、使えないものを見せない。その間は、本人も保存した内容を画面で見る・消すことができない。
- 共通のチャットの質問から自動で作る: 上の理由。要望が出たら、3 製品で共有する実行履歴の表（会話を消すと行も消える）を材料にする案から検討する。
- 本人のスイッチも既定をオンにする: 本人が知らないうちに、回答の書き方が変わる。
- 共通のチャットでは使わない（D-7343 の「MCP では使わない」のまま）: RAG のチャットが無くなると、この機能を使う所が無くなる。
- Agent と NL2SQL の生成にプロファイルを渡す: ツール・引数・SQL が変わりうる。
- Agent と NL2SQL の確定した回答を、もう 1 回の生成で書き直す: 回答が遅くなり、数字や引用が変わる危険も増える。
- 会話の内容を覚えて事実として使う: 古い・誤った内容が根拠なしに答えに入る。

## AI への指示

- 機能全体のオン・オフを、画面・API・DB に戻さない。
- 利用者の質問を、プロファイルの材料として集めない。
- プロファイルを渡す場所を増やさない。検索・計画・SQL・ツールを決める生成には渡さない。
- 回答の後に、書き直す生成を足さない（D-4714）。
- プロファイルを含む文を記録・ログ・軌跡に渡す前に `hide_answer_style` を通す。
- RAG に新しい回答の入口を足すときは、本人がチャットで送った質問のときだけ使う。

## 守るテスト

- `rag/backend/tests/test_mcp_rag_chat.py`: `rag_chat` の印が、利用者がチャットで送った質問だけに効くこと
- `agent/backend/tests/test_answer_feedback.py`: Agent が、利用者がチャットで送った質問だけに印を付け、モデルに見せないこと
- `backend_core/tests/test_answer_style.py`: 空なら何も足さないこと、データの外へ出られないこと、記録に本文と思考が残らないこと
- `system_settings_backend/tests/test_answer_style.py`: 本人の既定のオフ、機能がオフの間の動き、本人だけの API、版の競合、読めなくても回答を返すこと
- `system-settings/tests/answer-style.test.tsx`: 本人の画面の既定・保存・競合・削除の確認
- `system-settings/tests/account-page.test.tsx`: API を渡したとき（使う設定の RAG）だけにタブが出ること
- `rag_engine` と `rag/backend` の `test_answer_style.py`: 渡す場所が最後の生成の 1 か所で、検索と根拠が同じこと、オフのときは入力が変わらないこと
- `rag/backend/tests/test_audit_events.py`: 本人の 3 つの操作が、監査ログの操作の名前を持つこと
- `rag/backend/tests/test_security_api.py`: 機能の既定がオンで、`/api/auth/me` が設定の値を返し、設定の API が無いこと
- `rag/frontend/e2e/answer-style.spec.ts`: オフの設定でタブが出ず、モデル設定にカードが出ないこと
- `rag/backend/tests/test_answer_style_oracle.py`: 実 DB の SQL（保存・版の競合・削除）
