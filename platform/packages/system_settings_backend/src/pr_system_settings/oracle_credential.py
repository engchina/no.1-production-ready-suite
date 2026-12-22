"""Oracle の中の OCI 資格証明（Credential）の状態と作成（製品共通。#7005）。

NL2SQL の「Select AI Credential」と RAG の「Graph Credential」が使う。処理は 1 つで、製品は
`OracleCredentialSpec`（名前・文言・エラーコードの接頭辞・使う Oracle の package）だけを渡す。

- 共通の OCI 認証設定（`~/.oci/config`）と秘密鍵を確かめ、Oracle へは bind 変数だけで渡す。
  秘密鍵・OCID は応答とログに出さない。
- 既にある Credential は、明示の再作成でだけ置き換える。
- 接続は製品が渡す store が持つ（共有パッケージは oracledb に依存しない）。store は
  `credential_status` / `create_credential` に cursor を渡す。
- 失敗は `OracleCredentialError` で返す。HTTP の応答の形は製品が決める。
"""

from __future__ import annotations

import json
import logging
import re
import stat
from collections.abc import Callable, Mapping
from contextlib import suppress
from dataclasses import dataclass, field
from typing import Any, Literal, Protocol

from cryptography.hazmat.primitives.serialization import load_pem_private_key
from fastapi import HTTPException, Request
from pr_backend_core.logging import safe_exception_fields
from pydantic import BaseModel, Field, field_validator

from .oci import oci_config_file, oci_profile, parse_oci_config, read_oci_config_text
from .oci_auth import pem_file_is_encrypted, resolve_oci_key_file
from .system_schema import oracle_error_code

logger = logging.getLogger(__name__)

OracleCredentialPackage = Literal["DBMS_CLOUD", "DBMS_VECTOR_CHAIN"]
OracleCredentialOperation = Literal["created", "recreated"]

CREDENTIAL_CONFIRMATION = "ADMIN_EXECUTE"
_PRIVATE_KEY_MAX_BYTES = 64 * 1024
_DUPLICATE_CREDENTIAL_CODE = "ORA-20022"
_USER_OCID_RE = re.compile(r"^ocid1\.user\.[A-Za-z0-9.-]+$", re.IGNORECASE)
_TENANCY_OCID_RE = re.compile(r"^ocid1\.tenancy\.[A-Za-z0-9.-]+$", re.IGNORECASE)
# ルートのコンパートメントの OCID はテナンシの OCID と同じ。
_COMPARTMENT_OCID_RE = re.compile(
    r"^ocid1\.(?:compartment|tenancy)\.[A-Za-z0-9.-]+$", re.IGNORECASE
)
_FINGERPRINT_RE = re.compile(r"^(?:[0-9a-f]{2}:){15}[0-9a-f]{2}$", re.IGNORECASE)


@dataclass(frozen=True)
class OracleCredentialSpec:
    """製品ごとの違い。"""

    name: str
    """Oracle の中の Credential の名前（大文字の固定名）。"""
    label: str
    """画面と文言に出す名前。"""
    code_prefix: str
    """エラーコードとログの event の接頭辞（`SELECT_AI` / `GRAPH`）。"""
    package: OracleCredentialPackage
    """作成に使う Oracle の package。`DBMS_VECTOR_CHAIN` はコンパートメントも要る。"""

    @property
    def event_prefix(self) -> str:
        return f"{self.code_prefix.lower()}_credential"


@dataclass(frozen=True)
class OciSigningMaterial:
    """Oracle へ bind する値。repr（ログ・例外の表示）には出さない。"""

    user_ocid: str = field(repr=False)
    tenancy_ocid: str = field(repr=False)
    fingerprint: str = field(repr=False)
    private_key: str = field(repr=False)
    compartment_ocid: str = field(default="", repr=False)


class OracleCredentialStore(Protocol):
    """製品の DB 接続で Credential を読み書きする。"""

    def status(self) -> tuple[str, bool]:
        """（schema の名前, Credential があるか）。"""
        ...

    def create(self, material: OciSigningMaterial, *, recreate: bool) -> str:
        """作成または再作成し、`created` / `recreated` を返す。

        既にあって再作成の指定が無ければ `OracleCredentialAlreadyExistsError`。
        """
        ...


class OracleCredentialAlreadyExistsError(RuntimeError):
    """再作成の指定なしに、既存の Credential を上書きしようとした。"""


class OracleCredentialError(RuntimeError):
    """利用者へ返す失敗。`public_message` に Oracle の生のメッセージを入れない。"""

    def __init__(self, status_code: int, code: str, public_message: str) -> None:
        self.status_code = status_code
        self.code = code
        self.public_message = public_message
        super().__init__(public_message)


