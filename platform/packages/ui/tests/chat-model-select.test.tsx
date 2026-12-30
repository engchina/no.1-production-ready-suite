// @vitest-environment happy-dom
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it } from "vitest";

import {
  ChatModelSelect,
  NO_CHAT_MODEL_CHOICE,
  isChatModelChoice,
  useChatModelSelection,
  type ChatModelChoice,
  type ChatModelOption,
  type ChatModelSelection,
} from "../src";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const MODELS: ChatModelOption[] = [
  { model_id: "model-a", display_name: "モデル A" },
  { model_id: "model-b", display_name: "モデル B" },
];
let host: HTMLDivElement;
let root: Root;
let selection: ChatModelSelection;
/** 製品の作業状態の代わり（画面を作り直しても残る）。 */
let stored: ChatModelChoice;
let clearChoice: () => void;
type HarnessProps = Omit<Parameters<typeof useChatModelSelection>[0], "choice" | "setChoice"> & { defaultModelName?: string };

function Harness({ defaultModelName, ...props }: HarnessProps) {
  const [choice, setChoice] = useState(stored);
  stored = choice;
  clearChoice = () => setChoice(NO_CHAT_MODEL_CHOICE);
  selection = useChatModelSelection({ choice, setChoice, ...props });
  return <ChatModelSelect selection={selection} defaultModelName={defaultModelName} />;
}

const render = (props: HarnessProps) => act(() => root.render(<Harness {...props} />));
const row = () => host.querySelector('[data-testid="chat-model-row"]');

beforeEach(() => {
  stored = NO_CHAT_MODEL_CHOICE;
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

/** 一覧を開いて選択肢の名前を読み、閉じる。 */
function optionLabels() {
  const button = host.querySelector<HTMLElement>('[role="combobox"]')!;
  act(() => button.click());
  const labels = [...document.querySelectorAll('[role="option"]')].map((option) => option.textContent);
  act(() => button.click());
  return labels;
}

// D-7234（#7432 で「2 つ以上」から変えた）
it.each([undefined, []])("選べるモデルが無い間は出さない（%j）", (models) => {
  render({ conversationId: null, models });
  expect(row()).toBeNull();
});

it.each([1, 2])("選べるモデルが %i つなら「既定」とそのモデルから選び、初めは「既定」", (count) => {
  render({ conversationId: null, models: MODELS.slice(0, count) });
  expect(optionLabels()).toEqual(["既定", "モデル A", "モデル B"].slice(0, count + 1));
  expect(selection.modelId).toBe("");
});

it("「既定」に実際に使うモデルの名前を出し、分からない間は「既定」とだけ出す", () => {
  const button = () => host.querySelector('[role="combobox"]')?.textContent;
  render({ conversationId: null, models: MODELS });
  expect(button()).toBe("既定");
  render({ conversationId: null, models: MODELS, defaultModelName: "モデル C" });
  expect(button()).toBe("既定（モデル C）");
  render({ conversationId: null, models: MODELS, defaultModelName: "モデル D" });
  expect(button()).toBe("既定（モデル D）");
});

it("選択は会話ごとで、選び直すまで会話の最後の質問のモデルを使う", () => {
  render({ conversationId: "a", models: MODELS, lastModelId: "model-a" });
  expect(selection.modelId).toBe("model-a");
  act(() => selection.setModelId("model-b"));
  expect(selection.modelId).toBe("model-b");
  render({ conversationId: "b", models: MODELS, lastModelId: null });
  expect(selection.modelId).toBe("");
  // 既定に戻すこともできる。
  render({ conversationId: "a", models: MODELS, lastModelId: "model-a" });
  act(() => selection.setModelId(""));
  expect(selection.modelId).toBe("");
});

it("新しい会話で選んだモデルは、最初の質問が保存されるまで出し続け、ほかの会話には使わない", () => {
  render({ conversationId: null, models: MODELS });
  act(() => selection.setModelId("model-b"));
  render({ conversationId: "new", models: MODELS, lastModelId: undefined });
  expect(selection.modelId).toBe("model-b");
  render({ conversationId: "new", models: MODELS, lastModelId: "model-b" });
  expect(selection.modelId).toBe("model-b");
  render({ conversationId: "other", models: MODELS, lastModelId: null });
  expect(selection.modelId).toBe("");
});

it.each([
  ["会話の無い画面", null],
  ["先に作った空の会話", "next"],
])("次の新しい会話（%s）は「既定」から始める", (_name, next) => {
  render({ conversationId: null, models: MODELS });
  act(() => selection.setModelId("model-b"));
  render({ conversationId: "new", models: MODELS, lastModelId: undefined });
  render({ conversationId: "new", models: MODELS, lastModelId: "model-b" });
  render({ conversationId: next, models: MODELS, lastModelId: undefined });
  expect(selection.modelId).toBe("");
});

it.each([
  ["会話の ID が決まる前", null],
  ["先に会話だけを作った後", "new"],
])("質問が保存される前（%s）に画面を作り直しても、選んだモデルを使う", (_name, conversationId) => {
  render({ conversationId: null, models: MODELS });
  act(() => selection.setModelId("model-b"));
  render({ conversationId, models: MODELS });
  act(() => root.unmount());
  root = createRoot(host);
  render({ conversationId, models: MODELS });
  expect(selection.modelId).toBe("model-b");
});

it.each([null, "new"])("質問を送らずに新しい会話を始めたら「既定」に戻る（次の会話: %s）", (next) => {
  render({ conversationId: null, models: MODELS });
  act(() => selection.setModelId("model-b"));
  act(() => clearChoice());
  render({ conversationId: next, models: MODELS });
  expect(selection.modelId).toBe("");
});

it("作業状態の壊れた値は受け付けない", () => {
  expect(isChatModelChoice(NO_CHAT_MODEL_CHOICE)).toBe(true);
  expect([null, "model-b", {}, { conversationId: "a", modelId: 1, carried: false }].some(isChatModelChoice)).toBe(false);
});

it("選んだモデルが使えなくなったら、切り替えずに選び直しを求める", () => {
  render({ conversationId: "a", models: [], lastModelId: "removed" });
  expect(selection).toMatchObject({ modelId: "removed", unavailable: true });
  expect(row()?.textContent).toContain("使えなくなりました");
  // 一覧を読めない間は判定しない（使えるかは backend が確かめる）。
  render({ conversationId: "a", models: undefined, lastModelId: "removed" });
  expect(selection).toMatchObject({ modelId: "removed", unavailable: false });
});
