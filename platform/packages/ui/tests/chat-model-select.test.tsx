// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it } from "vitest";

import { ChatModelSelect, useChatModelSelection, type ChatModelOption, type ChatModelSelection } from "../src";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const MODELS: ChatModelOption[] = [
  { model_id: "model-a", display_name: "モデル A" },
  { model_id: "model-b", display_name: "モデル B" },
];
let host: HTMLDivElement;
let root: Root;
let selection: ChatModelSelection;

function Harness(props: Parameters<typeof useChatModelSelection>[0]) {
  selection = useChatModelSelection(props);
  return <ChatModelSelect selection={selection} />;
}

const render = (props: Parameters<typeof useChatModelSelection>[0]) => act(() => root.render(<Harness {...props} />));
const row = () => host.querySelector('[data-testid="chat-model-row"]');

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

it("選べるモデルが 2 つ以上のときだけ出す", () => {
  render({ conversationId: null, models: undefined });
  expect(row()).toBeNull();
  render({ conversationId: null, models: MODELS.slice(0, 1) });
  expect(row()).toBeNull();
  render({ conversationId: null, models: MODELS });
  expect(row()?.textContent).toContain("既定");
  expect(selection.modelId).toBe("");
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

it("選んだモデルが使えなくなったら、切り替えずに選び直しを求める", () => {
  render({ conversationId: "a", models: [], lastModelId: "removed" });
  expect(selection).toMatchObject({ modelId: "removed", unavailable: true });
  expect(row()?.textContent).toContain("使えなくなりました");
  // 一覧を読めない間は判定しない（使えるかは backend が確かめる）。
  render({ conversationId: "a", models: undefined, lastModelId: "removed" });
  expect(selection).toMatchObject({ modelId: "removed", unavailable: false });
});