class _ConfigurationError(OracleCredentialError):
    def __init__(self, code: str, public_message: str, missing_fields: list[str]) -> None:
        super().__init__(422, code, public_message)
        self.missing_fields = list(dict.fromkeys(missing_fields))


class OracleCredentialData(BaseModel):
    """Credential の安全な表示用の状態。秘密鍵・OCID は含めない。"""

    credential_name: str
    schema_name: str
    exists: bool
    oci_auth_ready: bool
    missing_fields: list[str] = Field(default_factory=list)
    operation: OracleCredentialOperation | None = None


class OracleCredentialCreateRequest(BaseModel):
    """作成・再作成の明示の操作。"""

    confirmation: str = Field(default="", max_length=64)
    recreate: bool = False

    @field_validator("confirmation")
    @classmethod
    def strip_confirmation(cls, value: str) -> str:
        return value.strip()


def read_credential(
    spec: OracleCredentialSpec,
    settings: Any,
    store: OracleCredentialStore,
    *,
    diagnostics: Callable[[Exception], Mapping[str, object]],
) -> OracleCredentialData:
    """Credential の有無と、作成に要る OCI 認証設定の不足を副作用なしで返す。"""
    try:
        schema_name, exists = store.status()
    except Exception as exc:
        logger.warning(
            f"{spec.event_prefix}_status_failed",
            exc_info=True,
            extra={**diagnostics(exc), "credential_name": spec.name},
        )
        raise _status_unavailable(spec) from exc
    missing_fields: list[str] = []
    try:
        load_signing_material(spec, settings)
    except _ConfigurationError as exc:
        missing_fields = exc.missing_fields
    return OracleCredentialData(
        credential_name=spec.name,
        schema_name=schema_name or _configured_schema(settings),
        exists=exists,
        oci_auth_ready=not missing_fields,
        missing_fields=missing_fields,
    )


def change_credential(
    spec: OracleCredentialSpec,
    settings: Any,
    store: OracleCredentialStore,
    payload: OracleCredentialCreateRequest,
    request: Request,
    *,
    diagnostics: Callable[[Exception], Mapping[str, object]],
    on_created: Callable[[], None] | None = None,
    log_extra: Mapping[str, object] | None = None,
) -> OracleCredentialData:
    """管理者の明示の操作で Credential を作成または再作成する。

    `on_created` は、Oracle に作成した後の製品の保存（NL2SQL の既定のリージョン）。
    """
    if payload.confirmation != CREDENTIAL_CONFIRMATION:
        raise OracleCredentialError(
            422,
            f"{spec.code_prefix}_CONFIRMATION_REQUIRED",
            f"実行するには確認語 {CREDENTIAL_CONFIRMATION} を入力してください。",
        )
    context = {
        "actor": _request_actor(request),
        "credential_name": spec.name,
        **(log_extra or {}),
    }
    try:
        _schema_name, already_exists = store.status()
    except Exception as exc:
        _log_change_failure(spec, store, exc, {**context, "action": "status"})
        raise _status_unavailable(spec) from exc
    if already_exists and not payload.recreate:
        raise _already_exists(spec)
    material = load_signing_material(spec, settings)

    try:
        operation = store.create(material, recreate=payload.recreate)
    except OracleCredentialAlreadyExistsError as exc:
        raise _already_exists(spec) from exc
    except Exception as exc:
        action = "recreate" if payload.recreate else "create"
        _log_change_failure(spec, store, exc, {**context, "action": action})
        raise OracleCredentialError(
            502,
            f"{spec.code_prefix}_CREDENTIAL_CREATE_FAILED",
            f"{spec.label} を Oracle に作成できませんでした。"
            "データベース権限と OCI 認証設定を確認して再試行してください。",
        ) from exc

    if on_created is not None:
        try:
            on_created()
        except HTTPException as exc:
            logger.error(
                f"{spec.event_prefix}_settings_persist_failed",
                exc_info=True,
                extra={**context, "action": operation},
            )
            label = spec.label.removesuffix(" Credential")
            raise OracleCredentialError(
                500,
                f"{spec.code_prefix}_CREDENTIAL_SETTINGS_PERSIST_FAILED",
                f"Credential は Oracle に作成されましたが、{label} の既定設定を"
                "保存できませんでした。状態を再取得して管理者ログを確認してください。",
            ) from exc

    # 作成は確定している。読み直しが失敗しても失敗の応答にせず、作成済みとして返す
    # （画面は次の状態の取得で実際の状態に合わせる）。
    try:
        schema_name, exists = store.status()
    except Exception as exc:
        logger.warning(
            f"{spec.event_prefix}_status_after_change_failed",
            exc_info=True,
            extra={**diagnostics(exc), "credential_name": spec.name},
        )
        schema_name, exists = "", True
    logger.info(f"{spec.event_prefix}_changed", extra={**context, "action": operation})
    return OracleCredentialData(
        credential_name=spec.name,
        schema_name=schema_name or _configured_schema(settings),
        exists=exists,
        oci_auth_ready=True,
        operation="recreated" if operation == "recreated" else "created",
    )


