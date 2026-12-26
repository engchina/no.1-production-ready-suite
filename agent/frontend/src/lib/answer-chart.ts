import { splitMarkdownTables, type TabularData } from "@production-ready/ui";

/**
 * 回答のグラフ（#7267）。backend は、グラフにする表の直前に種類の印（`<!-- chart:column -->`）を置く。値は印に無く、
 * ここで直後の表のセルから読む（画面の表とグラフの値が食い違わない）。種類と上限の検証は backend の `chart_spec.py`。
 */

export type ChartKind = "column" | "bar" | "line" | "pie";

export interface ChartData {
  kind: ChartKind;
  /** 項目の列の名前。 */
  category: string;
  categories: string[];
  series: { name: string; values: (number | null)[] }[];
}

const MARK = /<!-- chart:(column|bar|line|pie) -->/g;
/** 番号を付けた印（`renderText` が、本文のどのグラフかを見分ける）。 */
export const CHART_SLOT = /<!-- chart#(\d+) -->/;
const NUMBER = /^-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?$/;
const NO_VALUE = new Set(["", "NULL"]);

/** 本文の印に番号を付け、番号ごとのグラフの値を読む（描けないものは null。表はそのまま出る）。 */
export function answerCharts(text: string): { text: string; charts: (ChartData | null)[] } {
  const kinds: ChartKind[] = [];
  const numbered = text.replace(MARK, (_mark, kind: ChartKind) => `<!-- chart#${kinds.push(kind) - 1} -->`);
  if (!kinds.length) return { text, charts: [] };
  const charts: (ChartData | null)[] = kinds.map(() => null);
  splitMarkdownTables(numbered).forEach((segment, index, segments) => {
    // 表のすぐ上の行の印だけを、その表のグラフにする。
    const line = segment.kind === "text" ? (segment.text.split("\n").at(-1) ?? "") : "";
    const slot = CHART_SLOT.exec(line);
    const next = segments[index + 1];
    if (slot && next?.kind === "table") charts[Number(slot[1])] = chartData(kinds[Number(slot[1])], next.data);
  });
  return { text: numbered, charts };
}

/** 表の 1 列目を項目、残りの列を系列として読む。数値でない値（個人情報の伏せ字など）があれば描かない。 */
export function chartData(kind: ChartKind, data: TabularData): ChartData | null {
  const [category, ...columns] = data.columns;
  if (!category || !columns.length || !data.rows.length) return null;
  const series = columns.map((column, index) => ({
    name: column.name,
    values: data.rows.map((row) => {
      const text = String(row[index + 1] ?? "").trim();
      return NO_VALUE.has(text) ? null : NUMBER.test(text) ? Number(text) : Number.NaN;
    }),
  }));
  if (series.some((item) => item.values.some((value) => value !== null && !Number.isFinite(value)))) return null;
  return { kind, category: category.name, categories: data.rows.map((row) => String(row[0] ?? "")), series };
}

/** 軸の目盛り（切りのよい数で 4〜6 本）。棒は 0 から始め、折れ線は値の幅が小さいときだけ 0 から始めない。 */
export function axisTicks(values: readonly number[], fromZero: boolean): number[] {
  let low = Math.min(...values);
  let high = Math.max(...values);
  if (fromZero || !(low > 0 && high - low <= high / 6)) {
    low = Math.min(0, low);
    high = Math.max(0, high);
  }
  if (low === high) {
    low = Math.min(0, low);
    high = Math.max(0, high) || 1;
  }
  const rough = (high - low) / 4;
  const power = 10 ** Math.floor(Math.log10(rough));
  const step = ([1, 2, 2.5, 5].find((unit) => unit * power >= rough) ?? 10) * power;
  const start = Math.floor(low / step + 1e-9);
  const end = Math.ceil(high / step - 1e-9);
  return Array.from({ length: end - start + 1 }, (_item, index) => Number(((start + index) * step).toPrecision(12)));
}

const FULL = new Intl.NumberFormat("ja-JP", { maximumFractionDigits: 10 });
const COMPACT = new Intl.NumberFormat("ja-JP", { notation: "compact", maximumFractionDigits: 1 });
const SHARE = new Intl.NumberFormat("ja-JP", { style: "percent", minimumFractionDigits: 1, maximumFractionDigits: 1 });

export const fullNumber = (value: number): string => FULL.format(value);
/** 軸の目盛り（1 万以上の軸は「120万」の形）。 */
export const tickNumber = (value: number, largest: number): string =>
  largest >= 10_000 ? COMPACT.format(value) : FULL.format(value);
export const compactNumber = (value: number): string => COMPACT.format(value);
export const shareText = (value: number, total: number): string => SHARE.format(value / total);

/** 文字の幅の目安（12px の字。半角 7px・全角 12px）。描く前に、入るかを確かめる。 */
export function textWidth(text: string): number {
  return Array.from(text).reduce((sum, character) => sum + (/[\u0020-\u007e\uff61-\uff9f]/.test(character) ? 7 : 12), 0);
}

/** 幅に入る所までで切り、残りを「…」にする。 */
export function fitText(text: string, width: number): string {
  if (textWidth(text) <= width) return text;
  let kept = "";
  for (const character of text) {
    if (textWidth(`${kept}${character}…`) > width) break;
    kept += character;
  }
  return `${kept}…`;
}
