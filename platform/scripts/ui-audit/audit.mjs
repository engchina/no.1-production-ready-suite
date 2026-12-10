// 実データの UI の巡回（#6302）。動いている開発の環境の全画面を desktop（1440×900）と 375×812 で撮り、
// 機械で測れる問題（文字の切れ・横あふれ・小さい操作・API の失敗・axe の違反）を記録する。
//
// 使い方（repo の直下で。開発の環境の 3 製品が起動していること）:
//   node platform/scripts/ui-audit/audit.mjs [rag|nl2sql|agent ...]
// 製品を省略すると 3 製品。出力は ./tmp/ui-audit-<日付>/<製品>/（画像・report.json）と ./tmp/ui-audit-<日付>/summary.md。
// 画像と記録は利用者の実データを含むので、commit しない・Issue / PR に貼らない（AGENTS.md「書かないもの」）。
//
// 画面の一覧は各製品の a11y.nightly.spec.ts の path（ナビの全項目）から取る。ログインは platform/.env の
// PLATFORM_ADMIN_LOGIN_USER_ID / PLATFORM_ADMIN_LOGIN_USER_PASSWORD（値は出力しない）。
// URL は UI_AUDIT_<製品>_URL（例: UI_AUDIT_RAG_URL）で変えられる。既定は start-all.sh のポート。
//
// 注意: 内側でスクロールする画面は、全体を撮るために viewport の高さを中身に合わせて広げる。画面の高さに
// 合わせて伸びる表（DataTable の growToViewport）は、撮影の中で伸びて下に空白ができる（不具合ではない）。
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const require = createRequire(path.join(ROOT, "rag/frontend/package.json"));
const { chromium } = require("@playwright/test");
const AxeBuilder = require("@axe-core/playwright").default;

const PRODUCTS = {
  rag: { url: "http://127.0.0.1:3000", spec: "rag/frontend/e2e/a11y.nightly.spec.ts", extra: ["/chat"] },
  nl2sql: { url: "http://127.0.0.1:3001", spec: "nl2sql/frontend/tests/e2e/a11y.nightly.spec.ts", extra: [] },
  agent: { url: "http://127.0.0.1:3002", spec: "agent/frontend/e2e/a11y.nightly.spec.ts", extra: [] },
};
// nightly と同じ基準（WCAG 2.2 の A・AA。D-6302）。失敗として数えるのは serious / critical。
const WCAG_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22a", "wcag22aa"];
const VIEWPORTS = { desktop: { width: 1440, height: 900 }, mobile: { width: 375, height: 812 } };

const targets = process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(PRODUCTS);
for (const t of targets) if (!PRODUCTS[t]) throw new Error(`不明な製品: ${t}（rag / nl2sql / agent）`);

