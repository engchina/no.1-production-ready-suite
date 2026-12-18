"""選択後の全文背景、原文関連、版、重複、文書順位を合成入力で確認する。"""

import json
from collections.abc import Callable, Mapping, Sequence
from dataclasses import replace
from typing import Any

from rag_engine.dependencies import AnswerDependencies, bind_dependencies
from rag_engine.generation.answer_models import AnswerContext, AnswerRecord
from rag_engine.generation.batched_evidence import BatchReading, prepare_batched_evidence
from rag_engine.generation.document_background import (
    BACKGROUND_ONLY,
    FIRST_CHUNK,
    DocumentBackgroundReader,
    without_embedded_background,
)
from rag_engine.generation.document_inputs import (
    document_key,
    document_priority,
    order_document_spans,
    with_first_chunks,
)
from rag_engine.generation.grounded import format_functions, generation_unit_catalog, tag_spans
from rag_engine.knowledge.document_metadata import (
    extract_first_page_context,
    normalize_first_page_context,
)
from rag_engine.models.storage import StoredChunk
from rag_engine.retrieval.evidence_selection import evidence_spans
from rag_engine.retrieval.metadata_context import document_context_key
from tests.test_batched_evidence import body, config, finding


def record() -> AnswerRecord:
    return AnswerRecord(
        id="selected",
        engine="native",
        engine_label="Native",
        category="Chunk",
        source="a.pdf",
        source_run_id="run",
        page=3,
        seq_no=3,
        text="選択した本文。",
        chunk_uid="selected",
        chunk_id="selected",
        metadata={"document_id": "document-a", "chunk_set_id": "cs-a"},
    )


def page(text: str, record_id: str = "r1") -> dict[str, object]:
    return extract_first_page_context(
        [dict(id=record_id, page=1, seq_no=1, text=text)], engine="native", analyzed_pages=[1], paginated=True
    )


def deps(reader: Callable[..., Sequence[Mapping[str, Any]]]) -> AnswerDependencies:
    return AnswerDependencies(
        search=lambda **kw: None,
        check_ready=lambda **kw: None,
        parse_text=lambda *args, **kw: None,
        parse_images=lambda *args, **kw: None,
        rerank=lambda *args, **kw: None,
        document_background=reader,
    )


def selected(original: AnswerRecord) -> list[dict[str, Any]]:
    return tag_spans(evidence_spans("条件は？", [original], preserve_records=True))


def test_full_capture_keeps_all_records_repeated_text_and_tail() -> None:
    rows = [dict(page=1, seq_no=i, id=f"r{i}", text=("長文。" * 3000 if i == 1 else "同じ原文。")) for i in range(150)]
    saved = extract_first_page_context(rows, engine="native", analyzed_pages=[1], paginated=True)
    assert len(saved["text"]) > 8000 and len(saved["record_ids"]) == 150 and not saved["truncated"]
    assert saved["text"].count("同じ原文。") == 149
    assert saved["source_units"][-1]["record_id"] == "r149"
    assert normalize_first_page_context(saved) == saved


def test_chunk_set_is_part_of_document_identity() -> None:
    original = record()
    assert document_context_key(original) != document_context_key(replace(original, metadata={**original.metadata, "chunk_set_id": "cs-b"}))


def test_stored_summary_and_text_share_the_versioned_head_without_a_logical_name() -> None:
    summary = record()
    original = replace(summary, metadata={**summary.metadata, "document": {"source_document_id": "logical-a"}})
    assert document_context_key(summary) == document_context_key(original)
    with bind_dependencies(
        deps(lambda **kw: [{"document_scope": list(document_context_key(summary)), "first_chunk": first_chunk(original)}])
    ):
        _, spans, _ = DocumentBackgroundReader().append("条件は？", AnswerContext([summary], summary.text), selected(summary))
    assert any(value.get(FIRST_CHUNK) for value in spans)
    assert document_context_key(replace(original, source_run_id="other")) != document_context_key(summary)
    dated = replace(
        original, metadata={**original.metadata, "document": {"source_document_id": "logical-a", "effective_from": "2030-01-01"}}
    )
    assert document_context_key(dated)[:2] == ("logical-a", "2030-01-01")


