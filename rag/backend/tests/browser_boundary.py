"""実ブラウザー検査専用。合成 PDF と索引、要約、実行履歴を使い捨ての DB に置く。"""

import asyncio
import json
import time
from dataclasses import replace
from hashlib import sha256
from importlib import import_module
from io import BytesIO
from pathlib import Path
from typing import Any
from uuid import uuid4

from fastapi import FastAPI
from pypdf import PdfReader
from pytest import MonkeyPatch
from rag_parser_core.result import ParserRegistryResult

from app.api.routes import documents
from app.clients.document_summary_store import DocumentSummaryStore
from app.clients.oracle import OracleClient
from app.clients.parser_service import ParserServiceClient
from app.config import Settings, get_settings
from app.main import app
from app.rag import document_summary, ingestion, pipeline
from app.rag.audit import record_rag_search_audit
from app.rag.chunking import Chunk
from app.rag.document_summary import summary_chunk
from app.rag.ingestion_worker import IngestionQueueWorker, request_ingestion_worker_wakeup
from app.rag.request_context import system_access_context
from app.rag.search_answer_profile_config import SearchAnswerProfileConfig
from app.schemas.extraction import DocumentElement, ExtractionPage, StructuredExtraction
from app.security.domain import RoleRecord
from app.security.store import OracleSecurityStore
from tests.fixtures.synthetic_pdf import text_pdf
from tests.guardrail_support import enable_oci_stub
from tests.security_support import enable_production_auth
from tests.test_answer_engine import FakeGenAi

_VECTOR = [0.1] * 1536
_PERMISSIONS = {"menu.search", "menu.history", "menu.file_list"}
_WORKER_PERMISSIONS = _PERMISSIONS | {
    "menu.upload",
    "menu.personal_documents",
    "menu.search_answer_profiles",
    # プロファイルの編集の画面が言語資源の設定を読み、この権限が無いと「権限がありません」へ移る。
    "menu.settings_language_pack",
}
# 同時の操作に使う原本（#7633）。解析後の本文の重複で飛ばされないよう、1 件ずつ本文を変える。
_SOURCES = ("same", "enqueue", "cancel", *(f"Private{number:02d}" for number in range(1, 11)))


async def _seed(directory: Path) -> dict[str, Any]:
    db = OracleClient()
    run = uuid4().hex[:10]
    kbs = [(await db.create_knowledge_base(name=f"{run}-{label}")).id for label in "AB"]
    profile = await db.create_search_answer_profile(
        name=f"合成検索 {run}", config=SearchAnswerProfileConfig(knowledge_base_ids=kbs)
    )
    # 検索の範囲の外に置き、アップロードで検索の結果を変えない。
    upload_kb = (await db.create_knowledge_base(name=f"{run}-upload")).id
    docs = {}
    for source in _SOURCES:
        pages = [f"Synthetic {source} {run} page {page}" for page in (1, 2, 3)]
        (directory / f"{source}.pdf").write_bytes(text_pdf(pages))
    directory = directory / "objects"
    directory.mkdir(exist_ok=True)
    for label, memberships in (("A", kbs[:1]), ("B", kbs[1:]), ("B2", [])):
        name = f"{run}-{label}.pdf"
        pdf = import_module("reportlab.pdfgen.canvas").Canvas(str(directory / name))
        lines = [f"Synthetic {label} page {i}" for i in (1, 2)]
        for line in lines:
            pdf.drawString(70, 720, line)
            pdf.showPage()
        pdf.save()
        text = "\n".join(lines)
        doc = (
            await db.create_document(
                file_name=name,
                object_storage_path="local://" + name,
                content_type="application/pdf",
                knowledge_base_ids=memberships,
            )
        ).id
        recipe_id = str((await db.ensure_default_document_recipe(doc))["recipe_id"])
        chunk_set, extraction_id = uuid4().hex, uuid4().hex
        extraction = StructuredExtraction(
            raw_text=text,
            confidence=0.9,
            pages=[ExtractionPage(page_number=i) for i in (1, 2)],
            elements=[
                DocumentElement(text=line, page_number=i, order=i)
                for i, line in enumerate(lines, 1)
            ],
        )
        await db.upsert_document_extraction_artifact(
            document_id=doc,
            extraction_recipe_id=extraction_id,
            source_sha256=sha256((directory / name).read_bytes()).hexdigest(),
            extraction=extraction.to_document_payload(),
            status="materialized",
        )
        await db.upsert_chunk_set(
            document_id=doc,
            recipe_id=recipe_id,
            chunk_set_id=chunk_set,
            extraction_recipe_id=extraction_id,
        )
        chunk = Chunk(
            index=0,
            text=text,
            start_offset=0,
            end_offset=len(text),
            metadata={"page_start": 1, "page_end": 2, "content_kind": "text"},
        )
        await db.save_index(doc, extraction, [chunk], [_VECTOR], chunk_set_id=chunk_set)
        await db.mark_chunk_set_indexed(chunk_set_id=chunk_set, chunk_count=1, vector_count=1)
        await db.activate_recipe_chunk_set(
            recipe_id=recipe_id,
            chunk_set_id=chunk_set,
            expected_base_chunk_set_id=None,
            extraction_recipe_id=extraction_id,
            materialized_revision=1,
        )
        docs[label] = doc
        if label == "A":
            summary = "合成文書 A の要約です。"
            saved = await DocumentSummaryStore(db).save_ready(
                doc,
                chunk_set_ids=[chunk_set],
                summary_text=summary,
                topics=[],
                input_hash="a" * 64,
                input_truncated=False,
                input_chars=len(text),
                source_chars=len(text),
                embedding=_VECTOR,
                chunk=summary_chunk(
                    summary, [], document_title=name, context_header_enabled=False, truncated=False
                ),
            )
            assert saved == 1
    return {
        "docs": docs,
        "profile": profile.id,
        "kbs": kbs,
        "upload_kb": upload_kb,
        "run": run,
        "permissions": sorted(_PERMISSIONS),
    }


