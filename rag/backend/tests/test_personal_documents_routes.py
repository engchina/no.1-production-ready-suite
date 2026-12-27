"""個人用の資料が、他の利用者の経路のどれにも出ない（D-7274）。

経路の表（`USED`・`VIEWED`・`HIDDEN`）に、資料か回答を読む API をすべて書く。API を足すと
`test_every_route_that_reads_documents_is_classified` が落ちるので、どれに入れるかを決める。
迷ったら `HIDDEN`（個人用の資料は誰にも出ない）。
"""

import ast
import re
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import replace
from pathlib import Path

import pytest

from app.clients.oracle import (
    _oracle_access_predicate_sql,
    _oracle_access_predicates,
    _oracle_knowledge_base_access_predicate_sql,
    _oracle_membership_access_predicate_sql,
    _oracle_personal_predicate_sql,
)
from app.main import app
from app.mcp.profile_scope import ProfileScope, scoped_access
from app.rag.request_context import (
    NO_PERSONAL_SCOPE,
    AuditRequestContext,
    PersonalScope,
    current_audit_request_context,
    reset_audit_request_context,
    set_audit_request_context,
    without_access_scope,
)
from app.security.permissions import (
    ALL_PERMISSION_CODES,
    MENU_PERSONAL_DOCUMENTS,
    PERMISSION_CATALOG,
    PERSONAL_DOCUMENT_ONLY_ROUTES,
    PERSONAL_DOCUMENT_USE_ROUTES,
    PERSONAL_DOCUMENT_VIEW_ROUTES,
    ROUTE_PERMISSIONS,
    expand_permissions,
    personal_scope_for_route,
)
from tests.security_support import enable_production_auth, login
from tests.support import AsgiTestClient

client = AsgiTestClient(app)
_OPENAPI_GROUP = pytest.mark.xdist_group("rag-openapi")

