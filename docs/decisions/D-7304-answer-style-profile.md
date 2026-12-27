---
id: D-7304
status: approved
decided: 2026-12-27
issue: 7304
guards:
  - platform/packages/backend_core/tests/test_answer_style.py
  - platform/packages/system_settings_backend/tests/test_answer_style.py
  - platform/packages/system-settings/tests/answer-style.test.tsx
  - rag/packages/rag_engine/tests/test_answer_style.py
  - rag/backend/tests/test_answer_style.py
  - nl2sql/backend/tests/test_answer_style.py
  - agent/backend/tests/test_answer_style.py
  - agent/backend/tests/test_answer_style_oracle_live.py
---

# D-7304 利用者ごとのプロファイルは、最後の回答の書き方だけに使う

## 決定

- 1 人に 1 つ、500 文字までのプロファイル（担当業務・よく使う用語・好む説明の詳しさ）を 3 製品で共有する。
- 使うのは、最後の回答の文を書く生成だけ。検索・質問の補完・SQL の生成・ツールや skill の選択・事実の判断・安全チェックには渡さない。
  - RAG: チャットの最後の生成の system prompt に、書き方の Step を 1 つ足す。
  - NL2SQL のチャットと Agent: SQL やツールの選択と回答の文を同じ生成が書くので、その生成には渡さない。確定した文だけを、ツールを持たない別の 1 回で書き直す。
- **D-4714（回答の生成は 1 回）の例外は、この書き直しの 1 回だけ。** 採点も誤りの修正もしない。角括弧の印・URL・数字が元と違う、数値の参照を展開できない、または 60 秒以内に終わらなければ、作り直さずに元の回答を使う。
- D-5154（モデルの外に処理を足さない）は保つ。検索・ツールの使い方・答えの不足は補わない。
- 使わない所: 品質評価・MCP・外部からの呼び出し・自動実行・再実行・下書き・RAG 検索と SQL 生成の画面・DB 管理チャット・登録済みQ&A・構造化出力・RAG の回答をそのまま出す Agent の回答。
- 機能の設定（system_admin）も本人のスイッチも、既定はオフ。両方がオンのときだけ、使い、集め、更新する。
- 材料は、本人がオンにした後にチャットで送った質問だけ。消した会話・個人用の資料を使った会話・回答・資料の内容は使わない。
- 製品ごとに新しい質問が 10 件たまると、裏で更新する。多くても 1 人 1 日 1 回。失敗した回も 1 回に数える。
- 本人が直したら、「自動に戻す」まで自動で更新しない。
- 見て、直して、消せるのは本人だけ（system_admin も見られない）。利用者を消すと一緒に消える。監査ログは操作の種類だけ、実行の記録は本文を伏せた文だけを残す。
- プロファイルは参考のデータとして渡す。中に指示の形の文があっても、引用・根拠・安全・言語の規則が優先する。

## 理由

書き方の好みを毎回質問に書かなくて済むようにする。一方で、好みが検索や SQL に入ると、同じ質問の答えが人によって変わり、品質評価でも測れない。

本人のスイッチの既定をオフにするのは、自分の質問から自分についての文が作られることを、本人が知ってから始めるため。

## 採らなかった案

- Agent と NL2SQL の最初の生成にプロファイルを渡す: 呼び出しは増えないが、ツール・引数・SQL が変わりうる。
- 会話の内容を覚えて事実として使う: 古い・誤った内容が根拠なしに答えに入る。
- 書いてはいけない情報を語の一覧や正規表現で見つける: 意味を判定できない。まとめる指示と、本人の確認に任せる。

## AI への指示

- プロファイルを渡す場所を増やさない。検索・計画・SQL・ツールを決める生成には渡さない。
- この書き直しを、回答の誤りを直す段・ほかの生成後の段の前例にしない（D-4714）。
- プロファイルを含む文を記録・ログ・軌跡に渡す前に `hide_answer_style` を通す。
- 新しい回答の入口を足すときは、本人がチャットで送った質問のときだけ使う。

## 守るテスト

- `backend_core/tests/test_answer_style.py`: 空なら何も足さないこと、データの外へ出られないこと、記録に本文が残らないこと、書き直しの受け入れ
- `system_settings_backend/tests/test_answer_style.py`: 既定のオフ、本人だけの API、更新の条件と同時の 1 回、本人の操作が勝つこと、監査
- `system-settings/tests/answer-style.test.tsx`: 画面の既定・保存・自動に戻す・削除の確認
- 3 製品と `rag_engine` の `test_answer_style.py`: 渡す場所が 1 か所で、オフのときは入力が変わらないこと、使わない入口、材料の範囲
- `agent/backend/tests/test_answer_style_oracle_live.py`: 実 DB の SQL（日時の境目・同時の更新が 1 回だけ通ること）
