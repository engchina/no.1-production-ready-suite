import { describe, expect, it } from "vitest";

import type { RetrievedChunk } from "../../src/rag-screens/lib/api";
import {
  citationEvidenceItem,
  variantIdFromChunkId,
} from "../../src/rag-screens/search/CitationCard";

describe("variantIdFromChunkId", () => {
  it("document:chunk_set:index 形式から chunk_set(variant)id を取り出す", () => {
    expect(variantIdFromChunkId("doc-1:cs_abc123:0")).toBe("cs_abc123");
  });

  it("chunk_set タグの無い document:index は variant 無し(null)", () => {
    expect(variantIdFromChunkId("doc-1:7")).toBeNull();
  });
});

describe("citationEvidenceItem", () => {
  it("個人用の資料の印を、原文のパネルでも畳まれない文書名の横に出す", () => {
    const chunk = { document_id: "d", chunk_id: "d:0", text: "根拠", score: 0.9, rerank_score: null, file_name: "a.txt", category_name: null, metadata: {} } satisfies RetrievedChunk;
    expect(citationEvidenceItem({ ...chunk, metadata: { personal: true } }).routeBadges).toEqual(["個人用"]);
    expect(citationEvidenceItem(chunk).routeBadges).toEqual([]);
  });

  // 共通の根拠のカード（#2328）に渡すデータの契約。見た目は platform の EvidenceCard のテストで確かめる。
  it("引用の印・経路・頁のチップ・レシピ・分類・原典を写す", () => {
    const item = citationEvidenceItem({
      document_id: "doc-1",
      chunk_id: "doc-1:cs_a:3",
      text: "根拠",
      score: 0.91,
      rerank_score: 0.42,
      file_name: null,
      category_name: "分類 A",
      metadata: {
        evidence_model_used: true,
        evidence_answer_use: "reference",
        vector_rank: 1,
        keyword_rank: 2,
        page_start: 3,
        recipe_slot_no: 2,
        document_superseded: true,
        xml_tree_source_url: "https://example.com/a",
      },
    } satisfies RetrievedChunk);
    expect(item).toMatchObject({
      key: "doc-1:cs_a:3",
      fileName: "doc-1",
      usedInAnswer: true,
      answerUse: "reference",
      superseded: true,
      score: 0.91,
      rerankScore: 0.42,
      sourceUrl: "https://example.com/a",
    });
    expect(item.routeBadges).toEqual(["Vector #1", "Keyword #2"]);
    expect(item.chips).toEqual([{ id: "page", label: "ページ", value: "p.3" }]);
    expect(item.tags?.map((tag) => [tag.id, tag.tone ?? "neutral"])).toEqual([
      ["recipe", "neutral"],
      ["category", "info"],
    ]);
  });
});

describe("citationEvidenceItem の Wiki の検索の経路の印（issue 5831）", () => {
  const badges = (metadata: RetrievedChunk["metadata"]) =>
    citationEvidenceItem({
      document_id: "d",
      chunk_id: "c",
      text: "原文",
      score: 0,
      rerank_score: null,
      file_name: "合成.md",
      category_name: null,
      metadata,
    }).routeBadges;

  it("Wiki の起点は Wiki のベクトル検索の順位を出す", () => {
    expect(badges({ wiki_source: true, wiki_origin: "root", wiki_rank: 2, rerank_rank: 1 })).toEqual([
      "Wiki #2",
      "Rerank #1",
    ]);
  });

  it.each(["dependency", "link"])("関係を辿った先（%s）は順位の無い「Wiki 関連」を出す", (origin) => {
    expect(badges({ wiki_source: true, wiki_origin: origin })).toEqual(["Wiki 関連"]);
    // 辿った先に順位は無い（値があっても出さない）。
    expect(badges({ wiki_origin: origin, wiki_rank: 4, rerank_rank: 3 })).toEqual(["Wiki 関連", "Rerank #3"]);
  });

  it("通常検索と Wiki の両方で見つけた原文は、ベクトル・全文・Wiki・Rerank の順に並べる", () => {
    expect(
      badges({ vector_rank: 3, keyword_rank: 1, wiki_source: true, wiki_origin: "root", wiki_rank: 2, rerank_rank: 1 })
    ).toEqual(["Vector #3", "Keyword #1", "Wiki #2", "Rerank #1"]);
    expect(badges({ vector_rank: 3, wiki_origin: "link", rerank_rank: 2 })).toEqual([
      "Vector #3",
      "Wiki 関連",
      "Rerank #2",
    ]);
  });

  it("Wiki の印が無い・順位の無い起点・知らない由来には出さない", () => {
    expect(badges({ vector_rank: 1 })).toEqual(["Vector #1"]);
    expect(badges({ wiki_origin: "root" })).toEqual([]);
    expect(badges({ wiki_origin: "other", wiki_rank: 1 })).toEqual([]);
  });
});

describe("citationEvidenceItem の章節・内容種別のチップ（issue 5303）", () => {
  const chunk = (metadata: RetrievedChunk["metadata"]): RetrievedChunk => ({
    document_id: "d",
    chunk_id: "c",
    text: "原文",
    score: 1,
    rerank_score: null,
    file_name: "合成の表.xlsx",
    category_name: null,
    metadata,
  });

  it("表の行は「表の行」と章節 1 つだけを出し、文脈ヘッダ・分割方針を出さない", () => {
    const item = citationEvidenceItem(
      chunk({
        content_kind: "record",
        section_title: "シート A",
        section_path: "シート A",
        chunk_profile: "structure_v1",
        context_header: "合成の表.xlsx > シート A",
        context_header_enabled: true,
        recipe_slot_no: 1,
      })
    );
    expect(item.chips).toEqual([
      { id: "content_kind", label: "内容種別", value: "表の行" },
      { id: "section_path", label: "見出しの階層", value: "シート A" },
    ]);
    expect(item.tags?.map((tag) => tag.id)).toEqual(["recipe"]);
  });

  it.each([true, false, undefined])("文脈ヘッダ（状態 %s）は根拠のカードに出さない", (enabled) => {
    const item = citationEvidenceItem(
      chunk({ context_header: "文書 A > 節 A", ...(enabled === undefined ? {} : { context_header_enabled: enabled }) })
    );
    expect(item.chips).toEqual([]);
  });
});

it("Graph で選んだ原文と自動で取得した原文を区別し、未知の値は表示しない", () => {
  const source = (graph_origin: string) => citationEvidenceItem({
    document_id: "d", chunk_id: "c", text: "原文", score: 1,
    file_name: null, category_name: null, rerank_score: null, metadata: { graph_origin },
  }).tags?.find((tag) => tag.id === "graph")?.value;
  expect(source("selected")).toBe("Graph で選択");
  expect(source("retrieved")).toBe("Graph 検索");
  expect(source("unknown")).toBeUndefined();
});

it("Wiki で選んだ原文・文書の先頭・追加で検索した原文を区別し、未知の値は表示しない（issue 7056）", () => {
  const source = (wiki_handoff_origin: string) => citationEvidenceItem({
    document_id: "d", chunk_id: "c", text: "原文", score: 1,
    file_name: null, category_name: null, rerank_score: null, metadata: { wiki_handoff_origin },
  }).tags?.find((tag) => tag.id === "wiki_handoff")?.value;
  expect(source("selected")).toBe("選んだ原文");
  expect(source("document_head")).toBe("文書の先頭");
  expect(source("additional")).toBe("追加で検索");
  expect(source("unknown")).toBeUndefined();
});
