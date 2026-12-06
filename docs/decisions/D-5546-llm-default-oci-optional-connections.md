---
id: D-5546
status: approved
decided: 2026-11-20
issue: 5546
guards: []
---

# D-5546 LLM の既定は OCI Enterprise AI、ほかの接続は登録モデルごとの任意

## 決定

LLM / VLM の既定の接続は OCI Enterprise AI（プライマリ接続）のままにする。ターシャリ接続（OpenAI 互換 API）とクォータナリ接続（Anthropic Claude の Messages API）は、登録モデルごとに選ぶ任意の接続にする。クォータナリ接続は公式の Python SDK で呼び、OpenAI 互換の変換の層を挟まない。呼び出しは `platform/` の共通の部品を 3 製品で使う。プライマリ接続の Endpoint URL と API key は必須、プライマリ・セカンダリ接続の Project OCID は任意にする。embedding / rerank・ベクトル検索・データの正本の分担は変えない。

## 理由

OCI を既定にしたまま、利用者が登録モデルとして別の提供元のモデルを選べるようにする（#5546）。

## 採らなかった案

- OpenAI 互換の変換の層を挟んで Messages API を呼ぶ: 採らない。公式の SDK で直接呼ぶ。
- 既定の接続を OCI 以外にする。

## AI への指示

- 任意の接続を足す・使うことを「AI は OCI に集約」の違反として止めない（`docs/agents/tech-stack.md`）。既定の接続は変えない。
- 接続ごとの呼び出しを製品に書かず、`platform/` の共通の部品に入れる。

## 守るテスト

- なし（接続の一覧と既定は設定の定義で決まり、この決定だけを確かめるテストは特定していない）
