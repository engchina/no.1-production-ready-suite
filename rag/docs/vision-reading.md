---
title: "図・画像の読み取り（Vision）"
version: 1.2.0
status: approved
owner: rag
created: 2026-11-06
updated: 2026-12-10
---

# 図・画像の読み取り（Vision）

> 扱う範囲: 文書レシピの「図・画像の読み取り」（Vision の呼び出し）の、画像の用途・図の接続の構造・図の領域が無い画像の扱い・回答用と検索用の本文の分離・版と再処理。画像の用途（#2728 の関連）・図の共有接続・視覚補足の本文の投影（#2728）の 3 つの文書を 1 つにまとめた（#6161）。
> この文書の型・保存した用途・投影は、画像の読み取りの正しさ、操作できるかどうか、最終回答の意味の品質を保証しない。確認には原図を使う。二回目の意味の監査や、回答後の再検索・再生成は置かない。

## 画像の用途（実データ・記録 / 画面例・説明用）

全体の既定は「実データ・記録」（`record`。`RAG_VISION_IMAGE_PURPOSE`）。文書レシピで「画面例・説明用」（`example`）へ上書きでき、上書きしなければ全体の既定を継承する。ナレッジベースや検索・回答プロファイルの設定ではない。

用途は解析の開始時の実効の設定に固定し、画像の読取の入力と解析の成果物へ保存する。用途の異なる解析は、抽出版と画像の応答の checkpoint を共有しない。同じ入力・用途の有効な checkpoint は再利用する。後で全体の設定を変えても、保存済みの解析の用途を読み替えない。変更を反映するには明示の再解析が要る。

`record` は対象と記録の時点に限る資料の値であり、現在の状態・未記載の条件・質問への適合を保証しない。`example` は例示の値を実際の対象の値にせず、読める操作部品・位置・操作条件は保持する。過去の解析に用途が無い場合は未記録（`unknown`）とし、現在の既定で補わない（`rag_parser_core/image_purpose.py` の `recorded_image_purpose`）。原生の本文や表の全体へ画像の用途を広げない。

### 保存した画像読取方針との関係

組み込みの方針は、呼び出し側が渡す用途を参照する。保存した `picture_description.rules` は従来どおり優先し、旧い画像テンプレートの managed の規則も逐字で保持する。自動で新しい方針へ置き換えない。

編集できるのは入力テンプレート（`image_retrieval`）と共通の読み取り指示（`picture_description.rules`）だけ。system・対象（図 / 表）の指示・周辺の画像と記録・原ファイルの図形の読み方は、システムが付ける入力（target_highlight の枠・metadata の key・接続線の座標）の契約と 1 対 1 で対応するので、コードの固定の指示にした。保存値は読まず、migration `20261209_6273_vision_prompt_overrides` で消す（#6273）。

そのため、旧い「画面の値は原則例示」の方針を保存している場合、新しい用途の設定と両立するとは言えない。任意の独自の方針についても、コードが語句から意味の互換性を判定することはない。実効の方針の確認・扱いが決まるまで、保存した方針のあるすべての環境で用途の制御が働くとは約束しない。既存の設定や言語資源をこの機能が書き換えることはない。

### 用途が効く範囲

用途が効くのは、画像解析の設定・版への固定・読取方針・保存まで（`rag_engine/parsing/`）。分割・検索・回答の生成は用途を読まない（すべての分割方式への用途の伝播、回答の生成での用途の利用、原文への用途の注記は実装していない）。

## 図の接続と条件の保持

図の読み取りは 1 回の Vision の呼び出しで行う。文字や形を持つ要素と、線がつながる分岐点（junction）を区別し、隣り合う要素をつなぐ接続の段ごとにラベルを保存する。共有の段の条件を、モデルに枝ごとに書き直させない。

回答・索引へ渡す接続の説明は、この保存した構造から 1 つだけ投影する（`rag_engine/parsing/diagram_graph.py`）。分岐点を経由する経路でも各段のラベルを原文のまま保持し、別の枝のラベルを混ぜない。ラベルの語や条件式の意味をコードで解釈しない。

端点が不明・参照 ID が不明・重複した接続は、その接続だけを未確認にする。画像全体の有用な情報を破棄せず、未確認の接続を確定した経路へ補わない。モデルの自由な要約・検索の本文から別の経路を作る投影は行わない。

探索の回数や経路の数が上限と一致しただけでは省略記号を付けない。実際に未処理の探索の候補・追加の経路を残して打ち切った場合だけ「…」を示す。

