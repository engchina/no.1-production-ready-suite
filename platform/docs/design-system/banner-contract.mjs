// 案内の枠の置き方（messaging.md §3.4.3。#5183・#7059）。式の中の条件は評価せず、出る可能性のある枠として数える。
const frame = /^(?:\w*Banner|ProcessFailureNotice)$/;
// 操作の失敗（ApiErrorBanner・OperationErrorBanner・SaveErrorBanner など）は起点の操作の直下に出す（§10.1）ので、
// 「続けて並べない」では数えない。縁に接していないかは同じように調べる。
const operationError = /ErrorBanner$/;
const margin = /(?:^|\s)(?:[\w-]+:)*!?m[xytblre]?-/;

const blank = (node) => (node.type === "JSXText" && !node.value.trim()) ||
  (node.type === "JSXExpressionContainer" && node.expression.type === "JSXEmptyExpression");

/** 子の 1 つが端（edge: 0 = 先頭、-1 = 末尾）に描く可能性のある枠。別の要素の中は、その要素の側で調べる。 */
function frames(node, edge) {
  switch (node?.type) {
    case "JSXElement": return frame.test(node.openingElement.name.name) ? [node.openingElement] : [];
    case "JSXFragment": return frames(node.children.filter((child) => !blank(child)).at(edge), edge);
    case "JSXExpressionContainer": return frames(node.expression, edge);
    case "LogicalExpression": return [...frames(node.left, edge), ...frames(node.right, edge)];
    case "ConditionalExpression": return [...frames(node.consequent, edge), ...frames(node.alternate, edge)];
    default: return [];
  }
}

const guidance = (node, edge) => frames(node, edge).filter((opening) => !operationError.test(opening.name.name));

function hasMargin(opening) {
  const attr = opening.attributes.find((item) => item.name?.name === "className");
  // 変数・関数で組み立てた className は推測しない。
  if (!attr) return opening.attributes.some((item) => item.type === "JSXSpreadAttribute");
  return attr.value?.type !== "Literal" || margin.test(attr.value.value);
}

export default {
  rules: {
    placement: {
      meta: { type: "problem", schema: [], messages: {
        stacked: "案内の枠を続けて並べない。CombinedBanner の items で 1 つの枠にまとめるか、同時に出ない条件なら 1 つの条件式にする（docs/ux-contracts/messaging.md §3.4.3）。",
        flush: "Card の直下の案内の枠が縁に接している。CardContent などの余白のある領域に入れるか、className=\"m-3\" で縁・見出し・隣の部品から空ける（docs/ux-contracts/messaging.md §3.4.3）。",
      } },
      create(context) {
        const check = (node) => {
          let previous = false;
          for (const child of node.children) {
            if (blank(child)) continue;
            const [found] = guidance(child, 0);
            if (previous && found) context.report({ node: found, messageId: "stacked" });
            previous = guidance(child, -1).length > 0;
          }
        };
        return {
          JSXFragment: check,
          JSXElement(node) {
            check(node);
            if (node.openingElement.name.name !== "Card") return;
            for (const opening of node.children.flatMap((child) => frames(child, 0))) {
              if (!hasMargin(opening)) context.report({ node: opening, messageId: "flush" });
            }
          },
        };
      },
    },
  },
};
