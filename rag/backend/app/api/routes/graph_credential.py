"""Graph Credential（`RAG_OCI_CRED`）の状態と作成の API（#7005）。

確認・作成・エラーの処理は NL2SQL の Select AI Credential と共通
（`pr_system_settings.oracle_credential`）。RAG は `DBMS_VECTOR_CHAIN` で作る。
Graph の構築・埋め込みに加えて、Select AI のプロファイルからも使える。
"""

from contextlib import closing

from fastapi import APIRouter, Request
from pr_backend_core.logging import safe_exception_fields
from pr_system_settings.oracle_credential import (
    OciSigningMaterial,
    OracleCredentialCreateRequest,
    OracleCredentialData,
    OracleCredentialError,
    OracleCredentialSpec,
    change_credential,
    create_credential,
    credential_status,
    read_credential,
)

from app.api.errors import CodedApiError
from app.clients.graph_limits import GRAPH_CREDENTIAL_NAME
from app.clients.oracle import OracleClient
from app.config import get_settings
from app.schemas.common import ApiResponse

router = APIRouter()
GRAPH_CREDENTIAL = OracleCredentialSpec(
    name=GRAPH_CREDENTIAL_NAME,
    label="Graph Credential",
    code_prefix="GRAPH",
    package="DBMS_VECTOR_CHAIN",
)


class _Store:
    """共通の処理へ渡す RAG の接続。"""

    def status(self) -> tuple[str, bool]:
        with (
            closing(OracleClient().acquire_connection()) as conn,
            closing(conn.cursor()) as cursor,
        ):
            return credential_status(cursor, GRAPH_CREDENTIAL.name)

    def create(self, material: OciSigningMaterial, *, recreate: bool) -> str:
        with (
            closing(OracleClient().acquire_connection()) as conn,
            closing(conn.cursor()) as cursor,
        ):
            operation = create_credential(
                cursor,
                name=GRAPH_CREDENTIAL.name,
                package=GRAPH_CREDENTIAL.package,
                material=material,
                recreate=recreate,
            )
            conn.commit()
            return operation


def _api_error(exc: OracleCredentialError) -> CodedApiError:
    error = CodedApiError(status_code=exc.status_code, detail=exc.public_message)
    error.code = exc.code
    return error


# 接続と作成は同期の I/O なので、event loop を止めないよう `def` にする（threadpool で動く）。
@router.get("/graph-credential")
def get_graph_credential() -> ApiResponse[OracleCredentialData]:
    try:
        return ApiResponse(
            data=read_credential(
                GRAPH_CREDENTIAL, get_settings(), _Store(), diagnostics=safe_exception_fields
            )
        )
    except OracleCredentialError as exc:
        raise _api_error(exc) from exc


@router.post("/graph-credential")
def create_graph_credential(
    payload: OracleCredentialCreateRequest, request: Request
) -> ApiResponse[OracleCredentialData]:
    try:
        return ApiResponse(
            data=change_credential(
                GRAPH_CREDENTIAL,
                get_settings(),
                _Store(),
                payload,
                request,
                diagnostics=safe_exception_fields,
            )
        )
    except OracleCredentialError as exc:
        raise _api_error(exc) from exc
