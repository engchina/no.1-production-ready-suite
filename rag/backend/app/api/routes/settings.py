"""設定 API。"""

import asyncio
import json
import logging
from collections.abc import Callable, Iterator, Mapping
from contextlib import contextmanager
from pathlib import Path
from typing import Annotated

from fastapi import APIRouter, Header, HTTPException, Request
from fastapi.responses import JSONResponse
from pr_backend_core.api.edit_version import edit_etag, ensure_edit_version, require_if_match
from pr_backend_core.logging import safe_exception_fields
from pr_backend_core.observability.model_purpose import async_call_with_model_purpose
from pr_system_settings.answer_notice import build_answer_notice_router
from pr_system_settings.auth.errors import ROUTE_FORBIDDEN_CODE, SecurityApiError
from pr_system_settings.database import build_database_router
from pr_system_settings.env_file import versioned_env_update, write_env_values
from pr_system_settings.guardrails import build_guardrail_router
from pr_system_settings.model import build_model_router
from pr_system_settings.model_test_input import (
    MODEL_TEST_EMBEDDING_INPUT,
    MODEL_TEST_IMAGE_BYTES,
    MODEL_TEST_IMAGE_MIME_TYPE,
    MODEL_TEST_RERANK_DOCUMENTS,
    MODEL_TEST_RERANK_QUERY,
    MODEL_TEST_TEXT_PROMPT,
    MODEL_TEST_VISION_PROMPT,
    model_test_text_context,
)
from pr_system_settings.model_usage import (
    ModelSwitchError,
    ModelUsage,
    ModelUsageSource,
    build_model_usage_router,
)
from pr_system_settings.oci import build_oci_router
from pr_system_settings.system_schema import system_tables_status_error
from pr_system_settings.trace_recording import build_trace_recording_router
from pr_system_settings.trusted_ca import build_trusted_ca_router
from pr_system_settings.upload_storage import (
    build_upload_storage_router,
)
from rag_parser_core.capabilities import ADAPTER_CAPABILITIES, supported_modalities
from rag_parser_core.language import FIELD_SPECS

from app import config as app_config
from app.api.routes.documents import global_document_processing_config
from app.clients.external_parser import (
    ENGINE_SPECS,
    ExternalParserBackend,
    ExternalParserClient,
    external_parser_connection,
)
from app.clients.oci_enterprise_ai import OciEnterpriseAiClient
from app.clients.oci_genai import OciGenAiClient
from app.clients.oracle import (
    OracleClient,
    close_oracle_pool,
    run_on_oracle_connection,
    test_oracle_connection,
)
from app.clients.oracle_run_history import RunHistoryStore
from app.config import (
    FILE_TYPE_DEFAULTS_STORE,
    MODEL_SETTINGS_STORE,
    PARSER_SETTINGS_STORE,
    SMALL_TO_BIG_SETTING_FIELDS,
    Settings,
    get_settings,
    is_roadmap_parser_adapter_backend,
    roadmap_parser_adapter_backend_message,
)
from app.rag.answer_prompts import (
    EDITABLE_PROMPT_KEYS,
    READONLY_PROMPT_KEYS,
    readonly_prompt_stages,
    required_tokens,
    stage_prompt_permission,
)
from app.rag.answer_prompts import default_prompt as default_answer_prompt
from app.rag.answer_prompts import required_placeholders as answer_prompt_required_placeholders
from app.rag.answer_prompts import validate_prompt as validate_answer_prompt
from app.rag.chunking_strategy import (
    chunking_runtime_settings,
    normalize_chunking_strategy,
)
from app.rag.evaluation_adapter import (
    evaluation_adapter_runtime_settings,
    normalize_evaluation_suite,
)
from app.rag.extraction_field_adapter import (
    FieldDefinition,
    field_schema_etag,
    load_saved_field_schema,
    reset_field_schema,
    save_field_schema,
    standard_field_definitions,
)
from app.rag.file_type_defaults import (
    CHUNKING_STRATEGY_OPTIONS,
    FILE_TYPE_EXTENSIONS,
    builtin_file_type_default,
    file_type_default_issues,
    file_type_defaults,
    file_type_parser_option_table,
    file_type_preprocess_options,
)
from app.rag.oracle_schema import vector_index_reindex_sql
from app.rag.parser_adapter_readiness import parser_adapter_runtime_settings
from app.rag.parser_adapter_scorecard import (
    ParserAdapterSourceRoute,
    build_parser_adapter_scorecard,
    build_parser_adapter_source_routes,
)
from app.rag.preprocess_strategy import (
    normalize_preprocess_profile,
    preprocess_runtime_settings,
    resolve_preprocess_profile,
)
from app.rag.section_map_service import schedule_refresh_all_section_maps
from app.rag.section_rules import (
    SectionRulesSettingsData,
    SectionRulesStore,
    save_section_rules,
    section_rules_settings,
)
from app.rag.system_schema import SystemSchemaError, system_schema_manager
from app.rag.system_schema_runtime import system_schema_runtime
from app.rag.vector_index_adapter import (
    normalize_vector_index_profile,
    vector_index_adapter_runtime_settings,
)
from app.schemas.common import ApiResponse
from app.schemas.evaluation import EvaluationThresholds
from app.schemas.settings import (
    POST_PARSE_SETTING_FIELDS,
    AnsweringSettingsData,
    AnsweringSettingsUpdate,
    AnswerPromptsData,
    AnswerPromptUpdate,
    AnswerPromptView,
    AnswerRecordSettingsData,
    AnswerRecordSettingsUpdate,
    AnswerTermSettings,
    ChunkingSettingsData,
    ChunkingSettingsUpdate,
    ChunkingStrategyStatusData,
    EntityIndexSettingsData,
    EntityIndexSettingsUpdate,
    EvaluationSettingsData,
    EvaluationSettingsUpdate,
    EvaluationSuiteStatusData,
    ExternalParserConnectionData,
    ExternalParserConnectionStatusData,
    ExtractionFieldsSettingsData,
    ExtractionFieldsSettingsUpdate,
    FieldDefinitionData,
    FileTypeDefaultRowData,
    FileTypeDefaultsGlobalData,
    FileTypeDefaultsSettingsData,
    FileTypeDefaultsUpdate,
    ModelSettingsTestRequest,
    OciConfigField,
    ParserAdapterBackendSourceMatrixData,
    ParserAdapterScorecardData,
    ParserAdapterScorecardEntryData,
    ParserAdapterSettingsData,
    ParserAdapterSettingsUpdate,
    ParserAdapterSourceRouteData,
    ParserAdapterStatusData,
    ParserBackendCapabilityData,
    PipelineSettingsData,
    PipelineSettingsUpdate,
    PreprocessProfileStatusData,
    PreprocessSettingsData,
    PreprocessSettingsUpdate,
    SystemTablesDeleteOrphansRequest,
    SystemTablesInitializeRequest,
    SystemTablesOrphanDeletionData,
    SystemTablesStatusData,
    VectorIndexProfileStatusData,
    VectorIndexSettingsData,
    VectorIndexSettingsUpdate,
)
from app.security.dependencies import current_principal
from app.security.permissions import ANSWER_PROMPT_EDIT_PERMISSIONS, SEARCH_ANSWER_PROFILES_MANAGE
from app.security.service import get_security_service

router = APIRouter()
# 言語資源を読む設定だけの router。``router`` には DB の接続の設定もあり、DB が読めなくても
# 開けるよう、公開版は束ねない（#7098）。
language_router = APIRouter()
logger = logging.getLogger(__name__)
OCI_DIRECTORY_MODE = 0o700
# RAG 固有の設定（`RAG_*`）の保存先。3製品共通の設定（`PLATFORM_*`）は共通 `.env`
# （app.config.PLATFORM_ENV_FILE）へ保存する（#211）。
BACKEND_ENV_FILE = Path(__file__).resolve().parents[3] / ".env"

