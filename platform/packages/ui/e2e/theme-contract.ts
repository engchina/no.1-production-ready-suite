// 同じ DOM のままルートのテーマだけを切り替える。撮影ごとに独立した基準画像では
// 見逃す明暗間のずれを、非同期の画面更新を挟まずに調べる。page.evaluate 内で完結する。
export function inspectThemeParity() {
  const root = document.documentElement;
  const original = [root.getAttribute("class"), root.getAttribute("data-theme")];
  const elements = Array.from(document.body.querySelectorAll("*"));
  const probe = document.createElement("span");
  probe.style.cssText = "position:fixed;visibility:hidden;pointer-events:none;color:var(--color-fg);background:var(--color-surface)";
  const palette = () => {
    const css = getComputedStyle(probe);
    return [getComputedStyle(root).colorScheme, css.color, css.backgroundColor];
  };
  const rects = (list: DOMRectList) => Array.from(list, (r) => [r.x, r.y, r.width, r.height]);
  const measure = (el: Element) => {
    const boxes = rects(el.getClientRects());
    if (!boxes.length) return "";
    const css = getComputedStyle(el);
    const lines = [];
    for (const node of Array.from(el.childNodes)) {
      if (node.nodeType !== Node.TEXT_NODE || !node.textContent?.trim()) continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      lines.push(rects(range.getClientRects()));
    }
    return JSON.stringify([boxes, css.visibility, css.fontFamily, css.fontSize, css.lineHeight, css.fontWeight, lines]);
  };
  const issues: string[] = [];
  const freeze = document.createElement("style");
  freeze.textContent = "*, *::before, *::after { transition: none !important }";
  document.head.append(freeze);
  root.append(probe);
  try {
    const colors = [];
    let light: string[] | undefined;
    const compare = (selector: string) => {
      const current = elements.map(measure);
      if (!current.some(Boolean)) throw new Error("配置を比較する要素がありません");
      if (!light) {
        light = current;
        return;
      }
      for (const [i, value] of current.entries()) {
        if (light[i] !== value) issues.push("明暗で配置・書体・折り返しが異なります " + selector + " " + elements[i].tagName + "[" + i + "]");
      }
    };
    for (const theme of ["light", "dark"]) {
      root.classList.remove("light", "dark");
      root.dataset.theme = theme;
      const expected = palette();
      compare("data-theme=" + theme);
      root.removeAttribute("data-theme");
      root.classList.add(theme);
      const actual = palette();
      if (actual[0] !== theme || actual.join() !== expected.join()) issues.push("テーマ class の互換性 " + theme);
      colors.push(actual);
      compare("class=" + theme);
    }
    if (colors[0][1] === colors[1][1] || colors[0][2] === colors[1][2]) issues.push("テーマで本文色または背景色が切り替わりません");
  } finally {
    ["class", "data-theme"].forEach((key, i) => {
      const value = original[i];
      if (value === null) root.removeAttribute(key);
      else root.setAttribute(key, value);
    });
    probe.remove();
    // 復元してから遷移を有効に戻す。
    void root.offsetWidth;
    freeze.remove();
  }
  if (issues.length) throw new Error(issues.slice(0, 5).join(" / "));
}

// 色の宣言ではなく、ページで実際に解決された文字色と面を比較する。
// テーマの変更を監視するアプリに途中の状態を渡さないよう、同じタスク内で復元する。
export function inspectSystemTheme(scheme: "light" | "dark") {
  const root = document.documentElement;
  const classes = root.getAttribute("class");
  const theme = root.getAttribute("data-theme");
  const probe = document.createElement("span");
  probe.style.cssText = "position:fixed;visibility:hidden;transition:none;color:var(--color-fg);background:var(--color-surface);border-color:var(--color-sidebar);outline-color:var(--sidebar-fg)";
  const palette = () => {
    const css = getComputedStyle(probe);
    return [css.color, css.backgroundColor, css.borderTopColor, css.outlineColor];
  };
  try {
    root.classList.remove("light", "dark");
    root.append(probe);
    root.dataset.theme = scheme;
    const expected = palette();
    root.dataset.theme = "auto";
    if (matchMedia("(prefers-color-scheme: dark)").matches !== (scheme === "dark") ||
        palette().join() !== expected.join()) throw new Error("OS の配色に追従していません " + scheme);
  } finally {
    probe.remove();
    if (classes === null) root.removeAttribute("class");
    else root.setAttribute("class", classes);
    if (theme === null) root.removeAttribute("data-theme");
    else root.dataset.theme = theme;
  }
}