def credential_status(cursor: Any, name: str) -> tuple[str, bool]:
    """今の接続の schema の名前と、その schema に Credential があるか。"""
    cursor.execute("SELECT SYS_CONTEXT('USERENV', 'CURRENT_SCHEMA') FROM DUAL")
    row = cursor.fetchone()
    schema_name = str(row[0] or "").strip().upper() if row else ""
    return schema_name, _credential_exists(cursor, name)


def create_credential(
    cursor: Any,
    *,
    name: str,
    package: OracleCredentialPackage,
    material: OciSigningMaterial,
    recreate: bool,
) -> OracleCredentialOperation:
    """Credential を bind 変数だけで作成または再作成する。commit は呼び出し側が行う。"""
    exists = _credential_exists(cursor, name)
    if exists and not recreate:
        raise OracleCredentialAlreadyExistsError(f"{name} は既に存在します。")
    if exists:
        _drop_credential(cursor, name, package)
    if package == "DBMS_CLOUD":
        cursor.execute(
            """
            BEGIN
                DBMS_CLOUD.CREATE_CREDENTIAL(
                    credential_name => :credential_name,
                    user_ocid => :user_ocid,
                    tenancy_ocid => :tenancy_ocid,
                    private_key => :private_key,
                    fingerprint => :fingerprint
                );
            END;
            """,
            {
                "credential_name": name,
                "user_ocid": material.user_ocid,
                "tenancy_ocid": material.tenancy_ocid,
                "private_key": material.private_key,
                "fingerprint": material.fingerprint,
            },
        )
        return "recreated" if exists else "created"
    try:
        cursor.execute(
            "BEGIN DBMS_VECTOR_CHAIN.CREATE_CREDENTIAL(:credential_name, JSON(:params)); END;",
            {
                "credential_name": name,
                "params": json.dumps(
                    {
                        "user_ocid": material.user_ocid,
                        "tenancy_ocid": material.tenancy_ocid,
                        "compartment_ocid": material.compartment_ocid,
                        "private_key": material.private_key,
                        "fingerprint": material.fingerprint,
                    }
                ),
            },
        )
    except Exception as exc:
        # 存在の確認の後に、ほかの操作が先に作った。相手の Credential なので消さない。
        if _DUPLICATE_CREDENTIAL_CODE in str(exc):
            raise OracleCredentialAlreadyExistsError(f"{name} は既に存在します。") from exc
        # DBMS_VECTOR_CHAIN は、内部のプロファイルの作成に失敗すると使えない Credential を残す。
        with suppress(Exception):
            _drop_credential(cursor, name, package)
        raise
    return "recreated" if exists else "created"


