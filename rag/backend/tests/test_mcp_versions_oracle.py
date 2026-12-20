"""実 HTTP で MCP の原文を読み進める間に、実 Oracle で版や閲覧範囲を変える。"""

import asyncio
import json
import secrets
import socket
from collections.abc import AsyncIterator
from dataclasses import dataclass, replace
from hashlib import sha256
from typing import Any
from uuid import uuid4

import httpx
import pytest
import uvicorn

from app.clients.oracle import OracleClient
from app.config import get_settings
from app.main import app
from app.mcp.tools import SOURCE_NOT_FOUND_CODE, SOURCE_STALE_CODE
from app.rag.chunking import Chunk
from app.schemas.extraction import StructuredExtraction
from app.security.domain import RoleRecord
from tests.security_support import ProductionAuth, enable_production_auth
from tests.test_chunk_set_retention_oracle import _expire, _retired_ago, _switch
from tests.test_mcp_api import _token


@dataclass(frozen=True)
class Edition:
    id: str
    extraction: str
    start: str
    end: str
    first: str
    last: str


@dataclass
class Book:
    db: OracleClient
    client: httpx.AsyncClient
    auth: ProductionAuth
    role: RoleRecord
    peer: dict[str, str]
    kb: str
    doc: str
    recipe: str

    async def publish(self, base: Edition | None = None) -> Edition:
        version = uuid4().hex
        extraction = "ex_" + uuid4().hex
        first = f"合成資料の冒頭です。{version}の説明です。"
        last = f"合成資料の末尾です。{version}の補足です。"
        text = first + "\n" + last
        parsed = StructuredExtraction(raw_text=text)
        await self.db.upsert_document_extraction_artifact(
            document_id=self.doc,
            extraction_recipe_id=extraction,
            source_sha256=sha256(text.encode()).hexdigest(),
            extraction=parsed.to_document_payload(),
            status="materialized",
        )
        await self.db.upsert_chunk_set(
            chunk_set_id=version,
            document_id=self.doc,
            recipe_id=self.recipe,
            extraction_recipe_id=extraction,
        )
        # 別の版でも同じ要素 ID を使う。定位子は解析結果の ID まで対応する必要がある。
        chunks = [
            Chunk(
                text=first,
                index=0,
                start_offset=0,
                end_offset=len(first),
                metadata={"element_ids": "el-1", "page_start": 1, "page_end": 1},
            ),
            Chunk(
                text=last,
                index=1,
                start_offset=len(first) + 1,
                end_offset=len(text),
                metadata={"element_ids": "el-2", "page_start": 2, "page_end": 2},
            ),
        ]
        await self.db.save_chunk_preview(self.doc, parsed, chunks, chunk_set_id=version)
        await self.db.mark_chunk_set_indexed(chunk_set_id=version, chunk_count=2, vector_count=0)
        start, end = await self.db.list_chunk_set_chunks(version)
        await _switch(self.db, self.recipe, version, base.id if base else None, extraction)
        return Edition(version, extraction, start.chunk_id, end.chunk_id, first, last)

    def allow(self, enabled: bool) -> None:
        self.role = self.auth.store.update_role(
            replace(self.role, knowledge_base_ids={self.kb} if enabled else set()),
            expected_version=self.role.version,
        )

    async def expire(self, old: Edition) -> None:
        await _retired_ago(self.db, old.id, 8)
        assert (await _expire(self.db, self.recipe)).chunk_set_ids == (old.id,)

    async def read(
        self, tool: str = "source", *, error: str | None = None, peer: bool = False, **args: Any
    ) -> dict[str, Any]:
        response = await self.client.post(
            "/api/mcp",
            headers=self.peer if peer else None,
            json={
                "jsonrpc": "2.0",
                "id": 1,
                "method": "tools/call",
                "params": {
                    "name": "rag_read_" + tool,
                    "arguments": {"document_id": self.doc, **args},
                },
            },
        )
        assert response.status_code == 200, response.text[:200]
        result = response.json()["result"]
        assert result["isError"] is (error is not None), result
        body = dict(result["structuredContent"])
        if error:
            assert body["error_code"] == error
            assert "合成資料" not in json.dumps(result, ensure_ascii=False)
            assert self.doc not in response.text
        return body


