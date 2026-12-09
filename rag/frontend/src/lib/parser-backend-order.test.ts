import { describe, expect, it } from "vitest";

import { PARSER_VALUES } from "@/components/documents/DocumentProcessingConfigPanel.values";
import { SERVICE_PROFILE_ORDER } from "@/components/settings/ServicesManagementClient";

import { PARSER_BACKEND_ORDER, sortParserBackends } from "./parser-backend-order";

describe("文書解析エンジンの並び", () => {
  it("外部 GPU の Dots.OCR は CPU のエンジンの後ろ", () => {
    expect(PARSER_BACKEND_ORDER.at(-1)).toBe("dots_ocr");
  });

  it("処理レシピの選択肢も同じ正本の順", () => {
    expect([...PARSER_VALUES]).toEqual([...PARSER_BACKEND_ORDER]);
  });

  it("サービス管理の節も CPU → GPU", () => {
    expect(SERVICE_PROFILE_ORDER).toEqual(["cpu", "gpu"]);
  });

  it("画面のカードの並びを正本の順にそろえ、知らないエンジンは後ろに残す", () => {
    expect(
      sortParserBackends([
        "dots_ocr",
        "local",
        "docling",
        "xml_tree_json",
        "unstructured",
        "structured_records_jsonl",
      ])
    ).toEqual([
      "docling",
      "unstructured",
      "structured_records_jsonl",
      "xml_tree_json",
      "dots_ocr",
      "local",
    ]);
  });
});
