// @vitest-environment happy-dom
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { RunAnswerText } from "../../src/agent-chat/AnswerEvidenceView";
import { ragAnswerView, runAnswerEvidence } from "../../src/agent-chat/answer-evidence";
import type { Artifact } from "../../src/agent-chat/api";

// #7758: RAG の回答をそのまま出した回答は RAG 検索の部品で描き、「根拠：」の行を、RAG が決めた根拠を開く行にする。
const A = "根拠：文書 A.pdf p.3";
const B = "根拠：文書 B.pdf p.1";
const FORMAT = { citation_prefix: "根拠：", item_bullet: "・", rules_section: "資料により確認できた事項" };

function evidence(passages: Record<string, unknown>[], { chunks = ["a1", "a2", "b1"], format = FORMAT as Record<string, string> | undefined } = {}) {
  const items = chunks.map((chunk) => ({
    document_id: chunk[0],
    chunk_id: chunk,
    file_name: chunk.startsWith("a") ? "文書 A.pdf" : "文書 B.pdf",
    excerpt: `${chunk} の原文`,
    locator: { page_start: 3 },
    cited: true,
  }));
  const content = { items, markers: [], references: [], passages, citation_lines: [], ...(format ? { answer_format: format } : {}) };
  return runAnswerEvidence([{ id: "e", kind: "answer_evidence", name: "回答の根拠", content, created_at: "" } as unknown as Artifact]);
}

function view(lines: string[], data: ReturnType<typeof evidence>) {
  if (!data?.rag) throw new Error("RAG の回答の記録がありません");
  const { text, citations } = ragAnswerView(lines.join("\n"), data.rag, data.entries);
  const numbers = (key: string) =>
    Object.fromEntries(citations.flatMap((item) => ((item.metadata[key] as number[]).length ? [[item.chunk_id, item.metadata[key]]] : [])));
  return { text, exact: numbers("answer_citation_lines"), unresolved: numbers("answer_citation_candidate_lines") };
}

describe("ragAnswerView", () => {
  it("同じ文字の行を、出る順の根拠に結ぶ。保存していない根拠の行は、別の行の根拠に結ばない", () => {
    const data = evidence([
      { text: A },
      { text: A, chunk_ids: ["a2", "b1"], unresolved_chunk_ids: ["b1"] },
      { text: B, chunk_ids: ["b1"] },
    ]);
    const lines = ["一。", A, "二。", A, "三。", B, "四。", A];
    expect(view(lines, data)).toEqual({ text: lines.join("\n"), exact: { a2: [2], b1: [3] }, unresolved: { b1: [2] } });
  });

  it("見られない根拠だけを指す行を除き、残った行の番号を付け直す。根拠が 1 つも見られなくても除く", () => {
    const passages = [{ text: B, chunk_ids: [] }, { text: A, chunk_ids: ["a1"] }];
    expect(view(["一。", B, "二。", A], evidence(passages))).toEqual({ text: `一。\n二。\n${A}`, exact: { a1: [1] }, unresolved: {} });
    expect(view(["一。", B], evidence([passages[0]], { chunks: [] })).text).toBe("一。");
    expect(evidence([{ text: B }], { chunks: [] })).toBeNull();
  });
});

describe("RunAnswerText（RAG の回答）", () => {
  function show(lines: string[], data: ReturnType<typeof evidence>) {
    const body = document.createElement("div");
    body.innerHTML = renderToStaticMarkup(<RunAnswerText runId="run-1" text={lines.join("\n")} evidence={data} testId="answer" />);
    return body;
  }
  const links = (body: HTMLElement) => body.querySelectorAll('[data-testid="answer-citation-link"]');

  it("コードの字下げ・入れ子の箇条書き・続きの番号を変えない", () => {
    const body = show(
      ["```", "if x:", "    return 1", "", A, "```", A, "", "- 親", "  - 子", A, "", "2. 保存する。", A],
      evidence([{ text: A }, { text: A, chunk_ids: ["a1"] }])
    );
    expect(body.querySelectorAll("pre")).toHaveLength(1);
    expect(body.querySelector("code")?.textContent).toContain(`if x:\n    return 1\n\n${A}`);
    expect(body.querySelector("ul ul")?.textContent).toContain("子");
    expect(body.querySelector("ol")?.getAttribute("start")).toBe("2");
    // 組のある 1 行だけが押せる。残りの行はファイル名と頁で探さず、文字のまま出す。
    expect(links(body)).toHaveLength(1);
    expect(body.textContent?.split(A)).toHaveLength(5);
  });

  it.each([
    ["空行の後", ["- 親", "", "   - 子 1", "   - 子 2", "   - 子 3"]],
    ["根拠の行の後", ["- 親", A, "  - 子 1", "  - 子 2", "  - 子 3"]],
  ])("字下げした箇条書きが%sに始まっても、並びの項目のまま出す", (_name, lines) => {
    const lists = [...show([...lines, A], evidence([{ text: A, chunk_ids: ["a1"] }])).querySelectorAll("ul")];
    expect(lists.map((list) => list.children.length)).toContain(3);
    expect(lists.some((list) => list.querySelector("ul"))).toBe(false);
  });

  it("Agent が書いた回答（書式の記録なし）は、「根拠：」の行があっても Markdown のまま描く", () => {
    const body = show(["一。", A], evidence([], { format: undefined }));
    expect(links(body)).toHaveLength(0);
    expect(body.textContent).toContain(A);
  });
});
