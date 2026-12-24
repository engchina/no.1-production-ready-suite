// @vitest-environment happy-dom
import { act, useRef, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { FormActionBar } from "../src/components/ui/form-action-bar";
import { SideSheet } from "../src/components/ui/side-sheet";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

function Harness({ onEscapeInside = false }: { onEscapeInside?: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" data-testid="opener" aria-expanded={open} onClick={() => setOpen(true)}>
        会話の履歴
      </button>
      <SideSheet
        open={open}
        onClose={() => setOpen(false)}
        title="会話の履歴"
        closeLabel="会話の履歴を閉じる"
        id="history-sheet"
        data-testid="sheet"
      >
        <button type="button" data-testid="item">
          会話 1
        </button>
        <input
          data-testid="rename"
          onKeyDown={(event) => {
            // 中の部品が自分で処理した Escape（名前の編集の取消など）。
            if (onEscapeInside && event.key === "Escape") event.preventDefault();
          }}
        />
      </SideSheet>
    </>
  );
}

const $ = <T extends Element = HTMLElement>(selector: string) => document.querySelector<T>(selector)!;
const sheet = () => $<HTMLDivElement>('[data-testid="sheet"]');
const opener = () => $<HTMLButtonElement>('[data-testid="opener"]');
const closeButton = () => sheet().querySelector<HTMLButtonElement>('button[aria-label="会話の履歴を閉じる"]')!;
const click = (target: Element) =>
  act(() => {
    (target as HTMLElement).click();
  });
const key = (target: Element, init: KeyboardEventInit) =>
  act(() => {
    target.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init }));
  });