@pytest.fixture
async def book(oracle_db: None, monkeypatch: pytest.MonkeyPatch) -> AsyncIterator[Book]:
    db = OracleClient()
    kb = await db.create_knowledge_base(name=uuid4().hex)
    doc = await db.create_document(
        file_name="合成資料.txt",
        object_storage_path=uuid4().hex + ".txt",
        content_type="text/plain",
        knowledge_base_ids=[kb.id],
    )
    recipe = await db.ensure_default_document_recipe(doc.id)
    # 共通認証の保管先だけをメモリに置き、実際の署名検証とロールの読み直しを通す。
    auth = enable_production_auth(monkeypatch)
    secret = secrets.token_hex(32)
    monkeypatch.setattr(get_settings(), "app_service_token_secret", secret)
    role = auth.create_role(["menu.search"], knowledge_base_ids=[kb.id])
    user = auth.create_user("reader", [role])
    peer = auth.user_with_permissions("peer", ["menu.search"], knowledge_base_ids=[kb.id])
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        server = uvicorn.Server(
            uvicorn.Config(app, lifespan="off", access_log=False, log_config=None, ws="none")
        )
        task = asyncio.create_task(server.serve(sockets=[sock]))
        try:
            async with asyncio.timeout(10):
                while not server.started:
                    if task.done():
                        await task
                        pytest.fail("サーバーの起動に失敗しました")
                    await asyncio.sleep(0.01)
            async with httpx.AsyncClient(
                base_url=f"http://127.0.0.1:{sock.getsockname()[1]}",
                headers=_token(user.user_uuid, secret=secret),
                trust_env=False,
                timeout=30,
            ) as client:
                yield Book(
                    db,
                    client,
                    auth,
                    role,
                    _token(peer.user_uuid, secret=secret),
                    kb.id,
                    doc.id,
                    str(recipe["recipe_id"]),
                )
        finally:
            server.should_exit = True
            await task


async def test_chunk_resume_does_not_move_to_latest_edition(book: Book) -> None:
    old = await book.publish()
    first = await book.read(chunk_id=old.start, max_chars=12)
    assert first["next_offset"]
    new = await book.publish(old)
    rest = await book.read(chunk_id=old.start, offset=first["next_offset"])
    assert first["text"] + rest["text"] == old.first
    assert rest["chunk_set_id"] == old.id
    assert (await book.read(chunk_id=new.start))["text"] == new.first


async def test_document_cursor_preserves_all_windows_after_reindex(book: Book) -> None:
    old = await book.publish()
    page = await book.read("document", max_chars=27)
    assert page["next_cursor"]
    new = await book.publish(old)
    fragments: list[str] = []
    for _ in range(10):
        assert page["chunk_set_id"] == old.id
        fragments.extend(page["text"][chunk["start"] : chunk["end"]] for chunk in page["chunks"])
        if not page["next_cursor"]:
            break
        page = await book.read("document", cursor=page["next_cursor"], max_chars=27)
    assert not page["next_cursor"] and "".join(fragments) == old.first + old.last
    current = await book.read("document")
    assert current["chunk_set_id"] == new.id and old.id not in current["text"]


async def test_element_locator_survives_same_element_id_in_different_extraction(book: Book) -> None:
    old = await book.publish()
    original = await book.read(chunk_id=old.end)
    locator = original["locator"]["element_locator"]
    assert old.extraction in locator
    new = await book.publish(old)
    from_element = await book.read(locator=locator)
    assert from_element["chunk_id"] == old.end and from_element["text"] == old.last
    current = await book.read(chunk_id=new.end)
    assert new.extraction in current["locator"]["element_locator"]


async def test_document_start_by_locator_and_by_page_have_distinct_versions(book: Book) -> None:
    old = await book.publish()
    before = await book.read("document", page=2)
    locator = before["chunks"][0]["element_locator"]
    assert locator
    new = await book.publish(old)
    retained = await book.read("document", locator=locator)
    active = await book.read("document", page=2)
    assert [c["chunk_id"] for c in retained["chunks"]] == [old.end]
    assert [c["chunk_id"] for c in active["chunks"]] == [new.end]


async def bookmark(book: Book, old: Edition, kind: str) -> tuple[str, dict[str, Any]]:
    if kind == "cursor":
        page = await book.read("document", max_chars=25)
        assert page["next_cursor"]
        return "document", {"cursor": page["next_cursor"]}
    first = await book.read(chunk_id=old.start, max_chars=9)
    assert first["next_offset"]
    if kind == "locator":
        locator = first["locator"]["element_locator"]
        assert locator
        return "source", {"locator": locator, "offset": first["next_offset"]}
    return "source", {"chunk_id": old.start, "offset": first["next_offset"]}


