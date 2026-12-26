// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  ChatAttachmentProvider,
  ChatUserMessage,
  CombinedBanner,
  ConfirmProvider,
  chatAttachmentItems,
  chatAttachmentNoticeItem,
  chatAttachmentNoticeText,
  labelChatProgressSteps,
  useChatComposerAttachments,
  type ChatAttachmentApiReference,
  type ChatComposerAttachmentsApi,
} from "../src";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;

const LIMITS = { max_bytes: 1024, max_files: 5, ttl_hours: 24, accept: [".csv"], image_enabled: true, enabled: true };
const SENT: ChatAttachmentApiReference[] = [
  { attachment_id: "a1", file_name: "残っている表.csv", kind: "csv", size_bytes: 10 },
  { attachment_id: "a2", file_name: "消えた表.csv", kind: "csv", size_bytes: 10 },
];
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

function fakeApi(overrides: Record<string, (path: string) => unknown> = {}) {
  const calls: string[] = [];
  const responses: Record<string, (path: string) => unknown> = {
    "GET /api/chat-attachments": () => ({ items: [], limits: LIMITS }),
    "GET /api/chat-attachments?conversation_id=c1": () => ({ items: [SENT[0]], limits: LIMITS }),
    "GET /api/chat-attachments/a1/preview": () => ({
      attachment_id: "a1",
      file_name: "残っている表.csv",
      view: "table",
      extracted: true,
      pages: [],
      pages_truncated: false,
      tables: [{ name: "表", columns: ["品目", "金額"], row_count: 150 }],
      has_text: false,
      warnings: ["rows_truncated"],
    }),
    "GET /api/chat-attachments/a1/rows?table=0&offset=0&limit=100": () => ({
      rows: [["品目甲", 300]],
      offset: 0,
      total: 150,
    }),
    "GET /api/chat-attachments/a1/rows?table=0&offset=100&limit=100": () => ({
      rows: [["品目乙", null]],
      offset: 100,
      total: 150,
    }),
    "DELETE /api/chat-attachments/a1": () => ({ deleted: true }),
    ...overrides,
  };
  const api: ChatComposerAttachmentsApi = {
    request: async <T,>(path: string, init?: RequestInit) => {
      const key = `${init?.method ?? "GET"} ${path}`;
      calls.push(key);
      const response = responses[key];
      if (!response) throw new Error(`想定していない要求: ${key}`);
      return response(path) as T;
    },
    url: (path) => path,
  };
  return { api, calls };
}

function Conversation({
  api,
  sent = SENT,
  shown = sent,
  readOnly = false,
}: {
  api: ChatComposerAttachmentsApi;
  sent?: ChatAttachmentApiReference[];
  /** 画面に出す質問の添付（既定は会話に残っている添付）。 */
  shown?: ChatAttachmentApiReference[];
  readOnly?: boolean;
}) {
  const { conversation } = useChatComposerAttachments(api, texts, { id: "c1", attachments: sent, readOnly });
  return (
    <ChatAttachmentProvider attachments={conversation}>
      <ChatUserMessage attachments={chatAttachmentItems(shown)} attachmentsLabel="添付ファイル">
        質問
      </ChatUserMessage>
    </ChatAttachmentProvider>
  );
}

async function render(node: React.ReactNode) {
  await act(async () => root.render(<ConfirmProvider>{node}</ConfirmProvider>));
}

const button = (name: string) =>
  Array.from(document.querySelectorAll("button")).find(
    (item) => (item.getAttribute("aria-label") ?? item.textContent) === name
  );
const click = (name: string) =>
  act(async () => {
    const target = button(name);
    if (!target) throw new Error(`ボタンが無い: ${name}`);
    target.focus();
    target.click();
  });
const chip = (index: number) => host.querySelectorAll<HTMLElement>("[data-chat-attachment]")[index];

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

