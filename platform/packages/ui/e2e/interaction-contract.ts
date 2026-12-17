// 製品ごとの Playwright の型や依存を共有 UI に持ち込まない。
type KeyboardPage = {
  keyboard: { press(key: string): Promise<void> };
  evaluate<R>(fn: () => R): Promise<R>;
};

// 実際の合成画面で、空の検索結果を検査成功と扱わない。
export function inspectInteraction(name: string) {
  const issues: string[] = [];
  if (name === "list") {
    const trigger = document.querySelector('[data-testid^="api-key-row-actions-"][data-testid$="-trigger"]');
    const table = trigger?.closest("table");
    if (!table?.getAttribute("aria-label")?.trim()) issues.push("一覧の読み上げ名がありません");
    const headers = table?.querySelectorAll("thead th") ?? [];
    if (!headers.length || Array.from(headers).some((el) => el.getAttribute("scope") !== "col")) {
      issues.push("表の列見出しが不正です");
    }
    const rows = table?.querySelectorAll('tbody tr[data-row-kind="data"]') ?? [];
    if (!rows.length || Array.from(rows).some((row) => !row.querySelector('th[scope="row"]')?.textContent?.trim())) {
      issues.push("表の行見出しが不正です");
    }
  }
  if (name === "form") {
    const group = document.querySelector('[data-testid="appearance-theme-toggle"]');
    const buttons = group?.querySelectorAll("button") ?? [];
    if (group?.getAttribute("role") !== "group" || !group.getAttribute("aria-label")?.trim()) issues.push("テーマのグループ名がありません");
    if (buttons.length !== 2 || group?.querySelectorAll('button[aria-pressed="true"]').length !== 1 ||
        group?.querySelectorAll('button[aria-pressed="false"]').length !== 1 ||
        Array.from(buttons).some((el) => !el.textContent?.trim() || el.disabled || el.tabIndex !== 0 || el.type !== "button")) {
      issues.push("テーマの選択状態が不正です");
    }
  }
  if (name === "dialog") {
    const dialog = document.querySelector('[role="alertdialog"]');
    if (dialog?.getAttribute("aria-modal") !== "true") issues.push("確認画面がモーダルではありません");
    for (const key of ["aria-labelledby", "aria-describedby"]) {
      const ref = document.getElementById(dialog?.getAttribute(key) ?? "");
      if (!ref?.textContent?.trim() || !dialog?.contains(ref)) issues.push("確認画面の参照が不正です " + key);
    }
  }
  return issues;
}

// 画像確認の後で操作する。破壊的な確定は押さない。
export async function checkKeyboard(page: KeyboardPage, name: string) {
  if (name === "dialog") {
    const active = () => page.evaluate(() =>
      Array.from(document.querySelectorAll('[role="alertdialog"] button')).findIndex((el) => el === document.activeElement));
    if (await active() !== 1) throw new Error("確認ボタンにフォーカスがありません");
    await page.keyboard.press("Tab");
    if (await active() !== 0) throw new Error("Tab で確認画面からフォーカスが外れました");
    await page.keyboard.press("Shift+Tab");
    if (await active() !== 1) throw new Error("逆方向の Tab で確認画面からフォーカスが外れました");
    await page.keyboard.press("Escape");
  }
  if (name === "form") {
    const current = () => page.evaluate(() => {
      const choices = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-testid="appearance-theme-toggle"] button'));
      return choices.findIndex((el) => el.getAttribute("aria-pressed") === "true");
    });
    const start = await current();
    for (const key of ["Space", "Enter"]) {
      const index = await page.evaluate(() => {
        const choices = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-testid="appearance-theme-toggle"] button'));
        const selected = choices.findIndex((el) => el.getAttribute("aria-pressed") === "true");
        if (choices.length !== 2 || selected < 0) throw new Error("切り替え先がありません");
        choices[selected].focus();
        return selected;
      });
      await page.keyboard.press(index === 0 ? "Tab" : "Shift+Tab");
      if (!await page.evaluate(() => document.activeElement?.matches(
        '[data-testid="appearance-theme-toggle"] button[aria-pressed="false"]'
      ))) throw new Error("Tab でテーマを選択できません");
      await page.keyboard.press(key);
      const expected = key === "Space" ? 1 - start : start;
      if (await current() !== expected) throw new Error(key + " でテーマが切り替わりません");
    }
  }
}
