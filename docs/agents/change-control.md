---
title: "変更の管理（影響度・レビューの段階・決定の正本）"
version: 1.0.0
status: approved
owner: platform
created: 2026-12-06
updated: 2026-12-06
---

# 変更の管理（影響度・レビューの段階・決定の正本）

> 扱う範囲: 変更の影響度の決め方、影響する経路の挙げ方、影響度ごとのレビューと承認、決定の正本の置き場所と書き方。root の [AGENTS.md](../../AGENTS.md) の目次から読み、root の規則と同じ強さで守る（規則を変えるときはこのファイルを直す）。
> 正本: merge の判定は `scripts/pr-merge-check.sh`、見出しは [Issue](../../.github/ISSUE_TEMPLATE/issue.md)・[PR](../../.github/PULL_REQUEST_TEMPLATE.md) のテンプレート。

実装の前に、関係する決定と影響する経路を確かめる（#6139）。順序は **決定・契約の文書 → 影響度 → コード**。コードを先に変えて文書を後から合わせない。

## 影響度

Issue の `影響度` に書き、PR に label `impact:low` / `impact:medium` / `impact:high` のどれか 1 つを付ける。

| 影響度 | 当てはまる変更 | 例 |
|---|---|---|
| LOW | ほかの箇所に及ばない | 文言・表示の修正、1 つの関数・部品の中の修正、テストの追加、docs の誤りの訂正 |
| MEDIUM | 既存の概念・契約を広げる（今ある読み手・呼び出し元は同じに動く） | 項目・API の引数・設定の追加、新しい画面・工程、共有の部品・`platform/` の package への追加、呼び出し元をすべて同じ PR で直す API の変更 |
| HIGH | 既存の概念・契約・決定を変える・消す、または戻しにくい | データを消す migration、機能の削除、認証・権限・データの見え方の変更、決定の正本にある決定の変更、配備の構成（Terraform・Nginx・systemd）の互換の無い変更、開発フローの規則・merge の判定・必須 check の変更 |

- LOW と MEDIUM の境: ほかの箇所（別の呼び出し元・別の画面・別の製品・配備の設定）に及ぶなら MEDIUM。
- MEDIUM と HIGH の境: 既存の設計と決定をそのまま保てるか、失敗したときにすぐ戻せるか。保てない・戻しにくいなら HIGH。
- **迷ったら高い方にする。** 単純に見える変更（検証の規則・既定の値・表示の形）ほど、同じものを使う経路を確かめてから決める。
- 作業の途中で影響が広がったら、Issue と label を直す。

## 影響する経路（MEDIUM 以上）

Issue の `影響範囲` に、変える範囲と変えない範囲を経路の名前で挙げる。直す経路だけでなく、同じ形の経路を確かめる。

- 同じ関数・部品・API・設定を使う呼び出し元（`grep` で全件を見る）。
- 3 製品の同じ機能（[shared-features.md](./shared-features.md)）と、同じ型のほかの画面。
- 配備の設定: Nginx の長い待ちの path、systemd、`.env.example`、migration、更新手順。
- 規則・契約・更新手順の文書と、その経路のテスト。
- 関係する決定（下の「決定の正本」）。

HIGH はこれに加えて、戻し方（何を見て戻すと決めるか・手順）を PR に書く。データを消す migration は、承認するまで画面が止まることを PR と報告の先頭に書く。

## レビューの段階

| 影響度 | merge の前に要るもの |
|---|---|
| LOW | `CI OK` |
| MEDIUM | `CI OK` と AI のレビュー |
| HIGH | `CI OK` と AI のレビューと利用者の承認 |

- **AI のレビュー（MEDIUM 以上）**: 見る観点と報告の形は [review-rules.md](./review-rules.md)（commit の前の hook も同じ文書を使う）。実装した文脈とは別の文脈（subagent・別の session・レビュー用の command）で、PR の差分を Issue の `完了条件`・影響する経路・関係する決定・その領域の文書に照らして読む。指摘ごとに確信度を 0〜100 で付け、**80 以上だけを報告する**（80〜90 は重要、91 以上は重大。既存の問題と、文書に根拠の無い好みは報告しない）。指摘は同じ PR で直すか、直さない理由を書く。採否は実装した側が決める（指摘をそのまま当てない）。結果は PR 本文の `AI レビュー` に、指摘の数・直したもの・直さなかったものと理由を書く。指摘が無ければ「指摘なし」と確かめた観点を書く。
- **利用者の承認（HIGH）**: PR を draft で作る。`CI OK` と AI のレビューの後に、影響する経路・戻し方・確かめた結果を利用者へ伝える。利用者が会話か PR のコメントで承認と明示したら、`gh pr ready <PR>` で draft を外し、label `human-approved` を付けて merge する。**利用者の明示の承認なしにこの label を付けない。** 利用者がいなければ draft のまま置き、報告に書く。**承認の後に commit を足したら（main の取り込みを含む）、label を外し、変えた点を伝えて承認を取り直す**（`pr-merge-check.sh` は、label を付けた後の commit があれば `needs-human-approval` を出す）。
- HIGH 以外は今までどおり、`CI OK` の後に利用者の確認を求めず merge する。
- 判定は `scripts/pr-merge-check.sh` が出す: `needs-impact-label`（5）/ `needs-ai-review`（6）/ `needs-human-approval`（7）/ `needs-decision-check`（8）。Dependabot の自動 merge はこの script を通らない。

## 決定の正本

利用者が決めたこと・測って決めたことのうち、後の作業が逆の向きに変えうるものを、1 決定 1 ファイルで置く（採らないと決めた方式、既定の値、責務の境界、「再提案しない」と決めた案など）。実装の詳細は置かない。

- **置き場所**: 1 つの製品に閉じる決定は `<製品>/docs/decisions/`、複数の製品・repo の全体は [docs/decisions/](../decisions/README.md)。ファイル名は `D-<Issue 番号>-<短い名前>.md`（id は `D-<Issue 番号>`）。
- **形式**: 先頭に `id`・`status`（`approved` / `superseded`）・`decided`（日付）・`issue`・`guards`（その決定を確かめるテストのファイルの一覧）。本文は `決定` / `理由` / `採らなかった案` / `AI への指示` / `守るテスト`。例は [rag/docs/decisions/](../../rag/docs/decisions/)。
- **書き分ける**: 確認済みの事実・合意済みの決定・提案中・未決を分ける。正本に置くのは合意済みの決定だけ。提案中の規約を必須の検査にしない。
- **Issue を書く前**: 触る領域の `decisions/` を読み、関係する決定の id を Issue の `関連する決定` に書く（無ければ「なし」）。
- **守るテスト**: 決定を確かめるテストの docstring かコメントに id を書き、そのファイルを `guards` に挙げる。`guards` のファイルを変える PR は、本文の `関連する決定` にその id と、決定を保つか変えるかを書く（書かなければ `needs-decision-check`）。
- **決定を変える**: 影響度は HIGH。古い決定は消さず `status: superseded` にし、新しい決定から参照する。決定のファイルを変える PR に `impact:high` が無ければ `needs-decision-check`。
- 利用者のデータ（名前・実データの抜粋）は書かない。機能の要求と理由は書く（[AGENTS.md](../../AGENTS.md)「書かないもの」）。