def test_first_chunk_uses_raw_body_and_preserves_original_citation_tree() -> None:
    original = record()
    first = StoredChunk(
        chunk_uid="first",
        chunk_id="first",
        chunk_level="child",
        chunk_seq=0,
        parent_chunk_uid="parent",
        parent_chunk_id="parent",
        child_chunk_ids=(),
        source_seq_ranges=(),
        source_record_refs=(),
        text="開始条件。",
        retrieval_text="検索専用の説明",
        source_run_id="run",
        source_file_name="a.pdf",
        source_engine_id="native",
        source_engine_label="Native",
        page_start=1,
        page_end=1,
        metadata=original.metadata,
    )
    context = AnswerContext([original], "本文。")
    with bind_dependencies(deps(lambda **kw: [{"document_scope": list(document_context_key(original)), "first_chunk": first}])):
        result, spans, _ = DocumentBackgroundReader().append("条件は？", context, selected(original))
    assert [value.chunk_uid for value in result.records] == ["selected", "first"]
    assert {parent.record.chunk_uid for parent in result.evidence_tree} == {"selected", "first"}
    assert "開始条件。" in format_functions(spans) and "検索専用の説明" not in format_functions(spans)
    assert context.records == [original]


def test_full_page_is_independent_of_metadata_budget_and_not_a_chunk_citation() -> None:
    original = record()
    context = AnswerContext(
        [replace(original, metadata={**original.metadata, "document": {"first_page_context": page("全体の前提。")}})], "本文。"
    )
    reader = DocumentBackgroundReader()
    reader.remember(context)
    stripped = without_embedded_background(context)
    assert "first_page_context" not in stripped.records[0].metadata["document"]
    assert "first_page_context" in context.records[0].metadata["document"]
    _, spans, _ = reader.append("条件は？", stripped, selected(stripped.records[0]))
    normal = [value for value in spans if not value.get(BACKGROUND_ONLY)]
    assert set(generation_unit_catalog(spans).unit_labels) == set(generation_unit_catalog(normal).unit_labels)
    assert "全体の前提。" in format_functions(spans) and "Chunkの引用対象外" in format_functions(spans)


def test_oversized_page_is_read_to_end_with_source_binding() -> None:
    original = record()
    saved = page("前提。" + "補足。" * 6000 + "末尾条件。", "page-record")
    with bind_dependencies(deps(lambda **kw: [{"document_scope": list(document_context_key(original)), "first_page": saved}])):
        _, spans, _ = DocumentBackgroundReader().append("条件は？", AnswerContext([original], "本文。"), selected(original))
    seen: list[str] = []

    def read(system: str, prompt: str, schema: type[BatchReading]) -> BatchReading:
        values = json.loads(prompt)["evidence"]
        seen.extend(body(value) for value in values if value.get(BACKGROUND_ONLY))
        validated = schema.model_validate({"findings": [finding(value) for value in values]})
        assert isinstance(validated, schema)
        return validated

    final, _, diagnostic = prepare_batched_evidence(
        spans,
        config(),
        question="条件は？",
        render=lambda values: format_functions(values, model_view=True),
        evidence_text=format_functions,
        system="指示",
        schema={},
        read=read,
        unusable_output=lambda error: False,
        tag=lambda values: tag_spans(values),
    )
    assert "".join(seen) == saved["text"]
    assert diagnostic["batch_count"] > 1
    refs = [value["background_ref"] for value in final if value.get(BACKGROUND_ONLY)]
    assert refs and all(ref["record_ids"] == ["page-record"] for ref in refs)


def test_dedup_requires_matching_original_unit_in_same_version() -> None:
    original = replace(record(), text="全体の前提。", metadata={**record().metadata, "element_ids": ["r1"]})
    with bind_dependencies(
        deps(lambda **kw: [{"document_scope": list(document_context_key(original)), "first_page": page(original.text)}])
    ):
        _, spans, diagnostic = DocumentBackgroundReader().append("条件は？", AnswerContext([original], "本文。"), selected(original))
    assert not any(value.get(BACKGROUND_ONLY) for value in spans)
    assert diagnostic["documents"][0]["first_page_deduplicated_units"] == 1


def test_document_rank_uses_best_valid_score() -> None:
    values = [
        {"source_id": "a1", "document_scope": ["a"]},
        {"source_id": "c1", "document_scope": ["c"]},
        {"source_id": "b1", "document_scope": ["b"]},
        {"source_id": "b2", "document_scope": ["b"]},
        {"source_id": "d1", "document_scope": ["d"]},
    ]
    priority = document_priority(values, {"a1": 0.3, "b1": 0.1, "b2": 0.9, "d1": float("nan")})
    ordered = order_document_spans(values, priority=priority)
    assert list(dict.fromkeys(document_key(value) for value in ordered)) == [("b",), ("a",), ("c",), ("d",)]


def first_chunk(original: AnswerRecord, *, chunk_seq: int = 0, text: str = "合成の文書の題名と前提。") -> StoredChunk:
    return StoredChunk(
        chunk_uid="first",
        chunk_id="first",
        chunk_level="child",
        chunk_seq=chunk_seq,
        parent_chunk_uid="",
        parent_chunk_id="",
        child_chunk_ids=(),
        source_seq_ranges=(),
        source_record_refs=(),
        text=text,
        retrieval_text=text,
        source_run_id="run",
        source_file_name="a.pdf",
        source_engine_id="native",
        source_engine_label="Native",
        page_start=1,
        page_end=1,
        metadata=original.metadata,
    )


