"""合成バイナリの実解析から Oracle の公開チャンクまで照合する。"""

import asyncio
from dataclasses import replace
from uuid import uuid4

import pytest
from rag_parser_core.registry import parse_with_registry
from rag_parser_core.result import ParserRegistryResult

from app.clients.oracle import OracleClient
from app.rag.pdf_backend import open_source
from app.schemas.document import SourceProfile
from app.schemas.extraction import StructuredExtraction
from tests.fixtures.synthetic_pdf import SyntheticPdf
from tests.support import test_audit_request_context as audit_context
from tests.test_rag_flow import NO_TENANT_HEADERS, _ingest_document, _recipe_extraction, client
from tests.test_source_parsers import _docx_bytes, _pptx_bytes, _xlsx_bytes

pytestmark = pytest.mark.usefixtures("oracle_db")


def _binary(extension: str, text: str) -> bytes:
    if extension == "pdf":
        pdf = SyntheticPdf()
        pdf.page(595, 842).text(72, 120, text)
        return pdf.to_bytes()
    return {"docx": _docx_bytes, "xlsx": _xlsx_bytes, "pptx": _pptx_bytes}[extension](text)


def _parse(
    self: object,
    backend: str,
    source_bytes: bytes,
    source_profile: SourceProfile | None,
    content_type: str,
    *,
    fail_fast: bool = False,
) -> ParserRegistryResult:
    # 外部サービスの通信は除き、Office は標準レジストリ、PDF は実際の文字層を読む。
    if content_type == "application/pdf":
        with open_source(source_bytes) as pdf:
            text = "\n".join(line.text for line in pdf.text_lines(0))
        return ParserRegistryResult(
            extraction=StructuredExtraction(raw_text=text, confidence=1.0),
            parser_backend=backend,
            parser_version="pdfium",
            template="text_blocks",
        )
    result = parse_with_registry(
        source_bytes, source_profile=source_profile, content_type=content_type
    )
    # テスト用サービスの応答名だけを選択中のエンジンへ合わせる。
    return replace(result, parser_backend=backend)


@pytest.mark.parametrize("extension", ["docx", "xlsx", "pptx", "pdf"])
def test_binary_upload_to_active_chunks(extension: str, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr("app.clients.parser_service.ParserServiceClient.runner", _parse)
    db = OracleClient()
    marker = "Synthetic" + uuid4().hex[:10]
    data = _binary(extension, marker)
    with audit_context():
        kb = asyncio.run(db.create_knowledge_base(name=marker))
        response = client.post(
            "/api/documents/upload",
            headers=NO_TENANT_HEADERS,
            data={"knowledge_base_ids": kb.id},
            files={"file": (f"sample.{extension}", data)},
        )
        assert response.status_code == 200
        did = response.json()["data"]["id"]
        detail = _ingest_document(did, headers=NO_TENANT_HEADERS).json()["data"]
        assert detail["status"] == "INDEXED"
        assert marker in asyncio.run(_recipe_extraction(db, did))["raw_text"]
        active, index = asyncio.run(db.document_reading_index(did))
        assert active and index
        chunks = asyncio.run(
            db.readable_document_chunks(did, chunk_set_id=active, from_index=0, limit=10)
        )
        assert any(marker in chunk.text and chunk.document_id == did for chunk in chunks)
