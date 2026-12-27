---
id: D-7304
status: approved
decided: 2026-12-27
issue: 7304
guards:
  - platform/packages/backend_core/tests/test_answer_style.py
  - platform/packages/system_settings_backend/tests/test_answer_style.py
  - platform/packages/system-settings/tests/answer-style.test.tsx
  - platform/packages/system-settings/tests/account-page.test.tsx
  - rag/packages/rag_engine/tests/test_answer_style.py
  - rag/backend/tests/test_answer_style.py
  - rag/backend/tests/test_answer_style_oracle.py
  - rag/backend/tests/test_audit_events.py
---

# D-7304 利用者ごとのプロファイルは、RAG のチャットの回答の書き方だけに使う

## 決定

- 1 人に 1 つ、500 文字までのプロファイル（担当業務・よく使う用語・好む説明の詳しさ）を持つ。
- **使うのは RAG のチャットの回答だけ。** 最後の生成の system prompt に、書き方の Step を 1 つ足す。検索・質問の補完・根拠の選択・事実の判断・安全チェックには渡さない。
- **Agent と NL2SQL では使わない。** SQL・ツールの選択と回答の文を同じ生成が書くので、渡すと SQL やツールの選択が人によって変わりうる。画面の欄と API も、RAG だけに置く。
- **モデルの呼び出しは増やさない。** 回答の生成は 1 回のまま（D-4714 を保つ）。モデルの外に処理を足さない（D-5154 を保つ）。
- RAG の中でも、品質評価・MCP・再実行・RAG 検索の画面・登録済みQ&A・定型の回答では使わない。
- 機能の設定（system_admin）も本人のスイッチも、既定はオフ。両方がオンのときだけ、使い、集め、更新する。オフの間の質問は、オンに戻した後も材料にしない。
- 材料は、両方がオンの間に RAG のチャットで送った質問だけ。消した会話・個人用の資料を使った会話・安全チェックが止めた質問・回答・資料の内容は使わない。
- 新しい質問が 10 件たまると、裏で更新する。多くても 1 人 1 日 1 回。失敗した回も 1 回に数える。
- 本人が直したら、「自動に戻す」まで自動で更新しない。更新の途中で直したときも、本人の内容を残す。
- 見て、直して、消せるのは本人だけ（system_admin も見られない）。利用者を消すと一緒に消える。監査ログは操作の種類だけを残す。
- 実行の記録・軌跡にはプロファイルの本文を残さない。渡した呼び出しでは、モデルが返した思考の本文も残さない（思考がプロファイルを引用しうるため）。
- プロファイルは参考のデータとして渡す。中に指示の形の文があっても、引用・根拠・安全・言語の規則が優先する。

## 知っておくこと

**同じ会話の 2 問目からは、書き方が間接に検索へ届きうる。** 表示した回答は会話の履歴に入り、次の質問の補完の入力になる。プロファイルそのものは渡さないが、書き方で変わった回答の文は、補完した質問を変えうる。1 問目の検索・根拠は、オンとオフで同じ。

## 理由

書き方の好みを毎回質問に書かなくて済むようにする。一方で、好みが検索に入ると、同じ質問の答えが人によって変わり、品質評価でも測れない。RAG は検索・根拠の選択と、最後の回答の文が別の生成なので、文だけに渡せる。

本人のスイッチの既定をオフにするのは、自分の質問から自分についての文が作られることを、本人が知ってから始めるため。

## 採らなかった案

- Agent と NL2SQL の生成にプロファイルを渡す: ツール・引数・SQL が変わりうる。
- Agent と NL2SQL の確定した回答を、もう 1 回の生成で書き直す: 回答が遅くなり、数字や引用が変わる危険も増える。
- 会話の内容を覚えて事実として使う: 古い・誤った内容が根拠なしに答えに入る。
- 書いてはいけない情報を語の一覧や正規表現で見つける: 意味を判定できない。まとめる指示と、本人の確認に任せる。

## AI への指示

- プロファイルを渡す場所を増やさない。検索・計画・SQL・ツールを決める生成には渡さない。
- 回答の後に、書き直す生成を足さない（D-4714）。
- プロファイルを含む文を記録・ログ・軌跡に渡す前に `hide_answer_style` を通す。
- RAG に新しい回答の入口を足すときは、本人がチャットで送った質問のときだけ使う。

## 守るテスト

- `backend_core/tests/test_answer_style.py`: 空なら何も足さないこと、データの外へ出られないこと、記録に本文と思考が残らないこと
- `system_settings_backend/tests/test_answer_style.py`: 既定のオフ、本人だけの API、更新の条件と同時の 1 回、本人の操作が勝つこと
- `system-settings/tests/answer-style.test.tsx`: 画面の既定・保存・自動に戻す・削除の確認
- `system-settings/tests/account-page.test.tsx`: API を渡した製品（RAG）だけにタブが出ること
- `rag_engine` と `rag/backend` の `test_answer_style.py`: 渡す場所が最後の生成の 1 か所で、検索と根拠が同じこと、オフのときは入力が変わらないこと、材料の範囲
- `rag/backend/tests/test_audit_events.py`: 5 つの操作が、監査ログの操作の名前を持つこと
- `rag/backend/tests/test_answer_style_oracle.py`: 実 DB の SQL（日時の境目・同時の更新が 1 回だけ通ること・本人が直した内容を守ること）