def _run_ingestion(patch: MonkeyPatch, settings: Settings, directory: Path) -> None:
    """取り込みの worker を、解析だけを合成にして同じ process で動かす（#7633）。"""
    # 段ごとの記録が壊れないことも見るため、1 ページを 1 段にする。
    patch.setattr(settings, "rag_pdf_max_pages_per_segment", 1)
    patch.setattr(settings, "rag_vision_enabled", False)
    patch.setattr(settings, "rag_field_extraction_enabled", False)
    # 要約は取り込みの後の別の処理で、ここでは確かめない。
    patch.setattr(documents, "refresh_document_summary", _skip_summary)

    def parse(_self: object, backend: Any, source: bytes, *_: object, **__: object) -> Any:
        text = "\n".join(page.extract_text() for page in PdfReader(BytesIO(source)).pages)
        # hold-parse に書いた語のあるページで止まり、held-parse が消されたら続ける。
        hold, held = directory / "hold-parse", directory / "held-parse"
        if hold.exists() and hold.read_text() in text:
            hold.rename(held)
            deadline = time.monotonic() + 60
            while held.exists():
                if time.monotonic() > deadline:
                    raise TimeoutError("再開の合図が届きませんでした")
                time.sleep(0.02)
        return ParserRegistryResult(
            extraction=StructuredExtraction(raw_text=text, confidence=0.9),
            parser_backend=backend,
            parser_version="stub",
            template="docling_layout",
        )

    async def run_job(job_id: str) -> None:
        await documents._run_ingestion_job(job_id, lease_owner=worker.worker_id)
        # 取り消した job の旧い実行が終わったことは、job の状態からは分からない。
        (directory / f"finished-{job_id}").touch()

    patch.setattr(ParserServiceClient, "runner", parse)
    worker = IngestionQueueWorker(
        settings=settings, job_runner=run_job, concurrency=4, heavy_phase_concurrency=4
    )
    tasks: list[asyncio.Task[None]] = []

    def start_worker() -> None:
        # 検査用サーバーは lifespan を動かさないので、最初の投入で始める。
        if not tasks:
            tasks.append(asyncio.create_task(worker.run_forever()))
        request_ingestion_worker_wakeup()

    patch.setattr(documents, "request_ingestion_worker_wakeup", start_worker)


async def _skip_summary(*_: object, **__: object) -> None:
    return None


def build_app() -> FastAPI:
    support = import_module("boundary_support")
    directory: Path = support.shared_dir()
    patch = MonkeyPatch()
    auth = enable_production_auth(patch)
    # 認証はメモリに置くが、一覧は検索と同じ DB に書いた行を読む。
    auth.service.run_history = OracleSecurityStore().run_history_store()
    settings = get_settings()
    # 製品の固定値は Wallet 前提。検査用の Free では接続を実際に試す。
    patch.setattr(
        type(settings), "oracle_connection_security", property(lambda _: "walletless_tls")
    )
    settings.local_storage_dir = str(directory)
    settings.rag_document_summary_enabled = True
    settings.rag_support_guide_enabled = False
    settings.rag_entity_expansion_enabled = False
    settings.rag_outline_selection_enabled = False
    settings.rag_hybrid_search_backend = "oracle_separate_sql"
    with system_access_context():
        data = asyncio.run(_seed(directory))
    (directory / "rag.json").write_text(json.dumps(data))
    support.seed(
        auth.service,
        RoleRecord,
        permissions=_PERMISSIONS,
        knowledge_base_ids=set(data["kbs"]),
        search_answer_profile_ids={data["profile"]},
    )
    role = auth.store.get_role("role-worker")
    assert role
    auth.store.update_role(
        replace(
            role,
            permissions=_WORKER_PERMISSIONS,
            knowledge_base_ids={*data["kbs"], data["upload_kb"]},
        ),
        expected_version=role.version,
    )
    # 10 人が続けて操作する間に、流量の制限で断らない。
    settings.rate_limit_enabled = False
    _run_ingestion(patch, settings, directory)

    class Model(FakeGenAi):
        async def embed(
            self, texts: list[str], *, input_type: str = "SEARCH_DOCUMENT"
        ) -> list[list[float]]:
            with (directory / "models").open("a") as log:
                log.write("embed\n")
            return [_VECTOR for _ in texts]

        async def rerank(
            self, query: str, documents: list[str], top_n: int
        ) -> list[tuple[int, float]]:
            with (directory / "models").open("a") as log:
                log.write("rerank\n")
            return await super().rerank(query, documents, top_n)

        async def generate(self, *args: Any, **kwargs: Any) -> str:
            with (directory / "models").open("a") as log:
                log.write("generate\n")
            raise AssertionError("閲覧時に要約の再生成は不要")

    for name in ("OciEnterpriseAiClient", "OciGenAiClient"):
        patch.setattr(document_summary, name, lambda **kw: Model())
    for module in (pipeline, ingestion):
        patch.setattr(module, "OciGenAiClient", lambda **kw: Model())
    enable_oci_stub(patch)

    def audit(**values: Any) -> None:
        record_rag_search_audit(**values)
        with (directory / "audit").open("a") as log:
            log.write(
                json.dumps(
                    {
                        "trace": values["trace_id"],
                        "safe": "taro@example.com" not in str(values),
                        "masked": "[機微情報]" in values["sanitized_query"],
                    }
                )
                + "\n"
            )

    patch.setattr(pipeline, "record_rag_search_audit", audit)
    return app