# アップロード保存先は3製品共通の実装（platform の pr_system_settings。#97）。
# テストで get_settings / PLATFORM_ENV_FILE を差し替えられるよう、呼出時に module の値を参照する。
router.include_router(
    build_upload_storage_router(
        get_settings=lambda: get_settings(),
        env_file=lambda: app_config.PLATFORM_ENV_FILE,
    )
)
# OCI 認証も3製品共通の実装（pr_system_settings.oci。#100）。
router.include_router(
    build_oci_router(
        get_settings=lambda: get_settings(),
        env_file=lambda: app_config.PLATFORM_ENV_FILE,
    )
)
# モデル設定も3製品共通の実装（pr_system_settings.model。#103）。
router.include_router(
    build_model_router(
        get_settings=lambda: get_settings(),
        store=MODEL_SETTINGS_STORE,
        run_model_test=lambda settings, request: _run_model_settings_test(settings, request),
    )
)
# モデルを使っている所の一覧と後継への切り替え（#7235）。RAG は検索・回答プロファイルの回答モデル。
router.include_router(
    build_model_usage_router(
        get_settings=lambda: get_settings(),
        store=MODEL_SETTINGS_STORE,
        sources=[
            ModelUsageSource(
                kind="search_answer_profile",
                label="検索・回答プロファイル",
                list_usages=lambda request: _profile_model_usages(request),
                switch=lambda request, usage, successor: _switch_profile_model(usage, successor),
            )
        ],
    )
)
# データベース設定も3製品共通の実装（pr_system_settings.database。#108）。
# 接続そのものと接続 pool の後始末は RAG のものを渡す。Walletless TLS と
# パスワードの表示は、RAG の接続処理と権限が対応していないため有効にしない。
router.include_router(
    build_database_router(
        get_settings=lambda: get_settings(),
        env_file=lambda: app_config.PLATFORM_ENV_FILE,
        test_connection=lambda candidate: test_oracle_connection(candidate),
        on_saved=lambda _settings: close_oracle_pool(),
        # Oracle AI Data Platform 用の DB ユーザーが在るかの確認（共有 pool の接続で読む。#5931）。
        run_on_connection=lambda settings, operation: run_on_oracle_connection(settings, operation),
    )
)
# 回答の注意書きも3製品共通の実装（pr_system_settings.answer_notice。#2405）。
# 保存先は共通の表のこの製品の行（#2449）。
router.include_router(
    build_answer_notice_router(
        load=lambda: get_security_service().load_answer_notice(),
        save=lambda record, etag: get_security_service().save_answer_notice(record, etag),
    )
)
# 安全チェック（OCI Guardrails）の有効化も3製品共通の実装（pr_system_settings.guardrails。#5061）。
router.include_router(
    build_guardrail_router(
        get_settings=lambda: get_settings(),
        env_file=lambda: app_config.PLATFORM_ENV_FILE,
    )
)
router.include_router(
    build_trace_recording_router(provider=lambda: get_security_service().trace_recording),
)
# 信頼する CA 証明書（3 製品で 1 つの保存。system_admin だけ。#6469）。
router.include_router(build_trusted_ca_router(current_principal=current_principal))
OCI_CONFIG_KEYS: tuple[OciConfigField, ...] = (
    "user",
    "fingerprint",
    "tenancy",
    "region",
    "key_file",
)


@router.get(
    "/database/system-tables",
    response_model=ApiResponse[SystemTablesStatusData],
)
async def get_system_tables_status() -> ApiResponse[SystemTablesStatusData]:
    """RAG system table の状態を DDL なしで取得する。"""

    try:
        data = await asyncio.to_thread(system_schema_manager.screen_status)
    except Exception as exc:
        raise system_tables_status_error(exc) from exc
    return ApiResponse(data=SystemTablesStatusData.model_validate(data))


@router.post(
    "/database/system-tables/initialize",
    response_model=ApiResponse[SystemTablesStatusData],
    status_code=202,
)
async def initialize_system_tables(
    payload: SystemTablesInitializeRequest,
) -> ApiResponse[SystemTablesStatusData] | JSONResponse:
    """管理者の明示操作として作成・更新または全再作成を始める（後台の操作。#5278）。

    前提の確認と lease の取得までを待ち、202 と開始した時点の状態（`operation_state` が
    running）を返す。操作は後台で続き、画面は状態の polling で進み具合と終わりを見る。
    """

    # 権限（rag.system_tables.manage）は API の権限 manifest で確認する（#214）。
    try:
        data = await asyncio.to_thread(
            system_schema_manager.start_initialize_in_background,
            recreate=payload.recreate,
            confirmation=payload.confirmation,
            # データを消す未適用の migration の承認（画面の確認ダイアログ。無ければ 409。#619）。
            allow_destructive=payload.allow_destructive,
            # 取込 worker の判定の cache は、終わったら捨てる（実行中は running で塞ぐ）。
            on_finished=lambda _result: system_schema_runtime.invalidate(),
        )
    except SystemSchemaError as exc:
        return _system_schema_error_response(exc)
    system_schema_runtime.invalidate()
    return ApiResponse(data=SystemTablesStatusData.model_validate(data))


@router.post(
    "/database/system-tables/orphaned-rows/delete",
    response_model=ApiResponse[SystemTablesOrphanDeletionData],
)
async def delete_system_table_orphaned_rows(
    payload: SystemTablesDeleteOrphansRequest,
) -> ApiResponse[SystemTablesOrphanDeletionData] | JSONResponse:
    """管理者の明示操作として、外部キーの参照先のない行を削除して検査済みにする（#511）。

    利用者が確認した件数（`expected_orphan_rows`）より増えていたら削除しない。
    """

    # 権限は作成・更新と同じ rag.system_tables.manage（API の権限 manifest で確認する）。
    try:
        data = await asyncio.to_thread(
            system_schema_manager.delete_orphaned_rows,
            constraint_name=payload.constraint_name,
            expected_orphan_rows=payload.expected_orphan_rows,
        )
    except SystemSchemaError as exc:
        return _system_schema_error_response(exc)
    system_schema_runtime.invalidate()
    return ApiResponse(data=SystemTablesOrphanDeletionData.model_validate(data))


def _system_schema_error_response(exc: SystemSchemaError) -> JSONResponse:
    """システムテーブル操作の業務エラー（公開してよい文言と ORA コードだけ）。"""

    return JSONResponse(
        status_code=exc.status_code,
        headers=exc.retry_headers,
        content={
            "data": None,
            "error_messages": [exc.public_message],
            "warning_messages": [],
            "error_code": exc.code,
        },
    )


@router.get("/parser-adapters", response_model=ApiResponse[ParserAdapterSettingsData])
async def get_parser_adapter_settings() -> ApiResponse[ParserAdapterSettingsData]:
    """任意 parser adapter の feature flag と package readiness を返す。"""
    return ApiResponse(data=_parser_adapter_settings_data(get_settings()))


@router.get(
    "/parser-adapters/{backend}/status",
    response_model=ApiResponse[ExternalParserConnectionStatusData],
)
async def get_external_parser_status(
    backend: ExternalParserBackend,
) -> ApiResponse[ExternalParserConnectionStatusData]:
    """外部 GPU parser の native health/models endpoint を確認する。"""
    if is_roadmap_parser_adapter_backend(backend):
        raise HTTPException(status_code=422, detail=roadmap_parser_adapter_backend_message(backend))
    result = await asyncio.to_thread(ExternalParserClient(get_settings()).status, backend)
    return ApiResponse(
        data=ExternalParserConnectionStatusData(
            backend=result.backend,
            status=result.status,
            version=result.version,
            warning_code=result.warning_code,
        )
    )


@router.patch("/parser-adapters", response_model=ApiResponse[ParserAdapterSettingsData])
async def update_parser_adapter_settings(
    payload: ParserAdapterSettingsUpdate,
    if_match: Annotated[str | None, Header()] = None,
) -> ApiResponse[ParserAdapterSettingsData]:
    """任意 parser adapter の backend/feature flag と「解析後の処理」を保存し runtime へ反映する。

    - 解析エンジン（`adapter_backend` と feature flag・接続）は parser-settings.json（#1701）。
    - 「解析後の処理」（Vision・項目抽出・章節木。#528）は backend/.env。ほかのプロセスは
      `.env` の更新時刻の変化で読み直す（#466）。
    """
    expected_etag = require_if_match(if_match)
    settings = get_settings()
    post_parse_updates = _post_parse_settings_updates(payload)
    engine_fields = payload.model_fields_set - {*POST_PARSE_SETTING_FIELDS, "connections"}
    # 版は画面の区画ごとに持つ。2 つを一緒に送る保存は、どちらの版で比べるかが決まらない。
    if sum(map(bool, (post_parse_updates, engine_fields, payload.connections))) > 1:
        raise HTTPException(
            status_code=422,
            detail="解析エンジン・解析後の処理・接続の設定は、別々に保存してください。",
        )
    if post_parse_updates:
        with _versioned_backend_env(
            _post_parse_etag,
            expected_etag,
            error_detail="解析後の処理の設定を backend/.env へ保存できませんでした。",
        ) as settings:
            _persist_post_parse_settings(
                settings.model_copy(update=post_parse_updates), post_parse_updates
            )
            _apply_settings(settings, post_parse_updates)
    elif engine_fields or payload.connections:
        # 解析エンジンは RAG 専用の parser-settings.json に保存する（共有の model-settings.json には
        # 書かない。#1701）。API key は JSON に書かず backend/.env に保存する（#106）。
        changed_secrets = {
            ENGINE_SPECS[connection.backend].api_key_field
            for connection in payload.connections
            if connection.api_key or connection.clear_api_key
        }
        try:
            with PARSER_SETTINGS_STORE.lock(settings):
                settings = get_settings()
                ensure_edit_version(
                    expected_etag,
                    _parser_connection_data(settings, payload.connections[0].backend).etag
                    if payload.connections
                    else _parser_engine_etag(settings),
                )
                candidate = _parser_adapter_settings_candidate(settings, payload)
                PARSER_SETTINGS_STORE.save(candidate, secrets=changed_secrets)
                # 保存したファイルから読み直し、変えた API key は保存した値にそろえる。
                PARSER_SETTINGS_STORE.load(settings)
                _apply_settings(
                    settings, {name: getattr(candidate, name) for name in changed_secrets}
                )
        except OSError as exc:
            raise HTTPException(
                status_code=500,
                detail="文書解析の設定を保存できませんでした。",
            ) from exc
    return ApiResponse(data=_parser_adapter_settings_data(settings))


@router.get("/pipeline", response_model=ApiResponse[PipelineSettingsData])
async def get_pipeline_settings() -> ApiResponse[PipelineSettingsData]:
    """設定の概要: 工程の自動進行と、レシピ 11 項目の全体の既定を返す（#528）。"""
    return ApiResponse(data=_pipeline_settings_data(get_settings()))


