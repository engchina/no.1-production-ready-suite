// @vitest-environment happy-dom
import { act, startTransition, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { useAfterNavigation, useRemovedTarget } from "../src/lib/url-selection";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// React Router と同じく、URL を先に変え、移動の描画を transition で行う親。応答は、移動の描画より先に届いた形で呼ぶ。
let navigate: (target: string | null) => void;
let removed: (id: string) => void;
let open: (id: string) => void;
const fetched: string[] = [];

function Page({ target }: { target: string }) {
  const id = target === "list" ? null : target;
  const editor = useRemovedTarget(id, () => navigate("list"));
  removed = editor.removed;
  open = useAfterNavigation((next: string) => navigate(next));
  if (id && id !== editor.removedId) fetched.push(id);
  return <p>{target}</p>;
}

function App() {
  const [target, setTarget] = useState<string | null>("list");
  navigate = (next) => {
    window.history.pushState(null, "", `/${next}`);
    startTransition(() => setTarget(next));
  };
  return target === null ? <p>別の画面</p> : <Page target={target} />;
}

describe("useAfterNavigation / useRemovedTarget", () => {
  let host: HTMLElement;
  let root: Root;
  beforeEach(() => {
    host = document.createElement("div");
    root = createRoot(host);
    act(() => root.render(<App />));
    fetched.length = 0;
  });
  afterEach(() => act(() => root.unmount()));

  it("開いた直後（描画の前）に削除が終わっても閉じ、消えた対象を取りに行かない（#7531）", () => {
    act(() => {
      navigate("a");
      removed("a");
    });
    expect(host.textContent).toBe("list");
    expect(fetched).toEqual([]);
  });

  it("続けて削除しても、開いていた対象の分を落とさない", () => {
    act(() => navigate("a"));
    act(() => {
      removed("a");
      removed("b");
    });
    expect(host.textContent).toBe("list");
  });

  it("応答を待つ間にほかの対象へ移っていれば閉じない", () => {
    act(() => navigate("a"));
    act(() => {
      navigate("b");
      removed("a");
    });
    expect(host.textContent).toBe("b");
  });

  it("応答の後に「戻る」で消えた対象を開いたら閉じない（「見つからない」を出す）", () => {
    act(() => navigate("b"));
    act(() => {
      removed("a");
      navigate("a");
    });
    expect(host.textContent).toBe("a");
    expect(fetched.at(-1)).toBe("a");
  });

  it("別の画面へ移っていれば（移る途中でも）引き戻さない（#7499）", () => {
    act(() => navigate("a"));
    const [openStarted, closeRemoved] = [open, removed];
    act(() => {
      navigate(null);
      openStarted("b");
      closeRemoved("a");
    });
    expect(host.textContent).toBe("別の画面");
    act(() => {
      openStarted("b");
      closeRemoved("a");
    });
    expect(host.textContent).toBe("別の画面");
  });

  it("画面にいれば、始めた対象を開く", () => {
    act(() => open("a"));
    expect(host.textContent).toBe("a");
  });
});
