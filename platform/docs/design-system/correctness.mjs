// ESLint の推奨設定に含まれない、構文から判別できる誤りを調べる。
const relations = new Set([">", "<", ">=", "<="]);
const arrayMethods = new Set(["every", "filter", "find", "findIndex", "forEach", "map", "reduce", "reduceRight", "some", "flatMap"]);
const emptySlotMethods = new Set(["every", "filter", "forEach", "map", "reduce", "reduceRight", "some", "flatMap"]);
// 既存の検査と同じ移植性の上限を保つ。新しい実行環境での上限とは異なる。
const bounds = new Map([["toString", [2, 36]], ["toFixed", [0, 20]], ["toExponential", [0, 20]], ["toPrecision", [1, 21]]]);

function numeric(node) {
  if (node?.type === "Literal" && typeof node.value === "number") return node.value;
  if (node?.type === "UnaryExpression" && node.operator === "-" &&
    node.argument.type === "Literal" && typeof node.argument.value === "number") return -node.argument.value;
}

function isGlobal(source, node) {
  for (let scope = source.getScope(node); scope; scope = scope.upper) {
    if (scope.set.get(node.name)?.defs.length) return false;
  }
  return true;
}

function method(node) {
  if (node?.type !== "CallExpression" || node.callee.type !== "MemberExpression") return;
  const { computed, property } = node.callee;
  return computed ? property.value : property.name;
}

function sameOperand(a, b) {
  return a.type === b.type && ((a.type === "Identifier" && a.name === b.name) ||
    (a.type === "Literal" && Object.is(a.value, b.value)));
}

function checkParameter(node, source, report) {
  if (!node.id || node.type !== "FunctionDeclaration") return;
  const names = source.getDeclaredVariables(node);
  const self = names.find((v) => v.identifiers.includes(node.id));
  if (!self) return;
  const calls = new Set(self.references.map((r) => r.identifier.parent)
    .filter((p) => p.type === "CallExpression" && p.callee.name === node.id.name));
  node.params.forEach((param, index) => {
    if (param.type !== "Identifier") return;
    const refs = names.find((v) => v.identifiers.includes(param))?.references;
    if (refs?.length && refs.every(({ identifier }) => calls.has(identifier.parent) && identifier.parent.arguments[index] === identifier)) {
      report(param, "引数が再帰呼び出しに渡されるだけで使われていません。");
    }
  });
}

export default {
  rules: {
    expressions: {
      meta: { type: "problem", schema: [] },
      create(context) {
        const source = context.sourceCode;
        const report = (node, message) => context.report({ node, message });
        return {
          FunctionDeclaration(node) { checkParameter(node, source, report); },
          ExpressionStatement(node) {
            const expr = node.expression;
            if (expr.type === "NewExpression" && expr.callee.type === "Identifier" &&
              /^(?:Error|TypeError|RangeError|ReferenceError|SyntaxError|URIError|EvalError|AggregateError)$/.test(expr.callee.name) &&
              isGlobal(source, expr.callee)) report(expr, "生成した例外を捨てています。throw の付け忘れを確認してください。");
          },
          CallExpression(node) {
            const name = method(node);
            if (!name) return;
            const object = node.callee.object;
            const first = node.arguments[0];
            if (["matchAll", "replaceAll"].includes(name) && first?.regex && !first.regex.flags.includes("g")) {
              report(first, "すべての一致を調べる正規表現には g が必要です。");
            }
            if (object.type === "Identifier" && object.name === "arguments" && arrayMethods.has(name) && isGlobal(source, object)) {
              report(node, "arguments は配列ではありません。残余引数などを使ってください。");
            }
            if (emptySlotMethods.has(name) && ["NewExpression", "CallExpression"].includes(object.type) &&
              object.callee.type === "Identifier" && object.callee.name === "Array" && isGlobal(source, object.callee) &&
              object.arguments.length === 1 && numeric(object.arguments[0]) >= 0) {
              report(node, "空スロットに対してコールバックは実行されません。");
            }
            const value = numeric(first);
            if (bounds.has(name) && value !== undefined) {
              const [min, max] = bounds.get(name);
              if (Math.trunc(value) < min || Math.trunc(value) > max) report(first, "数値の変換で指定できる範囲を超えています。");
            }
          },
          BinaryExpression(node) {
            const { operator, left, right } = node;
            if (relations.has(operator) && [left, right].some((v) => v.type === "BinaryExpression" && relations.has(v.operator))) {
              report(node, "大小関係を連続して書くと真偽値の比較になります。");
            }
            if ((["*", "&"].includes(operator) && [left, right].some((v) => numeric(v) === 0)) ||
              (operator === "/" && numeric(left) === 0)) report(node, "ゼロを使った演算で値が失われます。");
            if (["===", "!==", "==", "!="].includes(operator)) {
              for (const [call, text] of [[left, right], [right, left]]) {
                if (method(call) === "charAt" && typeof text.value === "string" && text.value.length > 1) {
                  report(node, "charAt の結果は 2 文字以上にはなりません。");
                }
              }
            }
          },
          LogicalExpression(node) {
            const { left, right } = node;
            if (left.type !== "BinaryExpression" || right.type !== "BinaryExpression" ||
              !sameOperand(left.left, right.left) || !sameOperand(left.right, right.right)) return;
            const ops = [left.operator, right.operator];
            if (node.operator === "||" && ops.some((op) => op === "<" || op === ">") &&
              ops.some((op) => op === "==" || op === "===")) report(node, "同じ値の大小と等値を重ねて比較しています。");
          },
        };
      },
    },
  },
};
