// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  ChatAnswer,
  ChatGuardrailNotice,
  ChatPendingTurn,
  ChatTurn,
  createOptimisticChatMessage,
  DEFAULT_CHAT_GUARDRAIL_NOTICE_LABELS,
  GUARDRAIL_BLOCKED_CODE,
  isGuardrailBlockedError,
  withOptimisticChatStatus,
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
  host.remove();
});

describe("ChatTurn / ChatAnswer", () => {
  it("1 往復は article に質問の吹き出しと回答の入れ物を並べる", () => {
    act(() =>
      root.render(
        <ChatTurn question="売上は？" testId="turn">
          <ChatAnswer live id="message-1" testId="answer">
            <p>回答</p>
          </ChatAnswer>
        </ChatTurn>
      )
    );
    const turn = host.querySelector('[data-testid="turn"]')!;
    expect(turn.tagName).toBe("ARTICLE");
    expect(turn.querySelector('[data-status="sent"]')!.textContent).toBe("売上は？");
    const answer = host.querySelector('[data-testid="answer"]')!;
    expect(answer.id).toBe("message-1");
    expect(answer.getAttribute("aria-live")).toBe("polite");
    expect(answer.className).toContain("border-border");
    expect(answer.textContent).toBe("回答");
  });

  it("live を渡さない回答の入れ物は読み上げの領域を持たない", () => {
    act(() => root.render(<ChatAnswer testId="answer">回答</ChatAnswer>));
    expect(host.querySelector('[data-testid="answer"]')!.hasAttribute("aria-live")).toBe(false);
  });
});

describe("ChatPendingTurn", () => {
  const sending = createOptimisticChatMessage("在庫は？", 1000);

  it("送信中は質問と独立した処理の段階を出す", () => {
    act(() =>
      root.render(
        <ChatPendingTurn
          message={sending}
          failedLabel="送信できませんでした"
          progress={<p data-testid="progress">質問を送信しています</p>}
          failure={<p data-testid="failure">失敗</p>}
          testId="pending"
        />
      )
    );
    expect(host.querySelector('[data-status="sending"]')!.textContent).toBe("在庫は？");
    expect(host.querySelector('[data-testid="progress"]')!.closest("[data-chat-answer-card]")).toBeNull();
    expect(host.querySelector('[data-testid="failure"]')).toBeNull();
  });

  it("送れなかったら質問を残したまま、状態の文と原因・再送信を出す", () => {
    act(() =>
      root.render(
        <ChatPendingTurn
          message={withOptimisticChatStatus(sending, "failed")}
          failedLabel="送信できませんでした"
          progress={<p data-testid="progress">質問を送信しています</p>}
          failure={<p data-testid="failure">失敗</p>}
        />
      )
    );
    const question = host.querySelector('[data-status="failed"]')!;
    expect(question.textContent).toContain("在庫は？");
    expect(question.textContent).toContain("送信できませんでした");
    expect(host.querySelector('[data-testid="failure"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="progress"]')).toBeNull();
  });
});

