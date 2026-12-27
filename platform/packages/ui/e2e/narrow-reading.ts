import type { EvaluatePage } from "./layout-checks";

// 本文と同じフォントで、直前の文字までがちょうど入る幅を作る。
// 禁則を解除した対照でも折り返さない試料は、検査の成功に数えない。
export async function checkJapaneseWrapping(page: EvaluatePage) {
  await page.evaluate(async () => {
    const sample = document.createElement("p");
    sample.style.cssText = "position:fixed;visibility:hidden;inset:0 auto auto 0";
    document.body.append(sample);
    try {
      if (!document.documentElement.lang.startsWith("ja")) throw new Error("日本語の本文ではありません");
      const prefix = "あいうえ";
      const node = document.createTextNode(prefix);
      sample.append(node);
      await document.fonts.ready;
      const range = document.createRange();
      range.selectNodeContents(node);
      sample.style.width = (range.getBoundingClientRect().width + 1) + "px";
      const top = (i: number) => {
        range.setStart(node, i);
        range.setEnd(node, i + 1);
        return range.getBoundingClientRect().top;
      };
      const last = prefix.length - 1;
      for (const ch of "、。ーっゃ") {
        node.data = prefix + ch + "かきく";
        sample.style.lineBreak = "anywhere";
        if (top(last) >= top(last + 1)) throw new Error("禁則の対照が改行されません " + ch);
        sample.style.removeProperty("line-break");
        if (top(last) !== top(last + 1) || top(0) >= top(node.length - 1)) {
          throw new Error("禁則文字が行頭にあるか、本文が折り返されません " + ch);
        }
      }
    } finally {
      sample.remove();
    }
  }, undefined);
}

// 短いラベルでも横あふれを再現する。選択、スクロール、マスクは実際の Tabs に任せる。
export async function checkNarrowTabs(page: EvaluatePage & { keyboard: { press(key: string): Promise<void> } }) {
  const narrow = await page.evaluate(() => window.innerWidth === 375, undefined);
  if (!narrow) return;
  const styleId = "account-overflow-probe";
  try {
    await page.evaluate((id) => {
      const style = document.createElement("style");
      style.id = id;
      style.textContent = '[data-page-header] [role="tab"] { min-width: 60vw; }';
      document.head.append(style);
      document.querySelector<HTMLElement>('[data-page-header] [role="tab"][aria-selected=true]')?.focus();
    }, styleId);
    // [キー, 選ばれるタブ（-1 は最後）, スクロールの位置（端からの割合。null はタブが 3 つのとき両端の間、2 つのとき右端）]
    for (const [key, index, position] of [
      ["Home", 0, 0], ["", 0, 0.5], ["ArrowRight", 1, null], ["ArrowLeft", 0, 0], ["End", -1, 1],
    ] as const) {
      if (key) await page.keyboard.press(key);
      else await page.evaluate(() => {
        const list = document.querySelector<HTMLElement>('[data-page-header] [role="tablist"]');
        if (!list) throw new Error("アカウントのタブがありません");
        list.scrollLeft = (list.scrollWidth - list.clientWidth) / 2;
      }, undefined);
      await page.evaluate(async ([selected, at]) => {
        const probe = document.createElement("span");
        document.body.append(probe);
        try {
          const start = performance.now();
          while (performance.now() - start < 3000) {
            await new Promise(requestAnimationFrame);
            const list = document.querySelector<HTMLElement>('[data-page-header] [role="tablist"]');
            const tabs = Array.from(list?.querySelectorAll<HTMLElement>('[role="tab"]') ?? []);
            const tab = tabs.at(selected);
            if (!list || !tab || tab !== document.activeElement || tab.getAttribute("aria-selected") !== "true") continue;
            const css = getComputedStyle(list);
            const pad = parseFloat(css.scrollPaddingInlineStart);
            const max = list.scrollWidth - list.clientWidth;
            const edge = at ?? (tabs.length === 2 ? 1 : null);
            if (!(pad > 0 && max > pad) || (edge === null
              ? list.scrollLeft < 1 || list.scrollLeft > max - 1
              : Math.abs(list.scrollLeft - edge * max) > 1)) continue;
            const left = edge === 0 ? 0 : pad;
            const right = edge === 1 ? 0 : pad;
            // CSSOM の色や calc の直列化に依存せず、ブラウザで期待値を解決する。
            probe.style.maskImage = "linear-gradient(to right,transparent,black " + left +
              "px,black calc(100% - " + right + "px),transparent)";
            if (css.maskImage === "none" || css.maskImage !== getComputedStyle(probe).maskImage) continue;
            if (at === 0.5) return;
            const box = list.getBoundingClientRect();
            const active = tab.getBoundingClientRect();
            if (active.left >= box.left + left - 1 && active.right <= box.right - right + 1) return;
          }
          throw new Error("選択したタブとスクロール端のフェードが一致しません " + selected + " " + at);
        } finally {
          probe.remove();
        }
      }, [index, position] as const);
    }
  } finally {
    await page.evaluate((id) => document.getElementById(id)?.remove(), styleId);
  }
}