# 本人の個人用の資料を使う API（system_admin でも、自分の分だけ）。
USED = [
    "POST /chat/conversations/{conversation_id}/excluded-documents/restore",
    "POST /chat/conversations/{conversation_id}/messages/stream",
    "GET /mcp",
    "POST /mcp",
    "POST /personal-documents",
    "GET /personal-documents/usage",
    "POST /personal-documents/{document_id}/ingestion",
    "POST /search",
    "POST /search/stream",
]
# 本人の個人用の資料を見る・消す API（system_admin は全員の分）。
VIEWED = [
    "GET /chat/conversations/{conversation_id}",
    "GET /chat/conversations/{conversation_id}/export",
    "GET /chat/conversations/{conversation_id}/messages/{assistant_message_id}/export",
    "POST /chat/conversations/{conversation_id}/branch",
    "GET /chat/conversations/{conversation_id}/messages/{assistant_message_id}/trace",
    "GET /chat/conversations/{conversation_id}/messages/{assistant_message_id}/trace"
    "/spans/{span_id}/{slot}/body",
    "GET /chat/conversations/{conversation_id}/messages/{message_id}/stream",
    "GET /documents/{document_id}",
    "GET /documents/{document_id}/chunks/{chunk_id}",
    "GET /documents/{document_id}/content",
    "GET /documents/{document_id}/preview-pages",
    "GET /documents/{document_id}/preview-pages/{page_number}",
    "GET /documents/{document_id}/reader",
    "GET /documents/{document_id}/recipes",
    "GET /documents/{document_id}/recipes/{recipe_id}/content",
    "GET /documents/{document_id}/recipes/{recipe_id}/crop",
    "GET /documents/{document_id}/recipes/{recipe_id}/preview-pages",
    "GET /documents/{document_id}/recipes/{recipe_id}/preview-pages/{page_number}",
    "GET /documents/{document_id}/recipes/{recipe_id}/preview-source",
    "GET /documents/{document_id}/recipes/{recipe_id}/reader",
    "POST /documents/{document_id}/recipes/{recipe_id}/text-window",
    "GET /documents/{document_id}/source-map",
    "GET /documents/{document_id}/summary",
    "POST /documents/{document_id}/text-window",
    "GET /figures",
    "GET /figures/{token}",
    "GET /history/runs/{run_id}",
    "GET /history/runs/{run_id}/trace",
    "GET /history/runs/{run_id}/trace/spans/{span_id}/{slot}/body",
    "GET /personal-documents",
    "DELETE /personal-documents/{document_id}",
    "GET /personal-documents/{document_id}",
    "GET /search/answers/{trace_id}",
    "GET /search/answers/{trace_id}/trace",
    "GET /search/answers/{trace_id}/trace/spans/{span_id}/{slot}/body",
    "GET /search/runs/{run_id}/trace",
    "GET /search/runs/{run_id}/trace/spans/{span_id}/{slot}/body",
    "GET /source-previews/{token}/content",
    "GET /source-previews/{token}/pages/{page_number}",
]
# 「個人用の資料」の権限だけで開ける API。
ONLY_PERSONAL = [
    "GET /documents/upload-policy",
    "GET /documents/{document_id}",
    "GET /documents/{document_id}/content",
    "GET /documents/{document_id}/preview-pages",
    "GET /documents/{document_id}/preview-pages/{page_number}",
    "GET /documents/{document_id}/recipes",
    "GET /documents/{document_id}/recipes/{recipe_id}/content",
    "GET /documents/{document_id}/recipes/{recipe_id}/preview-pages",
    "GET /documents/{document_id}/recipes/{recipe_id}/preview-pages/{page_number}",
    "GET /documents/{document_id}/recipes/{recipe_id}/reader",
    "POST /documents/{document_id}/recipes/{recipe_id}/text-window",
    "GET /documents/{document_id}/summary",
    "POST /documents/{document_id}/text-window",
    "GET /personal-documents",
    "POST /personal-documents",
    "GET /personal-documents/usage",
    "DELETE /personal-documents/{document_id}",
    "GET /personal-documents/{document_id}",
    "POST /personal-documents/{document_id}/ingestion",
]
# 個人用の資料が、本人にも system_admin にも出ない API（一覧・件数・分類・プロファイル・評価など）。
HIDDEN = [
    "GET /chat/conversations",
    "POST /chat/conversations",
    # 本人の会話の本文だけを探す。資料・根拠は読まない（#7301）。
    "POST /chat/conversations/search",
    "DELETE /chat/conversations/{conversation_id}",
    "PATCH /chat/conversations/{conversation_id}",
    "POST /chat/conversations/{conversation_id}/messages/{message_id}/cancel",
    "GET /chat/models",
    "GET /document-categories",
    "POST /document-categories",
    "POST /document-categories/outside",
    "DELETE /document-categories/{category_id}",
    "PATCH /document-categories/{category_id}",
    "POST /document-categories/{category_id}/move",
    "GET /documents",
    "POST /documents/batch-upload",
    "POST /documents/classifications/bulk",
    "GET /documents/delete-impact",
    "GET /documents/ids",
    "GET /documents/ingestion-jobs",
    "POST /documents/ingestion-jobs/bulk",
    "POST /documents/ingestion-jobs/drain",
    "GET /documents/ingestion-jobs/{job_id}",
    "POST /documents/ingestion-jobs/{job_id}/cancel",
    "POST /documents/ingestion-jobs/{job_id}/retry",
    "POST /documents/language-pack/reprocessing-jobs",
    "POST /documents/language-pack/reprocessing-targets",
    "POST /documents/upload",
    "GET /documents/upload-policy",
    "DELETE /documents/{document_id}",
    "GET /documents/{document_id}/chunk-sets",
    "PUT /documents/{document_id}/classification",
    "GET /documents/{document_id}/ingestion-jobs",
    "POST /documents/{document_id}/ingestion-jobs",
    "GET /documents/{document_id}/ingestion-segments",
    "POST /documents/{document_id}/ingestion-segments/retry",
    "GET /documents/{document_id}/knowledge-bases",
    "PUT /documents/{document_id}/knowledge-bases",
    "POST /documents/{document_id}/recipes",
    "DELETE /documents/{document_id}/recipes/{recipe_id}",
    "PUT /documents/{document_id}/recipes/{recipe_id}",
    "POST /documents/{document_id}/recipes/{recipe_id}/approve",
    "POST /documents/{document_id}/recipes/{recipe_id}/chunk-preview",
    "GET /documents/{document_id}/recipes/{recipe_id}/chunk-set-diff",
    "GET /documents/{document_id}/recipes/{recipe_id}/chunk-window",
    "GET /documents/{document_id}/recipes/{recipe_id}/chunks",
    "GET /documents/{document_id}/recipes/{recipe_id}/extraction-export",
    "GET /documents/{document_id}/recipes/{recipe_id}/extraction-revisions",
    "GET /documents/{document_id}/recipes/{recipe_id}/extraction-revisions/{revision_no}/diff",
    "POST /documents/{document_id}/recipes/{recipe_id}/extraction-revisions/{revision_no}/restore",
    "GET /documents/{document_id}/recipes/{recipe_id}/extraction-view",
    "POST /documents/{document_id}/recipes/{recipe_id}/ingestion-jobs",
    "PATCH /documents/{document_id}/recipes/{recipe_id}/review-edits",
    "GET /documents/{document_id}/recipes/{recipe_id}/source-map",
    "GET /documents/{document_id}/recipes/{recipe_id}/versions",
    "DELETE /documents/{document_id}/recipes/{recipe_id}/versions/{chunk_set_id}",
    "POST /documents/{document_id}/recipes/{recipe_id}/versions/{chunk_set_id}/activate",
    "DELETE /documents/{document_id}/sections",
    "GET /documents/{document_id}/sections",
    "PUT /documents/{document_id}/sections",
    "GET /documents/{document_id}/sections/revisions",
    "GET /documents/{document_id}/sections/revisions/{revision_no}/diff",
    "POST /documents/{document_id}/sections/revisions/{revision_no}/restore",
    "POST /documents/{document_id}/summary",
    "PUT /documents/{document_id}/superseded-by",
    "POST /evaluation/cases/import",
    "GET /evaluation/cases/template",
    "GET /evaluation/jobs",
    "POST /evaluation/jobs/run",
    "GET /evaluation/jobs/{job_id}",
    "POST /evaluation/jobs/{job_id}/cancel",
    "POST /evaluation/jobs/{job_id}/results.xlsx",
    "GET /evaluation/models",
    "POST /evaluation/run",
    "GET /evaluation/testsets",
    "POST /evaluation/testsets",
    "POST /evaluation/testsets/import",
    "GET /evaluation/testsets/sources",
    "POST /evaluation/testsets/sources/items",
    "GET /evaluation/testsets/{draft_id}",
    "PUT /evaluation/testsets/{draft_id}",
    "GET /evaluation/testsets/{draft_id}/export.xlsx",
    "POST /evaluation/testsets/{draft_id}/prepare",
    "GET /feedback",
    "POST /feedback",
    "GET /feedback/current",
    "GET /feedback/{feedback_id}",
    "POST /feedback/{feedback_id}/approved-faq",
    "GET /feedback/{feedback_id}/evaluation-case",
    "POST /graph/neighbors",
    "POST /graph/paths",
    "GET /graph/profiles/{profile_id}/scope",
    "GET /graph/runs/{run_id}/evidence",
    "POST /graph/search",
    "GET /history/runs",
    "GET /knowledge-bases",
    "POST /knowledge-bases",
    "GET /knowledge-bases/count",
    "GET /knowledge-bases/{knowledge_base_id}",
    "PATCH /knowledge-bases/{knowledge_base_id}",
    "POST /knowledge-bases/{knowledge_base_id}/archive",
    "POST /knowledge-bases/{knowledge_base_id}/documents",
    "DELETE /knowledge-bases/{knowledge_base_id}/documents/{document_id}",
    "GET /knowledge-bases/{knowledge_base_id}/extraction-fields",
    "PUT /knowledge-bases/{knowledge_base_id}/extraction-fields",
    "DELETE /knowledge-bases/{knowledge_base_id}/graph",
    "GET /knowledge-bases/{knowledge_base_id}/graph/builds",
    "POST /knowledge-bases/{knowledge_base_id}/graph/builds",
    "GET /knowledge-bases/{knowledge_base_id}/graph/builds/{build_id}",
    "POST /knowledge-bases/{knowledge_base_id}/graph/builds/{build_id}/cancel",
    "GET /knowledge-bases/{knowledge_base_id}/graph/config",
    "PUT /knowledge-bases/{knowledge_base_id}/graph/config",
    "POST /knowledge-bases/{knowledge_base_id}/graph/estimates",
    "POST /knowledge-bases/{knowledge_base_id}/graph/find",
    "POST /knowledge-bases/{knowledge_base_id}/graph/neighbors",
    "GET /knowledge-bases/{knowledge_base_id}/graph/overview",
    "POST /knowledge-bases/{knowledge_base_id}/graph/paths",
    "POST /knowledge-bases/{knowledge_base_id}/graph/search",
    "GET /knowledge-bases/{knowledge_base_id}/wiki",
    "POST /knowledge-bases/{knowledge_base_id}/wiki/build",
    "POST /knowledge-bases/{knowledge_base_id}/wiki/documents/{document_id}/build",
    "GET /knowledge-bases/{knowledge_base_id}/wiki/graph",
    "GET /knowledge-bases/{knowledge_base_id}/wiki/graph/document-count",
    "GET /knowledge-bases/{knowledge_base_id}/wiki/graph/documents/{document_id}/locate",
    "GET /knowledge-bases/{knowledge_base_id}/wiki/graph/documents/{document_id}/tree",
    "GET /knowledge-bases/{knowledge_base_id}/wiki/graph/search",
    "GET /knowledge-bases/{knowledge_base_id}/wiki/graph/units/{unit_id}",
    "GET /knowledge-bases/{knowledge_base_id}/wiki/graph/units/{unit_id}/relations",
    "POST /knowledge-bases/{scope_id}/wiki/explore/connections",
    "GET /knowledge-bases/{scope_id}/wiki/explore/document-count",
    "GET /knowledge-bases/{scope_id}/wiki/explore/document-graph",
    "GET /knowledge-bases/{scope_id}/wiki/explore/documents",
    "GET /knowledge-bases/{scope_id}/wiki/explore/documents/{document_id}/locate",
    "GET /knowledge-bases/{scope_id}/wiki/explore/documents/{document_id}/tree",
    "POST /knowledge-bases/{scope_id}/wiki/explore/neighborhood",
    "GET /knowledge-bases/{scope_id}/wiki/explore/scope",
    "POST /knowledge-bases/{scope_id}/wiki/explore/search",
    "POST /knowledge-bases/{scope_id}/wiki/explore/search/stream",
    "GET /knowledge-bases/{scope_id}/wiki/explore/units/{unit_id}",
    "GET /knowledge-bases/{scope_id}/wiki/explore/units/{unit_id}/relations",
    "GET /search-answer-profiles",
    "POST /search-answer-profiles",
    "GET /search-answer-profiles/answer-models",
    "GET /search-answer-profiles/inherited-contact",
    "GET /search-answer-profiles/{search_answer_profile_id}",
    "PATCH /search-answer-profiles/{search_answer_profile_id}",
    "GET /search-answer-profiles/{search_answer_profile_id}/approved-faq",
    "POST /search-answer-profiles/{search_answer_profile_id}/approved-faq",
    "POST /search-answer-profiles/{search_answer_profile_id}/approved-faq/delete",
    "POST /search-answer-profiles/{search_answer_profile_id}/approved-faq/import",
    "POST /search-answer-profiles/{search_answer_profile_id}/approved-faq/import/preview",
    "GET /search-answer-profiles/{search_answer_profile_id}/approved-faq/import/template",
    "PUT /search-answer-profiles/{search_answer_profile_id}/approved-faq/settings",
    "POST /search-answer-profiles/{search_answer_profile_id}/approved-faq/suggest",
    "POST /search-answer-profiles/{search_answer_profile_id}/archive",
    "POST /search-answer-profiles/{search_answer_profile_id}/clarifications/suggest",
    "GET /search-answer-profiles/{search_answer_profile_id}/runtime-knowledge",
    "POST /search-answer-profiles/{search_answer_profile_id}/runtime-knowledge/edit",
    "GET /search-answer-profiles/{search_answer_profile_id}/support-guides",
    "POST /search-answer-profiles/{search_answer_profile_id}/support-guides",
    "DELETE /search-answer-profiles/{search_answer_profile_id}/support-guides/{guide_id}",
    "GET /search-answer-profiles/{search_answer_profile_id}/support-guides/{guide_id}",
    "PUT /search-answer-profiles/{search_answer_profile_id}/support-guides/{guide_id}",
    "POST /search-answer-profiles/{search_answer_profile_id}/support-guides/{guide_id}/publish",
    "GET /search-answer-profiles/{search_answer_profile_id}/support-guides/{guide_id}"
    "/revisions/{revision}",
    "POST /search-answer-profiles/{search_answer_profile_id}/support-guides/{guide_id}/rollback",
    "POST /search-answer-profiles/{search_answer_profile_id}/support-guides/{guide_id}/try",
    "GET /search/answers",
    "GET /search/extraction-fields",
    "GET /search/file-scope",
    "GET /search/models",
    "GET /security/access-targets/knowledge-bases",
    "GET /security/access-targets/search-answer-profiles",
    "POST /wiki-search/profiles/{scope_id}/connections",
    "GET /wiki-search/profiles/{scope_id}/document-count",
    "GET /wiki-search/profiles/{scope_id}/document-graph",
    "GET /wiki-search/profiles/{scope_id}/documents",
    "GET /wiki-search/profiles/{scope_id}/documents/{document_id}/locate",
    "GET /wiki-search/profiles/{scope_id}/documents/{document_id}/tree",
    "POST /wiki-search/profiles/{scope_id}/neighborhood",
    "GET /wiki-search/profiles/{scope_id}/scope",
    "POST /wiki-search/profiles/{scope_id}/search",
    "POST /wiki-search/profiles/{scope_id}/search/stream",
    "GET /wiki-search/profiles/{scope_id}/units/{unit_id}",
    "GET /wiki-search/profiles/{scope_id}/units/{unit_id}/relations",
    "GET /wiki-search/runs/{run_id}/trace",
]

