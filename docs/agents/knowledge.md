---
title: "文書と知見の管理（置き場所・大きさと保管・知見の蓄積）"
version: 1.0.0
status: approved
owner: platform
created: 2026-12-06
updated: 2026-12-06
---

# 文書と知見の管理（置き場所・大きさと保管・知見の蓄積）

> 扱う範囲: 7 つの観点と文書の対応、新しい情報を書く場所の決め方、文書の大きさと保管（archive）の基準、月次の確認、知見の蓄積（ACE）。root の [AGENTS.md](../../AGENTS.md) の目次から読み、root の規則と同じ強さで守る（規則を変えるときはこのファイルを直す）。

## 7 つの観点と文書の対応

文書の名前と階層は今のままにし、観点ごとの置き場所をこの表で決める（#6139。入口は `AGENTS.md` で、観点ごとの名前のファイルは作らない）。

| 観点 | 書くこと | この repo の文書 |
|---|---|---|
| 案内 | 入口・目次・どの作業でも守る規則 | `AGENTS.md`、`<製品>/AGENTS.md` |
| 目的 | 誰の何のためか・成功の条件・対象外 | `README.md`、`<製品>/AGENTS.md` の「プロジェクト概要」 |
| 業務 | 機能の要求・用語・業務の規則と例外 | `<製品>/AGENTS.md` の「用語」、`<製品>/docs/` の機能ごとの文書、[shared-features.md](./shared-features.md)、`decisions/`（[change-control.md](./change-control.md)） |
| 構成 | 構成・技術の選定・責務の境界 | [repo-structure.md](./repo-structure.md)、[tech-stack.md](./tech-stack.md)、`<製品>/docs/agents/structure.md`、[ARCHITECTURE.md](../../platform/docs/design-system/ARCHITECTURE.md) |
| 書き方 | 実装の規約・頻出の型・避ける型 | [backend-standard.md](../../platform/docs/backend-standard.md)、[logging-standard.md](../../platform/docs/logging-standard.md)、[ui.md](./ui.md)、`platform/docs/ux-contracts/`、[prompts.md](./prompts.md)、[naming.md](./naming.md) |
| 確かめ方 | 何が正しいか・テストと評価の方法 | [ci.md](./ci.md)、`<製品>/AGENTS.md` の「テスト」、`<製品>/docs/` の評価の文書 |
| 運用 | 配備・監視・復旧・更新手順 | [deploy.md](./deploy.md)、`<製品>/docs/deployment.md`、`terraform/README.md` |

## どこに書くか

- なぜ作るか・誰のためか → 目的。何ができる必要があるか・業務の規則 → 業務。どう組むか → 構成。どう書くか → 書き方。何が正しいか → 確かめ方。どう動かすか → 運用。
- 迷ったら「この情報が変わったとき、誰が気にするか」で決める。2 つの観点に当たる情報は性質で分け（使う技術は構成、その値にした理由は業務）、互いに参照する。同じことを 2 か所に書かない。
- **文書を足したら、その領域の `AGENTS.md` の表か、製品の `docs/README.md`（観点ごとの一覧）に足す。** どこからもたどれない文書を作らない（`scripts/check-docs.py` が確かめる）。先頭に `title`・`version`・`status`・`owner`・`created`・`updated` を書く（`version` と `updated` を変えるのは影響度 MEDIUM 以上の変更だけ）。ディレクトリを足したら、その下で作業する前に読む文書を root の `AGENTS.md` の表に足す。
- AI が読んで動ける形で書く: 症状 → 番号つきの手順 → 分岐 → 実行できる command。「担当者に聞く」と書かない。

## 文書の大きさと保管

- **行数**: 500 行を超えたら分割を検討し、800 行を超えたら分割を勧め、1,200 行を超えたら分割する。親の文書には概要と子の文書へのリンクを残す。
- **保管（archive）の基準**: 6 か月参照されていない、技術の面で古い、別の文書に取り込まれた、のどれか。
- **保管の手順**: 先頭に `status: archived` を書く → 同じ `docs/` の `archive/` へ移す → 目次とほかの文書からの参照を外す。
- **月次の確認**: 目次（新しい文書が挙がっているか・切れたリンク・残った参照）、800 行を超えた文書、6 か月更新の無い文書、どこからも参照されない文書、実データの UI の巡回（[ui.md](./ui.md)「UI の作業の流れ」）、知見の `helpful` / `harmful` の集計。

## 知見の蓄積（ACE）

PR ごとに、その作業で分かったことを足す。書いて終わりにせず、後の作業で役に立ったか・害になったかを数える。

1. **取り出す**: Issue・PR・レビューの指摘から、うまくいった型、はまった点、新しく分かったその領域の知識、AI への指示で効いた書き方・効かなかった書き方を取り出す。
2. **振り返る**: 今回だけのことか、ほかの作業にも当てはまるか。既存の文書に同じものがあるか。どの文書のどの節に置くか。
3. **足す**: レビューの指摘を直し終えた後、同じ PR に足す（`main` へ直接 commit しないため、merge の前に行う）。
   - ほかの作業にも当てはまる規約は、上の表の文書の当てはまる節に、理由と PR の番号を添えて追記する。既にある記述は書き直さない。
   - この repo に固有の経験は、`docs/knowledge/playbook/ACE-<PR 番号>-<連番>.md` に 1 件 1 ファイルで置く。先頭に `id`・`added`（日付）・`origin_pr`・`category`（`rag` / `nl2sql` / `agent` / `platform` / `ui` / `ci` / `deploy` / `process`）・`helpful`・`harmful`（どちらも 0 から）。本文は `知見` と `当てはまる条件`。
   - 足すものが無ければ、PR 本文の `知見` に「該当なし」と書く。
4. **数える**: 作業を始める前に、触る領域の entry を読む（`grep -l "category: <領域>" docs/knowledge/playbook/*.md`）。読んだ entry が役に立ったら PR 本文の `知見` に `helpful: <id>`、従って問題が出たら `harmful: <id>` と理由を 1 行ずつ書く（読まなかった entry は書かない）。**entry のファイルの `helpful` / `harmful` の数字は PR では変えない**（並行する PR が同じ行を変えると、数が潰れるか conflict になる）。数字は月次の確認で、merge 済みの PR の本文から数えてまとめて直す。`harmful` が `helpful` を超えた entry は、`当てはまる条件` に追記して範囲を限る。

- **全体を書き直さない・entry を消さない**（害になった entry も残す）。**AI に「整理して」と要約させない**（理由・例外・根拠が落ちる）。
- 同じ指摘が 3 回出たら、書き方の文書へ移し、機械で確かめられるものは lint・テスト・検査にする。製品の LLM の誤りには当てはめない（[AGENTS.md](../../AGENTS.md)「モデルの誤りごとに規則を継ぎ足さない」）。
- 利用者のデータ（名前・実データの抜粋）は書かない。
