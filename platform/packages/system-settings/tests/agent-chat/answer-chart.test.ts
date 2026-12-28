import { describe, expect, it } from "vitest";

import { answerCharts, axisTicks, fitText, textWidth, tickLabels } from "../../src/agent-chat/answer-chart";

const TABLE = "| 部門 | 売上（円） | 件数 |\n|---|---|---|\n| 甲 | 1200.5 | 3 |\n| 乙 | NULL | -2 |";

describe("answerCharts（回答のグラフの値。Issue 7267）", () => {
  it("値を、印の直後の表のセルから読む", () => {
    const { text, charts } = answerCharts(`結果です。\n\n<!-- chart:column -->\n${TABLE}`);
    expect(text).toContain("<!-- chart#0 -->");
    expect(charts).toEqual([
      {
        kind: "column",
        category: "部門",
        categories: ["甲", "乙"],
        series: [
          { name: "売上（円）", values: [1200.5, null] },
          { name: "件数", values: [3, -2] },
        ],
      },
    ]);
  });

  it("同じ本文の 2 つの表を取り違えない", () => {
    const pie = "| 分類 | 割合 |\n|---|---|\n| A | 40 |\n| B | 60 |";
    const { charts } = answerCharts(`<!-- chart:bar -->\n${TABLE}\n\n<!-- chart:pie -->\n${pie}`);
    expect(charts.map((chart) => [chart?.kind, chart?.categories])).toEqual([
      ["bar", ["甲", "乙"]],
      ["pie", ["A", "B"]],
    ]);
  });

  it("共有した会話で資料の名前を伏せた行も描く（Issue 7303）", () => {
    const { charts } = answerCharts(`<!-- chart:column -->\n${TABLE.replace("甲", "（権限の無い根拠）")}`);
    expect(charts[0]?.categories).toEqual(["（権限の無い根拠）", "乙"]);
    expect(charts[0]?.series[0].values).toEqual([1200.5, null]);
  });

  it.each([
    ["数値でない値", `<!-- chart:bar -->\n${TABLE.replace("1200.5", "[伏せ字]")}`],
    ["表の無い印", "<!-- chart:bar -->\n本文"],
    ["表から離れた印", `<!-- chart:bar -->\n本文\n\n${TABLE}`],
  ])("描けないものは null（%s）", (_name, text) => {
    expect(answerCharts(text).charts).toEqual([null]);
  });

  it("印の無い本文は変えない", () => {
    expect(answerCharts(TABLE)).toEqual({ text: TABLE, charts: [] });
  });
});

describe("axisTicks", () => {
  it.each([
    [[3, 97], true, [0, 25, 50, 75, 100]],
    [[-5, 10], true, [-5, 0, 5, 10]],
    [[0, 0], true, [0, 0.25, 0.5, 0.75, 1]],
    [[58.3, 67.3], false, [57.5, 60, 62.5, 65, 67.5]],
    [[10, 90], false, [0, 25, 50, 75, 100]],
  ])("%j", (values, fromZero, expected) => {
    expect(axisTicks(values, fromZero)).toEqual(expected);
  });
});

describe("tickLabels（目盛りの文字は、丸めで値が変わらない）", () => {
  it.each([
    [[51_800, 52_300], ["5.18万", "5.2万", "5.22万", "5.24万"]],
    [[123_000_000, 128_000_000], ["1.22億", "1.24億", "1.26億", "1.28億"]],
    [[100_000_000, 115_000_000], ["1億", "1.05億", "1.1億", "1.15億"]],
    [[10_001, 10_005], ["10,001", "10,002", "10,003", "10,004", "10,005"]],
    [[0, 7_980_592], ["0", "200万", "400万", "600万", "800万"]],
    [[-12_000, 3], ["-1.5万", "-1万", "-5000", "0", "5000"]],
    [[58.3, 67.3], ["57.5", "60", "62.5", "65", "67.5"]],
  ])("%j", (values, expected) => {
    expect(tickLabels(axisTicks(values, false))).toEqual(expected);
  });
});

it("fitText は幅に入るまで切る", () => {
  expect(fitText("部門A", 100)).toBe("部門A");
  const cut = fitText("とても長い部門の名前", 60);
  expect(cut.endsWith("…")).toBe(true);
  expect(textWidth(cut)).toBeLessThanOrEqual(60);
});
