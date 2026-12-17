// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";

import { FileDropzone } from "../src/oci/FileDropzone";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it("ドラッグしなくてもラベルからファイルを選べる。読み込み中は再選択しない", async () => {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const onFiles = vi.fn();
  const render = (loading: boolean) => act(() => root.render(
    <FileDropzone label="取込ファイル" accept=".csv" formatLabel=".CSV" loading={loading} onFiles={onFiles} />
  ));
  try {
    render(false);
    const label = host.querySelector<HTMLLabelElement>("label[data-file-dropzone]")!;
    const input = host.querySelector<HTMLInputElement>('input[type="file"]')!;
    expect(label.htmlFor).toBe(input.id);
    expect(input.id).not.toBe("");
    expect(input.disabled).toBe(false);
    expect(input.tabIndex).toBe(0);
    const clicks = vi.fn();
    input.addEventListener("click", clicks);
    act(() => label.click());
    expect(clicks).toHaveBeenCalledTimes(1);
    const file = new File(["a,b"], "sample.csv", { type: "text/csv" });
    const data = new DataTransfer();
    data.items.add(file);
    input.files = data.files;
    await act(async () => { input.dispatchEvent(new Event("change", { bubbles: true })); });
    expect(onFiles).toHaveBeenCalledExactlyOnceWith([file]);
    expect(input.value).toBe("");
    render(true);
    expect(input.getAttribute("aria-disabled")).toBe("true");
    const open = new MouseEvent("click", { bubbles: true, cancelable: true });
    act(() => { input.dispatchEvent(open); });
    expect(open.defaultPrevented).toBe(true);
    expect(onFiles).toHaveBeenCalledTimes(1);
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});
