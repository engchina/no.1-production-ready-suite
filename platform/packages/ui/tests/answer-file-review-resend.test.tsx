// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  AnswerFileReview,
  ConfirmProvider,
  ExcludedSources,
  FILE_REVIEW_DEFAULT_SELECTION_LIMIT,
  FILE_REVIEW_JA,
  fileScopeLabel,
  selectionLimit,
  type FileReviewAction,
  type FileReviewState,
  type ReviewText,
} from "../src";
import { limitFileNames, limitSnapshot } from "../e2e/file-review-scenario";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const t: ReviewText = (key, params = {}) =>
  FILE_REVIEW_JA[key].replace(/\{(\w+)\}/g, (_, name: string) => String(params[name] ?? ""));
const names = limitFileNames(7);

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
});

const button = (name: string) =>
  Array.from(document.body.querySelectorAll<HTMLButtonElement>("button")).find(
    (item) => item.textContent?.trim() === name,
  );
const buttons = (name: string) =>
  Array.from(document.body.querySelectorAll<HTMLButtonElement>("button")).filter(
    (item) => item.textContent?.trim() === name,
  );
const labelled = (name: string, type: string) =>
  Array.from(document.body.querySelectorAll<HTMLLabelElement>("label"))
    .find((item) => item.textContent?.trim() === name)
    ?.querySelector<HTMLInputElement>(`input[type="${type}"]`);
const click = (element: HTMLElement) => act(async () => element.click());
const radios = () =>
  Array.from(document.body.querySelectorAll<HTMLInputElement>('input[type="radio"]')).map(
    (item) => item.closest("label")!.textContent!.trim(),
  );

const ONLY = FILE_REVIEW_JA["fileReview.only"];
const MIX = FILE_REVIEW_JA["fileReview.mixOpen"];
const ANSWER = FILE_REVIEW_JA["fileReview.confirm"];
const SEARCH_AND_ANSWER = FILE_REVIEW_JA["fileReview.confirmOpen"];

function snapshot(excluded: Record<string, string> = {}, limit?: number | null): FileReviewState {
  return limitSnapshot(7, { excluded, limit }).state;
}

// 戻す操作も送り直しも、製品が操作の後の状態を返す（ここでは外した資料の無い状態）。
const change = vi.fn(async (action: FileReviewAction): Promise<FileReviewState> => {
  void action;
  return snapshot();
});
const status = () => document.body.querySelector('[role="dialog"] [role="status"]')!.textContent ?? "";
const notice = () => document.body.querySelector<HTMLElement>('[data-testid="file-review-limit"]');

/** 資料を選ぶ面を開く。 */
async function open(state: FileReviewState) {
  change.mockClear();
  await act(async () =>
    root.render(
      <ConfirmProvider>
        <AnswerFileReview
          rootId="answer-1"
          t={t}
          initialRating="not_helpful"
          load={async () => state}
          change={change}
          vote={async () => undefined}
        />
      </ConfirmProvider>,
    ),
  );
  await click(button(FILE_REVIEW_JA["fileReview.title"])!);
}

