import { globSync } from "node:fs";
import { resolve } from "node:path";

import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// ライブラリモード: 共有システム設定画面を ESM で出力する。
// React / router / React Query / アイコン / 共有 UI は消費側のものを使う（external）。
export default defineConfig({
  plugins: [react()],
  build: {
    lib: {
      // `agent-chat` は 3 製品で使う Agent のチャットの画面（#7352）。使う画面だけが読み込む。
      entry: {
        index: resolve(import.meta.dirname, "src/index.ts"),
        "agent-chat/index": resolve(import.meta.dirname, "src/agent-chat/index.ts"),
        // 「AI 活用」の RAG の画面（#7518）と NL2SQL の画面（#7519）。画面ごとに遅延して読めるよう、ファイルごとに出す。
        ...Object.fromEntries(
          globSync("src/{rag,sql}-screens/**/*.{ts,tsx}", { cwd: import.meta.dirname }).map((file) => [
            file.slice("src/".length).replace(/\.tsx?$/, ""),
            resolve(import.meta.dirname, file),
          ])
        ),
      },
      formats: ["es"],
      fileName: (_format, name) => `${name}.js`,
    },
    rollupOptions: {
      external: [
        "react",
        "react/jsx-runtime",
        "react-dom",
        "react-router-dom",
        "@tanstack/react-query",
        "lucide-react",
        "@production-ready/ui",
        "@production-ready/ui/graph-explorer",
        "@xyflow/react",
        "@xyflow/react/dist/style.css",
      ],
    },
    sourcemap: true,
    emptyOutDir: true,
  },
});
