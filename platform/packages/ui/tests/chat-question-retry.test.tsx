// @vitest-environment happy-dom
import { act, useRef, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  ChatComposer,
  ChatQuestionActions,
  ChatTurn,
  CombinedBanner,
  NO_CHAT_MODEL_CHOICE,
  focusChatBranchSwitch,
  isChatQuestionEdit,
  turnsBeforeRetry,
  useChatComposerAttachments,
  useChatQuestionRetry,
  type ChatAttachmentApiReference,
  type ChatAttachmentItem,
  type ChatComposerAttachmentsApi,
  type ChatQuestionEdit,
} from "../src";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;

const SENT: ChatAttachmentApiReference[] = [
  { attachment_id: "a1", file_name: "残っている表.csv", kind: "csv", size_bytes: 10 },
  { attachment_id: "a2", file_name: "消えた表.csv", kind: "csv", size_bytes: 10 },
];
const LIMITS = { max_bytes: 1024, max_files: 5, ttl_hours: 24, accept: [".csv"], image_enabled: true, enabled: true };
const texts = {
  add: "ファイルを添付",
  drop: "",
  list: "添付ファイル",
  remove: (name: string) => `${name} を外す`,
  uploading: "",
  hint: () => "",
  tooLarge: () => "",
  tooMany: () => "",
  unsupported: "",
  uploadFailed: () => "",
};

const calls: string[] = [];
let unsent: ChatAttachmentApiReference[] = [];
const api: ChatComposerAttachmentsApi = {
  request: async <T,>(path: string, init?: RequestInit) => {
    calls.push(`${init?.method ?? "GET"} ${path}`);
    const items = path.includes("conversation_id") ? [SENT[0]] : unsent;
    return { items, limits: LIMITS } as T;
  },
  url: (path) => path,
};

const send = vi.fn();
const cancelled = vi.fn();

function Chat({
  conversationId = "c1",
  initial = null,
  running = false,
}: {
  conversationId?: string | null;
  initial?: ChatQuestionEdit | null;
  running?: boolean;
}) {
  const sent = useRef<{ items: ChatAttachmentItem[]; edit: ChatQuestionEdit | null }>({ items: [], edit: null });
  const [draft, setDraft] = useState(initial ? "編集中の質問" : "書きかけ");
  const [model, setModel] = useState(NO_CHAT_MODEL_CHOICE);
  const [edit, setEdit] = useState<ChatQuestionEdit | null>(initial);
  const composerRef = useRef<HTMLTextAreaElement | null>(null);
  const attachments = useChatComposerAttachments(api, texts, { id: "c1", attachments: SENT, readOnly: false });
  const retry = useChatQuestionRetry({
    edit,
    setEdit,
    conversationId,
    draft,
    setDraft,
    modelChoice: model,
    setModelChoice: setModel,
    attachments: attachments.sent,
    composerRef,
    onCancel: cancelled,
  });
  return (
    <>
      <ChatTurn
        question="質問 2"
        questionActions={
          <ChatQuestionActions
            turnId="t2"
            onEdit={() =>
              retry.start({ turnId: "t2", parentId: "t1", question: "質問 2", attachments: SENT, modelId: "m1" })
            }
            onSwitch={vi.fn()}
          />
        }
      />
      <ChatComposer
        id="composer"
        textareaRef={composerRef}
        value={draft}
        onValueChange={setDraft}
        onSubmit={() => {
          const taken = attachments.take();
          sent.current = { items: taken.items, edit: retry.edit };
          send({ draft, parent: retry.edit?.parentId, ids: taken.ids, model: model.modelId });
          setDraft("");
          retry.sent();
        }}
        onStop={() => {
          // 送った質問が受け付けられなかった。
          attachments.putBack(sent.current.items);
          if (sent.current.edit) retry.resume(sent.current.edit, "送った質問");
        }}
        running={running}
        label="質問"
        sendLabel="送信"
        sendTestId="send"
        stopLabel="停止"
        attachments={attachments.composer}
        notices={<CombinedBanner items={[retry.notice]} />}
      />
    </>
  );
}

const render = (node: React.ReactNode) => act(async () => root.render(node));
const button = (name: string) =>
  Array.from(host.querySelectorAll("button")).find(
    (item) => (item.getAttribute("aria-label") ?? item.textContent?.trim()) === name
  );
const click = (name: string) =>
  act(async () => {
    const target = button(name);
    if (!target) throw new Error(`ボタンが無い: ${name}`);
    target.click();
  });
const type = (text: string) =>
  act(async () => {
    const composer = host.querySelector("textarea")!;
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(composer, text);
    composer.dispatchEvent(new Event("input", { bubbles: true }));
  });
const value = () => host.querySelector("textarea")?.value;
const notice = () => host.querySelector('[data-testid="chat-question-edit"]')?.textContent ?? null;

beforeEach(() => {
  calls.length = 0;
  unsent = [];
  send.mockClear();
  cancelled.mockClear();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  document.body.replaceChildren();
});

