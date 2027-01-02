import { describe, expect, it } from "vitest";

import { answerEvidenceData } from "../../src/agent-chat/answer-evidence";
import { structureAnswer, withoutFrameHeading, type StructuredBlock } from "../../src/agent-chat/answer-structure";

// #2328: Agent の回答を段落・節と「参考情報」に組み立てる（表示だけ。本文の文は変えない）。

const TITLES = { reference: "参考", referenceNote: "原文の説明" };

function evidence(references: { quote: string; chunk_ids: string[] }[], citationLines: string[] = []) {
  return answerEvidenceData({
    items: [
      { document_id: "d1", chunk_id: "c1", file_name: "文書 A.pdf", excerpt: "x", locator: { page_start: 3 }, cited: true },
      { document_id: "d2", chunk_id: "c2", file_name: "文書 B.pdf", excerpt: "y", locator: { section_path: ["第 1 章"] } },
    ],
    markers: [{ text: "【証拠 ID: c1】", chunk_ids: ["c1"] }],
    references,
    citation_lines: citationLines,
  });
}

function withoutRaw<T extends { raw?: string }>(value: T): Omit<T, "raw"> {
  const copy: T = { ...value };
  delete copy.raw;
  return copy;
}

function shape(blocks: StructuredBlock[] | null) {
  return blocks?.map((block) =>
    block.kind === "section" ? { ...block, entries: block.entries.map(withoutRaw) } : withoutRaw(block)
  );
}

const REFERENCE = [{ quote: "申請は 30 日前までに行う。", chunk_ids: ["c1"] }];

describe("answerEvidenceData", () => {
  it("根拠の行の場所は頁、無ければ節", () => {
    const data = evidence([]);
    expect(data.entries.map((entry) => entry.citationLocation)).toEqual(["p.3", "第 1 章"]);
    expect(data.entries[0].item).toMatchObject({ fileName: "文書 A.pdf", usedInAnswer: true });
  });
});

describe("structureAnswer", () => {
  const answer = [
    "答えは次のとおりです。",
    "",
    "- 申請は 30 日前までに行います【証拠 ID: c1】。",
    "- 承認は部署が行います。",
    "",
    "**根拠**",
    "",
    "- 文書 A.pdf p.3",
  ].join("\n");

  it("本文は段落・節のまま、根拠の原文を「参考情報」の節に出し、結び付いた出典の行を除く", () => {
    expect(shape(structureAnswer(answer, evidence(REFERENCE, ["- 文書 A.pdf p.3"]), TITLES))).toEqual([
      { kind: "paragraph", key: "b0", text: "答えは次のとおりです。", chunkIds: [] },
      {
        kind: "section",
        key: "b1",
        title: null,
        ordered: false,
        entries: [
          { key: "b1-0", text: "申請は 30 日前までに行います。", chunkIds: [] },
          { key: "b1-1", text: "承認は部署が行います。", chunkIds: [] },
        ],
      },
      {
        kind: "section",
        key: "reference",
        title: "参考",
        ordered: false,
        entries: [
          { key: "reference-note", text: "原文の説明", chunkIds: [], muted: true, plain: true, uiText: true },
          { key: "reference-0", text: "「申請は 30 日前までに行う。」", chunkIds: ["c1"], plain: true },
        ],
      },
    ]);
  });

  it("根拠を 1 つも結び付けられなければ null（Markdown のまま）", () => {
    expect(structureAnswer(answer, evidence([]), TITLES)).toBeNull();
    expect(structureAnswer(answer, null, TITLES)).toBeNull();
  });

  // #7331
  it("出典の列がある表の行は除かない", () => {
    const row = "| 期限 | 30 日 | 文書 A.pdf p.3 |";
    const table = ["| 項目 | 値 | 出典 |", "| --- | --- | --- |", row, "| 担当 | 総務 | 文書 A.pdf p.3 |"].join("\n");
    const blocks = structureAnswer(`${table}\n\n出典：文書 A.pdf p.3`, evidence(REFERENCE, [row, "出典：文書 A.pdf p.3"]), TITLES);
    expect(blocks?.[0]).toMatchObject({ kind: "markdown", raw: table });
    expect(blocks).toHaveLength(2);
  });

  it("出典の行の後ろに本文が続く見出しは残す", () => {
    const withBody = "答えです。\n\n**根拠**\n\n- 文書 A.pdf p.3\n\n**補足**\n\n期限があります。";
    const blocks = structureAnswer(withBody, evidence(REFERENCE, ["- 文書 A.pdf p.3"]), TITLES);
    const titles = blocks?.filter((block) => block.kind === "section").map((block) => (block.kind === "section" ? block.title : null));
    expect(titles).toEqual(["補足", "参考"]);
  });
});