beforeEach(() => {
  // タッチ端末として描く（閉じるボタンの Tooltip を出さない）。Tooltip が開いている間の 1 回目の Escape は
  // 吹き出しだけを閉じる（#372）ため、ここではシートの Escape だけを確かめる。
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: true,
    media: query,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe("SideSheet（#664）", () => {
  it("閉じている間も body に描き、inert で隠す。名前は見出し", () => {
    act(() => root.render(<Harness />));
    expect(sheet().parentElement).toBe(document.body);
    expect(sheet().getAttribute("role")).toBe("dialog");
    expect(sheet().getAttribute("aria-modal")).toBe("true");
    expect(sheet().id).toBe("history-sheet");
    expect(sheet().hasAttribute("inert")).toBe(true);
    expect(sheet().getAttribute("data-state")).toBe("closed");
    const titleId = sheet().getAttribute("aria-labelledby")!;
    expect(document.getElementById(titleId)?.textContent).toBe("会話の履歴");
  });

  it("開くと閉じるボタンへフォーカスし、Escape で閉じて開く前の要素へフォーカスを戻す", () => {
    act(() => root.render(<Harness />));
    opener().focus();
    click(opener());
    expect(sheet().hasAttribute("inert")).toBe(false);
    expect(sheet().getAttribute("data-state")).toBe("open");
    expect(document.activeElement).toBe(closeButton());

    key(document.activeElement!, { key: "Escape" });
    expect(sheet().hasAttribute("inert")).toBe(true);
    expect(document.activeElement).toBe(opener());
  });

  it("閉じるボタン・scrim のタップで閉じる", () => {
    act(() => root.render(<Harness />));
    click(opener());
    click(closeButton());
    expect(opener().getAttribute("aria-expanded")).toBe("false");

    click(opener());
    click($('[data-testid="sheet-scrim"]'));
    expect(opener().getAttribute("aria-expanded")).toBe("false");
  });

  it("Tab / Shift+Tab はシートの端で反対の端へ回る", () => {
    act(() => root.render(<Harness />));
    click(opener());
    const close = closeButton();
    key(close, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe($('[data-testid="rename"]'));
    key(document.activeElement!, { key: "Tab" });
    expect(document.activeElement).toBe(close);
  });

  it("中の部品が処理した Escape（preventDefault 済み）では閉じない", () => {
    act(() => root.render(<Harness onEscapeInside />));
    click(opener());
    const input = $<HTMLInputElement>('[data-testid="rename"]');
    input.focus();
    key(input, { key: "Escape" });
    expect(sheet().hasAttribute("inert")).toBe(false);
  });

  it("フォーカスを持つ要素が中から消えたら、フォーカスをシートへ戻し、Escape と Tab が効く（#6066）", async () => {
    // 一覧の行を押すと、シートの中身がその行の詳細へ替わり、押した行（フォーカスを持つ要素）は消える。
    function SwapHarness() {
      const [open, setOpen] = useState(false);
      const [detail, setDetail] = useState(false);
      return (
        <>
          <button type="button" data-testid="opener" aria-expanded={open} onClick={() => setOpen(true)}>
            詳細を開く
          </button>
          <SideSheet open={open} onClose={() => setOpen(false)} title="詳細" closeLabel="会話の履歴を閉じる" initialFocus="dialog" data-testid="sheet">
            {detail ? (
              <p data-testid="detail">行の詳細</p>
            ) : (
              <button type="button" data-testid="row" onClick={() => setDetail(true)}>
                一覧の行
              </button>
            )}
          </SideSheet>
        </>
      );
    }
    act(() => root.render(<SwapHarness />));
    opener().focus();
    click(opener());
    const row = $<HTMLButtonElement>('[data-testid="row"]');
    row.focus();
    expect(document.activeElement).toBe(row);
    // 戻すのは削除の通知（MutationObserver）・focusout の次のタスク。固定の時間を待つと、負荷のある CI で
    // 間に合わずに落ちる（#6259）。戻るまで待つ（上限付き）。
    await act(async () => {
      row.click();
    });
    expect($('[data-testid="detail"]')).not.toBeNull();
    await vi.waitFor(() => expect(document.activeElement).toBe(sheet()));
    // シートから Tab で先頭の操作（閉じるボタン）へ移り、Escape で閉じて開く前の要素へ戻る。
    key(sheet(), { key: "Tab" });
    expect(document.activeElement).toBe(closeButton());
    key(document.activeElement!, { key: "Escape" });
    expect(sheet().hasAttribute("inert")).toBe(true);
    expect(document.activeElement).toBe(opener());
  });

  it("中の要素がフォーカスを失って行き先が無いとき（押せなくなった要素）、フォーカスをシートへ戻す（#6078）", async () => {
    act(() => root.render(<Harness />));
    opener().focus();
    click(opener());
    const item = $<HTMLButtonElement>('[data-testid="item"]');
    item.focus();
    // ブラウザは、フォーカスを持つ要素が disabled・inert・非表示になると、行き先なし（relatedTarget が null）の
    // focusout を出してフォーカスを body へ落とす。その状態を作る。
    await act(async () => {
      item.blur();
    });
    // 戻すのは削除の通知（MutationObserver）・focusout の次のタスク。固定の時間を待つと、負荷のある CI で
    // 間に合わずに落ちる（#6259）。戻るまで待つ（上限付き）。
    await vi.waitFor(() => expect(document.activeElement).toBe(sheet()));
    key(sheet(), { key: "Escape" });
    expect(sheet().hasAttribute("inert")).toBe(true);
    expect(document.activeElement).toBe(opener());
  });

  it("中の別の要素へフォーカスが移るときは、シートへ戻さない（#6078）", async () => {
    act(() => root.render(<Harness />));
    click(opener());
    const item = $<HTMLButtonElement>('[data-testid="item"]');
    const input = $<HTMLInputElement>('[data-testid="rename"]');
    item.focus();
    await act(async () => {
      input.focus();
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    expect(document.activeElement).toBe(input);
  });

  it("size の既定は 22rem、wide は sm 以上 64rem・sm 未満は全画面の幅のクラスを持つ（#1154）", () => {
    act(() =>
      root.render(
        <>
          <SideSheet open={false} onClose={() => {}} title="既定" closeLabel="閉じる" data-testid="default-sheet">
            <p>既定</p>
          </SideSheet>
          <SideSheet open={false} onClose={() => {}} title="結果" closeLabel="閉じる" size="wide" side="right" data-testid="wide-sheet">
            <p>結果</p>
          </SideSheet>
        </>
      )
    );
    const defaultClasses = $('[data-testid="default-sheet"]').className.split(/\s+/);
    expect(defaultClasses).toContain("w-[22rem]");
    const wideClasses = $('[data-testid="wide-sheet"]').className.split(/\s+/);
    expect(wideClasses).toEqual(expect.arrayContaining(["w-full", "max-w-full", "sm:w-[64rem]", "sm:max-w-[calc(100vw-3.5rem)]"]));
    expect(wideClasses).not.toContain("w-[22rem]");
  });
  it("size=md は 40rem（画面幅 − 3.5rem まで）、pager は見出しの行に前へ / 次へを出す（#2281）", () => {
    const onPrevious = vi.fn();
    act(() =>
      root.render(
        <SideSheet
          open
          onClose={() => {}}
          title="ケースの詳細"
          closeLabel="閉じる"
          size="md"
          side="right"
          pager={{ onPrevious, onNext: null, testId: "case-pager" }}
          data-testid="md-sheet"
        >
          <p>詳細</p>
        </SideSheet>
      )
    );
    const classes = $('[data-testid="md-sheet"]').className.split(/\s+/);
    expect(classes).toEqual(expect.arrayContaining(["w-[40rem]", "max-w-[calc(100vw-3.5rem)]"]));
    expect(classes).not.toContain("w-[22rem]");
    const previous = $<HTMLButtonElement>('[data-testid="case-pager-previous"]');
    const next = $<HTMLButtonElement>('[data-testid="case-pager-next"]');
    expect(previous.getAttribute("aria-label")).toBe("前へ");
    expect(next.disabled).toBe(true);
    click(previous);
    expect(onPrevious).toHaveBeenCalledTimes(1);
  });

  it("fullScreenBelowSm は sm 未満で全画面、sm 以上は size の幅（#5279）", () => {
    act(() =>
      root.render(
        <SideSheet open={false} onClose={() => {}} title="追加" closeLabel="閉じる" size="md" side="right" fullScreenBelowSm data-testid="full-sheet">
          <p>一覧</p>
        </SideSheet>
      )
    );
    const classes = $('[data-testid="full-sheet"]').className.split(/\s+/);
    expect(classes).toEqual(expect.arrayContaining(["w-full", "max-w-full", "sm:w-[40rem]", "sm:max-w-[calc(100vw-3.5rem)]"]));
    expect(classes).not.toContain("w-[40rem]");
  });

  it("initialFocusRef の要素へ開いたときにフォーカスし、footer は本文の外（下端）に固定する（#5279）", () => {
    function FooterHarness() {
      const [open, setOpen] = useState(false);
      const searchRef = useRef<HTMLInputElement>(null);
      return (
        <>
          <button type="button" data-testid="opener" onClick={() => setOpen(true)}>
            追加
          </button>
          <SideSheet
            open={open}
            onClose={() => setOpen(false)}
            title="追加"
            closeLabel="閉じる"
            initialFocusRef={searchRef}
            footer={
              <button type="button" data-testid="cancel" onClick={() => setOpen(false)}>
                キャンセル
              </button>
            }
            data-testid="sheet"
          >
            <button type="button">先頭</button>
            <input data-testid="search" ref={searchRef} />
          </SideSheet>
        </>
      );
    }
    act(() => root.render(<FooterHarness />));
    opener().focus();
    click(opener());
    expect(document.activeElement).toBe($('[data-testid="search"]'));
    const footer = $('[data-testid="sheet-footer"]');
    expect(footer.parentElement).toBe(sheet());
    expect(sheet().lastElementChild).toBe(footer);
    expect(footer.className.split(/\s+/)).toEqual(expect.arrayContaining(["shrink-0", "border-t"]));
    // footer の操作で閉じても、開く前の要素へフォーカスを戻す。
    click($('[data-testid="cancel"]'));
    expect(sheet().hasAttribute("inert")).toBe(true);
    expect(document.activeElement).toBe(opener());
  });
});

describe("SideSheet の中の操作メニュー（#7066）", () => {
  function MenuHarness() {
    const [open, setOpen] = useState(false);
    return (
      <>
        <button type="button" data-testid="opener" onClick={() => setOpen(true)}>
          編集
        </button>
        <SideSheet open={open} onClose={() => setOpen(false)} title="編集" closeLabel="会話の履歴を閉じる" data-testid="sheet">
          <FormActionBar
            ariaLabel="編集の操作"
            primaryActions={[{ id: "save", label: "保存", onClick: () => setOpen(false) }]}
            dangerActions={[{ id: "delete", label: "削除", disabled: true }]}
          />
        </SideSheet>
      </>
    );
  }
  const more = () => $<HTMLButtonElement>('[data-testid="form-actions-more"]');
  const menu = () => document.querySelector('[role="menu"]');

  it("メニューはシート（aria-modal）の中に描き、末尾のボタンの Tab は項目があっても先頭へ回る", () => {
    act(() => root.render(<MenuHarness />));
    click(opener());
    act(() => more().focus());
    click(more());
    expect(sheet().contains(menu())).toBe(true);
    key(more(), { key: "Tab" });
    expect(document.activeElement).toBe(closeButton());
    // フォーカスが外へ移ったので閉じる。
    expect(menu()).toBeNull();
  });

  it("メニューが消えてパネルがフォーカスを受け止めても、Escape の後はボタンへ戻る", async () => {
    act(() => root.render(<MenuHarness />));
    click(opener());
    act(() => more().focus());
    click(more());
    key(menu()!, { key: "Escape" });
    act(() => sheet().focus());
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(document.activeElement).toBe(more());
    expect(sheet().getAttribute("data-state")).toBe("open");
  });

  it("メニューを開いたままシートが閉じたら、メニューも閉じて次に開いたときに残らない", () => {
    act(() => root.render(<MenuHarness />));
    act(() => opener().focus());
    click(opener());
    act(() => more().focus());
    click(more());
    expect(menu()).not.toBeNull();
    click($('[data-form-action-id="save"]'));
    expect(document.activeElement).toBe(opener());
    expect(menu()).toBeNull();
    click(opener());
    expect(menu()).toBeNull();
  });

  it("headerHidden では見出しの行を出さず、ダイアログの名前は title のまま", () => {
    act(() => {
      root.render(
        <SideSheet open onClose={() => {}} title="詳細" closeLabel="詳細を閉じる" headerHidden data-testid="sheet">
          <h2>対象の名前</h2>
        </SideSheet>,
      );
    });
    const panel = document.querySelector('[role="dialog"]')!;
    expect(panel.getAttribute("aria-label")).toBe("詳細");
    expect(panel.hasAttribute("aria-labelledby")).toBe(false);
    expect([...panel.querySelectorAll("h2")].map((item) => item.textContent)).toEqual(["対象の名前"]);
    expect(panel.querySelector('button[aria-label="詳細を閉じる"]')).toBeNull();
  });
});
