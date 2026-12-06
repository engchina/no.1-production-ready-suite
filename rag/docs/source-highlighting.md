---
title: "原本の対応箇所の表示と強調"
version: 1.1.0
status: approved
owner: rag
created: 2026-11-11
updated: 2026-12-07
---

# 原本の対応箇所の表示と強調

> 扱う範囲: 文書の解析画面と、検索・チャットの「根拠を表示」で、選んだ要素・引用が原本のどこに当たるかを示す仕様。原本の形式ごとに使う位置の記録が違うので、形式ごとの節に分ける（#4881・#4882・#4886・#4888・#4891 の文書を 1 つにまとめた。#6161）。

## 共通の原則

- **保存した位置だけを使う。** 原本の hash・対応表の版・文字数・保存した範囲を確かめ、合わないものは精密な強調を出さない。古い記録・壊れた範囲・未知の要素・版の異なる原本を、推測して埋めない（正確な範囲に見せない）。
- **版を固定する。** 引用は保存された Chunk 版 → 抽出版、解析画面は選択中のレシピの抽出版へ固定する。現在の別のレシピ・別の版の内容へ置き換えない。解析画面で抽出版が変わっていれば 409 を返す。
- **表示だけの機能。** 追加の LLM・再検索・回答の再生成は行わない。解析の出力、検索・生成、KB の所属範囲、検索・回答プロファイルの設定は変えない。
- **強調の単位は形式で違う。** 文字の範囲・JSON の値のまとまり・HTML のタグ片・JSONL の記録のどれも、主張の正しさを証明する印ではない。文字単位で対応が取れないときは、要素（段落・記録）の単位の強調であることを案内する。回答の引用行そのものが未確定の候補の場合は、通知と強調の抑止を維持する。
- **1 回に返す原本の窓には上限がある**（`app/services/json_source_window.py` の `MAX_SOURCE_CHARS`、前後の文を読む reader は `app/services/source_reader.py` の `MAX_READER_CHARS`）。