# 共通の条件を呼ばない SQL の関数と、その理由。
UNSCOPED_SQL = [
    # 呼び出し元が範囲の中の文書・取り込みの job を確かめた後に、その ID だけを読み書きする
    "clients/chunk_carryover_store.py:record_retired_chunk_hashes",
    "clients/chunk_set_retention_store.py:_unreferenced_paths",
    "clients/chunk_set_retention_store.py:expire_recipe",
    "clients/chunk_set_version_store.py:list_versions",
    "clients/document_cleanup_store.py:document_exists",
    "clients/document_cleanup_store.py:referenced_uris",
    "clients/document_summary_store.py:save_ready",
    "clients/entity_store.py:_chunks_by_id",
    "clients/entity_store.py:chunk_set_source_chunks",
    "clients/oracle.py:_lock_document_with_served_output",
    "clients/oracle.py:_record_extracted_text_hash",
    "clients/oracle.py:_save_index_with_oracle",
    "clients/oracle.py:_select_document_membership_knowledge_base_ids",
    "clients/oracle.py:_switch_active_chunk_set",
    "clients/oracle.py:_touch_documents",
    "clients/oracle.py:_update_chunk_set_embeddings_with_oracle",
    "clients/oracle.py:_validate_superseded_by",
    "clients/oracle.py:count_chunk_set_chunks",
    "clients/oracle.py:delete_document_recipe",
    "clients/section_map_store.py:document_chunk_sets",
    "clients/section_map_store.py:replace_chunk_set_section_maps",
    "clients/section_revision_store.py:_lock_document",
    "clients/wiki_graph_index.py:index_document",
    "clients/wiki_reference_index.py:index_references",
    "clients/chunk_carryover_store.py:chunk_set_diff",
    "clients/chunk_set_retention_store.py:_derived_paths",
    "clients/chunk_set_version_store.py:_ACTIVE_JOB_SQL",
    "clients/chunk_set_version_store.py:_held_candidate",
    "clients/chunk_set_version_store.py:_point_recipe_at",
    "clients/chunk_set_version_store.py:_remove_candidate",
    "clients/chunk_set_version_store.py:_restore_switch",
    "clients/chunk_set_version_store.py:_write_metrics",
    "clients/chunk_set_version_store.py:activate_version",
    "clients/chunk_set_version_store.py:hold_candidate",
    "clients/chunk_set_version_store.py:remove_discarded",
    "clients/document_summary_store.py:targets",
    "clients/extraction_revision_store.py:SERVED_EXTRACTIONS_OF_RECIPE_SQL",
    "clients/extraction_revision_store.py:_used_extraction_ids",
    "clients/extraction_revision_store.py:commit_extraction_revision",
    "clients/oracle.py:_create_ingestion_job_with_oracle",
    "clients/oracle.py:_delete_chunk_set_outputs",
    "clients/oracle.py:_delete_unpublished_chunk_sets",
    "clients/oracle.py:_lock_recipe_at_base",
    "clients/oracle.py:_lock_recipe_for_review_change",
    "clients/oracle.py:_reset_document_chunk_outputs_with_oracle",
    "clients/oracle.py:_reset_document_index_outputs_with_oracle",
    "clients/oracle.py:_reset_document_ingestion_outputs_with_oracle",
    "clients/oracle.py:_update_document_status_with_oracle",
    "clients/oracle.py:activate_recipe_chunk_set",
    "clients/oracle.py:change_document_categories",
    "clients/oracle.py:chunk_set_extraction_recipe_ids",
    "clients/oracle.py:chunk_set_source_derivation",
    "clients/oracle.py:clone_recipe_chunk_set_chunks",
    "clients/oracle.py:create_document_recipe",
    "clients/oracle.py:delete_document_rows",
    "clients/oracle.py:discard_recipe_candidate_chunk_set",
    "clients/oracle.py:document_extraction_recipe_subset",
    "clients/oracle.py:document_has_served_output",
    "clients/oracle.py:extraction_source_derivation",
    "clients/oracle.py:get_chunk_set",
    "clients/oracle.py:get_document_extraction_artifact",
    "clients/oracle.py:get_document_sections",
    "clients/oracle.py:get_latest_recipe_chunk_set",
    "clients/oracle.py:list_chunk_set_chunk_window",
    "clients/oracle.py:list_document_chunk_sets",
    "clients/oracle.py:mark_chunk_set_chunked",
    "clients/oracle.py:mark_chunk_set_indexed",
    "clients/oracle.py:recipe_version_exists",
    "clients/oracle.py:record_ingestion_startup_failure",
    "clients/oracle.py:served_extraction_ids",
    "clients/oracle.py:update_document_recipe_config",
    "clients/oracle.py:update_document_recipe_status",
    "clients/oracle_bulk_ingestion_store.py:_insert_queued_jobs",
    "clients/oracle_bulk_ingestion_store.py:_job_state_query",
    "clients/recipe_version_log.py:INSERT_RECIPE_VERSION_LOG_SQL",
    "clients/section_revision_store.py:_current_row",
    "clients/section_revision_store.py:_write_current_row",
    "clients/section_revision_store.py:commit_section_reset",
    "clients/wiki_store.py:enqueue",
    # 検索の条件（`where_sql`。共通の条件を含む）を引数で受け取るか、結果を範囲で確かめる
    "clients/entity_store.py:_attribute_hop_links",
    "clients/entity_store.py:_label_evidence",
    "clients/entity_store.py:_usable_alias_sql",
    "clients/oracle.py:_chunked_result_sql",
    "clients/oracle.py:_keyword_search_sql",
    "clients/oracle.py:_native_exact_vector_statement",
    "clients/oracle.py:_oracle_document_knowledge_base_scope_predicates",
    "clients/entity_store.py:_visible_document_ids",
    "clients/oracle.py:_ACTIVE_CHUNK_PREFILTER_SQL",
    "clients/oracle.py:_DOCUMENT_LIST_COLUMNS_SQL",
    "clients/oracle.py:_DOCUMENT_LIST_QUEUED_PHASE_SQL",
    "clients/oracle.py:_DOCUMENT_LIST_STATUS_SQL",
    "clients/oracle.py:_DOCUMENT_LIST_UPDATED_AT_SQL",
    "clients/oracle.py:_DUPLICATE_HAS_OWN_INDEX_SQL",
    "clients/oracle.py:_direct_membership_sql",
    "clients/oracle.py:_superseded_source_sql",
    "clients/oracle.py:_NATIVE_SCOPE_JOINS",
    "clients/oracle.py:_extraction_field_where",
    "clients/oracle.py:_language_pack_status_sql",
    "clients/oracle.py:_oracle_membership_access_predicate_sql",
    "clients/oracle.py:_oracle_retrieval_clauses",
    "clients/oracle.py:_oracle_retrieval_where",
    "clients/oracle.py:_read_native_scope",
    "clients/oracle.py:_vector_search_sql",
    "clients/oracle.py:chunk_set_first_page_contexts",
    "clients/oracle.py:document_reading_index",
    "clients/oracle.py:evaluation_corpus_rows",
    "clients/section_map_store.py:chunk_set_ids_with_prefix",
    "clients/section_map_store.py:readable_chunk_set",
    # 共通の条件を含む `wiki_scope` / `graph_scope` を使うか、その結果の中だけを読む
    "clients/wiki_graph_store.py:_document_scope",
    "clients/wiki_graph_store.py:_reference_targets",
    "clients/wiki_graph_store.py:_source_chunks",
    "clients/wiki_graph_store.py:_unit_refs",
    "clients/wiki_graph_store.py:hit_summaries",
    "clients/wiki_store.py:document_ids",
    "clients/wiki_store.py:read_sources",
    "clients/wiki_store.py:revision_fingerprint",
    "clients/wiki_store.py:source_units",
    "clients/wiki_store.py:WIKI_PAGE_FROM",
    "clients/wiki_store.py:WIKI_SCOPED_FROM",
    "clients/wiki_store.py:_CURRENT_SETS_SQL",
    "clients/wiki_store.py:wiki_scope",
    # 範囲の中のナレッジベースのグラフだけを扱う（個人用のナレッジベースにはグラフが無い）
    "clients/graph_delete.py:delete_graph",
    "clients/graph_expiration.py:expire",
    "clients/graph_expiration.py:pending",
    "clients/graph_limits.py:inputs",
    "clients/graph_publication.py:_review_scope",
    "clients/graph_build_inputs.py:load_graph_inputs",
    "clients/graph_retention.py:_TABLES",
    # 分類の改名・削除（個人用の資料に分類は無い）
    "clients/document_category_store.py:delete",
    "clients/document_category_store.py:rename",
    # 取り込みの worker が、個人用を含む全部の job・保持期限の切れた版を扱う（内容を返さない）
    "clients/chunk_set_retention_store.py:due_recipe_ids",
    "clients/oracle.py:_claim_ingestion_job_with_oracle",
    "clients/oracle.py:_heartbeat_ingestion_jobs_with_oracle",
    "clients/oracle.py:_raise_if_job_fence_lost",
    "clients/oracle.py:_update_ingestion_job_progress_with_oracle",
    "clients/oracle.py:ingestion_dispatch_key_sql",
    "clients/oracle.py:pin_ingestion_job_language_pack",
    "clients/oracle.py:save_ingestion_attempt_receipt",
    # 回答の記録（書き込み・印だけの読み取り・持ち主の hash だけの照合・保持期限の削除・
    # 見える範囲を確かめた後の更新）
    "clients/oracle.py:_feedback_personal_binds",
    "clients/oracle.py:_write_answer_record",
    "clients/oracle.py:answer_owner_for_feedback",
    "clients/oracle.py:purge_answer_records",
    "clients/oracle.py:save_answer_evaluation",
    # schema の DDL・起動時の処理・運用の CLI（利用者の要求では動かない）
    "clients/graph_delete.py:delete_all_graphs",
    "clients/entity_store.py:list_rebuild_targets",
    "clients/entity_store.py:extraction_title_texts",
    "clients/native_hybrid_schema.py:chunk_embedding_trigger_sql",
    "clients/native_hybrid_schema.py:_NATIVE_SCOPE_TRIGGER_SQL",
    "clients/native_hybrid_schema.py:native_hybrid_migration_sql",
    "clients/native_hybrid_schema.py:native_hybrid_missing_scope_migration_sql",
    "clients/native_hybrid_schema.py:native_hybrid_scope_migration_sql",
    "clients/oracle.py:_ensure_default_knowledge_base",
    "clients/oracle.py:list_document_classifications_for_normalization",
    "clients/oracle.py:update_document_classification_for_normalization",
    "clients/section_map_store.py:indexed_document_ids",
    "rag/oracle_schema.py:chunk_embeddings_migration_sql",
    "rag/oracle_schema.py:cited_evidence_migration_sql",
    "rag/oracle_schema.py:remove_raptor_sql",
    "rag/oracle_schema.py:restore_document_classification_migration_sql",
    "rag/search_answer_profile_migration.py:rename_sql",
    "rag/system_schema.py:_assert_no_active_jobs",
    "rag/variant_backfill_cli.py:variant_backfill_checks",
    "rag/vector_recall_cli.py:cleanup",
    "rag/vector_recall_cli.py:foreign_documents",
    "clients/wiki_store.py:backfill_unit_titles",
]


