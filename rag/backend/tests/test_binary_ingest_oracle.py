"""合成バイナリの実解析から Oracle の公開チャンクまで照合する。"""

import asyncio
import importlib
import importlib.util
from collections.abc import Callable, Mapping
from dataclasses import replace
from io import BytesIO
from pathlib import Path
from typing import cast
from uuid import uuid4

import pytest
from rag_parser_core.preprocess import ConvertOutcome
from rag_parser_core.registry import parse_with_registry, run_external_adapter
from rag_parser_core.result import ParserRegistryResult

from app.clients.oracle import OracleClient
from app.config import Settings, get_settings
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


def _excel_converter() -> Callable[..., ConvertOutcome]:
    """前処理のサービスの Excel の変換（別の venv で動く）を、ファイルの場所から読み込む。"""
    path = (
        Path(__file__).resolve().parents[2] / "services/preprocess/excel_to_jsonl/app/converters.py"
    )
    spec = importlib.util.spec_from_file_location("excel_to_jsonl_converters_7269", path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return cast("Callable[..., ConvertOutcome]", module.convert)


def test_excel_with_shipped_defaults_reaches_search(monkeypatch: pytest.MonkeyPatch) -> None:
    """設定を足さない環境で、Excel がアップロードから検索まで通る（#7269）。"""
    settings = get_settings()
    # conftest が変えた解析とファイル準備の値を、配備の既定へ戻す。
    for name, field in Settings.model_fields.items():
        if name.startswith("rag_preprocess_") or (
            name.startswith("rag_parser_") and name.endswith(("_enabled", "_backend"))
        ):
            monkeypatch.setattr(settings, name, field.get_default(call_default_factory=True))
    monkeypatch.setattr(settings, "_file_type_defaults", {})
    # 配備の unit（init_script.sh）が渡す値。
    monkeypatch.setattr(settings, "rag_preprocess_enabled", True)
    convert = _excel_converter()

    # 外部サービスの通信だけを除き、変換と解析は実物を通す。
    def convert_in_process(
        self: object,
        profile: str,
        source_bytes: bytes,
        *,
        content_type: str,
        source_profile: SourceProfile | None,
        options: Mapping[str, object] | None = None,
    ) -> ConvertOutcome:
        return convert(source_bytes, content_type, profile, source_profile, options=options)

    def parse_in_process(
        self: object,
        backend: str,
        source_bytes: bytes,
        source_profile: SourceProfile | None,
        content_type: str,
        *,
        fail_fast: bool = False,
    ) -> ParserRegistryResult:
        assert backend == "structured_records_jsonl"
        return run_external_adapter(backend, source_bytes, None, content_type)

    monkeypatch.setattr(
        "app.clients.preprocess_service.PreprocessServiceClient._convert_via_service",
        convert_in_process,
    )
    monkeypatch.setattr("app.clients.parser_service.ParserServiceClient.runner", parse_in_process)

    marker = "Synthetic" + uuid4().hex[:10]
    workbook = importlib.import_module("openpyxl").Workbook()
    sheet = workbook.active
    for row in (["項目", "値"], [marker, "10"], ["別の項目", "20"]):
        sheet.append(row)
    data = BytesIO()
    workbook.save(data)

    db = OracleClient()
    with audit_context():
        kb = asyncio.run(db.create_knowledge_base(name=marker))
        response = client.post(
            "/api/documents/upload",
            headers=NO_TENANT_HEADERS,
            data={"knowledge_base_ids": kb.id},
            files={"file": ("sample.xlsx", data.getvalue())},
        )
        assert response.status_code == 200
        assert response.json()["data"]["parser_notice"] is None
        did = response.json()["data"]["id"]
        detail = _ingest_document(did, headers=NO_TENANT_HEADERS).json()["data"]
        assert detail["status"] == "INDEXED"
        active, _ = asyncio.run(db.document_reading_index(did))
        assert active is not None
        chunks = asyncio.run(
            db.readable_document_chunks(did, chunk_set_id=active, from_index=0, limit=10)
        )
        # 1 行 1 chunk（D-1349）。
        assert sum(marker in chunk.text for chunk in chunks) == 1
        assert not any(marker in chunk.text and "別の項目" in chunk.text for chunk in chunks)
        found = client.post(
            "/api/search",
            headers=NO_TENANT_HEADERS,
            json={"query": f"{marker} の値は？", "top_k": 5, "knowledge_base_ids": [kb.id]},
        )
        assert found.status_code == 200
        assert did in {item["document_id"] for item in found.json()["data"]["citations"]}
