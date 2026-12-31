import js from "@eslint/js";
import ts from "typescript-eslint";
import globals from "globals";
import { migratedConfig } from "../../docs/design-system/eslint.mjs";

export default [
  ...migratedConfig({ tsconfigRootDir: import.meta.dirname, js, ts, globals, componentLibrary: true, namedSpacing: true }),
  // 間隔の決まりの対象外（D-7515）: チャットの会話の流れ、ボタンと入力欄の内側、表のセル、図の中。
  {
    files: [
      "src/components/chat/{answer-*,chat-attachments,chat-composer,chat-layout,chat-turn,clarification-*}.tsx",
      "src/components/ui/{chat-message,markdown-text,button}.tsx",
      "src/components/ui/control-size.ts",
      "src/components/data/data-table.tsx",
      "src/components/graph/graph-canvas.tsx",
    ],
    rules: { "design-system/spacing": "off" },
  },
];
