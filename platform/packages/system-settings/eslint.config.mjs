import unicorn from "eslint-plugin-unicorn";
import js from "@eslint/js";
import ts from "typescript-eslint";
import globals from "globals";
import { migratedConfig } from "../../docs/design-system/eslint.mjs";

export default migratedConfig({ unicorn, correctnessFiles: ["src/**/*.{js,jsx,ts,tsx,mjs,cjs,mts,cts}"], tsconfigRootDir: import.meta.dirname, js, ts, globals, componentLibrary: false, namedSpacing: true });
