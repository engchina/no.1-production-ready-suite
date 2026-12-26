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
  isChatQuestionEdit,
  turnsBeforeRetry,
  useChatComposerAttachments,
  useChatQuestionRetry,
  type ChatAttachmentApiReference,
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
const api: ChatComposerAttachmentsApi = {
  request: async <T,>(path: string, init?: RequestInit) => {
    calls.push(`${init?.method ?? "GET"} ${path}`);
    return { items: path.includes("conversation_id") ? [SENT[0]] : [], limits: LIMITS } as T;
  },
  url: (path) => path,
};

const send = vi.fn();

function Chat({ conversationId = "c1", initial = null }: { conversationId?: string; initial?: ChatQuestionEdit | null }) {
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
          send({ draft, parent: retry.edit?.parentId, ids: attachments.take().ids, model: model.modelId });
          setDraft("");
          retry.sent();
        }}
        onStop={vi.fn()}
        running={false}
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
const value = () => host.querySelector("textarea")?.value;
const notice = () => host.querySelector('[data-testid="chat-question-edit"]')?.textContent ?? null;

beforeEach(() => {
  calls.length = 0;
  send.mockClear();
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
      notes: ["選んだファイルは戻していません。"],
      previousModel: NO_CHAT_MODEL_CHOICE,
    };
    expect(isChatQuestionEdit(edit)).toBe(true);
    expect(isChatQuestionEdit({ ...edit, turnId: 1 })).toBe(false);
    await render(<Chat initial={edit} />);
    expect(notice()).toContain("過去の質問を編集しています");
    expect(notice()).toContain("選んだファイルは戻していません。");
    expect(button("残っている表.csv を外す")).toBeTruthy();
    await render(<Chat initial={edit} conversationId="c2" />);
    expect(notice()).toBeNull();
    expect(button("残っている表.csv を外す")).toBeUndefined();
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

  it("送っている間は、編集した質問とその後を外す", () => {
    const id = (turn: string) => turn;
    expect(turnsBeforeRetry(["a", "b", "c"], "b", id)).toEqual(["a"]);
    expect(turnsBeforeRetry(["a", "b"], null, id)).toEqual(["a", "b"]);
    expect(turnsBeforeRetry(["a", "b"], "x", id)).toEqual(["a", "b"]);
  });
});
