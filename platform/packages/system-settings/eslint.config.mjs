import js from "@eslint/js";
import ts from "typescript-eslint";
import globals from "globals";
import { migratedConfig } from "../../docs/design-system/eslint.mjs";

export default migratedConfig({ tsconfigRootDir: import.meta.dirname, js, ts, globals, componentLibrary: false });
