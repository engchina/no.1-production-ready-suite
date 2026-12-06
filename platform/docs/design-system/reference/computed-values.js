/*
 * 見本の値を、ブラウザーが計算した値で埋める（値を HTML に手で書かない）。
 *
 * 使い方（reference/*.html）:
 *   <div class="item">
 *     <div class="sw" data-sample style="background:var(--color-canvas)"></div>
 *     <span class="n">--color-canvas</span>
 *     <span class="v" data-value="background-color" data-contrast-on="--color-fg"></span>
 *   </div>
 *
 *   data-value="<色のプロパティ>"   同じ .item の [data-sample] の計算値を hex で出す（透過は「/ 30%」を添える）。
 *   data-value="font"               文字の大きさ / 行の高さ · 太さを出す。
 *   data-contrast-on="<トークン>"   その値と、見本の場所で解いたトークンの色とのコントラスト比（WCAG）を添える。
 *
 * 見本の style が参照するトークンが正本に無いときは「未定義」と出す（古い名前のまま気付かないのを防ぐ）。
 */
(() => {
  /** `rgb(…)` / `rgba(…)` / `color(srgb …)` を {r, g, b, a}（r・g・b は 0〜255）にする。読めなければ null。 */
  const parseColor = (text) => {
    const numbers = (text.match(/-?[\d.]+(?:e-?\d+)?%?/g) ?? []).map((part) =>
      part.endsWith("%") ? Number.parseFloat(part) / 100 : Number.parseFloat(part),
    );
    if (numbers.length < 3) return null;
    const [r, g, b, a = 1] = numbers;
    if (text.startsWith("rgb")) return { r, g, b, a };
    if (text.startsWith("color(srgb")) return { r: r * 255, g: g * 255, b: b * 255, a };
    return null;
  };

  /** 透過のある色を、不透明な地の上に重ねた色にする。 */
  const over = (top, base) => ({
    r: top.r * top.a + base.r * (1 - top.a),
    g: top.g * top.a + base.g * (1 - top.a),
    b: top.b * top.a + base.b * (1 - top.a),
    a: 1,
  });

  const luminance = ({ r, g, b }) => {
    const linear = (channel) => {
      const value = channel / 255;
      return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
  };

  const contrast = (first, second) => {
    const [light, dark] = [luminance(first), luminance(second)].sort((x, y) => y - x);
    return (light + 0.05) / (dark + 0.05);
  };

  const hex = ({ r, g, b, a }) => {
    const code = [r, g, b].map((channel) => Math.round(channel).toString(16).padStart(2, "0")).join("");
    return a < 1 ? `#${code} / ${Math.round(a * 100)}%` : `#${code}`;
  };

  /** トークンを、要素の場所（テーマ・面のスコープ）で解いた色にする。 */
  const resolveToken = (element, token) => {
    const probe = document.createElement("span");
    probe.style.color = `var(${token})`;
    element.append(probe);
    const color = parseColor(getComputedStyle(probe).color);
    probe.remove();
    return color;
  };

  /** 見本の style が参照するトークンのうち、その場所で定義されていないもの。 */
  const undefinedTokens = (sample) => {
    const style = getComputedStyle(sample);
    const names = (sample.getAttribute("style") ?? "").match(/--[\w-]+/g) ?? [];
    return names.filter((name) => style.getPropertyValue(name).trim() === "");
  };

  const describe = (target) => {
    const sample = target.closest(".item")?.querySelector("[data-sample]");
    if (!sample) return { text: "見本なし", missing: true };

    const missing = undefinedTokens(sample);
    if (missing.length > 0) return { text: `未定義: ${missing.join(" ")}`, missing: true };

    const style = getComputedStyle(sample);
    const property = target.dataset.value;
    if (property === "font") {
      return { text: `${style.fontSize} / ${style.lineHeight} · ${style.fontWeight}` };
    }

    const raw = style.getPropertyValue(property);
    const color = parseColor(raw);
    if (!color) return { text: raw };

    const against = target.dataset.contrastOn;
    if (!against) return { text: hex(color) };

    const other = resolveToken(sample, against);
    if (!other) return { text: `${hex(color)} · 未定義: ${against}`, missing: true };
    // 透過のある色は、相手の色の上に重ねてから比を取る（線・淡い面は相手の面の上に描かれるため）。
    const ratio = contrast(color.a < 1 ? over(color, other) : color, other.a < 1 ? over(other, color) : other);
    return { text: `${hex(color)} · ${ratio.toFixed(2)}:1` };
  };

  const fill = () => {
    for (const target of document.querySelectorAll("[data-value]")) {
      const { text, missing = false } = describe(target);
      target.textContent = text;
      target.toggleAttribute("data-value-missing", missing);
    }
  };

  // 正本の CSS（@import の先まで）を読み終えてから測る。
  if (document.readyState === "complete") fill();
  else window.addEventListener("load", fill);
})();
