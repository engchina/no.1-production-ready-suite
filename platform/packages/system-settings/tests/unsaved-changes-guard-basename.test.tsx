// @vitest-environment happy-dom
// @vitest-environment-options {"url": "http://localhost/rag/editor"}
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createMemoryRouter, Link, RouterProvider } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { UnsavedChangesBlocker, useUnsavedChangesGuard } from "../src/guards/useUnsavedChangesGuard";

// #1316: 製品を /rag/ などの prefix（router の basename）で配信すると、<a> の href は basename を含む。
// 未保存の確認の後に navigate() へそのまま渡すと /rag/rag/list に移動するため、basename を外して渡す。

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;

let confirmed = true;

function Editor() {
  useUnsavedChangesGuard(true, async () => confirmed);
  return (
    <>
      <Link to="/list">一覧へ</Link>
      <a href="/agent/" id="other-product">Agent</a>
    </>
  );
}

function renderEditor() {
  const router = createMemoryRouter(
    [
      {
        path: "*",
        element: (
          <>
            <UnsavedChangesBlocker />
            <Editor />
          </>
        ),
      },
    ],
    { basename: "/rag", initialEntries: ["/rag/editor"] }
  );
  act(() => root.render(<RouterProvider router={router} />));
  return router;
}

async function click(link: Element | null) {
  await act(async () => {
    link?.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 }));
    await Promise.resolve();
    await Promise.resolve();
  });
}

function beforeUnloadIsPrevented() {
  const event = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
}

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe("useUnsavedChangesGuard と router の basename", () => {
  it("確認の後、basename を二重に付けずに移動する", async () => {
    const router = renderEditor();
    const link = host.querySelector("a");
    expect(link?.getAttribute("href")).toBe("/rag/list");

    await click(link);

    // data router の location は basename を含む（/rag/rag/list にならない）。
    expect(router.state.location.pathname).toBe("/rag/list");
  });

  // #7351: 同じ origin のほかの製品（/agent/）は router の外なので、確認の後にページごと移る。
  it("ほかの製品へのリンクは確認の後にページごと移り、beforeunload で二重に確認しない", async () => {
    const assign = vi.spyOn(window.location, "assign").mockImplementation(() => undefined);
    const router = renderEditor();

    confirmed = false;
    await click(host.querySelector("#other-product"));
    expect(assign).not.toHaveBeenCalled();
    expect(beforeUnloadIsPrevented()).toBe(true);

    confirmed = true;
    await click(host.querySelector("#other-product"));
    expect(assign).toHaveBeenCalledExactlyOnceWith("/agent/");
    expect(router.state.location.pathname).toBe("/rag/editor");
    expect(beforeUnloadIsPrevented()).toBe(false);

    // 戻るで復元された画面では、もう一度確認する。
    window.dispatchEvent(new Event("pageshow"));
    expect(beforeUnloadIsPrevented()).toBe(true);
    assign.mockRestore();
  });
});