describe("AnswerFileReview の資料を選んで送り直す面（#6053・#6057）", () => {
  it("方法は 2 つで、既定は「選んだ資料だけで回答」", async () => {
    await open(snapshot());
    expect(radios()).toEqual([ONLY, MIX]);
    expect(labelled(ONLY, "radio")!.checked).toBe(true);
    // 「選んだ資料だけで回答」は、資料を選ぶまで押せない。
    expect(button(ANSWER)!.disabled).toBe(true);
  });

  it("主ボタンは面を閉じてから、選んだ資料と方法を製品へ渡す", async () => {
    await open(snapshot());
    await click(labelled(names[0], "checkbox")!);
    await click(button(ANSWER)!);
    expect(change).toHaveBeenLastCalledWith({ action: "answer", selected: ["doc-1"], method: "only" });
    // 検索と回答の経過は面の中に出さない（主画面に出る）。
    expect(document.body.querySelector('[data-testid="file-review-progress"]')).toBeNull();
    expect(document.body.querySelector('[role="dialog"]')!.getAttribute("data-state")).toBe("closed");
  });

  it("「ほかの資料も探して回答」は 0 件でも押せる（出ている資料をすべて外して探し直す）", async () => {
    await open(snapshot());
    await click(labelled(MIX, "radio")!);
    expect(button(SEARCH_AND_ANSWER)!.disabled).toBe(false);
    await click(button(SEARCH_AND_ANSWER)!);
    expect(change).toHaveBeenLastCalledWith({ action: "answer", selected: [], method: "mix" });
  });

  it("上限に達すると、選んでいない資料を選べなくして理由を出す（選んだ資料は外せる。#5981）", async () => {
    await open(snapshot());
    expect(status()).toContain("全 7 件・選択 0 / 5 件");
    for (const name of names.slice(0, 4)) await click(labelled(name, "checkbox")!);
    expect(notice()).toBeNull();
    await click(labelled(names[4], "checkbox")!);
    expect(status()).toContain("選択 5 / 5 件");
    expect(notice()!.textContent).toBe("一度に選べる資料は 5 件までです。");
    for (const name of names.slice(5)) {
      expect(labelled(name, "checkbox")!.disabled).toBe(true);
      // 選べない理由を読み上げにも結び付ける。
      expect(labelled(name, "checkbox")!.getAttribute("aria-describedby")).toBe(notice()!.id);
    }
    // 上限ちょうどでは主ボタンを押せる。選んだ資料を外すと、また選べる。
    expect(button(ANSWER)!.disabled).toBe(false);
    await click(labelled(names[0], "checkbox")!);
    expect(notice()).toBeNull();
    expect(labelled(names[6], "checkbox")!.disabled).toBe(false);
  });

  it("上限は 2 つの方法の両方に掛かり、状態が上限を持たないときは予備の値で止める", async () => {
    expect(FILE_REVIEW_DEFAULT_SELECTION_LIMIT).toBe(5);
    expect(selectionLimit({ selection_limit: 3 })).toBe(3);
    for (const value of [null, 0, -1, 2.5, Number.NaN]) expect(selectionLimit({ selection_limit: value })).toBe(5);
    await open(snapshot({}, null));
    await click(labelled(MIX, "radio")!);
    for (const name of names.slice(0, 5)) await click(labelled(name, "checkbox")!);
    expect(labelled(names[5], "checkbox")!.disabled).toBe(true);
    expect(button(SEARCH_AND_ANSWER)!.disabled).toBe(false);
  });

  it("面を開き直すと、方法と選択は最初の状態に戻る", async () => {
    await open(snapshot());
    await click(labelled(MIX, "radio")!);
    await click(labelled(names[0], "checkbox")!);
    await click(button(FILE_REVIEW_JA["fileReview.back"])!);
    await click(button(FILE_REVIEW_JA["fileReview.title"])!);
    expect(labelled(ONLY, "radio")!.checked).toBe(true);
    expect(labelled(names[0], "checkbox")!.checked).toBe(false);
  });

  it("送り直せなかった理由は、閉じた面の外に出す", async () => {
    change.mockRejectedValueOnce(new Error("いまは送り直せません。"));
    await open(snapshot());
    change.mockClear();
    change.mockRejectedValueOnce(new Error("いまは送り直せません。"));
    await click(labelled(names[0], "checkbox")!);
    await click(button(ANSWER)!);
    expect(host.textContent).toContain("いまは送り直せません。");
  });

  it("除外した資料は 1 件ずつ・まとめて戻せる", async () => {
    await open(snapshot({ "doc-8": "合成資料 08.md", "doc-9": "合成資料 09.md" }));
    await click(button(t("fileReview.showManage", { count: 2 }))!);
    expect(buttons(FILE_REVIEW_JA["fileReview.restoreOne"])).toHaveLength(2);
    await click(buttons(FILE_REVIEW_JA["fileReview.restoreOne"])[0]);
    expect(change).toHaveBeenLastCalledWith({ action: "restore", selected: ["doc-8"], method: "only" });
    // 製品がすべて戻した状態を返したので、資料の一覧へ戻る。
    expect(labelled(ONLY, "radio")).toBeDefined();
  });

  it("「すべて戻す」は外している資料をまとめて渡す", async () => {
    await open(snapshot({ "doc-8": "合成資料 08.md", "doc-9": "合成資料 09.md" }));
    await click(button(t("fileReview.showManage", { count: 2 }))!);
    await click(button(FILE_REVIEW_JA["fileReview.restoreAll"])!);
    expect(change).toHaveBeenLastCalledWith({ action: "restore", selected: ["doc-8", "doc-9"], method: "only" });
  });
});

describe("送り直した質問の検索の範囲の印（#6053）", () => {
  it("方法と数で文を決める", () => {
    expect(fileScopeLabel(t, { method: "only", selected: 2, excluded: 27 })).toBe("選んだ資料 2 件だけで再検索");
    expect(fileScopeLabel(t, { method: "mix", selected: 2, excluded: 27 })).toBe("2 件を使い、27 件を外して再検索");
    expect(fileScopeLabel(t, { method: "mix", selected: 2, excluded: 0 })).toBe("2 件を使って再検索");
    expect(fileScopeLabel(t, { method: "mix", selected: 0, excluded: 29 })).toBe("29 件を外して再検索");
    expect(fileScopeLabel(t, { method: "mix", selected: 0, excluded: 0 })).toBe("同じ範囲で再検索");
  });
});

describe("ExcludedSources（#6053）", () => {
  const labels = {
    notice: "この会話では 2 件の資料を外しています",
    open: "一覧を開く",
    title: "外している資料（2 件）",
    help: "戻した資料は、次に送る質問から検索に使います。",
    restore: "戻す",
    restoreAll: "すべて戻す",
    close: "閉じる",
    error: "操作を完了できませんでした。",
  };
  const items = [
    { id: "doc-8", name: "合成資料 08.md" },
    { id: "doc-9", name: "合成資料 09.md" },
  ];

  it("外している資料が無ければ何も出さない", async () => {
    await act(async () => root.render(<ExcludedSources items={[]} labels={labels} onRestore={async () => undefined} />));
    expect(host.textContent).toBe("");
  });

  it("件数を出し、一覧から 1 件ずつ・まとめて戻せる。失敗は一覧の中に出す", async () => {
    const onRestore = vi.fn(async (ids: string[]) => void ids);
    await act(async () => root.render(<ExcludedSources items={items} labels={labels} onRestore={onRestore} />));
    expect(host.textContent).toContain(labels.notice);
    await click(button(labels.open)!);
    expect(document.body.textContent).toContain("合成資料 08.md");
    await click(buttons(labels.restore)[1]);
    expect(onRestore).toHaveBeenLastCalledWith(["doc-9"]);
    onRestore.mockRejectedValueOnce(new Error("戻せませんでした。"));
    await click(button(labels.restoreAll)!);
    expect(onRestore).toHaveBeenLastCalledWith(["doc-8", "doc-9"]);
    expect(document.body.textContent).toContain("戻せませんでした。");
  });
});
