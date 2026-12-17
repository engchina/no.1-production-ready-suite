// 3 製品が同じ CSS を実際に描画しているか、呼び出し側の役割と照合する。
// Playwright がブラウザーに転送するため外側の変数に依存しない。
export function inspectButtonContract(requireDeleteDialog: boolean) {
  const issues: string[] = [];
  const touch = matchMedia("(pointer: coarse)").matches;
  const colors = {
    primary: ["accent-emphasis", "fg-on-accent", ""],
    secondary: ["surface", "fg", "border-control"],
    danger: ["danger-emphasis", "fg-on-emphasis", ""],
    ghost: ["", "fg", ""],
  };
  const probe = document.createElement("span");
  probe.style.cssText = "position:fixed;visibility:hidden;transition:none;pointer-events:none";

  function color(token: string) {
    if (!token) return "rgba(0, 0, 0, 0)";
    const value = getComputedStyle(probe).getPropertyValue("--color-" + token);
    if (!value.trim()) throw new Error("未定義の色: " + token);
    probe.style.color = value;
    return getComputedStyle(probe).color;
  }
  function verify(el: HTMLElement, role: keyof typeof colors, height: number) {
    // ボタン自身の上書きを正解にせず、配置された面の意味色と比較する。
    const surface = el.closest('[role="dialog"], [role="alertdialog"]') ?? document.body;
    if (probe.parentElement !== surface) surface.append(probe);
    const css = getComputedStyle(el);
    const expect = (key: string, actual: string, expected: string) => {
      if (actual !== expected) issues.push(role + " " + key + ": " + actual + " / " + expected);
    };
    expect("height", css.height, (touch ? 44 : height) + "px");
    const inactive = el.matches(":disabled,[aria-disabled=true]");
    const [bg, fg, border] = inactive && role !== "ghost"
      ? ["surface-disabled", "fg-disabled", "border"] : colors[role];
    if (!el.matches(":hover, :active")) {
      expect("background", css.backgroundColor, color(bg));
      expect("text", css.color, color(inactive ? "fg-disabled" : fg));
    }
    for (const side of ["top", "right", "bottom", "left"]) {
      for (const [property, value] of [["width", "1px"], ["style", "solid"], ["color", color(border)]]) {
        const key = "border-" + side + "-" + property;
        expect(key, css.getPropertyValue(key), value);
      }
    }
  }
  try {
    const visible = (selector: string) => Array.from(document.querySelectorAll<HTMLElement>(selector))
      .filter((el) => el.getClientRects().length && getComputedStyle(el).visibility !== "hidden");
    for (const el of visible("[data-form-action-kind]")) {
      const kind = el.dataset.formActionKind;
      if (kind === "primary" || kind === "secondary") verify(el, kind, 40);
      else issues.push("フォームの操作種別が不明です");
    }
    for (const group of visible("[data-page-header-actions]")) {
      const buttons = Array.from(group.querySelectorAll<HTMLElement>("[data-header-action]"))
        .filter((el) => el.getClientRects().length);
      let primary = false;
      for (const el of buttons) {
        const kind = el.dataset.headerAction;
        if (primary) issues.push("主操作はヘッダーの右端に置いてください");
        if (kind === "primary") {
          primary = true;
          const box = el.getBoundingClientRect();
          if (buttons.some((other) => {
            const rect = other.getBoundingClientRect();
            return other !== el && rect.top < box.bottom && box.top < rect.bottom && rect.right > box.left;
          })) issues.push("主操作はヘッダーの右端に置いてください");
        }
        if (kind === "utility") verify(el, "secondary", 36);
        else if (kind === "primary" || kind === "secondary" || kind === "danger") verify(el, kind, 36);
        else issues.push("ヘッダーの操作種別が不明です");
      }
    }
    if (requireDeleteDialog) {
      const actions = visible('[role="alertdialog"] button');
      if (actions.length !== 2) issues.push("削除の確認と取消のボタンが必要です");
      else {
        verify(actions[0], "secondary", 32);
        verify(actions[1], "danger", 32);
        if (actions[0].getBoundingClientRect().right > actions[1].getBoundingClientRect().left) {
          issues.push("取消と確定の配置が不正です");
        }
      }
    }
    return issues;
  } finally {
    probe.remove();
  }
}

// 同じボタンを処理前・処理中・完了後に測る。フォーカスを失う要素の置き換えも検出する。
export function loadingButtonBox(el: Element, busy: boolean) {
  if (!(el instanceof HTMLButtonElement) || document.activeElement !== el || el.disabled) {
    throw new Error("操作中のボタンがフォーカスを保っていません");
  }
  for (const key of ["aria-disabled", "aria-busy"]) {
    if (el.getAttribute(key) !== (busy ? "true" : null)) throw new Error("処理状態と一致しません " + key);
  }
  const { width, height } = el.getBoundingClientRect();
  if (!(width > 0 && height > 0 && el.innerText.trim())) throw new Error("ボタンの寸法またはラベルがありません");
  return { width, height, label: el.innerText };
}
