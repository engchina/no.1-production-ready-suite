// ボタンの色・線・高さは共有部品の variant / tone / size が決める。配置の指定は許す。
const forbiddenClass = /^(?:bg-|border(?:-|$)|rounded(?:-|$)|(?:min-|max-)?h-|size-|outline(?:-|$)|ring(?:-|$)|shadow(?:-|$)|(?:p|px|py|pt|pb|ps|pe|pr|pl)-|text-(?!left$|right$|center$|start$|end$|justify$|ellipsis$|clip$|wrap$|nowrap$|balance$|pretty$)|\[(?:background|border|color|height|padding|font|--(?:button|color|control)))/;
const forbiddenStyle = /^(?:background|border|color$|outline|boxShadow|height$|minHeight|maxHeight|padding|font|--(?:button|color|control))/;
function tokens(node) {
  if (!node) return [];
  switch (node.type) {
    case "Literal": return typeof node.value === "string" ? [node.value] : [];
    case "TemplateLiteral": return [...node.quasis.map((q) => q.value.raw), ...node.expressions.flatMap(tokens)];
    case "JSXExpressionContainer": return tokens(node.expression);
    case "ConditionalExpression": return [...tokens(node.consequent), ...tokens(node.alternate)];
    case "BinaryExpression": return node.operator === "+" ? [...tokens(node.left), ...tokens(node.right)] : [];
    case "LogicalExpression": return [...tokens(node.left), ...tokens(node.right)];
    case "CallExpression": return node.arguments.flatMap(tokens);
    case "ArrayExpression": return node.elements.flatMap(tokens);
    case "ObjectExpression": return node.properties.flatMap((p) => tokens(p.key));
    default: return [];
  }
}
export default {
  rules: {
    appearance: {
      meta: { type: "problem", schema: [], messages: {
        label: "アイコンのみのボタンに空でない aria-label を指定してください。",
        override: "ボタンの外観（{{value}}）を上書きせず、共有部品の variant・tone・size を使ってください。",
      } },
      create(context) {
        const names = new Set(["Button", "ButtonLink"]);
        return {
          ImportDeclaration(node) {
            if (node.source.value !== "@production-ready/ui") return;
            for (const s of node.specifiers) {
              if (s.type === "ImportSpecifier" && ["Button", "ButtonLink"].includes(s.imported.name)) names.add(s.local.name);
            }
          },
          JSXOpeningElement(node) {
            if (!names.has(node.name.name ?? node.name.property?.name)) return;
            const attrs = new Map(node.attributes.filter((attr) => attr.type === "JSXAttribute").map((attr) => [attr.name.name, attr]));
            const iconOnly = attrs.get("iconOnly");
            // 展開した props の値は推測しない。明示した空の名前は検出する。
            if (iconOnly && (!iconOnly.value || iconOnly.value.expression?.value === true)) {
              const label = attrs.get("aria-label");
              const value = label?.value?.expression ?? label?.value;
              const spread = node.attributes.some((attr) => attr.type === "JSXSpreadAttribute");
              const empty = !value || (value.type === "Literal" && (typeof value.value !== "string" || !value.value.trim())) ||
                (value.type === "Identifier" && value.name === "undefined") ||
                (value.type === "TemplateLiteral" && !value.expressions.length && !value.quasis[0].value.raw.trim());
              if ((!label && !spread) || (label && empty)) context.report({ node: label ?? iconOnly, messageId: "label" });
            }
            for (const attr of node.attributes) {
              const report = (value) => context.report({ node: attr, messageId: "override", data: { value } });
              if (attr.name?.name === "className") {
                for (const value of tokens(attr.value)) {
                  for (const token of value.split(/\s+/)) {
                    // 状態修飾子を取り除く。角括弧内のセレクターや CSS 変数は残す。
                    const base = token.replace(/^(?:(?:\[[^\]]+\]|[\w-]+):)+/, "").replace(/^!|!$/g, "");
                    if (forbiddenClass.test(base)) report(token);
                  }
                }
              }
              if (attr.name?.name === "style") {
                for (const prop of attr.value?.expression?.properties ?? []) {
                  const key = prop.key?.name ?? prop.key?.value;
                  if (key && forbiddenStyle.test(key)) report(key);
                }
              }
            }
          },
        };
      },
    },
  },
};