この構造は、矢印や条件の視覚の読み取りの正しさを保証しない。例えば矢印のない共有の線を、モデルが向きのある線と読む可能性は残る。

## 図の領域が検出されない画像原本（#4879）

図・画像の読み取りが有効な文書レシピで、画像原本の解析結果に Picture / Table の領域が 1 つも無い場合は、原本の全体を 1 つの図として同じ Vision の読取へ渡す（`app/rag/vision.py`）。文字の要素だけの画像と、文字の要素も無い画像を対象とする。Docling とその他の解析エンジンに共通して適用し、OCR の文字・位置は保持する。成功した説明と領域は解析の成果物へ保存し、同じ成果物を再度渡しても読み取りを重複させない。

既存の図表の領域がある画像には全体の読取を足さない。PDF の文字だけのページも対象にしない。レシピで図・画像の読み取りが無効なら実行しない。文字だけの画像も対象になり得るため、モデルの呼び出しが 1 回増える。読み取りの失敗は診断へ記録し、元の OCR は残す。

## 回答の本文と検索の本文（#2728）

検索用に生成した補助語は、画像の中の逐語の原文ではない。文書レシピの視覚の補足から、回答に渡す本文と検索に使う本文を分ける。KB の所属条件・権限には除外の規則を足さない。

### 共通の内部契約

- `VisionTextProjection`（`rag_parser_core/vision_text.py`）は、版、`answer_description`、`index_text`、由来（`image_generated_description`）、各本文の hash を保持する。版・由来・hash が合わない値は投影として読まない（旧い本文・自己申告の由来・壊れた hash から推測しない）。
- `search_keywords`、`query_rewrites`、`answerable_questions` の型付きの項目だけを回答の説明から分ける。本文の中の語を検索・削除しない。可視の欄や native の本文に同じ語がある場合は保持する。
- 視覚の説明の旧い整形の全文は索引の側に残す。分割の境界が変わるため、すべての方式で旧い chunk 単位の検索の本文がバイト一致するとは約束しない。
- 画像の用途（上の節）とは別の契約である。この契約だけで、実データとしての資格や意味上の支持を認定しない。
- 新しい形式の版・hash の不整合は明示の失敗にする。未記録の旧い native の契約へ戻す処理と混同しない。新しい形式と未確認の画像が混在する本文の全体を認定しない。検索の候補に投影の無い旧い画像の説明の chunk があれば、候補から黙って外さず、本文を推測で作り直さず、再解析・再分割が要る文書をまとめて示して止める（`app/rag/answer_engine.py` の `_require_projected_vision_chunks`。#4550）。
- Picture・Table の補足・contained の画像・row group の回答 / 検索の投影と、すべての分割方式（small-to-big の保存の bind・読取・引用単位・表示、非 layout の親子階層、`structure_aware`、`recursive_character`、`markdown_heading`、`page_level`、`fixed_size`、`fixed_delimiter`）の検索の補助の保持・引用の本文・保存の読取を、同じ契約に接続している。

### 方式横断の位置と保存

`vision_text_binding` は producer が保持する要素 ID・record ID・本文の hash・画像の範囲を結ぶ。`vision_text_raw_projection` は全文の hash と画像の範囲を保持し、通常の原生の文字列の行を各 chunk へ複製しない。`image_ocr` は画像の OCR を同じ画像の検索の補助へ結ぶ技術的な由来であり、用途の `record` への昇格ではない。

全文を使う方式では、要素の順・区切り・本文全体が一致する組立か、parser が保存した範囲と実際の本文が一致する場合だけ元の位置を使う。重複する同じ文から最初の一致を探して画像の位置としない。新しい画像の説明の書込みでは、位置が証明できる箇所を置換する。位置を証明できなければ原生の prefix / suffix を残し、画像由来の新しい部分だけを既知の anchor の直後、または末尾へ追加する。位置が不明な原生の表の全体は複写しない（#4474）。

空白の圧縮・行末の正規化・文 / 行 / 表頭の分割・overlap・小さい chunk の吸収・見出しの追加と同時に範囲を移す。HTML の表では parser の行・caption・表の位置を使い、native の HTML を画像由来へ一括で変更しない。親の回答の本文は親の本文専用の hash を保存し、子の hash で親の全体を認定しない。本文・検索の本文が変わるときは同じ内部契約を更新し、不整合を旧い fallback で隠さない。

opaque な原生の部分は、追加された画像の範囲の hash だけで文書の本文の事実の資格を得ない。原文の範囲・画像の用途の資格は既存の別の契約で判断する。未記録の旧い VLM 由来が明示されていれば、一部の新しい画像が検証できても再解析を要求する。native の OCR は、語句やモデル名の存在だけで旧い VLM と判定しない。履歴画面の保存済みの本文は変更しない。

