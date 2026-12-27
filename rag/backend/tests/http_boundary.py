"""独立した HTTP 検査プロセス用。認証・範囲の解決・検索の処理は実装を使う。"""

from __future__ import annotations

import asyncio
from collections.abc import Sequence
from importlib import import_module
from typing import Any

from fastapi import FastAPI
from pytest import MonkeyPatch

from app.config import get_settings
from app.main import app
from app.mcp import profile_scope
from app.rag import prompt_runtime, published_language_runtime
from app.rag.request_context import current_audit_request_context
from app.schemas.search import RetrievedChunk, SearchMode
from app.security.domain import RoleRecord
from tests.guardrail_support import enable_oci_stub
from tests.language_release_api_support import FakeReleaseStore
from tests.security_support import enable_production_auth
from tests.test_answer_engine import FakeGenAi
from tests.test_mcp_user_scope import ScopedViewSearchOracle, _install

_EMAIL = "taro@example.com"


class _Catalog(ScopedViewSearchOracle):
    """検索は解決済みの条件、原文の再取得はその時点の認可で絞る。"""

    def __init__(self) -> None:
        super().__init__()
        self._initial = {
            f"kb-{i}": RetrievedChunk(
                document_id=f"d{i}",
                chunk_id=f"c{i}",
                text=f"合成項目 {label}",
                score=0.9,
                file_name=f"{label}.pdf",
                metadata={"page_start": i, "page_end": i, "content_kind": "text"},
            )
            for i, label in enumerate(("A", "B"), 1)
        }

    @property
    def documents(self) -> dict[str, RetrievedChunk]:
        # 旧版は保持中だけ ID で再取得でき、検索には現在の版しか出ない。
        if not (import_module("boundary_support").shared_dir() / "rag-reindexed").exists():
            return self._initial
        new = self._initial["kb-2"].model_copy(
            update={"chunk_id": "c2-v2", "text": "合成項目 B 更新後"}
        )
        return {**self._initial, "kb-2": new}

    async def save_answer_record(self, record: dict[str, object]) -> None:
        # 本文や質問は書き出さず、保存境界での検査結果だけを検査側へ伝える。
        directory = import_module("boundary_support").shared_dir()
        if _EMAIL in str(record):
            (directory / "rag-unmasked").touch()
        if record["question"] == "合成項目 [機微情報]":
            (directory / "rag-masked").touch()

    async def purge_answer_records(self, days: int) -> None:
        pass

    async def purge_deleted_conversations(self, days: int) -> None:
        pass

    async def hybrid_search(
        self,
        query: str,
        embedding: list[float],
        top_k: int,
        mode: SearchMode = SearchMode.HYBRID,
        filters: dict[str, str] | None = None,
    ) -> list[RetrievedChunk]:
        selected = (filters or {}).get("knowledge_base_id", "").split(",")
        return [c.model_copy(deep=True) for k, c in self.documents.items() if k in selected][:top_k]

    def _visible(self, document_id: str) -> RetrievedChunk | None:
        allowed = current_audit_request_context().allowed_knowledge_base_ids
        return next(
            (
                c
                for k, c in self.documents.items()
                if c.document_id == document_id and (allowed is None or k in allowed)
            ),
            None,
        )

    async def readable_version_chunk(
        self, document_id: str, chunk_id: str
    ) -> RetrievedChunk | None:
        doc = self._visible(document_id)
        directory = import_module("boundary_support").shared_dir()
        original = self._initial["kb-2"]
        if (
            doc
            and doc.document_id == original.document_id
            and chunk_id == original.chunk_id
            and not (directory / "rag-retired").exists()
        ):
            doc = original
        if doc and doc.chunk_id == chunk_id:
            # 検索結果に元から含まれる抜粋と、原文取得で初めて届く情報を区別する。
            if (directory / "revoke-after-search").exists():
                doc = doc.model_copy(
                    update={"text": "原文限定A" if document_id == "d1" else "原文限定B"}
                )
            hold = directory / "hold_reads"
            if hold.exists():
                reading = directory / f"reading-{doc.document_id}"
                reading.touch()
                try:
                    async with asyncio.timeout(120):
                        while hold.exists():
                            await asyncio.sleep(0.02)
                finally:
                    reading.unlink(missing_ok=True)
        return doc.model_copy(deep=True) if doc and doc.chunk_id == chunk_id else None

    async def accessible_document_ids(self, document_ids: Sequence[str]) -> set[str]:
        return {key for key in document_ids if self._visible(key) is not None}

    async def _fetch_one(self, statement: str, binds: object = None) -> None:
        """清掃で消した版の hash の記録（#4169）は無い。"""

    async def has_registered_personal_documents(self) -> bool:
        return False

    async def accessible_document_exists(self, document_id: str) -> bool:
        return self._visible(document_id) is not None


