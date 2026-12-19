"""合成資料の公開範囲・実行履歴・複数ページの参照を実 DB で確かめる。"""

import json
import logging
from dataclasses import replace
from typing import Any, cast
from uuid import uuid4

import pytest
from pr_backend_core.mcp import McpToolError

from app.api.routes.search import _resolve_query_context
from app.clients.oracle import OracleClient, _execute_count
from app.clients.oracle_run_history import RunHistoryStore
from app.config import Settings, get_settings
from app.mcp.tools import SOURCE_NOT_FOUND_CODE, readable_chunk
from app.rag.answer_engine import AnswerEngine, _SearchState
from app.rag.ingestion import IngestionPipeline
from app.rag.ingestion_quality import build_ingestion_quality_report
from app.rag.pipeline import RagPipeline
from app.rag.request_context import (
    current_audit_request_context,
    reset_audit_request_context,
    set_audit_request_context,
)
from app.rag.run_history import RunRecorder
from app.rag.search_answer_profile_config import SearchAnswerProfileConfig
from app.rag.trace_store import AnswerTrace
from app.schemas.search import SearchRequest
from tests.guardrail_support import enable_oci_stub
from tests.test_answer_engine import FakeGenAi
from tests.test_answer_scope_oracle import _chunk, _indexed_document
from tests.test_pdf_appendix_retrieval import ROWS, _extraction
from tests.test_weighted_rrf_oracle import _Embedding

pytestmark = pytest.mark.usefixtures("oracle_db")


async def test_profile_search_and_source_replay_after_revocation() -> None:
    oracle = OracleClient()
    token = uuid4().hex[:10]
    ids = {}
    for label in ("A", "B"):
        kb = await oracle.create_knowledge_base(name=f"合成資料 {label} {token}")
        document = await _indexed_document(
            oracle,
            file_name=f"{label}-{token}.pdf",
            chunks=[_chunk(0, f"合成項目 {label} {token}")],
            knowledge_base_ids=[kb.id],
        )
        [chunk] = await oracle.list_document_chunks(document)
        ids[kb.id] = (document, chunk.chunk_id)
    a, b = ids
    profile = await oracle.create_search_answer_profile(
        name=f"合成検索 {token}", config=SearchAnswerProfileConfig(knowledge_base_ids=[a, b])
    )
    try:
        settings = Settings(rag_support_guide_enabled=False, rag_entity_expansion_enabled=False)
        for user, visible in (("reader", {a, b}), ("peer", {a}), ("reader", {a})):
            context = set_audit_request_context(
                replace(
                    current_audit_request_context(),
                    user_uuid=f"{user}-{token}",
                    allowed_knowledge_base_ids=frozenset(visible),
                    allowed_search_answer_profile_ids=frozenset({profile.id}),
                )
            )
            try:
                reader = OracleClient()
                [target] = await reader.search_answer_profile_targets(
                    search_answer_profile_ids=[profile.id]
                )
                assert {kb.id for kb in target.knowledge_bases} == visible
                request, effective, _, _ = await _resolve_query_context(
                    SearchRequest(query="合成項目", search_answer_profile_id=profile.id), settings
                )
                engine = AnswerEngine(effective, oracle=reader, genai=cast(Any, _Embedding()))
                result = await engine._search(
                    request,
                    _SearchState(),
                    retrieval_queries=["合成項目"],
                    text_queries={"合成項目": "合成項目"},
                    expand_references=False,
                )
                assert {hit.metadata["document_id"] for hit in result.child_chunks} == {
                    ids[key][0] for key in visible
                }
                for key, (doc, chunk_id) in ids.items():
                    hit = await reader.retrievable_chunk(doc, chunk_id)
                    if key in visible:
                        assert hit is not None
                        assert (await readable_chunk(reader, doc, chunk_id)).text == hit.text
                    else:
                        assert hit is None
                        with pytest.raises(McpToolError) as error:
                            await readable_chunk(reader, doc, chunk_id)
                        assert error.value.code == SOURCE_NOT_FOUND_CODE
                        assert token not in str(error.value)
            finally:
                reset_audit_request_context(context)
    finally:
        await oracle._run_transaction(
            lambda conn: _execute_count(
                conn,
                "DELETE FROM rag_search_answer_profiles WHERE search_answer_profile_id = :pid",
                {"pid": profile.id},
            )
        )


