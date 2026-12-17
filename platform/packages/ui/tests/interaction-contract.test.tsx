// @vitest-environment happy-dom
import { Save } from "lucide-react";
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  Banner, Button, DataTable, TextField, Toaster, ToggleChip, toast, useToastStore, type DataTableSort,
} from "../src";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  useToastStore.getState().clear();
  host.remove();
});

it("処理中もラベルとフォーカスを保ち、二重実行を防ぐ。別の操作は無効化だけにする", () => {
  const run = vi.fn();
  function Actions() {
    const [busy, setBusy] = useState(false);
    return <>
      <Button icon={Save} loading={busy} onClick={() => { run(); setBusy(true); }}>保存</Button>
      <Button disabled={busy}>戻る</Button>
    </>;
  }
  act(() => root.render(<Actions />));
  const [save, back] = host.querySelectorAll("button");
  save.focus();
  act(() => save.click());
  expect(document.activeElement).toBe(save);
  expect(save.textContent).toContain("保存");
  expect(save.disabled).toBe(false);
  expect(save.getAttribute("aria-disabled")).toBe("true");
  expect(save.getAttribute("aria-busy")).toBe("true");
  expect(back.disabled).toBe(true);
  expect(back.hasAttribute("aria-busy")).toBe(false);
  act(() => save.click());
  expect(run).toHaveBeenCalledTimes(1);
});

it("トグルは選択の変更を読み上げに反映する", () => {
  for (const selected of [false, true, false]) {
    act(() => root.render(<ToggleChip selected={selected}>表示</ToggleChip>));
    expect(host.querySelector("button")?.getAttribute("aria-pressed")).toBe(String(selected));
  }
});

it("必須欄のエラーは入力と対応し、解消後に説明だけを残す", () => {
  for (const error of ["入力してください", undefined]) {
    act(() => root.render(<TextField id="name" label="名前" required helper="説明" error={error} />));
    const input = host.querySelector("input")!;
    expect(input.getAttribute("aria-required")).toBe("true");
    expect(input.getAttribute("aria-invalid")).toBe(String(Boolean(error)));
    expect(host.querySelector('label[for="name"]')?.textContent).toContain("名前");
    const refs = input.getAttribute("aria-describedby")!.split(/\s+/).map((id) => document.getElementById(id));
    expect(refs.map((el) => el?.textContent)).toEqual(error ? ["説明", error] : ["説明"]);
    if (error) expect(refs[1]?.getAttribute("role")).toBe("alert");
    else expect(host.querySelector('[role="alert"]')).toBeNull();
  }
});

it("表の並べ替えは見出し全幅のボタンで切り替え、方向と対象列を伝える", () => {
  function List() {
    const [sort, setSort] = useState<DataTableSort | null>(null);
    return <DataTable columns={[{ key: "name", header: "名前", sortable: true }, { key: "id", header: "番号", sortable: true }]}
      rows={[{ name: "合成", id: "1" }]} getRowKey={(row) => row.id} sort={sort} onSortChange={setSort} />;
  }
  act(() => root.render(<List />));
  const headers = Array.from(host.querySelectorAll("thead th"));
  const buttons = headers.map((cell) => cell.querySelector("button")!);
  expect(buttons).toHaveLength(2);
  for (const button of buttons) {
    expect(button.type).toBe("button");
    expect(button.classList.contains("w-full")).toBe(true);
    expect(button.parentElement?.classList.contains("p-0")).toBe(true);
  }
  const directions = () => headers.map((el) => el.getAttribute("aria-sort"));
  expect(directions()).toEqual(["none", "none"]);
  act(() => buttons[0].click());
  expect(directions()).toEqual(["ascending", "none"]);
  act(() => buttons[0].click());
  expect(directions()).toEqual(["descending", "none"]);
  act(() => buttons[1].click());
  expect(directions()).toEqual(["none", "ascending"]);
});

it.each(["danger", "warning", "success", "info"] as const)("通知とバナーの %s は役割とアイコンを持ち、通知で入力を中断しない", (tone) => {
  act(() => root.render(<><input aria-label="入力" /><Banner severity={tone}>確認</Banner><Toaster /></>));
  const field = host.querySelector("input")!;
  field.focus();
  act(() => { toast[tone === "danger" ? "error" : tone]("通知の本文"); });
  const role = tone === "danger" ? "alert" : "status";
  const region = document.querySelector("[data-toast-placement]")!;
  expect(region.getAttribute("aria-live")).toBe("polite");
  for (const target of [host, region]) {
    const message = target.querySelector('[role="' + role + '"]')!;
    expect(message.textContent).toContain(target === host ? "確認" : "通知の本文");
    expect(message.querySelector('svg[aria-hidden="true"]')).not.toBeNull();
  }
  expect(document.activeElement).toBe(field);
  const close = region.querySelector("button")!;
  expect(close.getAttribute("aria-label")).toBeTruthy();
  act(() => close.click());
  expect(useToastStore.getState().toasts).toHaveLength(0);
});