@contextmanager
def scope_context(context: AuditRequestContext) -> Iterator[None]:
    token = set_audit_request_context(context)
    try:
        yield
    finally:
        reset_audit_request_context(token)


# 資料・回答・ナレッジベースを読む API の区分。
_READS_DOCUMENTS = re.compile(
    r"^/(chat|document-categories|documents|evaluation|feedback|figures|graph|history"
    r"|knowledge-bases|mcp|personal-documents|search|search-answer-profiles|source-previews"
    r"|wiki-search)(/|$)|^/security/access-targets"
)


def _names(routes: frozenset[tuple[str, str]]) -> set[str]:
    return {f"{method} {path}" for method, path in routes}


@_OPENAPI_GROUP
def test_every_route_that_reads_documents_is_classified() -> None:
    """資料を読む API を足したら、個人用の資料を出すか・出さないかを必ず決める。"""
    routes = {
        f"{method.upper()} {path.removeprefix('/api')}"
        for path, methods in app.openapi()["paths"].items()
        if path.startswith("/api")
        for method in methods
    } | {"GET /mcp", "POST /mcp"}
    reading = {item for item in routes if _READS_DOCUMENTS.search(item.split(" ", 1)[1])}
    listed = [*USED, *VIEWED, *HIDDEN]
    assert len(listed) == len(set(listed))
    assert reading == set(listed)


