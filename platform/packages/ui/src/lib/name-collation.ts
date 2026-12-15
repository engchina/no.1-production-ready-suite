/**
 * 利用者に見せる名前を並べるときの共通の比較（#2753）。3 製品の画面はこの比較だけで名前を並べる。
 *
 * Unicode の照合順序（UCA / CLDR の `ja`）に、数を数値として比べる自然な並びを足す:
 * 空白・記号 → 数字（`2` は `10` より前）→ ラテン文字 → かな → 漢字。
 * 全角 / 半角・大文字 / 小文字・ひらがな / カタカナは同じ文字として並べ、同じなら区別して順を決める
 * （同じ入力の並びが毎回同じになるように）。漢字どうしは読みではなく JIS の順（読みは持たないため）。
 *
 * ID・JSON の正規化など、表示に出ない並べ替えには使わない（locale に依らない `sort()` のままにする）。
 */

const NAME_COLLATOR = new Intl.Collator("ja", { numeric: true, sensitivity: "base" });
const NAME_TIEBREAK_COLLATOR = new Intl.Collator("ja", { numeric: true, sensitivity: "variant" });

export type NameSortDirection = "asc" | "desc";

/** 名前を比べる（`Array.prototype.sort` にそのまま渡せる）。`direction` が `desc` なら逆順。 */
export function compareNames(left: string, right: string, direction: NameSortDirection = "asc"): number {
  const result = NAME_COLLATOR.compare(left, right) || NAME_TIEBREAK_COLLATOR.compare(left, right);
  return direction === "desc" ? -result : result;
}

/**
 * 名前の順に並べた新しい配列を返す（#2765）。同じ名前は `id` の順で決め、取得し直しても並びを変えない。
 * 名前で探す一覧・選択肢の既定の並びに使う（時間で追う一覧・関連度の順・固定の順には使わない）。
 */
export function sortByName<T>(
  items: readonly T[],
  name: (item: T) => string,
  id: (item: T) => string = name,
): T[] {
  return [...items].sort((left, right) => compareNames(name(left), name(right)) || compareNames(id(left), id(right)));
}
