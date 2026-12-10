import type { Locator } from "@playwright/test";

/**
 * ListPicker の選択肢を、行の名前（読み上げ名の先頭）で探す。
 *
 * 選択肢の読み上げ名は中身の「名前 補足 選べない理由 状態」（#6292）。`getByLabel` は当たらず、
 * `getByRole("option", { name, exact: true })` も補足・状態のある行には当たらないので、先頭の名前に合わせる。
 */
export function pickerOption(scope: Locator, name: string): Locator {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return scope.getByRole("option", { name: new RegExp(`^${escaped}(?: |$)`) });
}
