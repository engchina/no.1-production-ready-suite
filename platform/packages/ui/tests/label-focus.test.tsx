// @vitest-environment happy-dom
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { FieldLabel, SearchableMultiSelect, SearchableSelectField, SelectField, Switch } from "../src";

// #7182: 選択欄のラベルを押しても一覧は開かず、欄へフォーカスだけ移る（標準の select と同じ）。

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  // happy-dom は、click が祖先（React の受け口）へ届く前にラベルから欄へ伝えるので、`preventDefault` が効かない。
  // その伝え方を外し、`pressLabel` がブラウザの順で伝える。
  vi.spyOn(HTMLLabelElement.prototype, "dispatchEvent").mockImplementation(function (this: HTMLLabelElement, event) {
    return HTMLElement.prototype.dispatchEvent.call(this, event);
  });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

const OPTIONS = [
  { value: "a", label: "候補 A" },
  { value: "b", label: "候補 B" },
];
const noop = () => {};

const render = (node: ReactNode) => act(() => root.render(node));
const field = () => document.getElementById("field") as HTMLElement;
const isOpen = () => field().getAttribute("aria-expanded") === "true";

/** 実際の押下と同じ順（pointerdown → click）で押す。外側の判定は pointerdown を見る。 */
function press(target: Element) {
  act(() => {
    target.dispatchEvent(new Event("pointerdown", { bubbles: true }));
  });
  act(() => {
    target.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  });
}

/** ラベルを押す。ブラウザと同じく、click を最後まで配った後、止められていなければ欄へ伝える。 */
function pressLabel() {
  const label = document.querySelector<HTMLLabelElement>('label[for="field"]')!;
  act(() => {
    label.dispatchEvent(new Event("pointerdown", { bubbles: true }));
  });
  act(() => {
    if (label.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }))) label.control?.click();
  });
}

const PICKERS: [string, (disabled: boolean) => ReactNode][] = [
  [
    "SelectField",
    (disabled) => <SelectField id="field" label="対象" options={OPTIONS} value="a" onValueChange={noop} disabled={disabled} />,
  ],
  [
    "SearchableSelectField",
    (disabled) => (
      <SearchableSelectField id="field" label="対象" options={OPTIONS} value="a" onValueChange={noop} disabled={disabled} />
    ),
  ],
  [
    "SearchableMultiSelect",
    (disabled) => (
      <SearchableMultiSelect id="field" label="対象" options={OPTIONS} value={[]} onValueChange={noop} disabled={disabled} />
    ),
  ],
  [
    "FieldLabel + SearchableMultiSelect（ラベルが部品の外）",
    (disabled) => (
      <>
        <FieldLabel id="heading" htmlFor="field" label="対象" />
        <SearchableMultiSelect
          id="field"
          label="対象"
          labelHidden
          labelledBy="heading"
          options={OPTIONS}
          value={[]}
          onValueChange={noop}
          disabled={disabled}
        />
      </>
    ),
  ],
];

describe.each(PICKERS)("%s のラベル（#7182）", (_name, picker) => {
  it("押しても一覧は開かず、欄へフォーカスだけ移る", () => {
    render(picker(false));
    pressLabel();
    expect(isOpen()).toBe(false);
    expect(document.activeElement).toBe(field());
  });

  it("欄を押すと今までどおり開き、開いたままラベルを押すと閉じてフォーカスが欄に残る", () => {
    render(picker(false));
    press(field());
    expect(isOpen()).toBe(true);
    pressLabel();
    expect(isOpen()).toBe(false);
    expect(document.activeElement).toBe(field());
  });

  it("無効な欄のラベルは、開かずフォーカスも移さない", () => {
    render(picker(true));
    pressLabel();
    expect(isOpen()).toBe(false);
    expect(document.activeElement).not.toBe(field());
  });
});

describe("FieldLabel は選択欄以外の標準の動きを変えない（#7182）", () => {
  it.each(["checkbox", "file"])("%s はラベルのクリックが欄へ伝わる", (type) => {
    const onClick = vi.fn();
    render(
      <>
        <FieldLabel htmlFor="field" label="対象" />
        <input id="field" type={type} onClick={onClick} />
      </>
    );
    pressLabel();
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("スイッチはラベルで切り替わる", () => {
    const onCheckedChange = vi.fn();
    render(
      <>
        <FieldLabel htmlFor="field" label="対象" />
        <Switch id="field" checked={false} onCheckedChange={onCheckedChange} />
      </>
    );
    pressLabel();
    expect(onCheckedChange).toHaveBeenCalledExactlyOnceWith(true);
  });

  it("ラベルの中のリンクは、止めずにそのまま動かす", () => {
    render(
      <>
        <FieldLabel htmlFor="field" label="対象">
          <a href="#help">説明</a>
        </FieldLabel>
        <button id="field" type="button" aria-haspopup="dialog" />
      </>
    );
    const click = new MouseEvent("click", { bubbles: true, cancelable: true });
    act(() => {
      document.querySelector("a")!.dispatchEvent(click);
    });
    expect(click.defaultPrevented).toBe(false);
    expect(document.activeElement).not.toBe(field());
  });
});