@router.patch("/pipeline", response_model=ApiResponse[PipelineSettingsData])
async def update_pipeline_settings(
    payload: PipelineSettingsUpdate,
    if_match: Annotated[str | None, Header()] = None,
) -> ApiResponse[PipelineSettingsData]:
    """工程の自動進行を backend/.env と現在プロセスへ反映する（#528）。"""
    expected_etag = require_if_match(if_match)
    updates = {
        f"rag_{name}": value
        for name, value in payload.model_dump(exclude_unset=True).items()
        if value is not None
    }
    with _versioned_backend_env(
        _pipeline_etag,
        expected_etag,
        error_detail="工程の自動進行の設定を backend/.env へ保存できませんでした。",
    ) as settings:
        _persist_pipeline_settings(settings.model_copy(update=updates), updates)
        _apply_settings(settings, updates)
    return ApiResponse(data=_pipeline_settings_data(settings))


@router.get("/preprocess", response_model=ApiResponse[PreprocessSettingsData])
async def get_preprocess_settings() -> ApiResponse[PreprocessSettingsData]:
    """前処理(Preprocess)アダプター(parse 前の原本変換)の選択と利用可否を返す。"""
    return ApiResponse(data=_preprocess_settings_data(get_settings()))


@router.patch("/preprocess", response_model=ApiResponse[PreprocessSettingsData])
async def update_preprocess_settings(
    payload: PreprocessSettingsUpdate,
) -> ApiResponse[PreprocessSettingsData]:
    """ファイル準備設定を backend/.env と現在プロセスへ反映する。"""
    settings = get_settings()
    candidate = _preprocess_settings_candidate(settings, payload)
    _persist_preprocess_settings(candidate)
    _apply_preprocess_settings(settings, candidate)
    return ApiResponse(data=_preprocess_settings_data(settings))


@router.get("/file-type-defaults", response_model=ApiResponse[FileTypeDefaultsSettingsData])
async def get_file_type_defaults_settings() -> ApiResponse[FileTypeDefaultsSettingsData]:
    """形式別の既定と、種類ごとに選べる値を返す（#4732）。"""
    return ApiResponse(data=_file_type_defaults_data(get_settings()))


@router.patch("/file-type-defaults", response_model=ApiResponse[FileTypeDefaultsSettingsData])
async def update_file_type_defaults_settings(
    payload: FileTypeDefaultsUpdate,
    if_match: Annotated[str | None, Header()] = None,
) -> ApiResponse[FileTypeDefaultsSettingsData]:
    """形式別の既定（全行）を保存する（#4732）。組み合わせが不正なら 422 で何を直すかを返す。

    レシピより弱く全体の既定より強い層で、保存は取り込み済みの文書を変えない（再処理で反映する）。
    """
    expected_etag = require_if_match(if_match)
    settings = get_settings()
    entries = payload.entries
    issues = [
        issue
        for file_type, entry in entries.items()
        for issue in file_type_default_issues(file_type, entry, settings)
    ]
    if issues:
        raise HTTPException(status_code=422, detail=" ".join(issues))
    try:
        with FILE_TYPE_DEFAULTS_STORE.lock(settings):
            settings = get_settings()
            ensure_edit_version(expected_etag, _file_type_defaults_etag(settings))
            candidate = settings.model_copy()
            candidate._file_type_defaults = {str(key): value for key, value in entries.items()}
            FILE_TYPE_DEFAULTS_STORE.save(candidate)
            FILE_TYPE_DEFAULTS_STORE.load(settings)
    except OSError as exc:
        raise HTTPException(status_code=500, detail="形式別の既定を保存できませんでした。") from exc
    return ApiResponse(data=_file_type_defaults_data(settings))


@router.get("/chunking", response_model=ApiResponse[ChunkingSettingsData])
async def get_chunking_settings() -> ApiResponse[ChunkingSettingsData]:
    """Chunking アダプター(分割戦略)の選択と多様化パラメータを返す。"""
    return ApiResponse(data=_chunking_settings_data(get_settings()))


@router.patch("/chunking", response_model=ApiResponse[ChunkingSettingsData])
async def update_chunking_settings(
    payload: ChunkingSettingsUpdate,
    if_match: Annotated[str | None, Header()] = None,
) -> ApiResponse[ChunkingSettingsData]:
    """文書分割設定を backend/.env と現在プロセスへ反映する。"""
    expected_etag = require_if_match(if_match)
    with _versioned_backend_env(
        _chunking_etag,
        expected_etag,
        error_detail="文書分割設定を backend/.env へ保存できませんでした。",
    ) as settings:
        candidate = _chunking_settings_candidate(settings, payload)
        _persist_chunking_settings(candidate)
        _apply_settings(
            settings, {name: getattr(candidate, name) for name in CHUNKING_SETTING_FIELDS}
        )
    return ApiResponse(data=_chunking_settings_data(settings))


@router.get("/answering", response_model=ApiResponse[AnsweringSettingsData])
async def get_answering_settings() -> ApiResponse[AnsweringSettingsData]:
    """回答の検索と生成の全体既定(#593)を返す。"""
    return ApiResponse(data=_answering_settings_data(get_settings()))


@router.patch("/answering", response_model=ApiResponse[AnsweringSettingsData])
async def update_answering_settings(
    payload: AnsweringSettingsUpdate,
    if_match: Annotated[str | None, Header()] = None,
) -> ApiResponse[AnsweringSettingsData]:
    """回答の検索と生成の全体既定を backend/.env と現在プロセスへ反映する(#593)。

    送った項目だけを変える。この画面の項目は全体設定だけで決め、検索・回答プロファイルでは上書きしない。
    """
    expected_etag = require_if_match(if_match)
    updates = {
        field: value
        for field, value in (
            ("rag_retrieval_query_limit", payload.retrieval_query_limit),
            (
                "rag_retrieval_max_candidates_per_document",
                payload.retrieval_max_candidates_per_document,
            ),
            ("rag_min_similarity", payload.min_similarity),
            ("rag_rerank_min_relevance_score", payload.rerank_min_relevance_score),
            ("rag_hybrid_search_backend", payload.hybrid_search_backend),
            ("rag_rrf_method_ratio", payload.rrf_method_ratio),
            ("rag_runtime_terms_search_enabled", payload.runtime_terms_search_enabled),
            ("rag_neighbor_child_count", payload.neighbor_child_count),
            ("rag_rerank_enabled", payload.rerank_enabled),
            ("rag_entity_expansion_enabled", payload.entity_expansion_enabled),
            ("rag_entity_expansion_max_chunks", payload.entity_expansion_max_chunks),
            (
                "rag_reference_outline_selection_enabled",
                payload.reference_outline_selection_enabled,
            ),
            (
                "rag_reference_outline_selection_max_documents",
                payload.reference_outline_selection_max_documents,
            ),
            ("rag_outline_selection_enabled", payload.outline_selection_enabled),
            ("rag_outline_selection_max_documents", payload.outline_selection_max_documents),
            ("rag_section_expansion_enabled", payload.section_expansion_enabled),
            ("rag_section_expansion_max_levels", payload.section_expansion_max_levels),
            (
                "rag_answer_timeout_seconds",
                float(payload.answer_timeout_seconds)
                if payload.answer_timeout_seconds is not None
                else None,
            ),
        )
        if value is not None
    }
    with _versioned_backend_env(
        _answering_etag,
        expected_etag,
        error_detail="回答の検索と生成の設定を backend/.env へ保存できませんでした。",
    ) as settings:
        candidate = settings.model_copy(update=updates)
        _write_env_values(
            BACKEND_ENV_FILE,
            {
                "RAG_ENTITY_EXPANSION_ENABLED": _format_env_bool(
                    candidate.rag_entity_expansion_enabled
                ),
                "RAG_ENTITY_EXPANSION_MAX_CHUNKS": str(candidate.rag_entity_expansion_max_chunks),
                "RAG_REFERENCE_OUTLINE_SELECTION_ENABLED": _format_env_bool(
                    candidate.rag_reference_outline_selection_enabled
                ),
                "RAG_REFERENCE_OUTLINE_SELECTION_MAX_DOCUMENTS": str(
                    candidate.rag_reference_outline_selection_max_documents
                ),
                "RAG_OUTLINE_SELECTION_ENABLED": _format_env_bool(
                    candidate.rag_outline_selection_enabled
                ),
                "RAG_OUTLINE_SELECTION_MAX_DOCUMENTS": str(
                    candidate.rag_outline_selection_max_documents
                ),
                "RAG_SECTION_EXPANSION_ENABLED": _format_env_bool(
                    candidate.rag_section_expansion_enabled
                ),
                "RAG_SECTION_EXPANSION_MAX_LEVELS": str(candidate.rag_section_expansion_max_levels),
                "RAG_RUNTIME_TERMS_SEARCH_ENABLED": _format_env_bool(
                    candidate.rag_runtime_terms_search_enabled
                ),
                "RAG_HYBRID_SEARCH_BACKEND": candidate.rag_hybrid_search_backend,
                "RAG_RETRIEVAL_QUERY_LIMIT": str(candidate.rag_retrieval_query_limit),
                "RAG_RETRIEVAL_MAX_CANDIDATES_PER_DOCUMENT": str(
                    candidate.rag_retrieval_max_candidates_per_document
                ),
                "RAG_MIN_SIMILARITY": str(candidate.rag_min_similarity),
                "RAG_RERANK_MIN_RELEVANCE_SCORE": str(candidate.rag_rerank_min_relevance_score),
                "RAG_RRF_METHOD_RATIO": json.dumps(candidate.rag_rrf_method_ratio),
                "RAG_NEIGHBOR_CHILD_COUNT": str(candidate.rag_neighbor_child_count),
                "RAG_RERANK_ENABLED": _format_env_bool(candidate.rag_rerank_enabled),
                "RAG_ANSWER_TIMEOUT_SECONDS": str(round(candidate.rag_answer_timeout_seconds)),
            },
            section_comment="# 回答の検索と生成",
            error_detail="回答の検索と生成の設定を backend/.env へ保存できませんでした。",
            updates=updates,
        )
        _apply_settings(settings, updates)
    return ApiResponse(data=_answering_settings_data(settings))


