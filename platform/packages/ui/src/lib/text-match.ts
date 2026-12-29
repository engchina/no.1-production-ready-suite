const DASHES = /[－‐‑‒–—―−]/g;
const WAVES = /[〜～∼]/g;
// 目に見えない書式文字と空白。
const IGNORED = new RegExp("[\\s\\u0085\\u00ad\\u200b-\\u200f\\u2060\\ufeff]", "g");

/**
 * 検索と照合で、表記だけの違い（全角と半角・大文字と小文字・空白・波線・ダッシュ）を同じとみなす形。
 * backend の `pr_backend_core.text_match.match_key` と同じ結果になる（#7419）。
 * 表示・保存する文字と、API へ送る質問の変換には使わない。
 */
export function normalizeForMatch(text: string): string {
  const folded = text
    .normalize("NFKC")
    .replace(WAVES, "~")
    .replace(DASHES, "-")
    .replace(IGNORED, "");
  return Array.from(folded, (char) => char.toLowerCase()).join("");
}

/** `texts` のどれかが `query` を含むか（表記の違いを区別しない）。空の `query` は常に含む。 */
export function matchesQuery(query: string, ...texts: ReadonlyArray<string | null | undefined>): boolean {
  const key = normalizeForMatch(query);
  return texts.some((text) => normalizeForMatch(text ?? "").includes(key));
}

/** 空白で区切った語を、`texts` のどれかがすべて含むか（語ごとに別の欄でもよい）。 */
export function matchesAllTerms(query: string, ...texts: ReadonlyArray<string | null | undefined>): boolean {
  const keys = texts.map((text) => normalizeForMatch(text ?? ""));
  return query
    .split(/\s+/)
    .map(normalizeForMatch)
    .every((term) => keys.some((key) => key.includes(term)));
}