describe("過去の質問の編集", () => {
  it("質問・添付・モデルを入力欄に戻し、1 つ前の往復に付けて送る", async () => {
    await render(<Chat />);
    expect(notice()).toBeNull();
    await click("編集してやり直す");
    expect(value()).toBe("質問 2");
    // 期限切れの添付は戻さず、名前を案内に出す。
    expect(notice()).toContain("元のやり取りは残ります");
    expect(notice()).toContain("消えた表.csv");
    expect(button("残っている表.csv を外す")).toBeTruthy();
    expect(button("消えた表.csv を外す")).toBeUndefined();
    await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="send"]')?.click());
    expect(send).toHaveBeenCalledWith({ draft: "質問 2", parent: "t1", ids: ["a1"], model: "m1" });
    // 編集の前に書いていた質問は失わない。
    expect(value()).toBe("書きかけ");
    expect(notice()).toBeNull();
  });

  it("送った添付を入力欄から外しても、会話からは消さない", async () => {
    await render(<Chat />);
    await click("編集してやり直す");
    await click("残っている表.csv を外す");
    expect(button("残っている表.csv を外す")).toBeUndefined();
    expect(calls.some((call) => call.startsWith("DELETE"))).toBe(false);
    await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="send"]')?.click());
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ ids: [] }));
  });

  it("書きかけの質問の添付は、やり直す質問に付けずに取っておく", async () => {
    unsent = [{ attachment_id: "n1", file_name: "次の質問の表.csv", kind: "csv", size_bytes: 10 }];
    await render(<Chat />);
    expect(button("次の質問の表.csv を外す")).toBeTruthy();
    await click("編集してやり直す");
    expect(button("次の質問の表.csv を外す")).toBeUndefined();
    await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="send"]')?.click());
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ ids: ["a1"] }));
    expect(button("次の質問の表.csv を外す")).toBeTruthy();
    expect(button("残っている表.csv を外す")).toBeUndefined();
  });

  it("受け付けられなかったやり直しは、外した添付を除いて編集に戻す", async () => {
    unsent = [{ attachment_id: "n1", file_name: "次の質問の表.csv", kind: "csv", size_bytes: 10 }];
    await render(<Chat />);
    await click("編集してやり直す");
    await click("残っている表.csv を外す");
    await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="send"]')?.click());
    await render(<Chat running />);
    await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="send"]')?.click());
    expect(value()).toBe("送った質問");
    expect(notice()).toContain("過去の質問を編集しています");
    expect(button("残っている表.csv を外す")).toBeUndefined();
    expect(button("次の質問の表.csv を外す")).toBeUndefined();
    await click("編集をやめる");
    expect(value()).toBe("書きかけ");
    expect(button("次の質問の表.csv を外す")).toBeTruthy();
  });

  it.each([
    ["", "送った質問"],
    ["移った先の質問", "移った先の質問"],
  ])("会話を移った後に受け付けられなかったやり直しは、入力欄（%s）を上書きせずに質問だけを戻す", async (written, expected) => {
    await render(<Chat />);
    await type("");
    await click("編集してやり直す");
    await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="send"]')?.click());
    await type(written);
    await render(<Chat conversationId="c2" running />);
    await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="send"]')?.click());
    expect(value()).toBe(expected);
    expect(notice()).toBeNull();
  });

  it("取っておく添付の ID は、画面を読み込み直した後の添付と重ならない", async () => {
    const now = vi.spyOn(Date, "now");
    const unsentAfterReload = async (time: number) => {
      vi.resetModules();
      now.mockReturnValue(time);
      const { useChatAttachments } = await import("../src/components/chat/use-chat-attachments");
      let ids: string[] = [];
      function Picker() {
        const { items, add } = useChatAttachments({
          upload: () => new Promise(() => undefined),
          remove: async () => undefined,
          messages: { unsupported: "", tooLarge: () => "", tooMany: () => "", uploadFailed: () => "" },
        });
        ids = items.map((item) => item.id);
        return <button onClick={() => add([new File(["a"], "表.csv")])}>足す</button>;
      }
      await render(<Picker key={time} />);
      await click("足す");
      return ids;
    };
    const before = await unsentAfterReload(1_000);
    const after = await unsentAfterReload(2_000);
    expect(before).toHaveLength(1);
    expect(after).toHaveLength(1);
    expect(after).not.toEqual(before);
    now.mockRestore();
  });

  it("やめると、編集の前の入力欄に戻る", async () => {
    await render(<Chat />);
    await click("編集してやり直す");
    await click("編集をやめる");
    expect(value()).toBe("書きかけ");
    expect(notice()).toBeNull();
    expect(button("残っている表.csv を外す")).toBeUndefined();
  });

  it("開き直しても編集中のままで、別の会話には持ち越さない", async () => {
    const edit: ChatQuestionEdit = {
      conversationId: "c1",
      turnId: "t1",
      parentId: null,
      attachments: SENT,
      previousDraft: "",
      previousAttachments: [],
      notes: ["選んだファイルは戻していません。"],
      previousModel: NO_CHAT_MODEL_CHOICE,
    };
    expect(isChatQuestionEdit(edit)).toBe(true);
    expect(isChatQuestionEdit({ ...edit, turnId: 1 })).toBe(false);
    unsent = [{ attachment_id: "n1", file_name: "次の質問の表.csv", kind: "csv", size_bytes: 10 }];
    await render(<Chat initial={{ ...edit, previousAttachments: ["n1"] }} />);
    expect(button("次の質問の表.csv を外す")).toBeUndefined();
    await render(<Chat key="again" initial={edit} />);
    expect(notice()).toContain("過去の質問を編集しています");
    expect(notice()).toContain("選んだファイルは戻していません。");
    expect(button("残っている表.csv を外す")).toBeTruthy();
    await render(<Chat initial={edit} conversationId="c2" />);
    expect(notice()).toBeNull();
    expect(button("残っている表.csv を外す")).toBeUndefined();
    // 開いた時点で別の会話でも、編集していた質問を残さない。
    await render(<Chat key="link" initial={{ ...edit, previousDraft: "書きかけ" }} conversationId="c2" />);
    expect(value()).toBe("書きかけ");
  });

  it.each(["c2", null])("どの入口から会話を移っても（%s）、書きかけの質問に 1 回だけ戻す", async (next) => {
    await render(<Chat />);
    await click("編集してやり直す");
    await render(<Chat conversationId={next} />);
    expect(notice()).toBeNull();
    expect(value()).toBe("書きかけ");
    expect(cancelled).toHaveBeenCalledTimes(1);
    // 移った先で書いた質問を、元の会話の編集で上書きしない。
    await type("移った先の質問");
    await render(<Chat conversationId="c3" />);
    await render(<Chat />);
    expect(value()).toBe("移った先の質問");
    expect(notice()).toBeNull();
    expect(cancelled).toHaveBeenCalledTimes(1);
  });
});