def _answering_settings_data(settings: Settings) -> AnsweringSettingsData:
    data = AnsweringSettingsData(
        etag="",
        retrieval_query_limit=settings.rag_retrieval_query_limit,
        retrieval_max_candidates_per_document=settings.rag_retrieval_max_candidates_per_document,
        min_similarity=settings.rag_min_similarity,
        rerank_min_relevance_score=settings.rag_rerank_min_relevance_score,
        runtime_terms_search_enabled=settings.rag_runtime_terms_search_enabled,
        hybrid_search_backend=settings.rag_hybrid_search_backend,
        rrf_method_ratio=settings.rag_rrf_method_ratio,
        neighbor_child_count=settings.rag_neighbor_child_count,
        rerank_enabled=settings.rag_rerank_enabled,
        entity_expansion_enabled=settings.rag_entity_expansion_enabled,
        entity_expansion_max_chunks=settings.rag_entity_expansion_max_chunks,
        reference_outline_selection_enabled=settings.rag_reference_outline_selection_enabled,
        reference_outline_selection_max_documents=(
            settings.rag_reference_outline_selection_max_documents
        ),
        outline_selection_enabled=settings.rag_outline_selection_enabled,
        outline_selection_max_documents=settings.rag_outline_selection_max_documents,
        section_expansion_enabled=settings.rag_section_expansion_enabled,
        section_expansion_max_levels=settings.rag_section_expansion_max_levels,
        answer_timeout_seconds=round(settings.rag_answer_timeout_seconds),
    )
    data.etag = edit_etag(data.model_dump(mode="json", exclude={"etag"}))
    return data


def _answering_etag(settings: Settings) -> str:
    return _answering_settings_data(settings).etag


@router.get("/answer-terms", response_model=ApiResponse[AnswerTermSettings])
async def get_answer_term_settings() -> ApiResponse[AnswerTermSettings]:
    """登録した用語・同義語を回答の補助情報に使うかを返す（#7643）。"""
    return ApiResponse(
        data=AnswerTermSettings(
            runtime_terms_answer_enabled=get_settings().rag_runtime_terms_answer_enabled
        )
    )


@router.patch("/answer-terms", response_model=ApiResponse[AnswerTermSettings])
async def update_answer_term_settings(
    payload: AnswerTermSettings,
) -> ApiResponse[AnswerTermSettings]:
    """backend/.env と現在プロセスへ反映する。1 つの値だけなので版を求めない（#7588）。"""
    enabled = payload.runtime_terms_answer_enabled
    _write_env_values(
        BACKEND_ENV_FILE,
        {"RAG_RUNTIME_TERMS_ANSWER_ENABLED": _format_env_bool(enabled)},
        section_comment="# 回答の検索と生成",
        error_detail="用語・同義語の使用の設定を backend/.env へ保存できませんでした。",
    )
    _apply_settings(get_settings(), {"rag_runtime_terms_answer_enabled": enabled})
    return ApiResponse(data=payload)


@router.get("/answer-records", response_model=ApiResponse[AnswerRecordSettingsData])
async def get_answer_record_settings() -> ApiResponse[AnswerRecordSettingsData]:
    """回答の記録の保持日数を返す。"""
    return ApiResponse(
        data=AnswerRecordSettingsData(
            retention_days=get_settings().rag_answer_record_retention_days
        )
    )


@router.patch("/answer-records", response_model=ApiResponse[AnswerRecordSettingsData])
async def update_answer_record_settings(
    payload: AnswerRecordSettingsUpdate,
) -> ApiResponse[AnswerRecordSettingsData]:
    """保持日数を backend/.env と現在プロセスへ反映し、期限切れの記録を削除する。"""
    settings = get_settings()
    _write_env_values(
        BACKEND_ENV_FILE,
        {"RAG_ANSWER_RECORD_RETENTION_DAYS": str(payload.retention_days)},
        section_comment="# 回答の記録",
        error_detail="回答記録の保持設定を backend/.env へ保存できませんでした。",
    )
    settings.rag_answer_record_retention_days = payload.retention_days
    if payload.retention_days > 0:
        try:
            oracle = OracleClient()
            await oracle.purge_answer_records(payload.retention_days)
            # 実行履歴（#1890）も回答の記録と同じ保持日数で消す。
            await RunHistoryStore(oracle).purge_runs(payload.retention_days)
        except Exception as exc:  # 次の回答保存時にも削除するため、設定保存は止めない。
            logger.warning("answer record purge failed", extra={**safe_exception_fields(exc)})
    return ApiResponse(data=AnswerRecordSettingsData(retention_days=payload.retention_days))


@language_router.get("/answer-prompts", response_model=ApiResponse[AnswerPromptsData])
async def get_answer_prompts() -> ApiResponse[AnswerPromptsData]:
    """編集できるプロンプトと、回答フローの各段の読み取り専用プロンプトを返す。"""
    saved = await OracleClient().list_answer_prompts()
    return ApiResponse(data=_answer_prompts_data(saved))


@language_router.put("/answer-prompts/{key}", response_model=ApiResponse[AnswerPromptsData])
async def put_answer_prompt(
    key: str,
    payload: AnswerPromptUpdate,
    request: Request,
    if_match: Annotated[str | None, Header()] = None,
) -> ApiResponse[AnswerPromptsData]:
    """編集できるプロンプトを保存する(次の回答・次の解析から使う)。"""
    _require_answer_prompt_permission(request, key)
    _reject_readonly_prompt(key)
    expected_etag = require_if_match(if_match)
    try:
        validate_answer_prompt(key, payload.content)
        if key == "image_retrieval":
            from rag_engine.parsing.vision_prompt_rules import split_image_retrieval_prompt

            validate_answer_prompt(key, split_image_retrieval_prompt(payload.content)[0])
    except KeyError as exc:
        raise HTTPException(status_code=404, detail="プロンプトが見つかりません。") from exc
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc

    def edit(saved: dict[str, dict[str, object]]) -> dict[str, str | None]:
        ensure_edit_version(expected_etag, _answer_prompt_etag(saved, key))
        if key != "image_retrieval":
            return {key: payload.content}
        from rag_engine.parsing.vision_prompt_rules import split_image_retrieval_prompt

        body, supplied_rules = split_image_retrieval_prompt(payload.content)
        legacy = split_image_retrieval_prompt(str(saved.get(key, {}).get("content", "")))[1]
        changes: dict[str, str | None] = {key: body}
        if supplied_rules is not None:
            changes["picture_description.rules"] = supplied_rules
        elif legacy is not None and "picture_description.rules" not in saved:
            changes["picture_description.rules"] = legacy
        return changes

    return ApiResponse(data=_answer_prompts_data(await OracleClient().edit_answer_prompts(edit)))


@language_router.delete("/answer-prompts/{key}", response_model=ApiResponse[AnswerPromptsData])
async def reset_answer_prompt(
    key: str, request: Request, if_match: Annotated[str | None, Header()] = None
) -> ApiResponse[AnswerPromptsData]:
    """保存したプロンプトを消して既定値へ戻す。"""
    _require_answer_prompt_permission(request, key)
    _reject_readonly_prompt(key)
    expected_etag = require_if_match(if_match)
    if key not in EDITABLE_PROMPT_KEYS:
        raise HTTPException(status_code=404, detail="プロンプトが見つかりません。")

    def edit(saved: dict[str, dict[str, object]]) -> dict[str, str | None]:
        ensure_edit_version(expected_etag, _answer_prompt_etag(saved, key))
        changes: dict[str, str | None] = {key: None}
        image = saved.get("image_retrieval")
        if image and key in {"image_retrieval", "picture_description.rules"}:
            from rag_engine.parsing.vision_prompt_rules import split_image_retrieval_prompt

            body, legacy = split_image_retrieval_prompt(str(image["content"]))
            if legacy is not None:
                if key == "picture_description.rules":
                    changes["image_retrieval"] = body
                elif "picture_description.rules" not in saved:
                    changes["picture_description.rules"] = legacy
        return changes

    return ApiResponse(data=_answer_prompts_data(await OracleClient().edit_answer_prompts(edit)))


def _reject_readonly_prompt(key: str) -> None:
    """画面に読み取り専用で出す部品は保存も既定に戻すこともできない（422。#6273）。

    知らない key は 404 のまま。保存値は migration で消し、実行でも読まない。
    """
    if key in READONLY_PROMPT_KEYS:
        raise HTTPException(
            status_code=422,
            detail="この指示は固定のため、保存も既定に戻すこともできません。",
        )


