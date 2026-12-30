// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";

import { FormActionBar, RowActionMenu, type EntityAction } from "../src";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const noop = () => {};
const edit: EntityAction = { id: "edit", label: "編集", onSelect: noop };
const archive: EntityAction = { id: "archive", label: "無効化", tone: "danger", onSelect: noop };
const remove: EntityAction = { id: "delete", label: "削除", tone: "danger", onSelect: noop };

describe("操作のメニューの区切り線（#7444）", () => {
  let root: Root;

  afterEach(() => {
    act(() => root.unmount());
    document.body.replaceChildren();
  });

  /** メニューを開き、上に区切り線がある項目の名前を返す。 */
  function openSeparatedItems(element: React.ReactElement) {
    const host = document.body.appendChild(document.createElement("div"));
    root = createRoot(host);
    act(() => root.render(element));
    act(() => host.querySelector<HTMLButtonElement>('[aria-haspopup="menu"]')!.click());
    expect(document.querySelector('[role="menuitem"]')).not.toBeNull();
    return [...document.querySelectorAll('[role="menu"] .border-t')].map((item) => item.textContent);
  }

  const separatedItems = (actions: EntityAction[]) =>
    openSeparatedItems(<RowActionMenu ariaLabel="A の操作" actions={actions} />);

  it("危険な操作だけのメニューには出さない", () => {
    expect(separatedItems([remove])).toEqual([]);
  });

  it("前の操作が非表示で、危険な操作が先頭になるときも出さない", () => {
    expect(separatedItems([{ ...edit, visible: false }, archive, remove])).toEqual([]);
  });

  it("通常の操作の後に続く危険な操作の前に 1 本だけ出す", () => {
    expect(separatedItems([edit, archive, remove])).toEqual(["無効化"]);
  });

  it("フォームの「その他の操作」は危険な操作だけなので出さない", () => {
    const dangerActions = [
      { id: "archive", label: "無効化", onClick: noop },
      { id: "delete", label: "削除", onClick: noop },
    ];
    expect(openSeparatedItems(<FormActionBar ariaLabel="A の確定" dangerActions={dangerActions} />)).toEqual([]);
  });
});