### この契約が扱わないもの

自由な文字列の Form の状態の表記、処理用の crop の注記と内容の留保の分離、複数の項目の重複した unit の表示は別の責務で、3 つの項目の分離だけでは解決しない。

## 版と再処理

版の値はコードの定数を正とする（値を文書に写さない）。

| 版 | 定数 | 何を分けるか |
|---|---|---|
| 画像の応答の checkpoint | `rag_engine/parsing/vision_checkpoints.py` の `VISION_CHECKPOINT_VERSION` | prompt 以外の後処理・画像入力の契約を変えたら上げる。checkpoint のキーは、この版・応答 schema の hash・画像の用途・入力の画像・実際の prompt・接続先・モデルを含む。旧い図の構造の応答を新しい契約として再利用しない |
| 画像の説明の本文の形式 | `rag_engine/parsing/content_labels.py` の `VISION_TEXT_FORMAT_VERSION` | 図・画像の読み取りが有効なときの抽出の ID に入る（`app/rag/variant_keys.py`）。形式が違う・版が欠けた完成済みの解析の成果物を、新しい形式と誤認して再利用しない。読み取りが無効の native の資料の ID は変わらない |
| 回答 / 検索の投影 | `rag_parser_core/vision_text.py` の `VISION_TEXT_PROJECTION_VERSION` | 投影の読み取りで照合する |
| 解析の出力 | `app/rag/ingestion.py` の `EXTRACTION_ARTIFACT_SCHEMA_VERSION` | 解析の出力の内容を変える修正で上げる（[AGENTS.md](../AGENTS.md)「解析の出力の版」）。版の違う保存済みの抽出結果は使い直さない |

今の値の確認（リポジトリの直下から）:

```bash
cd rag/backend
.venv/bin/python -c 'from app.rag.ingestion import EXTRACTION_ARTIFACT_SCHEMA_VERSION as a; from rag_engine.parsing.vision_checkpoints import VISION_CHECKPOINT_VERSION as c; from rag_engine.parsing.content_labels import VISION_TEXT_FORMAT_VERSION as f; from rag_parser_core.vision_text import VISION_TEXT_PROJECTION_VERSION as p; print(a, c, f, p)'
```

- **誤った関係・旧い形式をすでに保存した図は、再投影や再分割だけでは正しくならない。** 配備の後、対象の文書レシピで「解析」から再処理する。図の領域が無い画像の全体の読取の説明を旧い成果物へ反映するときも同じ。既存の文書の一括の再処理を、修正が自動で実行することはない。
- **small-to-big の再分割**では、成功した保存済みの raw と旧い整形の全文が完全に一致する場合だけ、作業用の写しを再投影できる。現在の言語資源で照合できない本文、改変された本文、不整合の新しい形式を推測で補わない。元の抽出の成果物は変更しない。
- raw から安全に作り直せる場合は再分割・再索引、証明できない場合は再解析が要る（旧い raw の有無と形式の証明で分ける）。raw の checkpoint を再利用できるか、追加の画像の呼び出しがあるかは、実際の保存の状態に依存する。再解析のときに必ず呼び出しが 0 になるとは保証しない。
- 本文を変更すると offset・hash・unit ID も変わる。新しい Chunk 集合へ保存し、索引の成功時の既存の原子的な切替を使う。旧い active・過去の回答・引用の snapshot は書き換えない。保存済みの実データを一括で更新・削除しない。

## 検証

合成の画像と固定した解析結果による回帰（それぞれリポジトリの直下から。実 Oracle の検索・実モデルの検証とは区別する）。

```bash
cd rag/packages/rag_engine
uv sync --locked --dev --extra pdf
uv run --locked --no-sync python -m pytest -q tests/test_diagram_shared_conditions.py tests/test_picture_descriptions.py tests/test_vision_checkpoints.py tests/test_vision_text_projection.py tests/test_vision_prompt_rules.py
```

```bash
cd rag/backend
uv sync --locked --dev
uv run --locked --no-sync python -m pytest -q tests/test_vision_source_image.py tests/test_vision.py tests/test_vision_text_map.py tests/test_vision_producer_bindings.py
uv run --locked --no-sync python -m pytest -q tests/test_vision_crop_projection_ingest.py tests/test_vision_failed_picture_ingest.py tests/test_vision_strategy_projection.py tests/test_vision_projection_review.py
```

配備の手順は root の [docs/agents/deploy.md](../../docs/agents/deploy.md)。