| 原本の形式 | 使う位置の記録 | 強調の単位 | 節 |
|---|---|---|---|
| TXT（`.txt`）・Markdown（`.md`・`.markdown`） | Unstructured の解析で保存する位置表（原本の Unicode 文字範囲） | 文字の範囲（照合できないときは段落） | [TXT・Markdown](#txtmarkdown48814882) |
| XML ツリー JSON | `json_source_map`（JSON Pointer と本文の範囲） | 原本の文字列の範囲 | [XML ツリー JSON](#xml-ツリー-json4886) |
| 通常の JSON | `source_map` / `json_pointer` | 記録された値のまとまり | [通常の JSON と HTML](#通常の-json-と-html4891) |
| HTML / HTM | `source_map` / `html_source` | 記録されたタグ片 | [通常の JSON と HTML](#通常の-json-と-html4891) |
| CSV・Excel・Word（構造化レコード JSONL へ変換した資料） | 変換器が記録した行・シート・セル範囲・段落 / 表の位置と、派生ファイルの hash | 記録 | [JSONL へ変換した資料](#jsonl-へ変換した資料csvexcelword4888) |

方式の参考は [WeKnora の原文引用](https://github.com/Tencent/WeKnora/blob/main/website-docs/03-features/18-chat-experience.md)。原本の位置と文字範囲で表示する考え方だけを参考にし、コードや UI は写さず、既存の共有部品（`EvidenceReader` など）で実装する。

## TXT・Markdown（#4881・#4882）

画像の bbox を作らず、原本の Unicode 文字範囲を使う。Unstructured で解析するときに短い原本も位置表を保存し、文書の解析画面で選んだ要素の位置を原本の窓へ投影する。選択を変えると該当範囲を取り直し、共有のプレビューで強調する。文字範囲は原本の hash と対応表の版を確認して使う。

Chat の「根拠を表示」は保存済みの引用元要素から原順序で読む。引用が複数の要素にまたがる場合も、空白の差だけを吸収した一意な文字対応を各要素へ投影する。文字単位で照合できないが引用元が確定している場合は、その段落全体を強調し、文字単位の位置が未確定という案内を残す。同じ引用が複数回あって位置を確かめられない場合は文字の強調をしない。

## XML ツリー JSON（#4886）

保存済みの `json_source_map` を使う。構造化要素または Chunk を選ぶと、その要素 ID を原本の窓の取得へ渡し、JSON Pointer と本文範囲を原本の文字列の座標へ投影する。左の原本プレビューでも該当する文字列を強調する。同じ本文を持つ別のノードは Pointer で区別し、JSON の Unicode escape や引用符の escape も原本上の範囲へ写す。原本の hash・本文・対応が一致しない場合は精密な強調を出さない。

表示時の座標の投影だけで、parser の出力や解析の出力の版は変えない。対応表が保存されている文書は再解析不要。対応表の無い旧文書は、表示用の再構築（`app/services/json_source_rebuild.py`）で ID と本文が一致した要素だけを使う。

## 通常の JSON と HTML（#4891）

引用の「原本の対応箇所」は、XML ツリー JSON の `json_source_map` に加え、通常の JSON の `source_map` / `json_pointer` と、HTML / HTM の `source_map` / `html_source` を読む。JSON は記録された値のまとまり、HTML は記録されたタグ片を示す。抽出した本文の引用語と原本の単位は別の精度なので、文字単位の対応がない場合は要素の対応と案内する。

HTML は原文のコードを文字列として表示し、タグ・script・外部 resource を実行しない。原本と処理後のどちらも引用の時点の抽出版から取得し、hash が合うものだけを使う。

## JSONL へ変換した資料（CSV・Excel・Word。#4888）

CSV・Excel・Word を構造化レコード JSONL へ変換した資料は、解析画面と「根拠を表示」で同じ共有の `EvidenceReader` を使う。CSV / Excel の表は行番号・シート・セル範囲、Word は段落 / 表の位置を示す。原 Office のページの版式や bbox を新しく作る機能ではない。元のファイルは既存のダウンロードで取得できる。

1. その版の派生ファイルを読み、保存された `source_derivation.derived_sha256` と照合する。
2. JSONL を既存の厳格な契約で読み、record ID と再構成した本文が保存した要素と一致する記録だけを構造化して表示する。行列や段落の位置は変換器の記録を使う。同じ値を持つ別の記録を文字検索で選ばない。
3. 引用 / 選択の元の記録を強調する。文脈として追加した前後の記録は強調しない。

表の見出し・複数行のセル・Word の段落と表は、共有の DataTable と文字の強調で表示する。Word の旧形式の変換後の位置は、原本の頁の位置と区別する。前後の文は既存の reader の文字数 / ブロック数で制限する。記録が部分の窓になる場合や、表の構造化した表現が同じ読取の予算を超える場合は、表全体を重ねず、保存した本文の上限つきの表示へ戻す。旧い記録に派生の hash が無ければ従来の保存した本文を読み、原生のセル座標へは投影しない。修正済みの本文が JSONL と異なる要素にも原生の座標を付けない。

## API

`app/api/routes/documents.py`。権限は既存の文書・レシピの閲覧の判定に従う。

- `GET /api/documents/{id}/reader?chunk_id=...` — 引用版の原文（前後の文を `cursor`・`direction`・`scope` で読む）。JSONL は保存した派生の hash と record から構造化した表示を足す。
- `GET /api/documents/{id}/recipes/{recipe}/reader?expected_revision=...&element_id=...` — 解析画面の原文。抽出版が変われば 409。
- `GET /api/documents/{id}/source-map?chunk_id=...` / `GET /api/documents/{id}/recipes/{recipe}/source-map?element_id=...&expected_revision=...` — 引用 / 選んだ要素の原本の窓と強調の範囲（位置表・`json_source_map`・`source_map` を読む）。
- `GET /api/documents/{id}/recipes/{recipe}/preview-source?chunk_set_id=...` — 引用版の配信ファイルの表示属性。`is_structured_records` は、原本の拡張子ではなく実際の派生ファイルの種類で、Office PDF と JSONL を分ける。

## 既存の文書と再処理

- 位置の記録は解析の出力に含まれる。解析の出力の版（`app/rag/ingestion.py` の `EXTRACTION_ARTIFACT_SCHEMA_VERSION`。値はコードを正とする）が違う保存済みの解析結果は、新しい位置表として使い直さない。
- 位置の記録が保存されている文書は、再解析不要（表示の変更だけで反映される）。
- 位置の記録が無い文書（TXT・Markdown の位置表、JSONL の派生の hash と位置）は、配備の後に対象文書のレシピで「解析」から再処理する。再分割だけでは位置表を作れない。すべての既存文書を自動で処理し直すことはない。

## 検証

それぞれリポジトリの直下から実行する。API を mock する画面の検証・fixture を使う検証は局所の回帰で、配備後の DB・画面の受入とは分けて報告する。

backend（位置表・窓・reader・権限）:

```bash
cd rag/backend
uv sync --locked --dev
uv run --locked --no-sync pytest -q tests/test_source_reader.py tests/test_inspection_scope.py tests/test_inspection_scope_api.py tests/test_source_map_resolve.py tests/test_source_map_window.py tests/test_inspection_chunk_partitions.py ../packages/rag_parser_core/tests/test_source_map.py
uv run --locked --no-sync pytest -q tests/test_json_source_window.py tests/test_json_source_rebuild.py tests/test_json_source_routes.py tests/test_generic_source_window.py tests/test_evidence_read_authz.py
uv run --locked --no-sync pytest -q tests/test_structured_source_reader.py tests/test_structured_reader_routes.py tests/test_citation_preview_source.py
uv run --locked --no-sync mypy app/services/source_reader.py app/services/inspection_scope.py app/services/json_source_window.py app/services/structured_source_reader.py app/api/routes/documents.py
```

実 Unstructured の位置の記録（サービスの設定・モデルを用意した環境）:

```bash
cd rag/services/parsers/unstructured
uv run --locked --no-sync --with pytest python -m pytest -q tests/test_source_map_real.py
```

共有部品:

```bash
cd platform
npm run build
npx vitest run packages/ui/tests/document-preview.test.tsx packages/ui/tests/evidence-reader.test.tsx packages/ui/tests/original-source-panel.test.tsx packages/ui/tests/source-record-view.test.tsx
npm run typecheck -w @production-ready/ui
```

画面（desktop と 375px。API を mock する）:

```bash
cd rag/frontend
npm run lint
npm run build
npx playwright test e2e/citation-text-preview.spec.ts
npx playwright test e2e/document-workspace-file-processing.spec.ts -g '原本の保存座標|構造化要素から解析版を固定して原本ノード'
npx playwright test e2e/document-office-preview.spec.ts -g 'JSONLの構造化原文'
```

合成の JSONL と同じ保存した本文から作った API の fixture は `rag/frontend/e2e/fixtures/structured-source-reader.json`。配備の手順は root の [docs/agents/deploy.md](../../docs/agents/deploy.md)。