describe("安全チェックが止めた質問（#5191）", () => {
  const sending = createOptimisticChatMessage("合成の質問", 1000);

  it("送信の失敗と分け、状態の文と案内だけを出して再送信の失敗の面を出さない", () => {
    act(() =>
      root.render(
        <ChatPendingTurn
          message={withOptimisticChatStatus(sending, "blocked")}
          failedLabel="送信できませんでした"
          progress={<p data-testid="progress">質問を送信しています</p>}
          failure={<p data-testid="failure">失敗</p>}
          blocked={<ChatGuardrailNotice message="安全チェックにより処理を停止しました。 合成の理由。" testId="notice" />}
        />
      )
    );
    const question = host.querySelector('[data-status="blocked"]')!;
    expect(question.textContent).toContain("合成の質問");
    expect(question.textContent).toContain(DEFAULT_CHAT_GUARDRAIL_NOTICE_LABELS.status);
    expect(question.textContent).not.toContain("送信できませんでした");
    expect(host.querySelector('[data-testid="failure"]')).toBeNull();
    expect(host.querySelector('[data-testid="progress"]')).toBeNull();
    const notice = host.querySelector('[data-testid="notice"]')!;
    expect(notice.textContent).toContain("合成の理由。");
    expect(notice.textContent).toContain(DEFAULT_CHAT_GUARDRAIL_NOTICE_LABELS.guidance);
    expect(notice.querySelector('[role="alert"], [role="status"]')).not.toBeNull();
    expect(notice.querySelector("button")).toBeNull();
  });

  it("答えを止めたときは答えの書き換えを案内する（#5205）", () => {
    act(() => root.render(<ChatGuardrailNotice message="合成の理由。" subject="answer" testId="notice" />));
    const notice = host.querySelector('[data-testid="notice"]')!;
    expect(notice.textContent).toContain(DEFAULT_CHAT_GUARDRAIL_NOTICE_LABELS.answerGuidance);
    expect(notice.textContent).not.toContain(DEFAULT_CHAT_GUARDRAIL_NOTICE_LABELS.guidance);
  });

  it("個人情報しかないときは理由と書き換えの案内を一度ずつ出す", () => {
    const hint = "個人情報を除くと、質問が残りません。";
    act(() => root.render(<ChatGuardrailNotice message={hint} testId="notice" />));
    expect(host.querySelector('[data-testid="notice"]')!.textContent).toBe(hint + DEFAULT_CHAT_GUARDRAIL_NOTICE_LABELS.guidance);
  });

  it("理由の文が無ければ既定の理由を出す", () => {
    act(() => root.render(<ChatGuardrailNotice message="  " testId="notice" />));
    expect(host.querySelector('[data-testid="notice"]')!.textContent).toContain(
      DEFAULT_CHAT_GUARDRAIL_NOTICE_LABELS.fallback
    );
  });

  it("error code だけで判定する（説明の文は見ない）", () => {
    expect(GUARDRAIL_BLOCKED_CODE).toBe("GUARDRAIL_BLOCKED");
    expect(isGuardrailBlockedError({ errorCode: "GUARDRAIL_BLOCKED" })).toBe(true);
    expect(isGuardrailBlockedError({ errorCode: "REQUEST_VALIDATION_FAILED", message: "安全チェック" })).toBe(false);
    expect(isGuardrailBlockedError(new Error("GUARDRAIL_BLOCKED"))).toBe(false);
    expect(isGuardrailBlockedError(null)).toBe(false);
  });
});

describe("ChatTurn の送った人（#1928）", () => {
  it("質問の吹き出しと、吹き出しの代わりの利用者の側の表示の上に送った人を出す", () => {
    act(() => {
      root.render(
        <>
          <ChatTurn question="質問" questionSender="管理者 が送信" testId="bubble" />
          <ChatTurn userContent={<p>答えた内容</p>} questionSender="管理者 が送信" testId="record" />
          <ChatTurn question="持ち主の質問" testId="owner" />
        </>
      );
    });
    for (const id of ["bubble", "record"]) {
      const turn = host.querySelector(`[data-testid="${id}"]`);
      const sender = turn?.querySelector("[data-chat-sender]");
      expect(sender?.textContent).toBe("管理者 が送信");
    }
    expect(host.querySelector('[data-testid="owner"] [data-chat-sender]')).toBeNull();
  });
});


it("進度は回答カードと同じ往復で上下に並び、回答の枠に入れない", () => {
  act(() => root.render(<ChatAnswer progress={<section data-testid="progress">合成の処理</section>} testId="answer">合成の回答</ChatAnswer>));
  const answer = host.querySelector('[data-testid="answer"]')!;
  const progress = host.querySelector('[data-testid="progress"]')!;
  expect(answer.contains(progress)).toBe(false);
  expect(progress.parentElement).toBe(answer.parentElement);
  expect(progress.nextElementSibling).toBe(answer);
});
