"""RAG 由来のシステム設定 API。

OCI 認証、アップロード保存先、モデル、データベース設定画面が期待する
契約を NL2SQL プロジェクトにも提供する。値は現在の Settings インスタンスへ
反映し、secret 本文はレスポンスに返さない。
"""

import logging
import re
import time
from collections.abc import Mapping
from functools import cached_property
from pathlib import Path
from typing import Any, Literal

from fastapi import APIRouter, HTTPException, Request
from pr_backend_core import ApiResponse
from pr_backend_core.observability.model_purpose import async_call_with_model_purpose
from pr_system_settings.answer_notice import build_answer_notice_router
from pr_system_settings.chat_attachments import build_chat_attachment_settings_router
from pr_system_settings.database import build_database_router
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
    ModelUsage,
    ModelUsageSource,
    build_model_usage_router,
)
from pr_system_settings.oci import build_oci_router
from pr_system_settings.oracle_credential import (
    OciSigningMaterial,
    OracleCredentialError,
    OracleCredentialSpec,
    change_credential,
    read_credential,
)
from pr_system_settings.system_schema import system_tables_status_error
from pr_system_settings.trace_recording import build_trace_recording_router
from pr_system_settings.trusted_ca import build_trusted_ca_router
from pr_system_settings.upload_storage import (
    build_upload_storage_router,
)
from starlette.responses import JSONResponse

from app import settings as app_settings
from app.api.concurrency import run_sync_io
from app.api.problems import api_problem_response
from app.clients.oci_enterprise_ai import OciEnterpriseAiClient
from app.clients.oci_genai import OciGenAiClient
from app.clients.oracle import (
    close_oracle_pool,
    run_on_oracle_connection,
    test_oracle_connection,
)
from app.clients.oracle_diagnostics import oracle_connection_diagnostics
from app.env_file import locked_env_file, replace_env_file
from app.features.nl2sql.oracle_adapter import OracleNl2SqlAdapter
from app.features.nl2sql.service import nl2sql_service
from app.features.settings.system_schema import SystemSchemaError, system_schema_manager
from app.features.settings.system_schema_runtime import reset_system_schema_runtime
from app.readiness import deepsec_readiness
from app.schemas.settings import (
    ModelSettingsTestRequest,
    SelectAiCredentialCreateRequest,
    SelectAiCredentialData,
    SystemTablesInitializeRequest,
    SystemTablesStatusData,
)
from app.security.dependencies import current_principal
from app.security.permissions import PROFILE_MANAGE_PERMISSION
from app.security.service import get_security_service
from app.settings import (
    MODEL_SETTINGS_STORE,
    Settings,
    get_settings,
)

