// @vitest-environment happy-dom
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { FormActionBar } from "../src";

// #6313: 押した後に押せなくなる直置きのボタン（変更が無いと押せない保存・変更を破棄）は、
// フォーカスを持つ間は aria-disabled にしてフォーカスを残す（buttons.md §8。#355）。

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;

function Harness() {
  const [dirty, setDirty] = useState(true);
  return (
    <>
      <FormActionBar
        ariaLabel="操作"
        primaryActions={[{ id: "save", label: "保存", disabled: !dirty, onClick: () => setDirty(false) }]}
      />
      <button type="button" id="outside">外</button>
    </>
  );
}

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() => root.render(<Harness />));
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const save = () => host.querySelector<HTMLButtonElement>('button[data-form-action-id="save"]')!;

describe("FormActionBar: 押せなくなってもフォーカスを残す（#6313）", () => {
  it("押して disabled になったボタンはフォーカスを持つ間 aria-disabled で、離れるとネイティブの disabled に戻る", () => {
    act(() => save().focus());
    act(() => save().click());

    expect(document.activeElement).toBe(save());
    expect(save().matches(":disabled")).toBe(false);
    expect(save().getAttribute("aria-disabled")).toBe("true");

    // aria-disabled の間に押しても操作しない。
    act(() => save().click());
    expect(save().getAttribute("aria-disabled")).toBe("true");

    act(() => host.querySelector<HTMLButtonElement>("#outside")!.focus());
    expect(save().matches(":disabled")).toBe(true);
    expect(save().hasAttribute("aria-disabled")).toBe(false);
  });

  it("保存の途中（loading）に変更が無くなっても、フォーカスを残す（#7588）", () => {
    const render = (loading: boolean, disabled: boolean) =>
      act(() =>
        root.render(
          <FormActionBar ariaLabel="操作" primaryActions={[{ id: "save", label: "保存", loading, disabled, onClick: () => {} }]} />
        )
      );
    render(true, false);
    act(() => save().focus());
    for (const loading of [true, false]) {
      render(loading, true);
      expect(document.activeElement).toBe(save());
      expect(save().matches(":disabled")).toBe(false);
      expect(save().getAttribute("aria-disabled")).toBe("true");
    }
  });
});