describe("送った添付", () => {
  it("残っているものは開け、無くなったものは名前だけを残す", async () => {
    const { api, calls } = fakeApi();
    await render(<Conversation api={api} />);
    expect(chip(1).dataset.status).toBe("unavailable");
    expect(chip(1).textContent).toContain("利用できません");
    expect(chip(1).querySelector("button")).toBeNull();

    await click("残っている表.csv");
    const sheet = document.querySelector('[data-testid="chat-attachment-preview"]')!;
    expect(sheet.querySelector("h2")?.textContent).toBe("残っている表.csv");
    expect(sheet.textContent).toContain("行が多いため、途中までを読み取りました。");
    expect(sheet.textContent).toContain("品目甲");
    await click("次へ");
    expect(sheet.textContent).toContain("品目乙");
    expect(calls.filter((call) => call.includes("conversation_id"))).toHaveLength(1);
  });

  it("確認してから外し、フォーカスを一覧に残す。自分の会話でなければ外せない", async () => {
    const { api, calls } = fakeApi();
    await render(<Conversation api={api} />);
    await click("残っている表.csv を外す");
    expect(calls).not.toContain("DELETE /api/chat-attachments/a1");
    await click("外す");
    expect(calls).toContain("DELETE /api/chat-attachments/a1");
    expect(chip(0).dataset.status).toBe("unavailable");
    expect(document.activeElement).toBe(host.querySelector("ul"));

    await render(<Conversation key="other" api={fakeApi().api} readOnly />);
    expect(button("残っている表.csv")).toBeDefined();
    expect(button("残っている表.csv を外す")).toBeUndefined();
  });

  it("会話に残っていない質問（送信中・確認中・送信の失敗）の添付は、開けるが外せない", async () => {
    const pending = { attachment_id: "p1", file_name: "送信中.csv", kind: "csv" as const, size_bytes: 10 };
    await render(<Conversation api={fakeApi().api} shown={[...SENT, pending]} />);
    expect(button("送信中.csv")).toBeDefined();
    expect(button("送信中.csv を外す")).toBeUndefined();
    expect(button("残っている表.csv を外す")).toBeDefined();
  });

  it("もう無い添付（404）は外せたものとして扱い、ほかの失敗は残す", async () => {
    const failing = (status: number) => () => {
      throw Object.assign(new Error("失敗"), { status });
    };
    for (const [status, expected] of [
      [404, "unavailable"],
      [500, "ready"],
    ] as const) {
      const { api } = fakeApi({ "DELETE /api/chat-attachments/a1": failing(status) });
      await render(<Conversation key={status} api={api} />);
      await click("残っている表.csv を外す");
      await click("外す");
      expect(chip(0).dataset.status).toBe(expected);
    }
  });

  it("添付の無い会話では、会話の添付を読まない", async () => {
    const { api, calls } = fakeApi();
    await render(<Conversation api={api} sent={[]} />);
    expect(calls).toEqual(["GET /api/chat-attachments"]);
  });
});

describe("添付の知らせ", () => {
  it("ファイルごとに 1 行にまとめ、読めなかった頁と、知らない code も出す", async () => {
    const notice = (attachment_id: string, code: string, pages: number[] = []) => ({
      attachment_id,
      file_name: `${attachment_id}.pdf`,
      code,
      pages,
    });
    await render(
      <CombinedBanner
        items={[
          chatAttachmentNoticeItem([
            notice("x", "pdf_page_without_text", [3, 5]),
            notice("x", "partial"),
            notice("y", "new_code"),
          ]),
        ]}
      />
    );
    expect(Array.from(host.querySelectorAll("li"), (item) => item.textContent)).toEqual([
      "x.pdf: 3、5 ページの文字を読めませんでした。質問に関係する箇所だけを使いました。",
      "y.pdf: 一部を読み取れていない可能性があります。",
    ]);
    expect(chatAttachmentNoticeItem([])).toBeNull();
  });

  it("値の付いた code と、多い頁を短くする", () => {
    expect(chatAttachmentNoticeText("excel_header_low_confidence:シート1")).toContain("見出しの行");
    expect(chatAttachmentNoticeText("pdf_page_without_text", Array.from({ length: 12 }, (_, i) => i + 1))).toBe(
      "1、2、3、4、5、6、7、8、9、10 ほか 2 ページの文字を読めませんでした。"
    );
  });
});

it("画像の読み取りの段は、製品の定義が無くても読めた数を出す", () => {
  const [step] = labelChatProgressSteps(
    [{ id: "s1", kind: "attachment_images", status: "running", params: { done: 3, total: 20 } }],
    {}
  );
  expect([step.label, step.detail]).toEqual(["添付ファイルの画像を読み取っています", "3 / 20 か所"]);
});