def _require_answer_prompt_permission(request: Request, key: str) -> None:
    """プロンプトを編集する画面の権限を確かめる(#1010)。

    route の manifest は回答プロンプト・文書解析のどちらかの権限で通すので、ここで key ごとに
    その画面の権限を求める。知らない key はこの後の 404 に任せる。
    """
    permission = ANSWER_PROMPT_EDIT_PERMISSIONS.get(key) or stage_prompt_permission(key)
    if permission is None:
        return
    principal = getattr(request.state, "principal", None)
    if principal is None or not principal.has_permission(permission):
        raise SecurityApiError(
            403, "この機能を利用する権限がありません。", code=ROUTE_FORBIDDEN_CODE
        )


def _answer_prompt_etag(saved: dict[str, dict[str, object]], key: str) -> str:
    """プロンプト 1 つの版（画面に見せる内容。既定のままなら既定の文を見直しても変わらない）。"""
    return next(prompt.etag for prompt in _answer_prompts_data(saved).prompts if prompt.key == key)


def _answer_prompts_data(saved: dict[str, dict[str, object]]) -> AnswerPromptsData:
    from app.rag.answer_prompts import separate_vision_prompt_rows

    saved = separate_vision_prompt_rows(saved)
    prompts = []
    for key in EDITABLE_PROMPT_KEYS:
        row = saved.get(key)
        prompts.append(
            AnswerPromptView.model_validate(
                {
                    "etag": edit_etag({"content": row["content"] if row else None}),
                    "key": key,
                    "content": row["content"] if row else default_answer_prompt(key),
                    "default_content": default_answer_prompt(key),
                    "customized": row is not None,
                    "required_placeholders": list(answer_prompt_required_placeholders(key)),
                    "required_tokens": list(required_tokens(key)),
                    "updated_at": row["updated_at"] if row else None,
                }
            )
        )
    return AnswerPromptsData.model_validate(
        {
            "prompts": prompts,
            "stages": readonly_prompt_stages(
                overrides={prompt.key: prompt.content for prompt in prompts},
                image_prompt=next(
                    prompt.content for prompt in prompts if prompt.key == "image_retrieval"
                ),
            ),
        }
    )


def _extraction_fields_data() -> ExtractionFieldsSettingsData:
    """field schema 定義を非機密 API 形へ変換する。未保存なら標準の項目(#556)。"""
    saved = load_saved_field_schema()
    standard = [
        FieldDefinitionData.model_validate(field.model_dump())
        for field in standard_field_definitions()
    ]
    return ExtractionFieldsSettingsData(
        etag=field_schema_etag(None if saved is None else saved.fields),
        fields=standard
        if saved is None
        else [FieldDefinitionData.model_validate(field.model_dump()) for field in saved.fields],
        uses_standard=saved is None,
        standard_fields=standard,
    )


@router.get("/extraction-fields", response_model=ApiResponse[ExtractionFieldsSettingsData])
async def get_extraction_fields_settings() -> ApiResponse[ExtractionFieldsSettingsData]:
    """field 抽出 schema 定義(抽出対象 field の一覧)を返す。"""
    return ApiResponse(data=_extraction_fields_data())


@router.patch("/extraction-fields", response_model=ApiResponse[ExtractionFieldsSettingsData])
async def update_extraction_fields_settings(
    payload: ExtractionFieldsSettingsUpdate,
    if_match: Annotated[str | None, Header()] = None,
) -> ApiResponse[ExtractionFieldsSettingsData]:
    """field 抽出 schema 定義を保存する（文書解析の「解析後の処理」で編集する。#528）。

    name の重複（表記の違いを区別しない）は 422。保存先は extraction-fields.json で、
    取込は毎回ファイルから読むため、ほかのプロセスにも次の取込から効く。
    ほかの人が先に変えていたら 409（#7588）。
    """
    expected_etag = require_if_match(if_match)
    definitions = [
        FieldDefinition(name=field.name, description=field.description, value_type=field.value_type)
        for field in payload.fields
    ]
    try:
        save_field_schema(definitions, expected_etag=expected_etag)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    except OSError as exc:
        raise HTTPException(
            status_code=500, detail="抽出項目の定義を保存できませんでした。"
        ) from exc
    return ApiResponse(data=_extraction_fields_data())


@router.delete("/extraction-fields", response_model=ApiResponse[ExtractionFieldsSettingsData])
async def reset_extraction_fields_settings(
    if_match: Annotated[str | None, Header()] = None,
) -> ApiResponse[ExtractionFieldsSettingsData]:
    """保存した全体の既定を消し、標準の項目に戻す(「標準の項目に戻す」。#556)。

    extraction-fields.json を消して「未設定」に戻すため、標準の項目を後の版で見直したときも
    その版の標準の項目を使う。保存していないときも成功する(何度呼んでも同じ結果)。
    """
    expected_etag = require_if_match(if_match)
    try:
        reset_field_schema(expected_etag=expected_etag)
    except OSError as exc:
        raise HTTPException(status_code=500, detail="標準の項目に戻せませんでした。") from exc
    return ApiResponse(data=_extraction_fields_data())


@language_router.get("/section-rules", response_model=ApiResponse[SectionRulesSettingsData])
async def get_section_rules_settings() -> ApiResponse[SectionRulesSettingsData]:
    """章節の抽出規則の全体の既定(方式・独自の規則)とプリセットの中身(#715)。"""
    return ApiResponse(data=section_rules_settings())


@language_router.patch("/section-rules", response_model=ApiResponse[SectionRulesSettingsData])
async def update_section_rules_settings(
    payload: SectionRulesStore,
    if_match: Annotated[str | None, Header()] = None,
) -> ApiResponse[SectionRulesSettingsData]:
    """章節の抽出規則の全体の既定を保存する(文書解析の「解析後の処理」で編集する。#715)。

    正規表現として読めない規則は 422。保存先は section-rules.json で、章節を取得するたびに読む
    ため、取込をやり直さずに次の表示から効く。
    """
    expected_etag = require_if_match(if_match)
    try:
        store = save_section_rules(payload, expected_etag=expected_etag)
    except OSError as exc:
        raise HTTPException(
            status_code=500, detail="章節の抽出規則を保存できませんでした。"
        ) from exc
    # 章節が変わる文書の章節と chunk の対応を作り直す（#1438。chunk・embedding は変えない）。
    schedule_refresh_all_section_maps(reason="section_rules_saved")
    return ApiResponse(data=section_rules_settings(store))


@router.get("/vector-index", response_model=ApiResponse[VectorIndexSettingsData])
async def get_vector_index_settings() -> ApiResponse[VectorIndexSettingsData]:
    """Vector Index アダプター(索引/検索精度)の選択と解決内容を返す。"""
    return ApiResponse(data=await _vector_index_settings_data(get_settings()))


@router.patch("/vector-index", response_model=ApiResponse[VectorIndexSettingsData])
async def update_vector_index_settings(
    payload: VectorIndexSettingsUpdate,
) -> ApiResponse[VectorIndexSettingsData]:
    """検索インデックス設定を backend/.env と現在プロセスへ反映する。"""
    settings = get_settings()
    candidate = settings.model_copy(
        update={"rag_vector_index_profile": normalize_vector_index_profile(payload.profile)}
    )
    _persist_vector_index_settings(candidate)
    settings.rag_vector_index_profile = candidate.rag_vector_index_profile
    return ApiResponse(data=await _vector_index_settings_data(settings))


@router.get("/evaluation-suite", response_model=ApiResponse[EvaluationSettingsData])
async def get_evaluation_settings() -> ApiResponse[EvaluationSettingsData]:
    """Evaluation アダプター(評価スイート/閾値)の選択と解決内容を返す。"""
    return ApiResponse(data=_evaluation_settings_data(get_settings()))


@router.patch("/evaluation-suite", response_model=ApiResponse[EvaluationSettingsData])
async def update_evaluation_settings(
    payload: EvaluationSettingsUpdate,
) -> ApiResponse[EvaluationSettingsData]:
    """品質評価設定を backend/.env と現在プロセスへ反映する。"""
    settings = get_settings()
    candidate = settings.model_copy(
        update={"rag_evaluation_suite": normalize_evaluation_suite(payload.suite)}
    )
    _persist_evaluation_settings(candidate)
    settings.rag_evaluation_suite = candidate.rag_evaluation_suite
    return ApiResponse(data=_evaluation_settings_data(settings))


@router.get("/entity-index", response_model=ApiResponse[EntityIndexSettingsData])
async def get_entity_index_settings() -> ApiResponse[EntityIndexSettingsData]:
    """実体・別名索引を構築する全体の既定を返す。"""
    return ApiResponse(
        data=EntityIndexSettingsData(enabled=get_settings().rag_entity_index_enabled)
    )


@router.patch("/entity-index", response_model=ApiResponse[EntityIndexSettingsData])
async def update_entity_index_settings(
    payload: EntityIndexSettingsUpdate,
) -> ApiResponse[EntityIndexSettingsData]:
    """保存に成功した場合だけ現在プロセスの設定も更新する。"""
    settings = get_settings()
    _write_env_values(
        BACKEND_ENV_FILE,
        {"RAG_ENTITY_INDEX_ENABLED": str(payload.enabled).lower()},
        section_comment="# 実体・別名索引",
        error_detail="実体・別名索引の設定を保存できませんでした。",
    )
    settings.rag_entity_index_enabled = payload.enabled
    return ApiResponse(data=EntityIndexSettingsData(enabled=payload.enabled))


