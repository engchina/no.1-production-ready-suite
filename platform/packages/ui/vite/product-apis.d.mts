// product-apis.mjs の型（製品の vite.config.ts が読む。#7352）。
import type { IncomingMessage, ServerResponse } from "node:http";

interface ProxyTarget {
  target: string;
  changeOrigin: boolean;
  rewrite: (path: string) => string;
}
interface MiddlewareServer {
  middlewares: { use(path: string, handler: (req: IncomingMessage, res: ServerResponse) => void): unknown };
}

/** Vite の Plugin（vite の型に依存しないよう、使う hook だけを書く）。 */
export declare function productApis(current: "agent" | "rag" | "nl2sql"): {
  name: string;
  config(): { server: { proxy: Record<string, ProxyTarget> }; preview: { proxy: Record<string, ProxyTarget> } };
  configureServer(server: MiddlewareServer): void;
  configurePreviewServer(server: MiddlewareServer): void;
};
