import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ListExcerpt, tableExcerpt } from "../../src/rag-screens/wiki-search/ListExcerpt";

// Wiki の一覧の抜粋（#7767）。抜粋は原文の先頭を文字数で切ったもの。
describe("tableExcerpt", () => {
  it.each([
    ["表の全体", "| 係 | 担当曜日 |\n| --- | --- |\n| 受付 | 月曜 |", "係 / 担当曜日\n受付 / 月曜"],
    ["前に文がある表", "当番の表\n| 係 | 担当曜日 |\n| --- | --- |\n| 受付 | 月曜 |", "当番の表\n係 / 担当曜日\n受付 / 月曜"],
    ["値の行の途中で切れた表", "| 係 | 担当曜日 |\n| --- | --- |\n| 受付 | 月", "係 / 担当曜日\n受付 / 月"],
    ["区切りの行の途中で切れた表", "| 係 | 担当曜日 | 内線 |\n| --- | -", "係 / 担当曜日 / 内線"],
    ["見出しの行の途中で切れた表", "当番の表\n| 係 | 担当曜日 | 内", "当番の表\n係 / 担当曜日 / 内"],
    ["行の頭で切れた表", "| 係 | 担当曜日 |\n| --- | --- |\n| 受付 | 月曜 |\n|", "係 / 担当曜日\n受付 / 月曜"],
    ["区切りの行の無い表", "| 受付 | 月曜 |\n| 点検 | 火", "受付 / 月曜\n点検 / 火"],
    ["1 行だけの表", "| 受付 | 月曜 |", "受付 / 月曜"],
    ["縦線を含むセル", "| 記号 | a \\| b", "記号 / a | b"],
    ["HTML の表", "<table><tr><th>係</th><th>担当曜日</th></tr><tr><td>受付</td><td>月曜</td></tr></table>", "係 / 担当曜日\n受付 / 月曜"],
  ])("%s", (_name, excerpt, shown) => expect(tableExcerpt(excerpt)).toBe(shown));

  it.each([
    "受付は月曜に行います。\n点検は火曜です。",
    "値は a | b のどちらかです。",
    "`ls | wc` を実行します。",
    "```\n| a | b |",
    "A<br>B &amp; C",
    "---",
    "|",
  ])("表でない文は変えない: %s", (excerpt) => expect(tableExcerpt(excerpt)).toBeNull());
});

describe("ListExcerpt", () => {
  it("表は行ごとに出し、表でない文は改行を空白にして続ける", () => {
    const table = renderToStaticMarkup(<ListExcerpt text={"| 係 | 担当曜日 |\n| --- | --- |\n| 受付 | 月曜 |"} />);
    expect(table).toContain("line-clamp-3 whitespace-pre-line");
    expect(table).toContain("係 / 担当曜日\n受付 / 月曜");
    const text = renderToStaticMarkup(<ListExcerpt text={"受付は月曜です。\n点検は火曜です。"} />);
    expect(text).toContain("line-clamp-2 whitespace-normal");
    expect(text).toContain("受付は月曜です。 点検は火曜です。");
  });
});