// #4061: 回答の末尾の区切り線・箇条書きを段落の文にしない。
describe("structureAnswer の区切り線と箇条書き", () => {
  const TAIL = "---\n**根拠**\n- 文書 A.pdf ／ 第 3 条、p.1";
  const answer = ["期限は 30 日です。", "", "| 区分 | 期限 |", "|---|---|", "| 一般 | 30 日 |", "", TAIL].join("\n");
  const kinds = (text: string) =>
    structureAnswer(text, evidence(REFERENCE), TITLES)
      ?.filter((block) => block.key !== "reference")
      .map((block) => (block.kind === "section" ? `section:${block.title ?? ""}` : block.kind));

  it("区切り線・太字・箇条書きの混ざる回答の末尾は、段落の文ではなく Markdown の塊", () => {
    const blocks = structureAnswer(answer, evidence(REFERENCE), TITLES)?.filter((block) => block.key !== "reference");
    expect(shape(blocks ?? null)).toEqual([
      { kind: "paragraph", key: "b0", text: "期限は 30 日です。", chunkIds: [] },
      { kind: "markdown", key: "b1", text: "| 区分 | 期限 |\n|---|---|\n| 一般 | 30 日 |", chunkIds: [] },
      { kind: "markdown", key: "b2", text: TAIL, chunkIds: [] },
    ]);
  });

  it("区切り線だけの塊と、段落の直後に空行なしで続く箇条書きも Markdown の塊", () => {
    expect(kinds("期限は 30 日です。\n\n***\n\n以上です。")).toEqual(["paragraph", "markdown", "paragraph"]);
    expect(kinds("期限は 30 日です。\n\n対象は次のとおりです。\n- 一般社員\n- 課長以上")).toEqual(["paragraph", "markdown"]);
    expect(kinds("期限は 30 日です。\n\n- 一般社員\n- 課長以上")).toEqual(["paragraph", "section:"]);
    expect(kinds("期限は 30 日です。\n\n**対象**\n- 一般社員")).toEqual(["paragraph", "section:対象"]);
    // `・` は Markdown の箇条書きではない（段落の文のまま）。
    expect(kinds("期限は 30 日です。\n\n対象:\n・一般社員")).toEqual(["paragraph", "paragraph"]);
  });
});

describe("withoutFrameHeading", () => {
  // #4061: LLM が本文を「## 回答」で始めると、枠の見出し「回答」と二重に出る。
  it("本文の先頭の見出しが枠の見出しと同じなら、その行と続く空行を除く", () => {
    expect(withoutFrameHeading("\n\n## 回答\n\n上限は 12,000 円です。\n\n### 根拠\n- 文書 A.pdf", "回答")).toBe(
      "上限は 12,000 円です。\n\n### 根拠\n- 文書 A.pdf"
    );
    expect(withoutFrameHeading("**回答**\n上限は 12,000 円です。", "回答")).toBe("上限は 12,000 円です。");
  });

  it("文言の違う見出し・途中の見出し・見出しでない先頭の文は残す", () => {
    expect(withoutFrameHeading("## 回答の要約\n本文", "回答")).toBe("## 回答の要約\n本文");
    expect(withoutFrameHeading("本文\n\n## 回答\n続き", "回答")).toBe("本文\n\n## 回答\n続き");
    expect(withoutFrameHeading("回答は次のとおりです。", "回答")).toBe("回答は次のとおりです。");
  });
});

