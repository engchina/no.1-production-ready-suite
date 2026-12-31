// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { roomToBottom } from "../src/lib/room-to-bottom";

/** `data-box="上,下"` の要素を、その位置に置く（happy-dom はレイアウトを持たない）。 */
beforeEach(() => {
  document.documentElement.style.fontSize = "14px";
  vi.spyOn(window, "innerHeight", "get").mockReturnValue(1000);
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    const [top, bottom] = (this.getAttribute("data-box") ?? "0,0").split(",").map(Number);
    return new DOMRect(0, top, 100, bottom! - top!);
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

const room = (html: string) => {
  document.body.innerHTML = html;
  return roomToBottom(document.getElementById("list")!);
};
const card = (list: string, after: string, bottom: number) =>
  `<main data-page-body style="padding-bottom:21px"><div data-box="80,${bottom}" style="padding-bottom:18px;border-bottom:1px solid">${list}${after}</div></main>`;
const LIST = '<div id="list" data-box="100,500"></div>';

it("下に何も無ければ、置き場所の余白と枠だけを残す", () => {
  expect(room(card(LIST, "", 519))).toBe(1000 - 100 - 21 - 19);
});

it("ページ送りは、1 行でも折り返した 2 行でも、実際の高さと間隔を残す（#7535）", () => {
  expect(room(card(LIST, '<nav data-box="507,539"></nav>', 558))).toBe(1000 - 100 - 21 - 19 - 39);
  expect(room(card(LIST, '<nav data-box="507,579"></nav>', 598))).toBe(1000 - 100 - 21 - 19 - 79);
});

it("外側に続く操作も、指定なしで残す（#7541）", () => {
  const html = card(LIST, "", 519).replace("</main>", '<div data-box="540,580"></div></main>');
  expect(room(html)).toBe(1000 - 100 - 21 - 19 - 61);
});

it("自分の高さが変わっても同じ値になる（測り直しで循環しない）", () => {
  const grown = '<div id="list" data-box="100,800"></div>';
  expect(room(card(grown, '<nav data-box="807,839"></nav>', 858))).toBe(room(card(LIST, '<nav data-box="507,539"></nav>', 558)));
});

it("横に並ぶ高い詳細・重ねて出すもの・隠れたものは数えない", () => {
  const split = (after: string) =>
    `<main data-page-body style="padding-bottom:21px"><div data-box="80,1400"><section data-box="80,1400">${LIST}</section>${after}</div></main>`;
  expect(room(split('<aside data-box="80,1400"></aside>'))).toBe(1000 - 100 - 21);
  expect(room(split('<div data-box="1400,1480" style="position:fixed"></div><p data-box="0,0"></p>'))).toBe(1000 - 100 - 21);
});

// SideSheet の中の高さは data-table.test.tsx で見る（規約の台帳 UI-073）。
