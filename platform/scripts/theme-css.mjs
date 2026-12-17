// 旧クラスの互換規則でも、色のリテラルや別の余白・寸法を定義しない。
// 原色は共通パレット、配色の組み合わせは light-dark() に置く。
import stylelint from "stylelint";

const name = "suite/dark-theme-declaration";
const rule = (enabled) => (root, result) => {
  if (!stylelint.utils.validateOptions(result, name, { actual: enabled, possible: [true] })) return;
  root.walkDecls((node) => {
    let matched = false;
    for (let parent = node.parent; parent; parent = parent.parent) {
      if (parent.type === "rule" && /\.dark(?![\w-])|\[data-theme\s*=\s*["']?dark["']?\s*\]/i.test(parent.selector)) matched = true;
      if (parent.type === "atrule" && parent.name === "media" && /prefers-color-scheme\s*:\s*dark\b/i.test(parent.params)) matched = true;
    }
    if (!matched) return;
    if (node.prop === "color-scheme" && node.value === "dark") return;
    if (node.prop === "--graph-muted-frame" && node.value === "dashed") return;
    if (node.prop === "--graph-label-opacity" && node.value === "1") return;
    if (/^--(?:color-sidebar|sidebar-[\w-]+)$/.test(node.prop) && /^var\(\s*--[\w-]+\s*\)$/.test(node.value)) return;
    stylelint.utils.report({
      ruleName: name, result, node,
      message: "暗いテーマの直接指定は共通の配色トークンにまとめ、寸法は明暗で共有してください。",
    });
  });
};
rule.ruleName = name;
export default stylelint.createPlugin(name, rule);
