// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it } from "vitest";

import { isEditConflict, useEditableForm, type EditableForm } from "../src";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

interface Values {
  name: string;
  note: string;
}

function render(saved: Values, version: string) {
  const root = createRoot(document.createElement("div"));
  let current!: EditableForm<Values>;
  function Probe(props: { saved: Values; version: string }) {
    current = useEditableForm(props);
    return null;
  }
  const show = (nextSaved: Values, nextVersion: string) =>
    act(() => root.render(<Probe saved={nextSaved} version={nextVersion} />));
  show(saved, version);
  return { show, get: () => current };
}

const first: Values = { name: "A", note: "" };
const theirs: Values = { name: "A", note: "ほかの人" };
const conflict = { errorCode: "EDIT_CONFLICT" };

describe("useEditableForm", () => {
  it("変更が無い間は最新に従い、変更がある間は入力も版も変えない", () => {
    const view = render(first, "v1");
    view.show(theirs, "v2");
    expect(view.get()).toMatchObject({ form: theirs, version: "v2", dirty: false });

    act(() => view.get().setForm((value) => ({ ...value, name: "B" })));
    view.show({ name: "C", note: "" }, "v3");
    // 版を進めない（進めると、見ていない v3 を上書きできてしまう）。
    expect(view.get()).toMatchObject({ form: { name: "B", note: "ほかの人" }, version: "v2", dirty: true });

    // 変更を破棄したら、届いていた最新になる。
    act(() => view.get().discard());
    expect(view.get()).toMatchObject({ form: { name: "C", note: "" }, version: "v3", dirty: false });
  });

  it("保存の後は応答を基準にし、前の値が残る取り直し前の値へ戻さない", () => {
    const view = render(first, "v1");
    const submitted = { name: "B", note: "" };
    act(() => view.get().setForm(submitted));
    act(() => view.get().markSaved(submitted, "v2", submitted));
    view.show(first, "v1");
    expect(view.get()).toMatchObject({ form: submitted, version: "v2", dirty: false });
  });

  it("保存の途中に続けて変えた入力を残す", () => {
    const view = render(first, "v1");
    const submitted = { name: "B", note: "" };
    act(() => view.get().setForm({ name: "B", note: "続き" }));
    act(() => view.get().markSaved(submitted, "v2", submitted));
    expect(view.get()).toMatchObject({ form: { name: "B", note: "続き" }, baseline: submitted, version: "v2", dirty: true });
  });

  it("競合のときだけ最新を読み込めて、読めなければ入力を残す", async () => {
    const view = render(first, "v1");
    act(() => view.get().setForm({ name: "B", note: "" }));
    expect(view.get().reloadOnConflict(new Error("失敗"), async () => ({ saved: theirs, version: "v2" }))).toBeUndefined();

    await act(async () => {
      await expect(view.get().reloadOnConflict(conflict, () => Promise.reject(new Error("x")))!()).rejects.toThrow();
    });
    expect(view.get().form.name).toBe("B");

    await act(() => view.get().reloadOnConflict(conflict, async () => ({ saved: theirs, version: "v2" }))!());
    expect(view.get()).toMatchObject({ form: theirs, version: "v2", dirty: false });
  });
});

it("競合は error_code で見分ける", () => {
  expect(isEditConflict(conflict)).toBe(true);
  for (const other of [null, undefined, new Error("409"), { errorCode: "NAME_DUPLICATE" }]) {
    expect(isEditConflict(other)).toBe(false);
  }
});
