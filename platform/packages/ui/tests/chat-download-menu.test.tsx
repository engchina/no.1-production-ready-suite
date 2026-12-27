// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ChatAnswerBody, ChatDownloadMenu } from "../src";
import { useToastStore } from "../src/store/toast-store";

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
  host.remove();
  vi.restoreAllMocks();
});

const button = () => host.querySelector<HTMLButtonElement>("button")!;

async function choose(label: string) {
  act(() => button().click());
  const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
    (element) => element.textContent === label
  )!;
  await act(async () => item.click());
}

describe("ChatDownloadMenu（#7302）", () => {
  it("回答の見出しの行の右端に置き、会話全体と違う読み上げ名にする", () => {
    act(() =>
      root.render(
        <ChatAnswerBody actions={<ChatDownloadMenu scope="answer" onDownload={vi.fn()} />}>
          <p>本文</p>
        </ChatAnswerBody>
      )
    );
    const heading = host.querySelector('[data-testid="chat-answer-heading"]')!;
    expect(heading.textContent).toBe("回答");
    expect(heading.nextElementSibling).toBe(button().parentElement);
    expect(button().getAttribute("aria-label")).toBe("ダウンロード（この回答）");
    act(() => root.render(<ChatDownloadMenu scope="conversation" disabled onDownload={vi.fn()} />));
    expect(button().getAttribute("aria-label")).toBe("ダウンロード（会話全体）");
    expect(button().disabled).toBe(true);
  });

  it("選んだ形式のファイルを保存し、失敗は Toast で知らせる", async () => {
    const saved: string[] = [];
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:test");
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
      saved.push(this.download);
    });
    const onDownload = vi
      .fn()
      .mockResolvedValueOnce({ blob: new Blob(["x"]), fileName: "会話 A.xlsx" })
      .mockRejectedValueOnce(new Error("network"));
    act(() => root.render(<ChatDownloadMenu scope="conversation" onDownload={onDownload} />));
    await choose("Excel");
    expect(saved).toEqual(["会話 A.xlsx"]);
    await choose("Word");
    expect(onDownload.mock.calls).toEqual([["xlsx"], ["docx"]]);
    expect(saved).toHaveLength(1);
    expect(button().disabled).toBe(false);
    expect(useToastStore.getState().toasts.map((item) => item.message)).toEqual([
      "ダウンロードしました",
      "ダウンロードできませんでした",
    ]);
  });
});