describe("分岐の切り替え", () => {
  it("分岐があるときだけ前後のボタンを出し、番号は出さない", async () => {
    const onSwitch = vi.fn();
    await render(<ChatQuestionActions turnId="t1" onSwitch={onSwitch} />);
    expect(host.innerHTML).toBe("");
    await render(<ChatQuestionActions turnId="t1" onSwitch={onSwitch} previousId="t0" onEdit={vi.fn()} editDisabled />);
    expect(host.querySelector('[role="group"]')?.getAttribute("aria-label")).toBe("やり直した質問の切り替え");
    expect(host.textContent).not.toMatch(/\d/);
    expect(button("次の質問を表示")?.disabled).toBe(true);
    expect(button("編集してやり直す")?.disabled).toBe(true);
    await click("前の質問を表示");
    expect(onSwitch).toHaveBeenCalledWith("t0");
  });

  it("切り替えた後は、押した向きのボタンにフォーカスを戻す", async () => {
    const frame = vi.spyOn(window, "requestAnimationFrame").mockImplementation((run) => (run(0), 0));
    const show = (turnId: string, previousId?: string, nextId?: string) =>
      render(
        <ChatQuestionActions key={turnId} turnId={turnId} onSwitch={vi.fn()} previousId={previousId} nextId={nextId} />
      );
    await show("t1", undefined, "t2");
    await click("次の質問を表示");
    await show("t2", "t1", "t3");
    focusChatBranchSwitch("t2");
    expect(document.activeElement).toBe(button("次の質問を表示"));
    await click("次の質問を表示");
    // 端では反対のボタンへ。
    await show("t3", "t2");
    focusChatBranchSwitch("t3");
    expect(document.activeElement).toBe(button("前の質問を表示"));
    frame.mockRestore();
  });

  it("切り替えの完了が画面に出るまでボタンが無効でも、出た後にフォーカスを戻す", async () => {
    const frames: FrameRequestCallback[] = [];
    const frame = vi.spyOn(window, "requestAnimationFrame").mockImplementation((run) => frames.push(run));
    const show = (switchDisabled: boolean) =>
      render(<ChatQuestionActions turnId="t1" onSwitch={vi.fn()} nextId="t2" switchDisabled={switchDisabled} />);
    await show(true);
    focusChatBranchSwitch("t1");
    frames.shift()!(0);
    expect(document.activeElement).toBe(document.body);
    await show(false);
    frames.shift()!(0);
    expect(document.activeElement).toBe(button("次の質問を表示"));
    expect(frames).toEqual([]);
    frame.mockRestore();
  });

  it("送っている間は、編集した質問とその後を外す", () => {
    const id = (turn: string) => turn;
    expect(turnsBeforeRetry(["a", "b", "c"], "b", id)).toEqual(["a"]);
    expect(turnsBeforeRetry(["a", "b"], null, id)).toEqual(["a", "b"]);
    expect(turnsBeforeRetry(["a", "b"], "x", id)).toEqual(["a", "b"]);
  });
});