const env = Object.fromEntries(
  fs.readFileSync(path.join(ROOT, "platform/.env"), "utf8").split("\n").filter((l) => /^[A-Z_]+=/.test(l))
    .map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1).replace(/^["']|["']$/g, "")]),
);
const stamp = new Date().toISOString().slice(0, 10).replaceAll("-", "");
const OUT_ROOT = path.join(ROOT, "tmp", `ui-audit-${stamp}`);

function screenPaths(product) {
  const { spec, extra } = PRODUCTS[product];
  const text = fs.readFileSync(path.join(ROOT, spec), "utf8");
  // mock 用の id つきの path（詳細の画面）は実データに無いので除く。
  const found = [...text.matchAll(/path:\s*"([^"]+)"/g)].map((m) => m[1]).filter((p) => !/[?&][a-z_]*id=|[?&]feedback=/.test(p));
  return [...new Set([...found, ...extra])];
}

async function measure(page) {
  return page.evaluate(() => {
    // 読み上げ専用の要素（sr-only。1px の箱を clip で隠す）は見えないので数えない（#6322。以前は文字の切れ・小さい操作の
    // 大部分がこれだった）。
    const visible = (el) => {
      const r = el.getBoundingClientRect();
      return r.width > 1 && r.height > 1 && getComputedStyle(el).visibility !== "hidden";
    };
    // 文字の中身は記録しない（実データを含む）。要素の種類と、何番目かだけを残す。
    const describe = (el) => `${el.tagName.toLowerCase()}${el.getAttribute("role") ? `[role=${el.getAttribute("role")}]` : ""}`;
    const clipped = [...document.querySelectorAll("main :is(button,a,th,td,span,p,h1,h2,h3,label,dd,dt)")]
      .filter((el) => visible(el) && el.childElementCount === 0 && el.scrollWidth > el.clientWidth + 1 && /hidden|clip/.test(getComputedStyle(el).overflowX))
      .map(describe);
    // 24px 未満の操作は WCAG 2.2 の 2.5.8 で数える（#6322）: 24×24 未満でも、中心に置いた直径 24px の円が、ほかの操作の箱にも
    // （相手が小さくても大きくても）、ほかの小さい操作の円にも重ならなければ合格（間隔の例外。axe の target-size と同じ考え方）。
    // チェックボックス・ラジオ（ブラウザの既定の大きさ）は除く。
    const targets = [...document.querySelectorAll("main :is(button,a[href],input,select,textarea,[role=button],[role=tab],[role=checkbox],[role=switch],[role=link])")]
      .filter((el) => visible(el) && el.type !== "hidden");
    const isSmall = (r) => Math.min(r.width, r.height) < 24;
    const center = (r) => [r.left + r.width / 2, r.top + r.height / 2];
    const overlaps = (el) => {
      const [cx, cy] = center(el.getBoundingClientRect());
      return targets.some((other) => {
        if (other === el || other.contains(el) || el.contains(other)) return false;
        const q = other.getBoundingClientRect();
        // 自分の円（半径 12px）が相手の箱に重なる。
        const nx = Math.max(q.left, Math.min(cx, q.right));
        const ny = Math.max(q.top, Math.min(cy, q.bottom));
        if (Math.hypot(nx - cx, ny - cy) < 12) return true;
        // 相手も小さいときは、円どうしが重なる。
        if (!isSmall(q)) return false;
        const [ox, oy] = center(q);
        return Math.hypot(ox - cx, oy - cy) < 24;
      });
    };
    const small = [...document.querySelectorAll("main :is(button,a[href],input,select,[role=button],[role=tab])")]
      .filter((el) => visible(el) && isSmall(el.getBoundingClientRect()) && !["checkbox", "radio", "hidden"].includes(el.type) && overlaps(el))
      .map(describe);
    const count = (list) => Object.entries(list.reduce((acc, k) => ({ ...acc, [k]: (acc[k] ?? 0) + 1 }), {})).map(([k, n]) => `${k}×${n}`);
    return {
      h1Count: document.querySelectorAll("h1").length,
      // AppShell の外枠は overflow: hidden で本文は main の中でスクロールするので、main も測る（e2e の measureHorizontalOverflow と同じ式）。
      hOverflow: Math.max(
        document.documentElement.scrollWidth - document.documentElement.clientWidth,
        (() => { const m = document.querySelector("main"); return m ? m.scrollWidth - m.clientWidth : 0; })(),
      ),
      clipped: count(clipped),
      small: count(small),
    };
  });
}

async function expandToContent(page, viewport) {
  // AppShell は main の中でスクロールするので、全体を撮るために画面の高さを中身に合わせる（上の「注意」）。
  const extra = await page.evaluate(() => {
    const scrollers = [document.querySelector("main"), ...document.querySelectorAll("main *")].filter(Boolean);
    let best = 0;
    for (const el of scrollers) {
      if (/(auto|scroll)/.test(getComputedStyle(el).overflowY) && el.clientHeight > innerHeight * 0.5) best = Math.max(best, el.scrollHeight - el.clientHeight);
    }
    return Math.max(best, document.documentElement.scrollHeight - innerHeight);
  });
  if (extra > 0) {
    await page.setViewportSize({ width: viewport.width, height: Math.min(viewport.height + extra + 8, 6000) });
    await page.waitForTimeout(400);
  }
}

const browser = await chromium.launch({ args: process.getuid?.() === 0 ? ["--no-sandbox"] : [] });
const summary = [];
for (const product of targets) {
  const base = process.env[`UI_AUDIT_${product.toUpperCase()}_URL`] ?? PRODUCTS[product].url;
  const out = path.join(OUT_ROOT, product);
  fs.mkdirSync(out, { recursive: true });
  const report = [];
  for (const [vpName, viewport] of Object.entries(VIEWPORTS)) {
    const ctx = await browser.newContext({ viewport, locale: "ja-JP", timezoneId: "Asia/Tokyo", isMobile: vpName === "mobile", hasTouch: vpName === "mobile" });
    const login = await ctx.request.post(`${base}/api/auth/login`, {
      data: { login_user_id: env.PLATFORM_ADMIN_LOGIN_USER_ID, password: env.PLATFORM_ADMIN_LOGIN_USER_PASSWORD },
    });
    if (!login.ok()) throw new Error(`${product} のログインに失敗しました（HTTP ${login.status()}）。開発の環境が起動しているか確かめてください。`);
    const page = await ctx.newPage();
    let failed = [];
    page.on("response", (r) => { if (r.status() >= 400 && r.url().includes("/api/")) failed.push(`${r.status()} ${new URL(r.url()).pathname}`); });
    for (const screen of screenPaths(product)) {
      failed = [];
      await page.setViewportSize(viewport);
      await page.goto(base + screen, { waitUntil: "networkidle", timeout: 60_000 }).catch(() => {});
      await page.waitForTimeout(1500);
      // axe は通常の viewport で（広げると画面の外の要素の判定が変わる）。
      const runAxe = () => new AxeBuilder({ page }).withTags(WCAG_TAGS).analyze()
        .then((r) => r.violations.filter((v) => ["serious", "critical"].includes(v.impact)).map((v) => `${v.id}×${v.nodes.length}`))
        .catch((e) => [`axe-error: ${String(e).slice(0, 80)}`]);
      // 読み込みの途中（skeleton・遷移の途中の色）でだけ出る違反があるので、出たら待って測り直し、残るものだけを違反とする。
      let axe = await runAxe();
      let axeTransient = [];
      if (axe.length) {
        await page.waitForTimeout(3000);
        const again = await runAxe();
        const ids = new Set(again.map((x) => x.split("×")[0]));
        axeTransient = axe.filter((x) => !ids.has(x.split("×")[0]));
        axe = again;
      }
      const m = await measure(page).catch((e) => ({ evalError: String(e).slice(0, 120) }));
      await expandToContent(page, viewport);
      const file = `${vpName}-${screen.replace(/[^a-zA-Z0-9]+/g, "_")}.png`;
      await page.screenshot({ path: path.join(out, file) });
      report.push({ viewport: vpName, path: screen, file, ...m, axe, axeTransient, apiFailed: [...new Set(failed)] });
      console.log(product, vpName, screen, axe.join(" ") || "axe ok", failed.length ? `api-fail ${failed.length}` : "");
    }
    await ctx.close();
  }
  fs.writeFileSync(path.join(out, "report.json"), JSON.stringify(report, null, 1));
  summary.push({ product, report });
}
await browser.close();

// 機械で測れたものの要約。画像は人が見る（docs/agents/ui.md「UI の作業の流れ」の月次の巡回）。
const lines = [`# UI の巡回の記録（${stamp}）`, "", "画像と記録は実データを含む。commit しない・Issue に貼らない。", ""];
for (const { product, report } of summary) {
  const pick = (f) => report.filter(f).map((r) => `${r.viewport} ${r.path}`);
  lines.push(`## ${product}（${report.length} 画面）`, "");
  lines.push(`- axe の違反（serious / critical）: ${pick((r) => r.axe?.length).length} 件`);
  for (const r of report.filter((r) => r.axe?.length)) lines.push(`  - ${r.viewport} ${r.path}: ${r.axe.join(" ")}`);
  lines.push(`- axe の違反のうち読み込みの途中だけ出たもの（測り直すと消えた。続けて出るなら確かめる）: ${pick((r) => r.axeTransient?.length).length} 件`);
  for (const r of report.filter((r) => r.axeTransient?.length)) lines.push(`  - ${r.viewport} ${r.path}: ${r.axeTransient.join(" ")}`);
  lines.push(`- 横あふれ: ${pick((r) => r.hOverflow > 0).join(" / ") || "なし"}`);
  lines.push(`- 見出し（h1）が 1 つでない: ${pick((r) => r.h1Count !== 1).join(" / ") || "なし"}`);
  lines.push(`- API の失敗: ${pick((r) => r.apiFailed?.length).join(" / ") || "なし"}`);
  lines.push(`- 文字の切れ（要素の種類×数。省略の表示が設計どおりかは画像で確かめる）: ${report.filter((r) => r.clipped?.length).length} 画面`);
  lines.push(`- 24px 未満の操作（WCAG 2.2 の 2.5.8。間隔の例外に当たるものは数えない）: ${report.filter((r) => r.small?.length).length} 画面`, "");
}
fs.writeFileSync(path.join(OUT_ROOT, "summary.md"), lines.join("\n"));
console.log("done", path.relative(ROOT, OUT_ROOT));