async def _profile_model_usages(request: Request) -> list[ModelUsage] | None:
    """回答モデルを選んでいる検索・回答プロファイル（共有 router の hook。#7235）。"""
    if not current_principal(request).has_permission(SEARCH_ANSWER_PROFILES_MANAGE):
        return None
    return [
        ModelUsage(id=profile_id, name=name, model_id=model_id)
        for profile_id, name, model_id in await OracleClient().list_profile_answer_models()
    ]


async def _switch_profile_model(usage: ModelUsage, successor_model_id: str) -> None:
    try:
        await OracleClient().switch_profile_answer_model(
            usage.id, from_model_id=usage.model_id, to_model_id=successor_model_id
        )
    except KeyError as exc:
        raise ModelSwitchError("検索・回答プロファイルが見つかりません。") from exc
    except ValueError as exc:
        raise ModelSwitchError(str(exc)) from exc


async def _run_model_settings_test(
    settings: Settings,
    request: ModelSettingsTestRequest,
) -> dict[str, str | int | float | bool | None]:
    """対象モデルの実 API 呼び出しを行い、表示用 details を返す（共有 router の hook）。"""
    if request.target_type == "enterprise_text":
        text = await async_call_with_model_purpose(
            "connection.check",
            OciEnterpriseAiClient(settings=settings).generate,
            "",
            model_test_text_context("Production Ready RAG"),
            system_prompt=MODEL_TEST_TEXT_PROMPT,
        )
        return {"response_chars": len(text), "surface": "llm"}
    if request.target_type == "enterprise_vision":
        text = await async_call_with_model_purpose(
            "connection.check",
            OciEnterpriseAiClient(settings=settings).generate_from_image,
            MODEL_TEST_IMAGE_BYTES,
            MODEL_TEST_VISION_PROMPT,
            mime_type=MODEL_TEST_IMAGE_MIME_TYPE,
        )
        return {
            "surface": "vision",
            "response_chars": len(text),
        }
    if request.target_type == "embedding":
        vectors = await async_call_with_model_purpose(
            "connection.check",
            OciGenAiClient(settings=settings).embed,
            [MODEL_TEST_EMBEDDING_INPUT],
            input_type="SEARCH_QUERY",
        )
        vector = vectors[0] if vectors else []
        return {"vector_dim": len(vector), "input_count": len(vectors)}
    ranks = await async_call_with_model_purpose(
        "connection.check",
        OciGenAiClient(settings=settings).rerank,
        MODEL_TEST_RERANK_QUERY,
        list(MODEL_TEST_RERANK_DOCUMENTS),
        top_n=1,
    )
    top_score = ranks[0][1] if ranks else None
    return {"ranked_count": len(ranks), "top_score": top_score}


def _file_type_defaults_etag(settings: Settings) -> str:
    """形式別の既定の版。画面に出す値（未保存の行は組み込みの既定）から作る。

    組み込みの既定は解析エンジンの状態で変わる。含めないと、古い既定を出したままの画面が、
    触っていない行を利用者の選択として保存する。
    """
    saved = file_type_defaults(settings)
    return edit_etag(
        {
            file_type: (
                saved.get(file_type) or builtin_file_type_default(settings, file_type)[0]
            ).model_dump(mode="json")
            for file_type in FILE_TYPE_EXTENSIONS
        }
    )


def _file_type_defaults_data(settings: Settings) -> FileTypeDefaultsSettingsData:
    rows: list[FileTypeDefaultRowData] = []
    saved = file_type_defaults(settings)
    for file_type, extensions in FILE_TYPE_EXTENSIONS.items():
        entry = saved.get(file_type) or builtin_file_type_default(settings, file_type)[0]
        builtin, builtin_reason = builtin_file_type_default(settings, file_type)
        preprocess, unavailable_preprocess = file_type_preprocess_options(file_type, settings)
        inherited, parser_options, unavailable_parsers = file_type_parser_option_table(
            file_type, settings
        )
        rows.append(
            FileTypeDefaultRowData(
                **entry.model_dump(),
                file_type=file_type,
                extensions=list(extensions),
                preprocess_options=preprocess,
                unavailable_preprocess_profiles=unavailable_preprocess,
                parser_options=parser_options,
                unavailable_parser_backends=unavailable_parsers,
                inherited_preprocess_profile=inherited,
                builtin=builtin,
                builtin_unavailable_reason=builtin_reason,
            )
        )
    return FileTypeDefaultsSettingsData(
        etag=_file_type_defaults_etag(settings),
        rows=rows,
        chunking_options=list(CHUNKING_STRATEGY_OPTIONS),
        global_defaults=FileTypeDefaultsGlobalData(
            preprocess_profile=resolve_preprocess_profile(settings),
            parser_adapter_backend=settings.rag_parser_adapter_backend,
            chunking_strategy=settings.rag_chunking_strategy,
        ),
    )


def _parser_engine_etag(settings: Settings) -> str:
    """解析エンジンの選択の版。"""
    return edit_etag(
        {
            "adapter_backend": settings.rag_parser_adapter_backend,
            "docling": settings.rag_parser_docling_enabled,
            "unstructured": settings.rag_parser_unstructured_enabled,
            "structured_records_jsonl": settings.rag_parser_structured_records_jsonl_enabled,
            "xml_tree_json": settings.rag_parser_xml_tree_json_enabled,
            "dots_ocr": settings.rag_parser_dots_ocr_enabled,
        }
    )


def _post_parse_etag(settings: Settings) -> str:
    """「解析後の処理」の版。"""
    return edit_etag({name: getattr(settings, f"rag_{name}") for name in POST_PARSE_SETTING_FIELDS})


def _parser_connection_data(
    settings: Settings, backend: ExternalParserBackend
) -> ExternalParserConnectionData:
    """接続 1 つの表示用データ。API key は値を出さず、版にも設定済みかどうかだけを入れる。"""
    connection = external_parser_connection(settings, backend)
    api_key_configured = bool(connection.api_key)
    return ExternalParserConnectionData(
        etag=edit_etag(
            {
                "endpoint": connection.endpoint,
                "model": connection.model,
                "api_key_configured": api_key_configured,
            }
        ),
        backend=backend,
        protocol=connection.protocol,
        endpoint=connection.endpoint,
        model=connection.model,
        api_key_configured=api_key_configured,
        configured=connection.configured,
    )


def _parser_adapter_settings_data(settings: Settings) -> ParserAdapterSettingsData:
    """Settings から parser adapter readiness の表示用データを作る。"""
    runtime = parser_adapter_runtime_settings(settings)
    scorecard = build_parser_adapter_scorecard(runtime)
    source_routes = build_parser_adapter_source_routes(runtime)
    route_data = [_parser_adapter_source_route_data(route) for route in source_routes]
    return ParserAdapterSettingsData(
        etag=_parser_engine_etag(settings),
        post_parse_etag=_post_parse_etag(settings),
        adapter_backend=runtime.adapter_backend,
        effective_order=list(runtime.effective_order),
        adapters=[
            ParserAdapterStatusData(
                backend=adapter.backend,
                # 準備中(ロードマップ)のエンジンは画面で選べない。
                availability=(
                    "roadmap" if is_roadmap_parser_adapter_backend(adapter.backend) else "available"
                ),
                package_name=adapter.package_name,
                import_name=adapter.import_name,
                distribution_name=adapter.distribution_name,
                enabled=adapter.enabled,
                selected=adapter.selected,
                installed=adapter.installed,
                status=adapter.status,
                version=adapter.version,
                warning_code=adapter.warning_code,
            )
            for adapter in runtime.adapters
        ],
        connections=[
            _parser_connection_data(settings, backend)
            for backend in ENGINE_SPECS
            if not is_roadmap_parser_adapter_backend(backend)
        ],
        scorecard=ParserAdapterScorecardData(
            selected_backend=scorecard.selected_backend,
            recommended_backend=scorecard.recommended_backend,
            metrics_source=scorecard.metrics_source,
            metrics_applied_to=scorecard.metrics_applied_to,
            entries=[
                ParserAdapterScorecardEntryData(
                    backend=entry.backend,
                    rank=entry.rank,
                    score=entry.score,
                    status=entry.status,
                    recommended=entry.recommended,
                    executable=entry.executable,
                    selected=entry.selected,
                    enabled=entry.enabled,
                    installed=entry.installed,
                    metric_source=entry.metric_source,
                    metric_count=entry.metric_count,
                    signals=dict(entry.signals),
                    reason_codes=list(entry.reason_codes),
                    warning_codes=list(entry.warning_codes),
                )
                for entry in scorecard.entries
            ],
        ),
        source_routes=route_data,
        backend_source_kind_matrix=_parser_adapter_backend_source_matrix(route_data),
        capabilities=_parser_backend_capabilities_data(),
        vision_image_purpose=settings.rag_vision_image_purpose,
        vision_enabled=settings.rag_vision_enabled,
        heading_level_inference_enabled=settings.rag_heading_level_inference_enabled,
        field_extraction_enabled=settings.rag_field_extraction_enabled,
        navigation_summary_enabled=settings.rag_navigation_summary_enabled,
        navigation_summary_max_nodes=settings.rag_navigation_summary_max_nodes,
        document_summary_enabled=settings.rag_document_summary_enabled,
        vision_concurrency=settings.rag_vision_concurrency,
        config_source="runtime",
    )


