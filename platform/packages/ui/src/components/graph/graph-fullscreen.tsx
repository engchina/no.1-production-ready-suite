import { useCallback, useEffect, useRef, useState } from "react";
import { Maximize, Minimize } from "lucide-react";
import { Button } from "../ui/button";

const labels = { enter: "全画面で表示", leave: "全画面を終了", tools: "表示設定" };

/** 検索結果が入れ替わっても残る、作業領域の外枠に付ける。 */
export function useGraphFullscreen() {
  const root = useRef<HTMLDivElement>(null);
  const offsets = useRef(new Map<HTMLElement, number>());
  const trigger = useRef<HTMLButtonElement>(null);
  const [mode, setMode] = useState<"native" | "page" | null>(null);
  const [tools, setTools] = useState(false);
  const full = mode !== null;
  const toggle = useCallback(async () => {
    const el = root.current;
    if (!el) return;
    if (document.fullscreenElement === el) {
      await document.exitFullscreen().catch(() => setMode(null));
    } else if (mode) {
      setMode(null);
    } else {
      setTools(false);
      offsets.current.clear();
      for (let parent = el.parentElement; parent; parent = parent.parentElement) {
        offsets.current.set(parent, parent.scrollTop);
      }
      try {
        await el.requestFullscreen();
      } catch {
        if (el.isConnected) setMode("page");
      }
    }
  }, [mode]);

  useEffect(() => {
    const sync = () => setMode((current) => {
      if (root.current && document.fullscreenElement === root.current) return "native";
      return current === "native" ? null : current;
    });
    document.addEventListener("fullscreenchange", sync);
    return () => document.removeEventListener("fullscreenchange", sync);
  }, []);

  useEffect(() => {
    const el = root.current;
    if (!mode || !el) return;
    const previous: HTMLElement[] = [];
    const scroll = offsets.current;
    trigger.current?.focus({ preventScroll: true });
    for (let child: HTMLElement = el; child.parentElement; child = child.parentElement) {
      for (const sibling of child.parentElement.children) {
        if (sibling !== child && sibling instanceof HTMLElement && !sibling.inert && sibling !== document.head) {
          sibling.inert = true;
          previous.push(sibling);
        }
      }
    }
    const escape = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented && mode === "page"
        && !el.querySelector('[role="dialog"]:not([inert]),[role="menu"],[role="listbox"]')) setMode(null);
    };
    window.addEventListener("keydown", escape);
    return () => {
      window.removeEventListener("keydown", escape);
      for (const sibling of previous) sibling.inert = false;
      for (const [parent, top] of scroll) parent.scrollTop = top;
      trigger.current?.focus({ preventScroll: true });
    };
  }, [mode]);

  const attributes = {
    ref: root,
    "data-tools-open": (full && tools) || undefined,
    "data-graph-screen": mode ?? undefined,
    role: full ? "dialog" : undefined,
    "aria-modal": full || undefined,
  } as const;
  const action = (
    <>
    {full && <Button size="sm" variant="secondary" className="pr-graph-tools-toggle" aria-expanded={tools} onClick={() => setTools(!tools)}>{labels.tools}</Button>}
    <Button ref={trigger} type="button" variant="ghost" size="sm" iconOnly
      icon={full ? Minimize : Maximize} aria-label={full ? labels.leave : labels.enter}
      data-testid="graph-fullscreen" onClick={() => void toggle()} />
    </>
  );
  return { full, attributes, action };
}
