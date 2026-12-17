// Ubuntu の版による LCD サブピクセル描画の差を避ける。Playwright の子プロセスだけに適用する。
import { resolve } from "node:path";

if (process.platform === "linux") {
  process.env.FONTCONFIG_FILE = resolve(__dirname, "fonts.conf");
}