def test_tables_match_the_classification() -> None:
    assert _names(PERSONAL_DOCUMENT_USE_ROUTES) == set(USED)
    assert _names(PERSONAL_DOCUMENT_VIEW_ROUTES) == set(VIEWED)
    assert _names(PERSONAL_DOCUMENT_ONLY_ROUTES) == set(ONLY_PERSONAL)
    # 共通の資料を変える API は、個人用の権限で開かない。
    assert {item for item in ONLY_PERSONAL if not item.startswith("GET ")} == {
        "POST /documents/{document_id}/recipes/{recipe_id}/text-window",
        "POST /documents/{document_id}/text-window",
        "POST /personal-documents",
        "POST /personal-documents/{document_id}/ingestion",
        "DELETE /personal-documents/{document_id}",
    }


def _scope(operation: str, permissions: set[str], *, admin: bool = False) -> PersonalScope:
    method, path = operation.split(" ", 1)
    return personal_scope_for_route(
        method, path, user_uuid="me", permissions=permissions, is_system_admin=admin
    )


@pytest.mark.parametrize("operation", [*USED, *VIEWED, *HIDDEN])
def test_scope_of_each_route(operation: str) -> None:
    """本人は自分の資料だけ。system_admin が他人の資料を見られるのは、見る API だけ。"""
    everything = set(ALL_PERMISSION_CODES)
    shared = everything - {MENU_PERSONAL_DOCUMENTS}
    assert _scope(operation, shared) == NO_PERSONAL_SCOPE, "権限の無い人"
    mine = _scope(operation, everything)
    admin = _scope(operation, everything, admin=True)
    if operation in HIDDEN:
        assert mine == admin == NO_PERSONAL_SCOPE
        return
    assert (mine.owner_user_uuid, mine.all_owners) == ("me", False)
    # 個人用の資料の API は、共通の資料の権限があっても個人用だけ。
    assert mine.only is ("/personal-documents" in operation)
    if operation in USED:
        assert (admin.owner_user_uuid, admin.all_owners) == ("me", False)
    else:
        assert admin.all_owners