def load_signing_material(spec: OracleCredentialSpec, settings: Any) -> OciSigningMaterial:
    """OCI config と非暗号化秘密鍵を検証し、Oracle bind 用の最小値だけ返す。"""
    config_code = f"{spec.code_prefix}_OCI_CONFIG_INCOMPLETE"
    key_code = f"{spec.code_prefix}_PRIVATE_KEY_INVALID"
    config_file = oci_config_file(settings)
    try:
        parsed = parse_oci_config(read_oci_config_text(config_file), oci_profile(settings))
    except HTTPException as exc:
        raise _ConfigurationError(
            config_code,
            "OCI config を読み取れません。OCI 認証設定を保存してから再試行してください。",
            ["config_file"],
        ) from exc

    missing_fields = []
    if not _USER_OCID_RE.fullmatch(parsed.user.strip()):
        missing_fields.append("user")
    if not _TENANCY_OCID_RE.fullmatch(parsed.tenancy.strip()):
        missing_fields.append("tenancy")
    if not _FINGERPRINT_RE.fullmatch(parsed.fingerprint.strip()):
        missing_fields.append("fingerprint")
    if not parsed.key_file.strip():
        missing_fields.append("key_file")
    compartment_ocid = ""
    if spec.package == "DBMS_VECTOR_CHAIN":
        compartment_ocid = str(getattr(settings, "oci_compartment_id", "") or "").strip()
        if not _COMPARTMENT_OCID_RE.fullmatch(compartment_ocid):
            missing_fields.append("compartment")
    if missing_fields:
        raise _ConfigurationError(
            config_code,
            "OCI 認証設定の必須項目が不足しているか、形式が正しくありません。",
            missing_fields,
        )

    key_path = resolve_oci_key_file(parsed.key_file, config_file)
    try:
        if not key_path.is_file():
            raise FileNotFoundError(key_path)
        if key_path.stat().st_size > _PRIVATE_KEY_MAX_BYTES:
            raise ValueError("private key too large")
        if stat.S_IMODE(key_path.stat().st_mode) & (stat.S_IRWXG | stat.S_IRWXO):
            raise PermissionError("private key permissions are too broad")
        key_bytes = key_path.read_bytes()
    except PermissionError as exc:
        raise _ConfigurationError(
            key_code,
            "OCI 秘密鍵の権限を所有者だけが読み書きできる 0600 にしてください。",
            ["key_file_permissions"],
        ) from exc
    except (OSError, ValueError) as exc:
        raise _ConfigurationError(
            key_code,
            "OCI 秘密鍵ファイルを読み取れません。OCI 認証設定を確認してください。",
            ["key_file"],
        ) from exc

    if pem_file_is_encrypted(key_path) or b"ENCRYPTED" in key_bytes.upper():
        raise _ConfigurationError(
            key_code,
            f"{spec.label} には非暗号化 OCI 秘密鍵が必要です。",
            ["private_key_encrypted"],
        )
    try:
        load_pem_private_key(key_bytes, password=None)
    except (TypeError, ValueError) as exc:
        raise _invalid_pem(key_code) from exc
    private_key = "".join(
        line.strip()
        for line in key_bytes.decode("ascii", errors="strict").splitlines()
        if line.strip() and not line.strip().startswith("-----")
    )
    if not private_key:
        raise _invalid_pem(key_code)
    return OciSigningMaterial(
        user_ocid=parsed.user.strip(),
        tenancy_ocid=parsed.tenancy.strip(),
        fingerprint=parsed.fingerprint.strip(),
        private_key=private_key,
        compartment_ocid=compartment_ocid,
    )


def _credential_exists(cursor: Any, name: str) -> bool:
    cursor.execute(
        "SELECT COUNT(*) FROM USER_CREDENTIALS WHERE CREDENTIAL_NAME = UPPER(:name)",
        {"name": name},
    )
    row = cursor.fetchone()
    return bool(row and int(row[0] or 0) > 0)


def _drop_credential(cursor: Any, name: str, package: OracleCredentialPackage) -> None:
    # package は Literal の固定値だけ。
    cursor.execute(f"BEGIN {package}.DROP_CREDENTIAL(:name); END;", {"name": name})


def _configured_schema(settings: Any) -> str:
    return str(getattr(settings, "oracle_user", "") or "").strip().upper()


def _status_unavailable(spec: OracleCredentialSpec) -> OracleCredentialError:
    return OracleCredentialError(
        503,
        f"{spec.code_prefix}_CREDENTIAL_STATUS_UNAVAILABLE",
        f"{spec.label} の状態を Oracle から取得できませんでした。"
        "データベース接続を確認して再試行してください。",
    )


def _already_exists(spec: OracleCredentialSpec) -> OracleCredentialError:
    return OracleCredentialError(
        409,
        f"{spec.code_prefix}_CREDENTIAL_EXISTS",
        f"{spec.name} は既に存在します。上書きせず、必要な場合だけ"
        "「Credential を再作成」を実行してください。",
    )


def _invalid_pem(code: str) -> _ConfigurationError:
    return _ConfigurationError(
        code,
        "OCI 秘密鍵の PEM 形式が正しくありません。鍵を再アップロードしてください。",
        ["private_key"],
    )


def _request_actor(request: Request) -> str:
    principal = getattr(request.state, "principal", None)
    return str(
        getattr(principal, "login_user_id", "") or getattr(principal, "user_uuid", "") or "system"
    )[:256]


def _log_change_failure(
    spec: OracleCredentialSpec,
    store: OracleCredentialStore,
    exc: Exception,
    context: Mapping[str, object],
) -> None:
    # Oracle のメッセージは拒否した値（OCID など）を含むので、型・コード・位置だけを残す。
    actual_exists: bool | None = None
    with suppress(Exception):
        _schema_name, actual_exists = store.status()
    logger.warning(
        f"{spec.event_prefix}_change_failed",
        extra={
            **safe_exception_fields(exc),
            **context,
            "oracle_error_code": oracle_error_code(exc),
            # DBMS_VECTOR_CHAIN は先頭が常に ORA-20000 なので、原因のコードも残す。
            "oracle_error_codes": re.findall(r"ORA-\d{5}", str(exc)),
            "credential_exists_after_failure": actual_exists,
        },
    )
