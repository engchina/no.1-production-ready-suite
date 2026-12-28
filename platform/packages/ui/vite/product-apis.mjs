const PRODUCTS = ["agent", "rag", "nl2sql"];

/**
 * ほかの製品の API（`/<製品>/api`。#7352）を開発の server で使えるようにする Vite の Plugin。配備では Nginx が分ける。
 *
 * `<製品>_BACKEND_URL`（例: `AGENT_BACKEND_URL=http://127.0.0.1:8020`）を明示した製品だけ、その backend の `/api` へ渡す。
 * 無い製品と `PLAYWRIGHT_HERMETIC_API=1` のときは 404 で終端する（画面の HTML を返さない。実環境へつながない）。
 */
export function productApis(current) {
  const hermetic = process.env.PLAYWRIGHT_HERMETIC_API === "1";
  const targets = PRODUCTS.filter((product) => product !== current).map((product) => ({
    product,
    url: (!hermetic && process.env[`${product.toUpperCase()}_BACKEND_URL`]?.trim()) || undefined,
  }));
  const proxy = Object.fromEntries(
    targets.flatMap(({ product, url }) =>
      url
        ? [[`/${product}/api`, { target: url, changeOrigin: true, rewrite: (path) => path.slice(product.length + 1) }]]
        : []
    )
  );
  const terminate = (server) => {
    for (const { product, url } of targets) {
      if (url) continue;
      server.middlewares.use(`/${product}/api`, (req, res) => {
        res.statusCode = 404;
        res.setHeader("Content-Type", "application/json; charset=utf-8");
        res.end(
          JSON.stringify({
            data: null,
            error_messages: [`e2e unmocked API: ${req.method ?? "GET"} /${product}/api${req.url ?? ""}`],
            warning_messages: [],
          })
        );
      });
    }
  };
  return {
    name: "production-ready-product-apis",
    config: () => ({ server: { proxy }, preview: { proxy } }),
    configureServer: terminate,
    configurePreviewServer: terminate,
  };
}