@pytest.mark.parametrize("operation", ONLY_PERSONAL)
def test_personal_permission_alone_reaches_only_personal_documents(operation: str) -> None:
    if operation == "GET /documents/upload-policy":
        return  # 資料を読まない
    assert _scope(operation, {MENU_PERSONAL_DOCUMENTS}).only


def _url(operation: str) -> tuple[str, str]:
    method, path = operation.split(" ", 1)
    for name in ("page_number", "revision_no", "revision"):
        path = path.replace(f"{{{name}}}", "1")
    return method, "/api" + re.sub(r"\{\w+\}", "x", path)


@pytest.mark.parametrize(
    "operation",
    [
        f"{method} {path}"
        for (method, path), codes in sorted(ROUTE_PERMISSIONS.items())
        if MENU_PERSONAL_DOCUMENTS not in codes
    ],
)
def test_personal_permission_alone_is_denied_everywhere_else(
    monkeypatch: pytest.MonkeyPatch, operation: str
) -> None:
    """個人用の資料の権限だけで、共通の資料・設定・ほかの機能を使えない（全 API）。"""
    auth = enable_production_auth(monkeypatch)
    auth.user_with_permissions("me", [MENU_PERSONAL_DOCUMENTS], knowledge_base_ids=["kb-a"])
    method, url = _url(operation)
    response = client.request(method, url, headers=login(client, "me"))
    assert response.status_code == 403, response.text


