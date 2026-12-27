"""API ルーターの集約。

`/api` の全 route は `authorize_api_request`（fail-closed の認証/RBAC。#214）を通る。
公開 path（`/health` `/ready` `/ready/database` `/auth/login`）以外はログインと、
権限 manifest（`app.security.permissions`）の権限が必要。未定義の path は 404 のまま。
"""

from fastapi import APIRouter, Depends
from pr_system_settings.chat_model import build_chat_model_router

from app.api.removed_fields import reject_removed_profile_fields
from app.api.routes import (
    chat,
    chat_attachments,
    document_categories,
    documents,
    evaluation,
    evaluation_testsets,
    feedback,
    figures,
    graph_config,
    graph_credential,
    graph_limits,
    graph_search,
    health,
    history,
    knowledge_bases,
    knowledge_graph_builds,
    language_pack,
    language_pack_reprocessing,
    mcp,
    personal_documents,
    search,
    search_answer_profile_knowledge,
    search_answer_profiles,
    services,
    settings,
    shared_chats,
    source_previews,
    support_guides,
    wiki,
    wiki_graph,
    wiki_search,
)
from app.config import get_settings
from app.rag.prompt_runtime import published_prompt_dependency
from app.rag.published_language_runtime import published_language_dependency
from app.security.dependencies import authorize_api_request
from app.security.router import router as security_router

api_router = APIRouter(
    dependencies=[Depends(authorize_api_request), Depends(reject_removed_profile_fields)]
)
api_router.include_router(health.router, tags=["health"])
api_router.include_router(graph_search.router, tags=["graph"])
api_router.include_router(graph_search.kb_router, tags=["knowledge-bases"])
api_router.include_router(
    knowledge_graph_builds.router, prefix="/knowledge-bases", tags=["knowledge-bases"]
)
# 認証（/auth/*）・ユーザー管理・ロール管理（platform の共通 router）と RAG の権限管理。
api_router.include_router(security_router)
api_router.include_router(
    language_pack_reprocessing.router, prefix="/documents", tags=["documents"]
)
api_router.include_router(
    documents.router,
    dependencies=[Depends(published_language_dependency), Depends(published_prompt_dependency)],
    prefix="/documents",
    tags=["documents"],
)
api_router.include_router(
    personal_documents.router,
    dependencies=[Depends(published_language_dependency), Depends(published_prompt_dependency)],
    prefix="/personal-documents",
    tags=["personal-documents"],
)
api_router.include_router(
    knowledge_bases.router,
    dependencies=[Depends(published_language_dependency), Depends(published_prompt_dependency)],
    prefix="/knowledge-bases",
    tags=["knowledge-bases"],
)
api_router.include_router(
    search_answer_profiles.router,
    prefix="/search-answer-profiles",
    tags=["search-answer-profiles"],
)
api_router.include_router(graph_config.router, prefix="/knowledge-bases", tags=["knowledge-bases"])
api_router.include_router(wiki.router, prefix="/knowledge-bases", tags=["knowledge-bases"])
# Wiki の図・検索は、別の文書への参照を公開中の言語資源の文書名の別名で照合する（#7098）。
# ``wiki.router``（構築の指定と状態）は読まず、構築の処理が開始時の公開版を自分で束ねる。
api_router.include_router(
    wiki_graph.router,
    dependencies=[Depends(published_language_dependency)],
    prefix="/knowledge-bases",
    tags=["knowledge-bases"],
)
api_router.include_router(wiki_search.profile_router, prefix="/wiki-search", tags=["wiki-search"])
api_router.include_router(
    wiki_search.explorer_router(wiki_search.profile_scope),
    dependencies=[Depends(published_language_dependency)],
    prefix="/wiki-search/profiles/{scope_id}",
    tags=["wiki-search"],
)
api_router.include_router(
    wiki_search.explorer_router(wiki_search.kb_scope),
    dependencies=[Depends(published_language_dependency)],
    prefix="/knowledge-bases/{scope_id}/wiki/explore",
    tags=["knowledge-bases"],
)
api_router.include_router(
    search_answer_profile_knowledge.router,
    dependencies=[Depends(published_language_dependency), Depends(published_prompt_dependency)],
    prefix="/search-answer-profiles",
    tags=["search-answer-profiles"],
)
api_router.include_router(
    support_guides.router,
    dependencies=[Depends(published_language_dependency), Depends(published_prompt_dependency)],
    prefix="/search-answer-profiles",
    tags=["search-answer-profiles"],
)
api_router.include_router(
    chat.router,
    dependencies=[Depends(published_language_dependency), Depends(published_prompt_dependency)],
    prefix="/chat",
    tags=["chat"],
)
# 会話の共有（3 製品共通の `/chat-shares`・`/shared-chats`。D-7303）。
api_router.include_router(shared_chats.router)
# チャットで選べるモデル（3 製品共通。#7234。`/api/chat-models`）。
api_router.include_router(build_chat_model_router(get_settings=lambda: get_settings()))
# チャットの添付（#2517。`/api/chat-attachments`）。
api_router.include_router(
    chat_attachments.router,
    dependencies=[Depends(published_language_dependency), Depends(published_prompt_dependency)],
)
api_router.include_router(
    search.router,
    dependencies=[Depends(published_language_dependency), Depends(published_prompt_dependency)],
    prefix="/search",
    tags=["search"],
)
api_router.include_router(
    history.router,
    dependencies=[Depends(published_language_dependency), Depends(published_prompt_dependency)],
    prefix="/history",
    tags=["history"],
)
api_router.include_router(
    document_categories.router, prefix="/document-categories", tags=["document-categories"]
)
api_router.include_router(
    evaluation_testsets.router,
    prefix="/evaluation/testsets",
    tags=["evaluation"],
)
api_router.include_router(
    evaluation.router,
    dependencies=[Depends(published_language_dependency), Depends(published_prompt_dependency)],
    prefix="/evaluation",
    tags=["evaluation"],
)
# 一覧の全文検索が、公開中の言語資源で検索語を分ける（#7098）。
api_router.include_router(
    feedback.router,
    dependencies=[Depends(published_language_dependency)],
    prefix="/feedback",
    tags=["feedback"],
)
api_router.include_router(graph_limits.router, prefix="/settings", tags=["settings"])
api_router.include_router(graph_credential.router, prefix="/settings", tags=["settings"])
api_router.include_router(settings.router, prefix="/settings", tags=["settings"])
api_router.include_router(
    settings.language_router,
    dependencies=[Depends(published_language_dependency)],
    prefix="/settings",
    tags=["settings"],
)
api_router.include_router(language_pack.router, prefix="/settings", tags=["settings"])
api_router.include_router(services.router, prefix="/services", tags=["services"])
# Agent から利用者として呼ぶ MCP（サービストークンで認証。#232）。
api_router.include_router(
    mcp.router,
    dependencies=[Depends(published_language_dependency), Depends(published_prompt_dependency)],
    prefix="/mcp",
    tags=["mcp"],
)
# MCP（rag_read_source の include_image_url）が作る、図を開く短命の署名つきの URL（#1311）。
# Cookie もサービストークンも使わず、path のトークンで route が認証する（manifest では公開 path）。
api_router.include_router(figures.router, prefix="/figures", tags=["mcp"])
# MCP（rag_read_source の include_preview）が作る、根拠の原文のプレビューの署名つきの URL（#2389）。
api_router.include_router(source_previews.router, prefix="/source-previews", tags=["mcp"])
