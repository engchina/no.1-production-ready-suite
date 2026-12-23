# 既存環境の更新手順（#7030 Unstructured を 0.27.40 へ上げる）

`parser-unstructured` の `unstructured` を 0.27.8 から 0.27.40 へ上げる。migration は無い。`suite-update.sh` の通常の更新で venv が作り直される。

## 影響

Unstructured で解析する文書は、次に解析したときから抽出の結果が変わる。

- 表（CSV / TSV / Excel）: `N/A`・`NULL`・`None` などの文字を、空のセルにせず原本のとおりに残す。
- Word: 自動の番号（`1.`・`1.1` など）を本文に残す。番号つきの見出しは、リストの項目ではなく見出しとして読む。
- HTML: `<font>`・独自の要素・用語の定義（`<dl>`）の文字を落とさない。
- XML: 文の中のタグの前後を分けず、1 つの要素にまとめる。
- `parser-unstructured` は、`unstructured` の利用状況を外部へ送らなくなる（#7084）。

取込済みの文書の内容は、再処理するまで変わらない。解析の出力の版（`EXTRACTION_ARTIFACT_SCHEMA_VERSION`）を 22 に上げたので、更新の後に文書を解析から再処理すると、解析エンジンに関係なく保存済みの抽出の結果を使わずに解析し直す。

## 確認

1. サービス管理で `parser-unstructured` が正常と表示される。
2. 上の変化が要る文書だけを、文書の画面から解析からやり直す。
