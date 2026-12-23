"""公開版の要求単位固定、SSE と子タスクの継承、非業務 API の分離。"""

import asyncio
from collections.abc import AsyncIterator, Callable
from typing import Any

import pytest
from fastapi import Depends, FastAPI
from fastapi.responses import StreamingResponse
from rag_parser_core.language import current_pack

from app.api.router import api_router
from app.api.routes import (
    chat,
    documents,
    evaluation,
    feedback,
    graph_governance,
    graph_search,
    mcp,
    search,
    settings,
    wiki_graph,
    wiki_search,
)
from app.rag import published_language_runtime as runtime
from app.rag.language_pack_releases import active_release
from app.rag.prompt_runtime import published_prompt_dependency
from app.security.router import router as security_router
from tests.language_release_api_support import FakeReleaseStore
from tests.support import AsgiTestClient

# 公開版の言語資源を束ねない router。回答フロー・モデルの呼び出し・本文の参照の読み取りを足した
# router はここへ入れず、``app/api/router.py`` で依存を付ける（付けないと組み込みの値で動く。
# #7096）。source_previews は公開 path なので、トークンを確かめた後に route の中で束ねる。wiki
# （構築の指定と状態）は読まず、構築の処理が自分で束ねる（どちらも #7098。
# ``test_published_language_surfaces.py`` で確かめる）。
UNBOUND_ROUTERS = {
    "app.api.routes.document_categories",
    "app.api.routes.evaluation_testsets",
    "app.api.routes.figures",
    "app.api.routes.graph_config",
    "app.api.routes.graph_credential",
    "app.api.routes.graph_limits",
    "app.api.routes.graph_search:kb_router",
    "app.api.routes.health",
    "app.api.routes.knowledge_graph_builds",
    "app.api.routes.language_pack",
    "app.api.routes.language_pack_reprocessing",
    "app.api.routes.search_answer_profiles",
    "app.api.routes.services",
    "app.api.routes.settings",
    "app.api.routes.source_previews",
    "app.api.routes.wiki",
    "app.api.routes.wiki_search:profile_router",
    "app.security.router",
}

# 言語資源は読むが、保存した指示を使うモデルの呼び出しが無い router。
MODEL_FREE_ROUTERS = {
    feedback.__name__,
    graph_governance.__name__,
    "app.api.routes.settings:language_router",
    wiki_graph.__name__,
    wiki_search.__name__,
}


def _included_routers(dependency: Callable[..., object]) -> tuple[set[str], set[str]]:
    """`/api` に載せた router の名前を、依存を付けたものと付けていないものに分ける。"""
    names = {
        id(graph_search.kb_router): "app.api.routes.graph_search:kb_router",
        id(security_router): "app.security.router",
        id(settings.router): "app.api.routes.settings",
        id(settings.language_router): "app.api.routes.settings:language_router",
        id(wiki_search.profile_router): "app.api.routes.wiki_search:profile_router",
    }
    bound: set[str] = set()
    unbound: set[str] = set()
    included: Any  # FastAPI の内部の型（`_IncludedRouter`）で、公開の型に依存の一覧が無い。
    for included in api_router.routes:
        # router を通さず直接足した route も、付け忘れとして見つける。
        router = getattr(included, "original_router", None)
        assert router is not None, included
        name = names.get(id(router)) or router.routes[0].endpoint.__module__
        dependencies = {item.dependency for item in included.include_context.dependencies}
        (bound if dependency in dependencies else unbound).add(name)
    return bound, unbound


def test_every_router_without_published_language_is_listed() -> None:
    """新しい router は、公開版の言語資源を束ねるか、束ねない一覧に載せるかを決める(#7096)。"""
    bound, unbound = _included_routers(runtime.published_language_dependency)
    assert unbound == UNBOUND_ROUTERS
    assert not bound & unbound
    assert {
        chat.__name__,
        documents.__name__,
        evaluation.__name__,
        graph_governance.__name__,
        graph_search.__name__,
        mcp.__name__,
        search.__name__,
        *MODEL_FREE_ROUTERS,
    } <= bound


def test_answer_routers_also_bind_published_prompts() -> None:
    """言語資源を束ねる router は、保存した指示を使うモデルを呼ばないものを除き、指示も束ねる。"""
    language, _ = _included_routers(runtime.published_language_dependency)
    prompts, _ = _included_routers(published_prompt_dependency)
    assert language - prompts == MODEL_FREE_ROUTERS


def test_stream_and_child_task_use_request_snapshot_until_completion(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    store = FakeReleaseStore()
    expected = store.snapshot.current

    async def initialized() -> Any:
        return store

    monkeypatch.setattr(runtime, "initialized_release_store", initialized)
    app = FastAPI()

    @app.get("/stream", dependencies=[Depends(runtime.published_language_dependency)])
    async def stream() -> StreamingResponse:
        async def child() -> str:
            await asyncio.sleep(0)
            assert active_release() == expected
            assert current_pack().hash == expected.hash
            return expected.id

        task = asyncio.create_task(child())

        async def events() -> AsyncIterator[str]:
            assert active_release() == expected
            yield await task
            await asyncio.sleep(0)
            assert active_release() == expected
            yield ":done"

        return StreamingResponse(events(), media_type="text/event-stream")

    response = AsgiTestClient(app).get("/stream")
    assert response.status_code == 200
    assert response.text == f"{expected.id}:done"
    assert active_release() is None
