import js from "@eslint/js";
import ts from "typescript-eslint";
import globals from "globals";
import hooks from "eslint-plugin-react-hooks";
import { migratedConfig } from "../../platform/docs/design-system/eslint.mjs";

export default migratedConfig({ tsconfigRootDir: import.meta.dirname, js, ts, globals, hooks });