def test_permission_is_not_granted_by_any_other() -> None:
    for item in PERMISSION_CATALOG:
        if item.code != MENU_PERSONAL_DOCUMENTS:
            assert MENU_PERSONAL_DOCUMENTS not in expand_permissions([item.code]), item.code
    assert expand_permissions([MENU_PERSONAL_DOCUMENTS]) == {MENU_PERSONAL_DOCUMENTS}


# ---- 範囲の条件（共通の 1 か所） ----

_UNLIMITED = AuditRequestContext()
_LIMITED = AuditRequestContext(allowed_knowledge_base_ids=frozenset({"kb-a"}))


@pytest.mark.parametrize("shared", [_UNLIMITED, _LIMITED], ids=["制限なし", "制限あり"])
def test_personal_rows_are_excluded_even_without_limits(shared: AuditRequestContext) -> None:
    """ナレッジベースの範囲が「制限なし」でも、個人用の行を必ず除く。"""
    with scope_context(shared):
        for sql in (
            _oracle_access_predicate_sql(alias="d"),
            _oracle_knowledge_base_access_predicate_sql(alias="d"),
            _oracle_personal_predicate_sql("d.owner_user_uuid"),
        ):
            assert "d.owner_user_uuid IS NULL" in sql
        assert "owner_user_uuid IS NULL" in _oracle_membership_access_predicate_sql()
    with scope_context(replace(shared, personal=PersonalScope(owner_user_uuid="me"))):
        sql = _oracle_access_predicates(alias="d")[-1]
        # 外側を括弧で閉じる（ほかの条件と AND でつないでも、OR が広がらない）。
        assert sql.startswith("((d.owner_user_uuid IS NULL")
        assert sql.endswith(") OR d.owner_user_uuid = :personal_owner_user_uuid)")
    with scope_context(replace(shared, personal=PersonalScope(owner_user_uuid="me", only=True))):
        assert _oracle_access_predicates(alias="d")[-1] == (
            "d.owner_user_uuid = :personal_owner_user_uuid"
        )
    with scope_context(replace(shared, personal=PersonalScope(only=True))):
        assert _oracle_access_predicates(alias="d")[-1] == "1 = 0"