def _post_parse_settings_updates(
    payload: ParserAdapterSettingsUpdate,
) -> dict[str, bool | int | str]:
    """「解析後の処理」の更新（Settings の属性名 → 値）。省略・null の項目は変えない。"""
    updates: dict[str, bool | int | str] = {}
    for name in POST_PARSE_SETTING_FIELDS:
        value = getattr(payload, name)
        if value is not None:
            updates[f"rag_{name}"] = value
    return updates


def _persist_post_parse_settings(settings: Settings, updates: Mapping[str, object]) -> None:
    """「解析後の処理」の全体の既定を backend/.env へ永続化する（#528）。"""
    _write_env_values(
        BACKEND_ENV_FILE,
        {
            "RAG_VISION_ENABLED": _format_env_bool(settings.rag_vision_enabled),
            "RAG_VISION_IMAGE_PURPOSE": settings.rag_vision_image_purpose,
            "RAG_HEADING_LEVEL_INFERENCE_ENABLED": _format_env_bool(
                settings.rag_heading_level_inference_enabled
            ),
            "RAG_FIELD_EXTRACTION_ENABLED": _format_env_bool(settings.rag_field_extraction_enabled),
            "RAG_NAVIGATION_SUMMARY_ENABLED": _format_env_bool(
                settings.rag_navigation_summary_enabled
            ),
            "RAG_DOCUMENT_SUMMARY_ENABLED": _format_env_bool(settings.rag_document_summary_enabled),
            "RAG_VISION_CONCURRENCY": str(settings.rag_vision_concurrency),
        },
        section_comment="# 文書解析: 解析後の処理",
        error_detail="解析後の処理の設定を backend/.env へ保存できませんでした。",
        updates=updates,
    )


def _pipeline_etag(settings: Settings) -> str:
    return edit_etag(
        {name: getattr(settings, f"rag_{name}") for name in PipelineSettingsUpdate.model_fields}
    )


def _pipeline_settings_data(settings: Settings) -> PipelineSettingsData:
    """Settings から設定の概要の表示用データを作る。"""
    return PipelineSettingsData(
        etag=_pipeline_etag(settings),
        auto_parse_after_preprocess_enabled=settings.rag_auto_parse_after_preprocess_enabled,
        auto_chunk_after_extract_enabled=settings.rag_auto_chunk_after_extract_enabled,
        auto_index_after_chunk_enabled=settings.rag_auto_index_after_chunk_enabled,
        recipe_defaults=global_document_processing_config(settings),
        vector_index_profile=normalize_vector_index_profile(settings.rag_vector_index_profile),
    )


def _persist_pipeline_settings(settings: Settings, updates: Mapping[str, object]) -> None:
    """工程の自動進行を backend/.env へ永続化する（#528）。"""
    _write_env_values(
        BACKEND_ENV_FILE,
        {
            "RAG_AUTO_PARSE_AFTER_PREPROCESS_ENABLED": _format_env_bool(
                settings.rag_auto_parse_after_preprocess_enabled
            ),
            "RAG_AUTO_CHUNK_AFTER_EXTRACT_ENABLED": _format_env_bool(
                settings.rag_auto_chunk_after_extract_enabled
            ),
            "RAG_AUTO_INDEX_AFTER_CHUNK_ENABLED": _format_env_bool(
                settings.rag_auto_index_after_chunk_enabled
            ),
        },
        section_comment="# 工程の自動進行",
        error_detail="工程の自動進行の設定を backend/.env へ保存できませんでした。",
        updates=updates,
    )


def _parser_backend_capabilities_data() -> list[ParserBackendCapabilityData]:
    """capabilities 正本から backend ごとの対応形式宣言を作る。"""
    return [
        ParserBackendCapabilityData(
            backend=backend,
            modalities=[m.value for m in supported_modalities(backend)],
            extensions=sorted(capability.extensions),
        )
        for backend, capability in ADAPTER_CAPABILITIES.items()
    ]


def _parser_adapter_source_route_data(
    route: ParserAdapterSourceRoute,
) -> ParserAdapterSourceRouteData:
    return ParserAdapterSourceRouteData(
        source_kind=route.source_kind,
        candidate_order=list(route.candidate_order),
        attempted_order=list(route.attempted_order),
        active_order=list(route.active_order),
        selected_backend=route.selected_backend,
        reason_codes=list(route.reason_codes),
        warning_codes=list(route.warning_codes),
    )


def _parser_adapter_backend_source_matrix(
    routes: list[ParserAdapterSourceRouteData],
) -> ParserAdapterBackendSourceMatrixData:
    backend_source_kinds: dict[str, list[str]] = {}
    covered_source_kinds: list[str] = []
    for route in routes:
        backend_source_kinds.setdefault(route.selected_backend, []).append(route.source_kind)
        covered_source_kinds.append(route.source_kind)
    normalized_backend_source_kinds = {
        backend: sorted(set(source_kinds))
        for backend, source_kinds in sorted(backend_source_kinds.items())
    }
    required_source_kinds = sorted({route.source_kind for route in routes})
    covered = sorted(set(covered_source_kinds))
    return ParserAdapterBackendSourceMatrixData(
        evidence_source="runtime_routes",
        required_source_kinds=required_source_kinds,
        covered_source_kinds=covered,
        missing_source_kinds=sorted(set(required_source_kinds) - set(covered)),
        backend_source_kinds=normalized_backend_source_kinds,
        route_evidence=routes,
    )


def _parser_adapter_settings_candidate(
    base: Settings,
    payload: ParserAdapterSettingsUpdate,
) -> Settings:
    """parser adapter 更新 payload から保存候補 settings を作る。"""
    updates: dict[str, object] = {
        # 省略したときは今の解析エンジンのまま（「解析後の処理」だけの保存。#528）。
        "rag_parser_adapter_backend": payload.adapter_backend or base.rag_parser_adapter_backend,
        "rag_parser_docling_enabled": _optional_bool(
            payload.docling_enabled,
            base.rag_parser_docling_enabled,
        ),
        "rag_parser_unstructured_enabled": _optional_bool(
            payload.unstructured_enabled,
            base.rag_parser_unstructured_enabled,
        ),
        "rag_parser_structured_records_jsonl_enabled": _optional_bool(
            payload.structured_records_jsonl_enabled,
            base.rag_parser_structured_records_jsonl_enabled,
        ),
        "rag_parser_xml_tree_json_enabled": _optional_bool(
            payload.xml_tree_json_enabled,
            base.rag_parser_xml_tree_json_enabled,
        ),
        "rag_parser_dots_ocr_enabled": _optional_bool(
            payload.dots_ocr_enabled,
            base.rag_parser_dots_ocr_enabled,
        ),
    }
    for connection in payload.connections:
        spec = ENGINE_SPECS[connection.backend]
        if "endpoint" in connection.model_fields_set:
            updates[spec.endpoint_field] = connection.endpoint or ""
        if "model" in connection.model_fields_set:
            updates[spec.model_field] = connection.model or ""
        updates[spec.api_key_field] = _secret_value(
            current=str(getattr(base, spec.api_key_field, "") or ""),
            update=connection.api_key,
            clear=connection.clear_api_key,
        )
    return base.model_copy(update=updates)


def _optional_bool(value: bool | None, fallback: bool) -> bool:
    return fallback if value is None else value


def _evaluation_settings_data(settings: Settings) -> EvaluationSettingsData:
    """Settings から品質評価設定の表示用データを作る。"""
    runtime = evaluation_adapter_runtime_settings(settings)

    def _thresholds_dict(thresholds: EvaluationThresholds | None) -> dict[str, float]:
        if thresholds is None:
            return {}
        return {
            key: float(value) for key, value in thresholds.model_dump(exclude_none=True).items()
        }

    return EvaluationSettingsData(
        suite=runtime.suite,
        thresholds=_thresholds_dict(runtime.thresholds),
        suites=[
            EvaluationSuiteStatusData(
                name=status.name,
                origin=status.origin,
                recommended_for=list(status.recommended_for),
                selected=status.selected,
                thresholds=_thresholds_dict(status.thresholds),
            )
            for status in runtime.suites
        ],
        config_source="runtime",
    )


def _persist_evaluation_settings(settings: Settings) -> None:
    """品質評価設定を backend/.env へ永続化する。"""
    _write_env_values(
        BACKEND_ENV_FILE,
        {"RAG_EVALUATION_SUITE": settings.rag_evaluation_suite},
        section_comment="# Evaluation アダプター",
        error_detail="品質評価設定を backend/.env へ保存できませんでした。",
    )


async def _vector_index_settings_data(settings: Settings) -> VectorIndexSettingsData:
    """Settings と実際の索引の値から検索インデックス設定の表示用データを作る。"""
    actual_build = await OracleClient(settings).get_vector_index_build_params()
    runtime = vector_index_adapter_runtime_settings(settings, actual_build)
    return VectorIndexSettingsData(
        profile=runtime.profile,
        target_accuracy=runtime.target_accuracy,
        neighbors=runtime.neighbors,
        efconstruction=runtime.efconstruction,
        distance=runtime.distance,
        requires_reprovision=runtime.requires_reprovision,
        index_status=runtime.index_status,
        actual_neighbors=runtime.actual_neighbors,
        actual_efconstruction=runtime.actual_efconstruction,
        profiles=[
            VectorIndexProfileStatusData(
                name=status.name,
                origin=status.origin,
                recommended_for=list(status.recommended_for),
                selected=status.selected,
                target_accuracy=status.target_accuracy,
                neighbors=status.neighbors,
                efconstruction=status.efconstruction,
                distance=status.distance,
                index_status=status.index_status,
            )
            for status in runtime.profiles
        ],
        reindex_sql=vector_index_reindex_sql(
            target_accuracy=runtime.target_accuracy,
            neighbors=runtime.neighbors,
            efconstruction=runtime.efconstruction,
            distance=runtime.distance,
        ),
        config_source="runtime",
    )