router = APIRouter(prefix="/settings", tags=["settings"])
# アップロード保存先は3製品共通の実装（platform の pr_system_settings。#97）。
# 保存先は3製品共通の `.env`（platform/.env。#211）。
# テストで get_settings / PLATFORM_ENV_FILE を差し替えられるよう、呼出時に module の値を参照する。
router.include_router(
    build_upload_storage_router(
        get_settings=lambda: get_settings(),
        env_file=lambda: app_settings.PLATFORM_ENV_FILE,
    )
)
# OCI 認証も3製品共通の実装（pr_system_settings.oci。#100）。
# 権限は既存の RBAC（route manifest）が判定する。
router.include_router(
    build_oci_router(
        get_settings=lambda: get_settings(),
        env_file=lambda: app_settings.PLATFORM_ENV_FILE,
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
# モデルを使っている所の一覧（#7235）。NL2SQL の参照は業務プロファイルの Select AI のモデル。
# 変更はデータベースへの反映が要るので、まとめての切り替えはしない。
router.include_router(
    build_model_usage_router(
        get_settings=lambda: get_settings(),
        store=MODEL_SETTINGS_STORE,
        sources=[
            ModelUsageSource(
                kind="nl2sql_profile",
                label="業務プロファイル",
                list_usages=lambda request: _profile_model_usages(request),
            )
        ],
    )
)


# データベース設定も3製品共通の実装（pr_system_settings.database。#108）。
# 接続そのもの（Thin / DeepSec 対応の adapter）と接続 pool の後始末は NL2SQL のものを渡す。
router.include_router(
    build_database_router(
        get_settings=lambda: get_settings(),
        env_file=lambda: app_settings.PLATFORM_ENV_FILE,
        test_connection=lambda candidate: test_oracle_connection(candidate),
        on_saved=lambda _settings: close_oracle_pool(),
        extra_readiness=deepsec_readiness,
        connection_failure_log_extra=lambda exc: oracle_connection_diagnostics(exc),
        connection_security_enabled=True,
        password_reveal_enabled=True,
        # Oracle AI Data Platform 用の DB ユーザーが在るかの確認（アプリの接続の pool。#5931）。
        run_on_connection=lambda settings, operation: run_on_oracle_connection(settings, operation),
    )
)
# 回答の注意書きも3製品共通の実装（pr_system_settings.answer_notice。#2405）。
# 保存先は共通の表のこの製品の行（#2449）。
router.include_router(
    build_answer_notice_router(
        load=lambda: get_security_service().load_answer_notice(),
        save=lambda record: get_security_service().save_answer_notice(record),
    )
)
# 安全チェック（OCI Guardrails）の有効化は3製品で1つの設定（platform/.env。#5061・#5063）。
router.include_router(
    build_guardrail_router(
        get_settings=lambda: get_settings(),
        env_file=lambda: app_settings.PLATFORM_ENV_FILE,
    )
)
router.include_router(
    build_trace_recording_router(provider=lambda: get_security_service().trace_recording),
)
# 信頼する CA 証明書（3 製品で 1 つの保存。system_admin だけ。#6469）。
router.include_router(build_trusted_ca_router(current_principal=current_principal))
# チャットの添付を使うか（運用設定 › チャットの添付。設定は製品ごと。既定は無効。#2517）。
router.include_router(
    build_chat_attachment_settings_router(
        load=lambda: get_security_service().chat_attachment_settings.load(),
        save=lambda record: get_security_service().chat_attachment_settings.save(record),
        get_settings=lambda: get_settings(),
    )
)
logger = logging.getLogger(__name__)
run_in_threadpool = run_sync_io
ENV_ASSIGNMENT_RE = re.compile(r"^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=")
OCI_DIRECTORY_MODE = 0o700
# 確認・作成の処理は RAG の Graph Credential と共通（pr_system_settings.oracle_credential。#7005）。
SELECT_AI_CREDENTIAL = OracleCredentialSpec(
    name="NL2SQL_OCI_CRED",
    label="Select AI Credential",
    code_prefix="SELECT_AI",
    package="DBMS_CLOUD",
)


class _SelectAiCredentialStore:
    """共通の処理（`pr_system_settings.oracle_credential`）へ渡す NL2SQL の接続。"""

    def __init__(self, settings: Settings) -> None:
        self._settings = settings

    @cached_property
    def _adapter(self) -> OracleNl2SqlAdapter:
        return OracleNl2SqlAdapter(settings=self._settings)

    def status(self) -> tuple[str, bool]:
        return self._adapter.get_select_ai_credential_status(SELECT_AI_CREDENTIAL.name)

    def create(self, material: OciSigningMaterial, *, recreate: bool) -> str:
        return self._adapter.create_select_ai_credential(
            credential_name=SELECT_AI_CREDENTIAL.name,
            user_ocid=material.user_ocid,
            tenancy_ocid=material.tenancy_ocid,
            fingerprint=material.fingerprint,
            private_key=material.private_key,
            recreate=recreate,
        )


@router.get(
    "/database/select-ai-credential",
    response_model=ApiResponse[SelectAiCredentialData],
)
def get_select_ai_credential(
    request: Request,
) -> ApiResponse[SelectAiCredentialData] | JSONResponse:
    """現 Oracle schema と OCI signing material の安全な readiness を返す。"""
    settings = get_settings()
    try:
        data = read_credential(
            SELECT_AI_CREDENTIAL,
            settings,
            _SelectAiCredentialStore(settings),
            diagnostics=oracle_connection_diagnostics,
        )
    except OracleCredentialError as exc:
        return _select_ai_credential_error_response(request, exc)
    return ApiResponse(
        data=SelectAiCredentialData(**data.model_dump(), region=_select_ai_region(settings))
    )


@router.post(
    "/database/select-ai-credential",
    response_model=ApiResponse[SelectAiCredentialData],
)
def create_select_ai_credential(
    payload: SelectAiCredentialCreateRequest,
    request: Request,
) -> ApiResponse[SelectAiCredentialData] | JSONResponse:
    """管理者の明示操作で OCI signing key Credential を作成または再作成する。"""
    settings = get_settings()
    try:
        data = change_credential(
            SELECT_AI_CREDENTIAL,
            settings,
            _SelectAiCredentialStore(settings),
            payload,
            request,
            diagnostics=oracle_connection_diagnostics,
            on_created=lambda: _persist_select_ai_credential_settings(settings, payload.region),
            log_extra={"region": payload.region},
        )
    except OracleCredentialError as exc:
        return _select_ai_credential_error_response(request, exc)
    return ApiResponse(data=SelectAiCredentialData(**data.model_dump(), region=payload.region))


@router.get(
    "/database/system-tables",
    response_model=ApiResponse[SystemTablesStatusData],
)
def get_system_tables_status() -> ApiResponse[SystemTablesStatusData]:
    """NL2SQL system table の状態を DDL なしで取得する。"""

    try:
        data = system_schema_manager.screen_status()
    except Exception as exc:
        raise system_tables_status_error(exc) from exc
    return ApiResponse(data=SystemTablesStatusData.model_validate(data))


def _reset_runtime_after_system_schema_change(result: dict[str, Any]) -> None:
    """後台の操作が終わったら、このプロセスの NL2SQL / Ontology の cache を捨てて再接続する。

    失敗しても例外は後台の操作の側でログに残す（別の replica と同じく、次の readiness で
    `observe_system_schema_epoch` が epoch の変化から反映し直す）。
    """

    reset_system_schema_runtime(schema_epoch=int(result["operation_state"]["schema_epoch"]))


@router.post(
    "/database/system-tables/initialize",
    response_model=ApiResponse[SystemTablesStatusData],
    status_code=202,
)
def initialize_system_tables(
    request: Request,
    payload: SystemTablesInitializeRequest,
) -> ApiResponse[SystemTablesStatusData] | JSONResponse:
    """明示操作として system table の作成・更新または全再作成を始める（後台の操作。#5278）。

    前提の確認と lease の取得までを待ち、202 と開始した時点の状態（running）を返す。操作は
    後台で続き、画面は状態の polling で進み具合と終わりを見る。
    """

    try:
        data = system_schema_manager.start_initialize_in_background(
            recreate=payload.recreate,
            confirmation=payload.confirmation,
            allow_destructive=payload.allow_destructive,
            on_finished=_reset_runtime_after_system_schema_change,
        )
    except SystemSchemaError as exc:
        return api_problem_response(
            request,
            status_code=exc.status_code,
            detail=exc.public_message,
            code=exc.code,
            retryable=True if exc.retryable else None,
            headers=exc.retry_headers,
        )
    return ApiResponse(data=SystemTablesStatusData.model_validate(data))


async def _profile_model_usages(request: Request) -> list[ModelUsage] | None:
    """Select AI のモデルを使っている業務プロファイル（共有 router の hook。#7235）。"""
    if not current_principal(request).has_permission(PROFILE_MANAGE_PERMISSION):
        return None
    default_model = get_settings().nl2sql_select_ai_model.strip()
    return [
        ModelUsage(
            id=profile.id,
            name=profile.name,
            model_id=model_id,
            blocked_reason=(
                "データベースへの反映が必要なため、業務プロファイルの画面で"
                "「LLM Model」を変更してください。"
            ),
            # Select AI のモデルは登録モデルから選ばない（自由入力）。
            registered_only=False,
        )
        for profile in await run_in_threadpool(nl2sql_service.list_profiles)
        if (model_id := profile.select_ai_config.model.strip() or default_model)
    ]


async def _run_model_settings_test(
    settings: Settings,
    request: ModelSettingsTestRequest,
) -> dict[str, str | int | float | bool | None]:
    """対象モデルの実 API 呼び出しを行い、表示用 details を返す（共有 router の hook）。"""
    if request.target_type == "enterprise_text":
        text = await async_call_with_model_purpose(
            "connection.check",
            OciEnterpriseAiClient(settings=settings).generate,
            MODEL_TEST_TEXT_PROMPT,
            model_test_text_context("Production Ready NL2SQL"),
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


def _select_ai_region(settings: Settings) -> Literal["ap-osaka-1", "us-chicago-1"]:
    candidate = (
        settings.nl2sql_select_ai_region.strip() or settings.oci_region.strip() or "us-chicago-1"
    )
    return "ap-osaka-1" if candidate == "ap-osaka-1" else "us-chicago-1"


def _persist_select_ai_credential_settings(settings: Settings, region: str) -> None:
    _write_env_values(
        app_settings.BACKEND_ENV_FILE,
        {
            "NL2SQL_SELECT_AI_CREDENTIAL_NAME": SELECT_AI_CREDENTIAL.name,
            "NL2SQL_SELECT_AI_REGION": region,
        },
        section_comment="# Select AI Credential",
        error_detail="Select AI Credential 設定を backend/.env へ保存できませんでした。",
    )
    settings.nl2sql_select_ai_credential_name = SELECT_AI_CREDENTIAL.name
    settings.nl2sql_select_ai_region = region


def _select_ai_credential_error_response(
    request: Request, exc: OracleCredentialError
) -> JSONResponse:
    return api_problem_response(
        request,
        status_code=exc.status_code,
        detail=exc.public_message,
        code=exc.code,
    )


def _expand(path: str) -> Path:
    return Path(path).expanduser()


def _write_env_values(
    path: Path,
    values: Mapping[str, str | None],
    *,
    section_comment: str,
    error_detail: str,
) -> None:
    """既存 .env のコメントや無関係な値を保ったまま指定 key だけ更新する。"""
    try:
        with locked_env_file(path) as env_path:
            lines = env_path.read_text(encoding="utf-8").splitlines() if env_path.exists() else []
            next_lines: list[str] = []
            written: set[str] = set()
            for line in lines:
                key = _env_assignment_key(line)
                if key is None or key not in values:
                    next_lines.append(line)
                    continue
                if key in written:
                    continue
                value = values[key]
                if value is None:
                    written.add(key)
                    continue
                next_lines.append(f"{key}={_format_env_value(value)}")
                written.add(key)

            missing = [
                key for key, value in values.items() if key not in written and value is not None
            ]
            if missing:
                if next_lines and next_lines[-1].strip():
                    next_lines.append("")
                next_lines.append(section_comment)
                for key in missing:
                    value = values[key]
                    if value is not None:
                        next_lines.append(f"{key}={_format_env_value(value)}")

            content = "\n".join(next_lines).rstrip() + "\n"
            replace_env_file(env_path, content)
    except OSError as exc:
        raise HTTPException(status_code=500, detail=error_detail) from exc


def _env_assignment_key(line: str) -> str | None:
    """通常の .env 代入行から key を取り出す。コメント行は対象外。"""
    if line.lstrip().startswith("#"):
        return None
    match = ENV_ASSIGNMENT_RE.match(line)
    return match.group(1) if match else None


def _format_env_value(value: str) -> str:
    """python-dotenv と shell の両方で読みやすい .env value へ整形する。"""
    normalized = value.strip()
    if not normalized:
        return ""
    if re.search(r"[\s#\"']", normalized):
        return '"' + normalized.replace("\\", "\\\\").replace('"', '\\"') + '"'
    return normalized


def _secret_value(*, current: str, update: str | None, clear: bool) -> str:
    """secret の保持・更新・削除を判定する。"""
    if clear:
        return ""
    if update is not None and update != "":
        return update
    return current


def _elapsed_ms(started: float) -> int:
    """perf_counter の開始時刻から経過 ms を返す。"""
    return max(0, round((time.perf_counter() - started) * 1000))