def test_business_agent_scope_drops_personal_documents() -> None:
    """データの範囲（`profile_ids`）のある業務 Agent と、利用者の分からない要求では使わない。"""
    mine = AuditRequestContext(personal=PersonalScope(owner_user_uuid="me"))
    with scope_context(mine):
        with scoped_access(
            ProfileScope(profile_ids=frozenset({"p"}), knowledge_base_ids={"p": ("kb-a",)})
        ):
            assert current_audit_request_context().personal == NO_PERSONAL_SCOPE
        with scoped_access(None):
            assert current_audit_request_context().personal.owner_user_uuid == "me"
    assert without_access_scope(mine).personal == NO_PERSONAL_SCOPE


# ---- 範囲の条件を呼ばない SQL ----

# 資料の内容か名前を持つ表。回答の記録は `_answer_record_scope_sql` が見え方を決める。
_TABLES = re.compile(
    r"\b(?:FROM|JOIN|UPDATE)\s+"
    r"(?:rag_documents|rag_knowledge_bases|rag_document_knowledge_bases|rag_chunks"
    r"|rag_document_recipes|rag_chunk_sets|rag_document_extractions|rag_document_sections"
    r"|rag_ingestion_jobs|rag_answer_records)\b",
    re.IGNORECASE,
)
_PREDICATE = re.compile(
    r"_oracle_(?:access_predicate|knowledge_base_access|membership_access|personal_predicate"
    r"|document_where|knowledge_base_where|retrieval_where|retrieval_clauses)"
    r"|_answer_record_(?:scope|list_where)|_version_read_where|access_predicate|owner_user_uuid"
)
# 関数の中で先に組み立てた条件を差し込む所（`{where_sql}` など）。
_INSERTED = re.compile(r"\{\w*(?:access|scope|where|predicate|clauses)\w*\}")
_APP = Path(__file__).resolve().parents[1] / "app"


def _definitions(tree: ast.Module) -> Iterator[tuple[str, ast.stmt]]:
    """module と class の直下の、関数と SQL の定数。"""
    for node in tree.body:
        for member in node.body if isinstance(node, ast.ClassDef) else [node]:
            if isinstance(member, ast.FunctionDef | ast.AsyncFunctionDef):
                yield member.name, member
            elif isinstance(member, ast.Assign | ast.AnnAssign):
                target = member.targets[0] if isinstance(member, ast.Assign) else member.target
                yield ast.unparse(target), member


def _reads_tables(node: ast.AST) -> bool:
    return any(
        isinstance(item, ast.Constant)
        and isinstance(item.value, str)
        and _TABLES.search(item.value) is not None
        for item in ast.walk(node)
    )


def _is_unscoped(source: str, node: ast.stmt) -> bool:
    """条件をどこにも書いていないか、条件の無い SQL の文が 1 つでもある。"""
    if not _reads_tables(node):
        return False
    if not _PREDICATE.search(ast.get_source_segment(source, node) or ""):
        return True
    for statement in ast.walk(node):
        if (
            isinstance(statement, ast.stmt)
            and not any(isinstance(item, ast.stmt) for item in ast.iter_child_nodes(statement))
            and _reads_tables(statement)
        ):
            text = ast.get_source_segment(source, statement) or ""
            if not _PREDICATE.search(text) and not _INSERTED.search(text):
                return True
    return False


def _unscoped_sql() -> set[str]:
    found: set[str] = set()
    for path in sorted(_APP.rglob("*.py")):
        source = path.read_text()
        if "rag_" not in source:
            continue
        for name, node in _definitions(ast.parse(source)):
            if _is_unscoped(source, node):
                found.add(f"{path.relative_to(_APP)}:{name}")
    return found


def test_sql_without_the_shared_condition_is_reviewed() -> None:
    """資料の表を読む SQL は共通の条件を呼ぶ。呼ばないものは、理由を確かめて表に書く。

    新しい SQL で落ちたら、まず共通の条件（`_oracle_access_predicate_sql` など）を付ける。
    """
    assert _unscoped_sql() == set(UNSCOPED_SQL)