// #7758: RAG の回答の「根拠：」の行を、同じ位置の押せる行にする。
describe("structureAnswer（RAG の回答の根拠の行）", () => {
  const A = "根拠：文書 A.pdf p.3";
  const B = "根拠：文書 B.pdf p.1";

  function ragEvidence(passages: Record<string, unknown>[], items?: Record<string, unknown>[]) {
    return answerEvidenceData({
      items: items ?? [
        { document_id: "d1", chunk_id: "a1", file_name: "文書 A.pdf", excerpt: "x", locator: { page_start: 3 }, cited: true },
        { document_id: "d1", chunk_id: "a2", file_name: "文書 A.pdf", excerpt: "y", locator: { page_start: 3 }, cited: true },
        { document_id: "d2", chunk_id: "b1", file_name: "文書 B.pdf", excerpt: "z", locator: { page_start: 1 }, cited: true },
      ],
      markers: [],
      references: [],
      passages,
      citation_lines: [...new Set(passages.map((item) => item.text))],
    });
  }

  /** 段落・項目の文と、その下の根拠の行（行の文字と、開く根拠の位置）。 */
  function outline(blocks: StructuredBlock[] | null) {
    const cited = (item: { text: string; citations?: { line: string; targets: { index: number; position: { kind: string } }[] }[] }) => [
      item.text,
      ...(item.citations ?? []).map((line) => `${line.line} → ${line.targets.map((target) => `${target.index}:${target.position.kind}`).join(",")}`),
    ];
    return blocks?.map((block) => (block.kind === "section" ? { title: block.title, entries: block.entries.map(cited) } : cited(block)));
  }

  it("行の直前の段落・項目に付け、同じ文字の行は出る順の根拠に結ぶ", () => {
    const answer = ["要約です。", A, "", "資料により確認できた事項", "", "・項目 1。", A, "・項目 2。", B, "・項目 3。"].join("\n");
    const data = ragEvidence([
      { text: A, chunk_ids: ["a1"] },
      { text: A, chunk_ids: ["a2", "b1"], unresolved_chunk_ids: ["b1"] },
      { text: B, chunk_ids: ["b1"], unresolved_chunk_ids: ["b1"] },
    ]);
    const blocks = structureAnswer(answer, data, TITLES);
    expect(outline(blocks)).toEqual([
      ["要約です。", `${A} → 0:exact`],
      { title: "資料により確認できた事項", entries: [["項目 1。", `${A} → 1:exact,2:unresolved`], ["項目 2。", `${B} → 2:unresolved`], ["項目 3。"]] },
    ]);
    const keys = blocks?.flatMap((block) => [block.key, ...(block.kind === "section" ? block.entries.map((entry) => entry.key) : [])]);
    expect(new Set(keys).size).toBe(keys?.length);
  });

  it("番号の箇条書きは、根拠の行をはさんでも 1 つの続き番号にする", () => {
    const answer = ["操作手順（合成の画面）", "", "1. 開く。", A, "2. 保存する。", B].join("\n");
    const blocks = structureAnswer(answer, ragEvidence([{ text: A, chunk_ids: ["a1"] }, { text: B, chunk_ids: ["b1"] }]), TITLES);
    expect(blocks?.[0]).toMatchObject({ kind: "section", ordered: true });
    expect(outline(blocks)).toEqual([
      { title: "操作手順（合成の画面）", entries: [["開く。", `${A} → 0:exact`], ["保存する。", `${B} → 2:exact`]] },
    ]);
  });

  it("見られない根拠だけを指す行は、名前を含むので出さない", () => {
    const data = ragEvidence([{ text: A, chunk_ids: ["a1"] }, { text: "根拠：見られない.pdf p.1", chunk_ids: [] }]);
    const blocks = structureAnswer(["一。", A, "二。", "根拠：見られない.pdf p.1"].join("\n"), data, TITLES);
    expect(outline(blocks)).toEqual([["一。", `${A} → 0:exact`], ["二。"]]);
  });

  it("組の無い以前の回答は、RAG 検索と同じくファイル名と頁で探し、決まらなければ位置未確定にする", () => {
    const blocks = structureAnswer(["一。", A, "二。", B, "三。", "根拠：無い文書.pdf p.1"].join("\n"), ragEvidence([]), TITLES);
    expect(outline(blocks)).toEqual([
      ["一。", `${A} → 0:unresolved`],
      ["二。", `${B} → 2:exact`],
      // 当たる根拠の無い行は、押せない文字のまま残す。
      ["三。\n根拠：無い文書.pdf p.1"],
    ]);
  });

  it("押せる行が無ければ null。コードの囲みは空行があっても分けず、中の行も変えない", () => {
    expect(structureAnswer("本文だけ。", ragEvidence([]), TITLES)).toBeNull();
    const code = ["```", "a = 1", "", A, "```"].join("\n");
    expect(outline(structureAnswer(`${code}\n${B}`, ragEvidence([]), TITLES))).toEqual([[code, `${B} → 2:exact`]]);
  });
});
