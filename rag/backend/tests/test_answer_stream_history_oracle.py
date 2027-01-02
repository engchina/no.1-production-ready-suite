"""通常回答とストリームの根拠が、実 DB の履歴と同じ原文に戻ることを確認する。"""

import json
from time import perf_counter
from uuid import uuid4

import pytest
import rag_engine.adapters.oci as engine_oci

from app.api.routes import search as route
from app.clients.oracle import OracleClient
from app.clients.oracle_run_history import RunHistoryStore
from app.config import get_settings
from app.mcp.tools import readable_chunk
from app.rag import pipeline
from app.schemas.search import SearchRequest
from tests.guardrail_support import enable_oci_stub
from tests.test_answer_engine import FakeGenAi, _fake_llm
from tests.test_answer_scope_oracle import _chunk, _indexed_document
from tests.test_weighted_rrf_oracle import _Embedding


class _Model(_Embedding, FakeGenAi):
    pass


@pytest.mark.usefixtures("oracle_db")
async def test_stream_and_normal_answers_share_persisted_sources(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    enable_oci_stub(monkeypatch)
    monkeypatch.setattr(engine_oci, "parse_text_response", _fake_llm)
    monkeypatch.setattr(pipeline, "OciGenAiClient", lambda **kw: _Model())
    db = OracleClient()
    key = uuid4().hex[:12]
    kb = await db.create_knowledge_base(name="合成 " + key)
    text = "受注番号を入力し、登録ボタンを押します。"
    doc = await _indexed_document(
        db, file_name=f"{key}.pdf", chunks=[_chunk(0, text)], knowledge_base_ids=[kb.id]
    )
    [chunk] = await db.list_document_chunks(doc)
    request = SearchRequest(query="受注の登録方法は？", filters={"knowledge_base_id": kb.id})
    flow = pipeline.BASIC_FLOW
    normal = await route._run_search_with_timeout(
        request, flow=flow, run_recorder=route._search_run_recorder(request)
    )
    assert [(c.document_id, c.chunk_id, c.text) for c in normal.citations] == [
        (doc, chunk.chunk_id, text)
    ]
    assert normal.answer and "受注番号" in normal.answer
    resolved, guard = await route._checked_query_context(request, get_settings(), flow=flow)
    events = []
    async for line in route._stream_search_events_with_timeout(
        resolved,
        flow=flow,
        started_at=perf_counter(),
        query_guardrail=guard,
        run_recorder=route._search_run_recorder(request),
    ):
        event, data = line.strip().splitlines()
        events.append((event.removeprefix("event: "), json.loads(data.removeprefix("data: "))))
    assert events[-1][0] == "done"
    trace = events[-1][1]["trace_id"]
    assert trace != normal.trace_id
    assert "".join(data["text"] for kind, data in events if kind == "delta") == normal.answer
    [sources] = [data for kind, data in events if kind == "citations"]
    assert [(c["document_id"], c["chunk_id"], c["text"]) for c in sources] == [
        (doc, chunk.chunk_id, text)
    ]
    for run in (normal.trace_id, trace):
        record = await RunHistoryStore(db).get_run(run)
        assert record and record["status"] == "success" and record["citation_count"] == 1
        answer = await db.get_answer_record(run)
        assert answer and answer["answer"] == normal.answer
        citations = answer["citations_json"]
        assert isinstance(citations, list)
        [stored] = citations
        assert stored["chunk_id"] == chunk.chunk_id
        assert (await readable_chunk(db, stored["document_id"], stored["chunk_id"])).text == text
