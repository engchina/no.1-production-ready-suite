// 比較元も構文だけを読み、テストコードを実行しない。
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
const ts = createRequire(new URL("../platform/package.json", import.meta.url))("typescript");

function definition(call) {
  let callee = call.expression;
  // it.each(表)(名前, 本体) は外側で 1 件。表の作成だけでは数えない。
  if (ts.isCallExpression(callee) && ts.isPropertyAccessExpression(callee.expression)
      && callee.expression.name.text === "each") {
    callee = callee.expression.expression;
  }
  let modifier;
  if (ts.isPropertyAccessExpression(callee)) {
    modifier = callee.name.text;
    callee = callee.expression;
  }
  if (!ts.isIdentifier(callee) || !["test", "it"].includes(callee.text)) return false;
  if (!modifier) return call.arguments.length >= 2;
  if (!["skip", "only", "fixme", "fail", "todo", "concurrent"].includes(modifier)) return false;
  const [title] = call.arguments;
  const body = call.arguments.at(-1);
  return call.arguments.length >= 2 && (ts.isArrowFunction(body) ||
    ts.isFunctionExpression(body) || ts.isStringLiteralLike(title) && ts.isIdentifier(body));
}

function count([path, text]) {
  const file = ts.createSourceFile(path, text, ts.ScriptTarget.Latest);
  let total = 0;
  function visit(node) {
    if (ts.isCallExpression(node) && definition(node)) total++;
    ts.forEachChild(node, visit);
  }
  visit(file);
  return total;
}

const files = JSON.parse(readFileSync(0, "utf8"));
process.stdout.write(JSON.stringify(files.map(count)));