def test_first_chunk_is_citable_and_leads_its_document_in_the_generation_input() -> None:
    """#5240: 本文の先頭の chunk は引用のラベルを持ち、原文の位置にかかわらずその文書の根拠の先頭に出る。"""
    original = replace(record(), chunk_seq=0)
    stored = first_chunk(original, chunk_seq=5)
    context = AnswerContext([original], "本文。")
    with bind_dependencies(deps(lambda **kw: [{"document_scope": list(document_context_key(original)), "first_chunk": stored}])):
        _, spans, diagnostic = DocumentBackgroundReader().append("条件は？", context, selected(original))
    added = [value for value in spans if value.get(FIRST_CHUNK)]
    assert added and all(not value.get(BACKGROUND_ONLY) and value["label"].startswith("E") for value in added)
    assert set(generation_unit_catalog(added).unit_labels)
    rendered = format_functions(spans)
    assert rendered.index("合成の文書の題名と前提。") < rendered.index("選択した本文。")
    assert diagnostic["documents"][0]["first_chunk_id"] == "first"


def test_first_chunk_already_in_evidence_is_kept_for_batches_but_sent_once() -> None:
    """#5240: 根拠に先頭の chunk の原文が入っていれば、文脈と 1 回の入力には重ねず、分割読取の組に足せる全文だけを持つ。"""
    original = replace(record(), id="first", chunk_uid="first", chunk_id="first", text="合成の文書の題名と前提。")
    reader = DocumentBackgroundReader()
    with bind_dependencies(
        deps(lambda **kw: [{"document_scope": list(document_context_key(original)), "first_chunk": first_chunk(original)}])
    ):
        context, spans, diagnostic = reader.append("条件は？", AnswerContext([original], "本文。"), selected(original))
    assert [value.chunk_uid for value in context.records] == ["first"]
    assert diagnostic["documents"][0]["first_chunk_status"] == "already_included"
    assert any(value.get(FIRST_CHUNK) for value in spans)
    assert [value["text"] for value in with_first_chunks(spans)] == ["合成の文書の題名と前提。"]


def test_batches_split_inside_one_document_each_carry_its_first_chunk() -> None:
    """#5240: 1 つの文書の長い根拠を組に分けても、どの組にもその文書の先頭の chunk を入れ、最終生成にも 1 回だけ入れる。"""
    originals = [
        replace(
            record(), id=f"part-{i}", chunk_id=f"part-{i}", chunk_uid=f"part-{i}", chunk_seq=i, text=f"条件{i}です。" + "補足本文。" * 230
        )
        for i in range(1, 7)
    ]
    with bind_dependencies(
        deps(lambda **kw: [{"document_scope": list(document_context_key(originals[0])), "first_chunk": first_chunk(originals[0])}])
    ):
        _, spans, _ = DocumentBackgroundReader().append(
            "条件は？", AnswerContext(originals, "本文。"), [span for record_ in originals for span in selected(record_)]
        )
    seen: list[list[str]] = []

    def read(system: str, prompt: str, schema: type[BatchReading]) -> BatchReading:
        values = json.loads(prompt)["evidence"]
        seen.append([body(value) for value in values])
        validated = schema.model_validate({"findings": [finding(value) for value in values if body(value).startswith("条件1")]})
        assert isinstance(validated, schema)
        return validated

    final, _, diagnostic = prepare_batched_evidence(
        spans,
        config(),
        question="条件は？",
        render=lambda values: format_functions(values, model_view=True),
        evidence_text=format_functions,
        system="指示",
        schema={},
        read=read,
        unusable_output=lambda error: False,
        tag=lambda values: tag_spans(values),
    )
    assert diagnostic["batch_count"] > 1
    assert all(call.count("合成の文書の題名と前提。") == 1 for call in seen)
    assert all(batch["first_chunk_source_ids"] == ["first"] for batch in diagnostic["batches"])
    assert sum(value["text"] == "合成の文書の題名と前提。" for value in final) == 1


def test_head_is_identified_by_version_chunk_and_range_even_when_text_is_repeated() -> None:
    head = {"document_scope": ["a", "v1"], "source_id": "first", "text": "見出し", FIRST_CHUNK: True}
    other = {**head, "source_id": "third", "text": "見出しも含む本文", FIRST_CHUNK: False}
    for values in ([other], [other, head], [other, {**head, FIRST_CHUNK: False}]):
        assert [value["source_id"] for value in with_first_chunks(values, [head])] == ["first", "third"]
    different_version = {**other, "document_scope": ["a", "v2"]}
    assert with_first_chunks([different_version], [head]) == [different_version]
