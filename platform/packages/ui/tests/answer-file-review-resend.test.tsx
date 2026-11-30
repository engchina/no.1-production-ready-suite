// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  AnswerFileReview,
  ConfirmProvider,
  ExcludedSources,
  FILE_REVIEW_JA,
  fileScopeLabel,
  type FileReviewAction,
  type FileReviewState,
  type ReviewText,
} from "../src";
import { limitFileNames, limitSnapshot } from "../e2e/file-review-scenario";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const t: ReviewText = (key, params = {}) =>
  FILE_REVIEW_JA[key].replace(/\{(\w+)\}/g, (_, name: string) => String(params[name] ?? ""));
const TASK = "question";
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

function snapshot(excluded: Record<string, string> = {}): FileReviewState {
  return { ...limitSnapshot("answer-1", TASK, 7).state, excluded };
}

const change = vi.fn(async (action: FileReviewAction): Promise<FileReviewState> => {
  // 戻す操作は、製品が戻した後の状態を返す。
  return action.action === "restore" ? snapshot() : snapshot();
});

/** 送り直しの形で、資料を選ぶ面を開く。 */
async function open(state: FileReviewState) {
  change.mockClear();
  await act(async () =>
    root.render(
      <ConfirmProvider>
        <AnswerFileReview
          rootId="answer-1"
          t={t}
          resend
          initialRating="not_helpful"
          load={async () => state}
          loadOnMount={false}
          change={change}
          vote={async () => undefined}
          onHistory={() => undefined}
          renderVersion={() => null}
        />
      </ConfirmProvider>,
    ),
  );
  await click(button(FILE_REVIEW_JA["fileReview.title"])!);
}

describe("AnswerFileReview の送り直しの形（#6053）", () => {
  it("方法は 2 つで、既定は「選んだ資料だけで回答」。候補を探す操作と「最初から探す」は無い", async () => {
    await open(snapshot());
    expect(radios()).toEqual([ONLY, MIX]);
    expect(labelled(ONLY, "radio")!.checked).toBe(true);
    expect(button(FILE_REVIEW_JA["fileReview.find"])).toBeUndefined();
    expect(button(FILE_REVIEW_JA["fileReview.reset"])).toBeUndefined();
    // 「選んだ資料だけで回答」は、資料を選ぶまで押せない。
    expect(button(ANSWER)!.disabled).toBe(true);
  });

  it("主ボタンは面を閉じてから、選んだ資料と方法を製品へ渡す", async () => {
    await open(snapshot());
    await click(labelled(names[0], "checkbox")!);
    await click(button(ANSWER)!);
    expect(change).toHaveBeenLastCalledWith({ task: TASK, action: "answer", selected: ["doc-1"], revision: 0, method: "only" });
    // 検索と回答の経過は面の中に出さない（主画面に出る）。
    expect(document.body.querySelector('[data-testid="file-review-progress"]')).toBeNull();
    expect(document.body.querySelector('[role="dialog"]')!.getAttribute("data-state")).toBe("closed");
  });

  it("「ほかの資料も探して回答」は 0 件でも押せる（出ている資料をすべて外して探し直す）", async () => {
    await open(snapshot());
    await click(labelled(MIX, "radio")!);
    expect(button(SEARCH_AND_ANSWER)!.disabled).toBe(false);
    await click(button(SEARCH_AND_ANSWER)!);
    expect(change).toHaveBeenLastCalledWith({ task: TASK, action: "answer", selected: [], revision: 0, method: "mix" });
  });

  it("上限は 2 つの方法の両方に掛かる", async () => {
    await open(snapshot());
    await click(labelled(MIX, "radio")!);
    for (const name of names.slice(0, 5)) await click(labelled(name, "checkbox")!);
    expect(labelled(names[5], "checkbox")!.disabled).toBe(true);
    expect(button(SEARCH_AND_ANSWER)!.disabled).toBe(false);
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
    expect(change).toHaveBeenLastCalledWith({ task: TASK, action: "restore", selected: ["doc-8"], revision: 0 });
    // 製品がすべて戻した状態を返したので、資料の一覧へ戻る。
    expect(labelled(ONLY, "radio")).toBeDefined();
  });

  it("「すべて戻す」は外している資料をまとめて渡す", async () => {
    await open(snapshot({ "doc-8": "合成資料 08.md", "doc-9": "合成資料 09.md" }));
    await click(button(t("fileReview.showManage", { count: 2 }))!);
    await click(button(FILE_REVIEW_JA["fileReview.restoreAll"])!);
    expect(change).toHaveBeenLastCalledWith({ task: TASK, action: "restore", selected: ["doc-8", "doc-9"], revision: 0 });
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
