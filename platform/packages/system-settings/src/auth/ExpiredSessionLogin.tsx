import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { SESSION_EXPIRED_ATTRIBUTE } from "@production-ready/ui";

/** 残した画面の秘密の欄（パスワード・API キー）。表示に切り替えた `SecretField` は `type="text"` になる。 */
const SECRET_INPUTS = 'input[type="password"], input[data-secret-input]';

/** React が持つ値も空にするため、利用者が消したときと同じ `input` イベントで伝える。 */
function clearInput(input: HTMLInputElement) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, "");
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

/**
 * 期限切れの間に全面へ出すログインの画面（#7944）。出している間は `<html>` の属性で、body の直下のほかのもの
 * （残した画面と、portal のダイアログ・シート・Toast）を `session-expired.css` が隠す。
 */
export function ExpiredSessionLogin({ children }: { children: ReactNode }) {
  const layer = useRef<HTMLDivElement>(null);
  const [previousFocus] = useState(() => document.activeElement);

  useLayoutEffect(() => {
    // ブラウザーの全画面の図は、全画面をやめないとログインの画面の上に残る。
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
    document.documentElement.setAttribute(SESSION_EXPIRED_ATTRIBUTE, "");
    layer.current?.querySelector("input")?.focus();
    // 残した画面のダイアログ・シートは document で Escape を受ける。見えないまま閉じて入力を失わないように止める。
    const keepDialogs = (event: KeyboardEvent) => {
      if (event.key === "Escape") event.stopPropagation();
    };
    window.addEventListener("keydown", keepDialogs, true);
    return () => {
      window.removeEventListener("keydown", keepDialogs, true);
      document.documentElement.removeAttribute(SESSION_EXPIRED_ATTRIBUTE);
      if (previousFocus instanceof HTMLElement && previousFocus.isConnected) previousFocus.focus({ preventScroll: true });
    };
  }, [previousFocus]);

  useEffect(() => {
    for (const input of document.querySelectorAll<HTMLInputElement>(SECRET_INPUTS)) {
      if (input.value && !layer.current?.contains(input)) clearInput(input);
    }
  }, []);

  return createPortal(
    <div ref={layer} data-session-login="">
      {children}
    </div>,
    document.body,
  );
}
