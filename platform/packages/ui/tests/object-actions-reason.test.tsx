// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { entityActionToFormAction, ObjectActionBar, RowActionMenu, type EntityAction } from "../src";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("entityActionToFormAction の disabledReason（#7076）", () => {
  it("理由だけを渡した操作は、フォームでも押せなくする", () => {
    const action: EntityAction = { id: "delete", label: "削除", disabledReason: "理由", onSelect: () => {} };
    expect(entityActionToFormAction(action).disabled).toBe(true);
  });
});

describe("EntityAction の disabledReason（#7076）", () => {
  let root: Root;

  function render(element: React.ReactElement) {
    const host = document.body.appendChild(document.createElement("div"));
    root = createRoot(host);
    act(() => root.render(element));
    return host;
  }

  function openMenu(action: Partial<EntityAction>) {
    const onSelect = vi.fn();
    const host = render(
      <RowActionMenu ariaLabel="A の操作" actions={[{ id: "delete", label: "削除", onSelect, ...action }]} />,
    );
    act(() => host.querySelector<HTMLButtonElement>("[data-row-action-menu]")!.click());
    return { onSelect, item: document.querySelector<HTMLButtonElement>('[role="menuitem"]')! };
  }

  afterEach(() => {
    act(() => root.unmount());
    document.body.replaceChildren();
  });

  it("理由を項目の説明にし、フォーカスは受けるが、押しても何もせずメニューを開いたままにする", () => {
    const { item, onSelect } = openMenu({ disabledReason: "先に下の分類を削除してください。" });
    expect(item.disabled).toBe(false);
    expect(item.getAttribute("aria-disabled")).toBe("true");
    expect(document.getElementById(item.getAttribute("aria-describedby")!)?.textContent).toBe(
      "先に下の分類を削除してください。",
    );
    expect(document.activeElement).toBe(item);
    act(() => item.click());
    expect(onSelect).not.toHaveBeenCalled();
    expect(document.querySelector('[role="menu"]')).not.toBeNull();
  });

  it("理由が無い項目は今までどおり押せて、説明を持たない", () => {
    const { item, onSelect } = openMenu({});
    expect(item.hasAttribute("aria-disabled")).toBe(false);
    expect(item.hasAttribute("aria-describedby")).toBe(false);
    act(() => item.click());
    expect(onSelect).toHaveBeenCalledOnce();
  });

  it("ObjectActionBar のボタンも押せなくなる", () => {
    const host = render(
      <ObjectActionBar
        ariaLabel="A の操作"
        actions={[{ id: "edit", label: "編集", disabledReason: "理由", onSelect: () => {} }]}
      />,
    );
    expect(host.querySelector<HTMLButtonElement>("[data-entity-action-id]")!.disabled).toBe(true);
  });
});
