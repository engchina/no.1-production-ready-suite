// 案内の枠の置き方（messaging.md §3.4.3。#5183・#7059）と、緑の枠の使い方（§10.2。#7068）。式の中の条件は評価せず、出る可能性のある枠として数える。
const frame = /^(?:\w*Banner|ProcessFailureNotice)$/;
// 操作の失敗（ApiErrorBanner・OperationErrorBanner・SaveErrorBanner など）は起点の操作の直下に出す（§10.1）ので、
// 「続けて並べない」では数えない。縁に接していないかは同じように調べる。
const operationError = /ErrorBanner$/;
/** 余白（m / p）が左右と、上下のどちらかにあるか。0 と、画面の幅・状態の条件つき（md: など）は数えない。 */
const spaced = (text, kind) => ["(?:|x)", "(?:|[ytb])"].every((side) =>
  new RegExp(`(?:^|[\\s"'\`])!?${kind}${side}-(?!0(?:[\\s"'\`]|$))`).test(text));

const blank = (node) => (node.type === "JSXText" && !node.value.trim()) ||
  (node.type === "JSXExpressionContainer" && node.expression.type === "JSXEmptyExpression");

/** 子の 1 つが端（edge: 0 = 先頭、-1 = 末尾、省略 = すべて）に描く可能性のある枠。別の要素の中は、その要素の側で調べる。 */
function frames(node, edge) {
  switch (node?.type) {
    case "JSXElement": return frame.test(node.openingElement.name.name) ? [node.openingElement] : [];
    case "JSXFragment": {
      const children = node.children.filter((child) => !blank(child));
      return (edge === undefined ? children : children.slice(edge, edge + 1 || undefined)).flatMap((child) => frames(child, edge));
    }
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
  return attr.value?.type !== "Literal" || spaced(attr.value.value, "m");
}

/** 値になりうる "success" の文字列。条件（test）と比較の式の中は値ではないので見ない。 */
function successValues(node) {
  switch (node?.type) {
    case "Literal": return node.value === "success" ? [node] : [];
    case "TemplateLiteral": return !node.expressions.length && node.quasis[0].value.cooked === "success" ? [node] : [];
    case "JSXExpressionContainer":
    case "TSSatisfiesExpression":
    case "TSAsExpression": return successValues(node.expression);
    case "LogicalExpression": return [...successValues(node.left), ...successValues(node.right)];
    case "ConditionalExpression": return [...successValues(node.consequent), ...successValues(node.alternate)];
    default: return [];
  }
}

/** CombinedBanner の items に直接書いた項目（条件つき・展開・`.map` の戻り値を含む）。 */
function bannerItems(node) {
  switch (node?.type) {
    case "ObjectExpression": return [node];
    case "ArrayExpression": return node.elements.flatMap(bannerItems);
    case "SpreadElement": return bannerItems(node.argument);
    case "JSXExpressionContainer":
    case "TSSatisfiesExpression":
    case "TSAsExpression": return bannerItems(node.expression);
    case "CallExpression": return node.callee.property?.name === "map" ? bannerItems(node.arguments[0]) : [];
    // ブロックの本体は追わない（式をそのまま返す arrow だけ）。
    case "ArrowFunctionExpression": return bannerItems(node.body);
    case "LogicalExpression": return [...bannerItems(node.left), ...bannerItems(node.right)];
    case "ConditionalExpression": return [...bannerItems(node.consequent), ...bannerItems(node.alternate)];
    default: return [];
  }
}

export default {
  rules: {
    success: {
      meta: { type: "problem", schema: [], messages: {
        success: "緑の枠（success の Banner）を状態や保存の結果に使わない。状態は見出しの StatusBadge、保存の結果は toast.success か FormStatus、次の操作の案内は info の Banner で出す（docs/ux-contracts/messaging.md §10.2）。",
      } },
      create(context) {
        return {
          JSXOpeningElement(node) {
            const name = node.name.name;
            if (name !== "Banner" && name !== "CombinedBanner") return;
            const attr = (key) => node.attributes.find((item) => item.name?.name === key)?.value;
            const values = name === "Banner" ? [attr("severity")] : bannerItems(attr("items"))
              .flatMap((item) => item.properties.filter((prop) => (prop.key?.name ?? prop.key?.value) === "severity"))
              .map((prop) => prop.value);
            for (const found of values.flatMap(successValues)) context.report({ node: found, messageId: "success" });
          },
        };
      },
    },
    placement: {
      meta: { type: "problem", schema: [], messages: {
        stacked: "案内の枠を続けて並べない。CombinedBanner の items で 1 つの枠にまとめるか、同時に出ない条件なら 1 つの条件式にする（docs/ux-contracts/messaging.md §3.4.3）。",
        flush: "Card の直下の案内の枠が縁に接している。CardContent などの余白のある領域に入れるか、<div className=\"p-frame\"> で包んで縁・見出し・隣の部品から空ける（docs/ux-contracts/messaging.md §3.4.3）。",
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
            const className = node.openingElement.attributes.find((item) => item.name?.name === "className");
            if (className && spaced(context.sourceCode.getText(className.value), "p")) return;
            for (const opening of node.children.flatMap((child) => frames(child))) {
              if (!hasMargin(opening)) context.report({ node: opening, messageId: "flush" });
            }
          },
        };
      },
    },
  },
};
