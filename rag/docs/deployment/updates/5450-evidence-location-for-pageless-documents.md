# 既存環境の更新手順（#5450 頁の無い文書の根拠の場所を見出しと行で示す）

頁の無い原本（テキスト・Markdown・HTML・XML・JSONL など）を根拠にした回答の「根拠：」の行は、すべて `p.1` ではなく
最下位の見出しと原本の行の範囲（例: `根拠：文書 A.txt 「見出し B」12〜30 行目`）にする。行が分からない chunk は見出しだけ、
見出しも無ければ文書名だけ。頁のある PDF・PowerPoint・画像は `p.N` のまま。

- migration・設定の追加は無い。本番（OCI Compute）は `sudo platform/deploy/suite-update.sh` だけ。
- 言語資源に `answer_labels.section_location`（既定 `「{title}」`）・`line_location`（既定 `{lines} 行目`）・`line_range`
  （既定 `{start}〜{end}`）を足した。公開済みの言語資源の欠けた項目は、読み取りで組み込みの値を補う（#5476 から。
  [言語資源の保存契約](../../language-pack-current-contract.md)）。
- 原本の位置（`parser_artifacts.source_map`）の範囲ごとに原本の行を記録するようにし、抽出結果の版
  （`EXTRACTION_ARTIFACT_SCHEMA_VERSION`）を 18 に上げた。行は取込の分割のときに chunk の metadata
  （`source_line_start` / `source_line_end`、small-to-big の親は `parent_source_line_*`・`parent_section_title`）に入るので、
  **既存の文書は解析から再処理する**と行が出る。再処理するまでは見出しだけ（見出しも無ければ文書名だけ）になる。
- 変わらないもの: 頁のある形式、Excel のシートとセル範囲、XML ツリー JSON の引用ラベル、文書の要約の表示。分割の方式が
  「再帰文字・固定長・見出し単位」の chunk は解析の要素を持たないので行は出ず、見出しだけになる。CSV / JSON の単位の範囲
  （1 つの要素が文書全体になる形式）の行は chunk に付けない（CSV の行の記録が持つ行はそのまま使う）。