def build_app() -> FastAPI:
    patch = MonkeyPatch()
    auth = enable_production_auth(patch)
    import_module("boundary_support").seed(
        auth.service,
        RoleRecord,
        permissions={"menu.search"},
        knowledge_base_ids={"kb-1", "kb-2"},
        search_answer_profile_ids={"bv-1"},
    )
    settings = get_settings()
    settings.rag_support_guide_enabled = False
    settings.rag_entity_expansion_enabled = False
    settings.rag_outline_selection_enabled = False
    catalog = _Catalog()
    store = FakeReleaseStore()

    async def initialized() -> FakeReleaseStore:
        return store

    patch.setattr(published_language_runtime, "initialized_release_store", initialized)
    patch.setattr(prompt_runtime, "OracleClient", lambda: catalog)
    _install(patch, catalog, FakeGenAi())
    patch.setattr(profile_scope, "OracleClient", lambda *args, **kwargs: catalog)
    enable_oci_stub(patch)
    return app


def check(client: Any) -> None:
    """実際の HTTP で検索し、返された ID で権限変更の前後に原文を読む。"""
    profile = {"query": "合成項目", "search_answer_profile_id": "bv-1"}
    old_token = client.token("rag")

    def call(tool: str, args: dict[str, Any], **options: Any) -> dict[str, Any]:
        result: dict[str, Any] = client.call(tool, args, product="rag", **options)["result"]
        return result

    def search(expected: set[str], **options: Any) -> dict[str, dict[str, str]]:
        result = call("rag_search", profile, **options)
        assert result["isError"] is False
        evidence = result["structuredContent"]["evidence"]
        assert len(evidence) == len(expected)
        ids = {
            item["document_id"]: {"document_id": item["document_id"], "chunk_id": item["chunk_id"]}
            for item in evidence
        }
        assert set(ids) == expected
        if "d2" not in expected:
            assert "合成項目 B" not in str(result) and "B.pdf" not in str(result)
        return ids

    docs = search({"d1", "d2"}, token=old_token)
    for doc, label in (("d1", "A"), ("d2", "B")):
        response = call("rag_read_source", docs[doc], token=old_token)
        assert response["structuredContent"]["text"] == f"合成項目 {label}"

    def visible_history(expected: list[str]) -> None:
        result = call(
            "rag_readable_documents", {"document_ids": ["d1", "d2", "d1"]}, token=old_token
        )
        assert result["isError"] is False
        assert result["structuredContent"]["readable_document_ids"] == expected

    visible_history(["d1", "d2"])
    (client.dir / "rag-reindexed").touch()
    current = search({"d1", "d2"}, token=old_token)["d2"]
    assert current["chunk_id"] != docs["d2"]["chunk_id"]
    for version, text in ((docs["d2"], "合成項目 B"), (current, "合成項目 B 更新後")):
        source = call("rag_read_source", version, token=old_token)
        assert source["structuredContent"]["text"] == text
    (client.dir / "rag-retired").touch()
    stale = call("rag_read_source", docs["d2"], token=old_token)
    assert stale["isError"] is True
    assert stale["structuredContent"]["error_code"] == "source_stale"

    def restricted(**options: Any) -> None:
        assert search({"d1"}, **options)["d1"] == docs["d1"]
        for version in (docs["d2"], current):
            denied = call("rag_read_source", version, **options)
            assert denied["isError"] is True
            assert denied["structuredContent"]["error_code"] == "source_not_found"
            assert "合成項目 B" not in str(denied) and "B.pdf" not in str(denied)
        allowed = call("rag_read_source", docs["d1"], **options)
        assert allowed["structuredContent"]["text"] == "合成項目 A"

    restricted(user="peer")
    client.revoke_kb()
    visible_history(["d1"])
    restricted(token=old_token)
    restricted(token=client.token("rag"))
    restricted(auth="key")

    for query, blocked in [(_EMAIL + "。", True), ("合成項目 " + _EMAIL, False)]:
        result = call("rag_search", {**profile, "query": query})
        assert _EMAIL not in str(result)
        content = result["structuredContent"]
        assert content["guardrail_warnings"]
        assert len(content["evidence"]) == (0 if blocked else 1)
    assert (client.dir / "rag-masked").exists()
    assert not (client.dir / "rag-unmasked").exists()
