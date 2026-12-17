// 同じ変数の数値範囲を比較する。副作用を持つ式や演算子の型変換は推測しない。
function number(node) {
  if (node?.type === "Literal" && typeof node.value === "number") return node.value;
  if (node?.type === "UnaryExpression" && node.operator === "-" &&
      node.argument.type === "Literal" && typeof node.argument.value === "number") return -node.argument.value;
}

function bound(node) {
  if (node.type !== "BinaryExpression" || !["<", "<=", ">", ">="].includes(node.operator)) return;
  const reversed = node.right.type === "Identifier";
  const variable = reversed ? node.right : node.left;
  const value = number(reversed ? node.left : node.right);
  if (variable.type !== "Identifier" || value === undefined) return;
  return { name: variable.name, lower: (node.operator[0] === ">") !== reversed,
    inclusive: node.operator.endsWith("="), value };
}

function callName(node) {
  if (node.type !== "CallExpression" || node.arguments.length !== 2) return;
  const callee = node.callee;
  if (callee.type !== "MemberExpression" || callee.computed ||
      callee.object.type !== "Identifier" || callee.object.name !== "Math") return;
  if (["min", "max"].includes(callee.property.name)) return callee.property.name;
}

export default {
  rules: {
    "empty-range": {
      meta: { type: "problem", schema: [] },
      create(context) {
        return {
          LogicalExpression(node) {
            if (node.operator !== "&&") return;
            const a = bound(node.left);
            const b = bound(node.right);
            if (!a || !b || a.name !== b.name || a.lower === b.lower) return;
            const [low, high] = a.lower ? [a, b] : [b, a];
            if (low.value > high.value || (low.value === high.value && !(low.inclusive && high.inclusive))) {
              context.report({ node, message: "上下限を同時に満たす数値がありません。" });
            }
          },
        };
      },
    },
    "inverted-clamp": {
      meta: { type: "problem", schema: [] },
      create(context) {
        return {
          CallExpression(node) {
            const outer = callName(node);
            if (!outer) return;
            const inner = node.arguments.find((arg) => callName(arg) === (outer === "min" ? "max" : "min"));
            if (!inner || inner.arguments.some((arg) => arg.type === "SpreadElement")) return;
            const limit = node.arguments.map(number).find((n) => n !== undefined);
            if (limit === undefined || !inner.arguments.map(number).some((n) =>
              n !== undefined && (outer === "min" ? n > limit : n < limit))) return;
            let scope = context.sourceCode.getScope(node);
            while (scope) {
              if (scope.set.get("Math")?.defs.length) return;
              scope = scope.upper;
            }
            context.report({ node, message: "Math.min と Math.max の上下限が逆になっています。" });
          },
        };
      },
    },
  },
};