@pytest.mark.parametrize("blocked", [True, False])
async def test_private_question_in_persisted_history(
    blocked: bool, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    enable_oci_stub(monkeypatch)
    settings = get_settings()
    oracle = OracleClient()
    run_id = uuid4().hex
    kb = await oracle.create_knowledge_base(name=f"合成履歴 {run_id[:10]}")
    trace = AnswerTrace(run_id, owner_user_uuid=current_audit_request_context().user_uuid)
    recorder = RunRecorder(surface="search", settings=settings, trace_source=trace.record)
    pipeline = RagPipeline(oracle=oracle, settings=settings, run_recorder=recorder)
    private = "taro@example.com"
    original = private + "。" if blocked else "合成項目の確認 " + private
    try:
        with caplog.at_level(logging.INFO, logger="app.audit"):
            response = await pipeline.run(
                SearchRequest(
                    query="合成項目",
                    original_question=original,
                    generate_answer=False,
                    filters={"knowledge_base_id": kb.id},
                ),
                trace_id=run_id,
                trace=trace,
            )
        assert response.guardrail_warnings
        record = await RunHistoryStore(OracleClient()).get_run(run_id)
        assert record is not None
        assert record["status"] == ("blocked" if blocked else "success")
        assert record["question"] == (None if blocked else "合成項目の確認 [機微情報]")
        assert private not in json.dumps(record, default=str, ensure_ascii=False)
        audit = next(
            cast(Any, r).audit_event for r in caplog.records if r.message == "rag_search_audit"
        )
        assert audit["trace_id"] == run_id
        assert private not in str(audit)
        if blocked:
            assert audit["outcome"] == "blocked"
            assert response.citations == []
            assert response.diagnostics.retrieval_strategy_adapter == "blocked"
    finally:
        await oracle._run_transaction(
            lambda conn: _execute_count(
                conn, "DELETE FROM rag_run_history WHERE run_id = :run_id", {"run_id": run_id}
            )
        )


@pytest.mark.parametrize("has_table", [True, False])
async def test_pdf_appendix_pages_through_real_reference_sql(has_table: bool) -> None:
    oracle = OracleClient()
    token = uuid4().hex[:10]
    kb = await oracle.create_knowledge_base(name=f"合成附表 {token}")
    settings = Settings(rag_chunking_strategy="structure_aware")
    extraction = _extraction(has_table)
    pipeline = IngestionPipeline(oracle=oracle, settings=settings)
    chunks = await pipeline._build_chunks_for_extraction(
        trace_id=token,
        extraction=extraction,
        quality_report=build_ingestion_quality_report(extraction),
        parser_profile="unstructured",
        source_name="synthetic.pdf",
    )
    document = await _indexed_document(
        oracle, file_name=f"synthetic-{token}.pdf", chunks=chunks, knowledge_base_ids=[kb.id]
    )
    scope = {"knowledge_base_id": kb.id}
    first = min(await oracle.list_document_chunks(document), key=lambda c: c.chunk_index)
    anchor = await oracle.retrievable_chunk(document, first.chunk_id)
    assert anchor is not None
    state = _SearchState(chunks={anchor.chunk_id: anchor})
    engine = AnswerEngine(settings, oracle=oracle, genai=cast(Any, FakeGenAi()))
    added = await engine._reference_expansion(
        SearchRequest(query="各区分の配分は？", filters=scope),
        state,
        [anchor],
        existing={anchor.chunk_id},
    )
    if not has_table:
        assert not added
        assert "unresolved_section" in str(state.reference_sources)
        return
    targets = added[anchor.chunk_id]
    assert {
        (hit.metadata["page_start"], row)
        for hit in targets
        for row in ROWS
        if row in hit.text and hit.document_id == document
    } == {(2, ROWS[0]), (3, ROWS[1])}
