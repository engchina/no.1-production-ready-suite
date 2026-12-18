"""附表の PDF の文字から回答に使った行までを追う（#5801）。"""

from __future__ import annotations

import re
from typing import Any, cast

import pytest
from rag_engine.adapters import oci
from rag_engine.generation.full_answer_wire import FullAnswerWire

from app.config import Settings
from app.rag.ingestion import IngestionPipeline
from app.rag.ingestion_quality import build_ingestion_quality_report
from app.rag.pdf_backend import open_source
from app.schemas.extraction import StructuredExtraction
from app.schemas.search import RetrievedChunk, SearchRequest
from tests.fixtures.synthetic_pdf import SyntheticPdf
from tests.test_answer_engine import _fake_llm
from tests.test_cross_references import FakeGenAi, ReferenceOracle, _engine

HEADER = "| 区分 | 比率 |"
ROWS = ("| 甲 | 25% |", "| 乙 | 75% |")


def _extraction(has_table: bool) -> StructuredExtraction:
    # PDF の文字層に見出しと罫線を明記し、表の所属と頁を抽出結果に直書きしない。
    doc = SyntheticPdf()
    pages = [["# 第1章 総則", "区分ごとの配分は附表1を参照する。"]]
    if has_table:
        pages.extend(
            [
                ["# 附表1 配分", HEADER, "| --- | --- |", ROWS[0]],
                [HEADER, "| --- | --- |", ROWS[1]],
            ]
        )
    for lines in pages:
        page = doc.page()
        for i, line in enumerate(lines):
            page.text(52, 62 + 28 * i, line, font="japan")
    with open_source(doc.to_bytes()) as source:
        text = "\n".join(
            f"--- page {p + 1} ---\n" + "\n".join(line.text for line in source.text_lines(p))
            for p in range(source.page_count)
        )
    return StructuredExtraction(raw_text=text)


async def _published(has_table: bool) -> list[RetrievedChunk]:
    extraction = _extraction(has_table)
    tables = [e for e in extraction.elements if e.kind == "table"]
    if has_table:
        assert [e.page_number for e in tables] == [2, 3]
        assert tables[0].metadata["table_id"] == tables[1].metadata["table_id"]
    stub = cast(Any, object())
    pipeline = IngestionPipeline(
        vlm=stub,
        genai=stub,
        oracle=stub,
        object_storage=stub,
        settings=Settings(rag_chunking_strategy="structure_aware"),
    )
    chunks = await pipeline._build_chunks_for_extraction(
        trace_id="trace-5801",
        extraction=extraction,
        quality_report=build_ingestion_quality_report(extraction),
        parser_profile="unstructured",
        source_name="synthetic.pdf",
    )
    return [
        RetrievedChunk(
            document_id="doc-1",
            chunk_id=f"doc-1:cs-1:{c.index}",
            text=c.text,
            score=0.9,
            file_name="synthetic.pdf",
            metadata={**c.metadata, "chunk_set_id": "cs-1"},
        )
        for c in chunks
    ]


class AppendixOracle(ReferenceOracle):
    """同じ配信版の先頭の本文だけを共通の文脈として返す。"""

    async def retrieval_document_first_chunk(
        self, filters: dict[str, str], *, document_id: str, chunk_set_id: str
    ) -> RetrievedChunk | None:
        first = self.sections[0]
        assert (document_id, chunk_set_id) == (first.document_id, first.metadata["chunk_set_id"])
        return first


@pytest.mark.parametrize("mode", ["fixed", "reference", "missing"])
async def test_pdf_appendix(monkeypatch: pytest.MonkeyPatch, mode: str) -> None:
    """全件を渡す対照と本文だけがヒットする検索を比べ、表自体の欠落も区別する。"""
    chunks = await _published(mode != "missing")
    prompts: list[str] = []

    def answer(system: str, prompt: str, settings: Any, schema: type, **options: Any) -> Any:
        if not issubclass(schema, FullAnswerWire):
            return _fake_llm(system, prompt, settings, schema, **options)
        prompts.append(prompt)
        # モデルだけを代替し、入力に実在する比率の行と引用単位をそのまま返す。
        lines = re.findall(r"(?m)^\d+\| \[([A-Z]\d+\.\d+)\] (.*)$", prompt)
        found = [f"{text}[{uid}]" for uid, text in lines if "%" in text]
        return FullAnswerWire(
            answer_body="\n\n".join(found) or "比率を確認できません。",
            response_kind="answered" if found else "insufficient_evidence",
            confidence="high",
        )

    monkeypatch.setattr(oci, "parse_text_response", answer)
    oracle = AppendixOracle(chunks if mode == "fixed" else chunks[:1], chunks)
    engine = _engine(
        oracle,
        FakeGenAi({"配分": 0.95, HEADER: 0.9}),
        rag_section_expansion_enabled=False,
        rag_reference_expansion_enabled=mode != "fixed",
    )
    result = await engine.run(SearchRequest(query="各区分の配分をすべて教えてください。"))
    assert prompts
    cited = (result.evaluation_input or {})["cited_evidence"]
    if mode != "fixed":
        expansion = result.diagnostics["reference_expansion"]
        search = expansion["searches"][0]
        if mode == "missing":
            assert "unresolved_section" in search["stop_reasons"]
            assert expansion["added_count"] == 0
            assert "確認できません" in result.answer
            assert not cited
            return
        assert oracle.reference_calls[0]["chunk_set_id"] == "cs-1"
        selected = search["sources"][0]["selected_dependency_chunk_ids"]
        assert {c.chunk_id for c in chunks if HEADER in c.text} <= set(selected)
        assert {c["section_path"] for c in expansion["chunks"]} == {"附表1 配分"}
    # 候補一覧だけでは成功とせず、実際の生成入力と出典の対応を確かめる。
    assert prompts[-1].count(HEADER) >= 2
    assert all(row in prompts[-1] for row in ROWS)
    assert {(item["page"], item["visible_evidence"]) for item in cited} == {
        ("2", ROWS[0]),
        ("3", ROWS[1]),
    }
    assert "25%" in result.answer and "75%" in result.answer