def _persist_vector_index_settings(settings: Settings) -> None:
    """検索インデックス設定を backend/.env へ永続化する。"""
    _write_env_values(
        BACKEND_ENV_FILE,
        {"RAG_VECTOR_INDEX_PROFILE": settings.rag_vector_index_profile},
        section_comment="# Vector Index アダプター",
        error_detail="検索インデックス設定を backend/.env へ保存できませんでした。",
    )


def _preprocess_settings_data(settings: Settings) -> PreprocessSettingsData:
    """Settings からファイル準備設定の表示用データを作る。"""
    runtime = preprocess_runtime_settings(settings)
    return PreprocessSettingsData(
        profile=runtime.profile,
        service_enabled=runtime.service_enabled,
        service_url=runtime.service_url,
        canonical_artifact_prefix=runtime.canonical_artifact_prefix,
        profiles=[
            PreprocessProfileStatusData(
                name=status.name,
                origin=status.origin,
                recommended_for=list(status.recommended_for),
                selected=status.selected,
                in_process=status.in_process,
                requires_service=status.requires_service,
                available=status.available,
            )
            for status in runtime.profiles
        ],
        config_source="runtime",
    )


def _preprocess_settings_candidate(
    base: Settings,
    payload: PreprocessSettingsUpdate,
) -> Settings:
    """前処理アダプター更新 payload から保存候補 settings を作る。"""
    return base.model_copy(
        update={"rag_preprocess_profile": normalize_preprocess_profile(payload.profile)}
    )


def _apply_preprocess_settings(target: Settings, source: Settings) -> None:
    """保存済みファイル準備設定を現在プロセスへ反映する。"""
    target.rag_preprocess_profile = source.rag_preprocess_profile


def _persist_preprocess_settings(settings: Settings) -> None:
    """ファイル準備設定を backend/.env へ永続化する。"""
    _write_env_values(
        BACKEND_ENV_FILE,
        {"RAG_PREPROCESS_PROFILE": settings.rag_preprocess_profile},
        section_comment="# 前処理(Preprocess)アダプター",
        error_detail="ファイル準備設定を backend/.env へ保存できませんでした。",
    )


# 文書分割の画面で保存する項目（Settings の属性名）。
CHUNKING_SETTING_FIELDS = (
    "rag_chunking_strategy",
    "rag_chunk_size",
    "rag_chunk_overlap",
    "rag_chunk_min_chars",
    "rag_chunk_delimiter",
    *SMALL_TO_BIG_SETTING_FIELDS,
)


def _chunking_settings_data(settings: Settings) -> ChunkingSettingsData:
    """Settings から文書分割設定の表示用データを作る。"""
    runtime = chunking_runtime_settings(settings)
    return ChunkingSettingsData(
        etag=_chunking_etag(settings),
        strategy=runtime.strategy,
        chunk_size=runtime.chunk_size,
        overlap=runtime.overlap,
        min_chars=runtime.min_chars,
        delimiter=runtime.delimiter,
        context_header_enabled=settings.rag_chunk_context_header_enabled,
        chunk_child_target_chars=runtime.small_to_big.child_target_chars,
        chunk_table_child_target_chars=runtime.small_to_big.table_child_target_chars,
        chunk_parent_target_chars=runtime.small_to_big.parent_target_chars,
        chunk_parent_max_pages=runtime.small_to_big.parent_max_pages,
        chunk_parent_max_children=runtime.small_to_big.parent_max_children,
        strategies=[
            ChunkingStrategyStatusData(
                name=status.name,
                origin=status.origin,
                recommended_for=list(status.recommended_for),
                selected=status.selected,
            )
            for status in runtime.strategies
        ],
        config_source="runtime",
        builtin=_builtin_chunking_settings(),
    )


def _builtin_chunking_settings() -> ChunkingSettingsUpdate:
    """製品の既定の文書分割設定(Settings の項目の既定値。.env の値は含めない)。"""
    fields = Settings.model_fields

    def default(name: str) -> object:
        return fields[name].get_default(call_default_factory=True)

    return ChunkingSettingsUpdate.model_validate(
        {
            "strategy": default("rag_chunking_strategy"),
            "chunk_size": default("rag_chunk_size"),
            "overlap": default("rag_chunk_overlap"),
            "min_chars": default("rag_chunk_min_chars"),
            "delimiter": default("rag_chunk_delimiter"),
            **{name.removeprefix("rag_"): default(name) for name in SMALL_TO_BIG_SETTING_FIELDS},
        }
    )


def _chunking_settings_candidate(
    base: Settings,
    payload: ChunkingSettingsUpdate,
) -> Settings:
    """Chunking アダプター更新 payload から保存候補 settings を作る。"""
    return base.model_copy(
        update={
            "rag_chunking_strategy": normalize_chunking_strategy(payload.strategy),
            "rag_chunk_size": payload.chunk_size,
            "rag_chunk_overlap": payload.overlap,
            "rag_chunk_min_chars": payload.min_chars,
            "rag_chunk_delimiter": payload.delimiter,
            "rag_chunk_child_target_chars": payload.chunk_child_target_chars,
            "rag_chunk_table_child_target_chars": payload.chunk_table_child_target_chars,
            "rag_chunk_parent_target_chars": payload.chunk_parent_target_chars,
            "rag_chunk_parent_max_pages": payload.chunk_parent_max_pages,
            "rag_chunk_parent_max_children": payload.chunk_parent_max_children,
        }
    )


def _chunking_etag(settings: Settings) -> str:
    return edit_etag({name: getattr(settings, name) for name in CHUNKING_SETTING_FIELDS})


def _persist_chunking_settings(settings: Settings) -> None:
    """文書分割設定を backend/.env へ永続化する。"""
    _write_env_values(
        BACKEND_ENV_FILE,
        {
            "RAG_CHUNKING_STRATEGY": settings.rag_chunking_strategy,
            "RAG_CHUNK_SIZE": str(settings.rag_chunk_size),
            "RAG_CHUNK_OVERLAP": str(settings.rag_chunk_overlap),
            "RAG_CHUNK_MIN_CHARS": str(settings.rag_chunk_min_chars),
            "RAG_CHUNK_DELIMITER": json.dumps(settings.rag_chunk_delimiter, ensure_ascii=False),
            **{name.upper(): str(getattr(settings, name)) for name in SMALL_TO_BIG_SETTING_FIELDS},
            # 交差参照の解析の語は言語資源へ移した(#2181)。以前に保存した値は消す。
            **{f"RAG_REFERENCE_{spec.key.upper()}": None for spec in FIELD_SPECS},
            # 削除した親子階層(#271)の子 chunk サイズ。読まない値なので保存時に消す。
            "RAG_CHUNK_CHILD_SIZE": None,
        },
        section_comment="# Chunking アダプター",
        error_detail="文書分割設定を backend/.env へ保存できませんでした。",
    )


def _format_env_bool(value: bool) -> str:
    return "true" if value else "false"


@contextmanager
def _versioned_backend_env(
    version_of: Callable[[Settings], str], expected: str | None, *, error_detail: str
) -> Iterator[Settings]:
    """backend/.env の lock の中で今の設定を読み直し、編集の版が合うときだけ保存させる（#7588）。

    `.env` を読めない・lock できないときも保存の失敗（500）にする。
    """
    try:
        with versioned_env_update(
            BACKEND_ENV_FILE,
            get_settings=get_settings,
            version_of=version_of,
            expected=expected,
        ) as settings:
            yield settings
    except OSError as exc:
        raise HTTPException(status_code=500, detail=error_detail) from exc


def _apply_settings(settings: Settings, updates: Mapping[str, object]) -> None:
    """保存した値を、いまのプロセスの設定へ反映する。"""
    for name, value in updates.items():
        setattr(settings, name, value)


def _write_env_values(
    path: Path,
    values: Mapping[str, str | None],
    *,
    section_comment: str,
    error_detail: str,
    updates: Mapping[str, object] | None = None,
) -> None:
    """共通の lock つきの関数で `.env` の指定 key だけを更新する。失敗は 500 にする（#7594）。

    `updates`（送られた項目。Settings の属性名）を渡すと、その項目だけを書く。送られていない項目まで
    書くと、別の worker が直前に保存した値を、メモリの古い値で戻す。
    """
    if updates is not None:
        values = {name: value for name, value in values.items() if name.lower() in updates}
    if not values:
        return
    try:
        write_env_values(path, values, section_comment=section_comment)
    except OSError as exc:
        raise HTTPException(status_code=500, detail=error_detail) from exc


def _secret_value(*, current: str, update: str | None, clear: bool) -> str:
    """secret の保持・更新・削除を判定する。"""
    if clear:
        return ""
    if update is not None and update != "":
        return update
    return current