@pytest.mark.parametrize("kind", ["chunk", "cursor", "locator"])
async def test_expiry_reports_stale_to_authorized_reader(book: Book, kind: str) -> None:
    old = await book.publish()
    tool, args = await bookmark(book, old, kind)
    new = await book.publish(old)
    assert not (await _expire(book.db, book.recipe)).chunk_set_ids
    assert (await book.read(tool, **args))["chunk_set_id"] == old.id
    await book.expire(old)
    await book.read(tool, error=SOURCE_STALE_CODE, **args)
    assert (await book.read("document"))["chunk_set_id"] == new.id


@pytest.mark.parametrize("kind", ["chunk", "cursor", "locator"])
async def test_revocation_conceals_retention_status_from_same_token(book: Book, kind: str) -> None:
    old = await book.publish()
    tool, args = await bookmark(book, old, kind)
    await book.publish(old)
    book.allow(False)
    before = await book.read(tool, error=SOURCE_NOT_FOUND_CODE, **args)
    assert (await book.read(tool, peer=True, **args))["chunk_set_id"] == old.id
    await book.expire(old)
    after = await book.read(tool, error=SOURCE_NOT_FOUND_CODE, **args)
    assert before == after
    await book.read(tool, peer=True, error=SOURCE_STALE_CODE, **args)


async def test_regrant_restores_retained_cursor_without_issuing_another_token(book: Book) -> None:
    old = await book.publish()
    tool, args = await bookmark(book, old, "cursor")
    await book.publish(old)
    book.allow(False)
    await book.read(tool, error=SOURCE_NOT_FOUND_CODE, **args)
    book.allow(True)
    assert (await book.read(tool, **args))["chunk_set_id"] == old.id


async def test_rollback_does_not_expire_reactivated_edition(book: Book) -> None:
    old = await book.publish()
    tool, args = await bookmark(book, old, "cursor")
    new = await book.publish(old)
    await _retired_ago(book.db, old.id, 30)
    await _switch(book.db, book.recipe, old.id, new.id, old.extraction)
    assert not (await _expire(book.db, book.recipe)).chunk_set_ids
    assert (await book.read("document"))["chunk_set_id"] == old.id
    assert (await book.read(tool, **args))["chunk_set_id"] == old.id
    assert (await book.read(chunk_id=new.end))["text"] == new.last


async def test_cleaning_oldest_version_keeps_intermediate_cursor(book: Book) -> None:
    old = await book.publish()
    tool, first = await bookmark(book, old, "cursor")
    middle = await book.publish(old)
    _, second = await bookmark(book, middle, "cursor")
    latest = await book.publish(middle)
    await _retired_ago(book.db, old.id, 3)
    await _retired_ago(book.db, middle.id, 1)
    assert (await _expire(book.db, book.recipe, versions=1)).chunk_set_ids == (old.id,)
    await book.read(tool, error=SOURCE_STALE_CODE, **first)
    assert (await book.read(tool, **second))["chunk_set_id"] == middle.id
    assert (await book.read("document"))["chunk_set_id"] == latest.id


async def test_deletion_conceals_both_versions(book: Book) -> None:
    old = await book.publish()
    tool, args = await bookmark(book, old, "cursor")
    new = await book.publish(old)
    assert await book.db.delete_document(book.doc)
    await book.read(tool, error=SOURCE_NOT_FOUND_CODE, **args)
    await book.read(chunk_id=new.start, error=SOURCE_NOT_FOUND_CODE)


async def test_archiving_the_only_authorized_kb_removes_retained_window(book: Book) -> None:
    old = await book.publish()
    tool, args = await bookmark(book, old, "chunk")
    await book.publish(old)
    await book.db.archive_knowledge_base(book.kb)
    # アーカイブは所属を保ったまま検索対象から外す（#282）。文書自体は見える。
    await book.read(tool, error=SOURCE_STALE_CODE, **args)
    await book.read("document", error=SOURCE_NOT_FOUND_CODE)
    book.allow(False)
    await book.read(tool, error=SOURCE_NOT_FOUND_CODE, **args)
