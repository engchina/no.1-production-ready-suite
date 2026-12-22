"""Oracle の中の OCI 資格証明の共通の処理（#7005）。DB と OCI には接続しない。"""

from __future__ import annotations

import json
import logging
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa

from pr_system_settings.oracle_credential import (
    OciSigningMaterial,
    OracleCredentialAlreadyExistsError,
    OracleCredentialCreateRequest,
    OracleCredentialError,
    OracleCredentialSpec,
    change_credential,
    create_credential,
    read_credential,
)

USER = "ocid1.user.oc1..example"
TENANCY = "ocid1.tenancy.oc1..example"
COMPARTMENT = "ocid1.compartment.oc1..example"
GRAPH = OracleCredentialSpec("RAG_OCI_CRED", "Graph Credential", "GRAPH", "DBMS_VECTOR_CHAIN")
SELECT_AI = OracleCredentialSpec(
    "NL2SQL_OCI_CRED", "Select AI Credential", "SELECT_AI", "DBMS_CLOUD"
)
MATERIAL = OciSigningMaterial(USER, TENANCY, "aa:bb", "SECRETBODY", COMPARTMENT)
REQUEST: Any = SimpleNamespace(state=SimpleNamespace())
CONFIRMED = OracleCredentialCreateRequest(confirmation=" ADMIN_EXECUTE ")


class _Cursor:
    """USER_CREDENTIALS と CREATE / DROP だけを持つ偽の cursor。"""

    def __init__(self, *, exists: bool = False, create_error: Exception | None = None) -> None:
        self.exists = exists
        self.create_error = create_error
        self.calls: list[tuple[str, dict[str, Any]]] = []
        self.row: tuple[Any, ...] = ()

    def execute(self, sql: str, params: dict[str, Any] | None = None) -> None:
        text = " ".join(sql.split())
        if "USER_CREDENTIALS" in text:
            self.row = (int(self.exists),)
            return
        self.calls.append((text, params or {}))
        if "DROP_CREDENTIAL" in text:
            self.exists = False
        elif "CREATE_CREDENTIAL" in text:
            self.exists = (
                True  # 失敗しても、使えない Credential が残る（DBMS_VECTOR_CHAIN の実際の動き）
            )
            if self.create_error:
                raise self.create_error

    def fetchone(self) -> tuple[Any, ...]:
        return self.row


class _Store:
    def __init__(self, *, exists: bool = False, error: Exception | None = None) -> None:
        self.exists = exists
        self.error = error
        self.created: list[OciSigningMaterial] = []

    def status(self) -> tuple[str, bool]:
        return "", self.exists

    def create(self, material: OciSigningMaterial, *, recreate: bool) -> str:
        self.created.append(material)
        if self.error:
            raise self.error
        operation = "recreated" if self.exists else "created"
        self.exists = True
        return operation


@pytest.fixture
def settings(tmp_path: Path) -> SimpleNamespace:
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    key_file = tmp_path / "key.pem"
    key_file.write_bytes(
        key.private_bytes(
            serialization.Encoding.PEM,
            serialization.PrivateFormat.PKCS8,
            serialization.NoEncryption(),
        )
    )
    key_file.chmod(0o600)
    config_file = tmp_path / "config"
    config_file.write_text(
        f"[DEFAULT]\nuser={USER}\ntenancy={TENANCY}\nfingerprint={'aa:' * 15}aa\n"
        f"region=ap-osaka-1\nkey_file={key_file}\n",
        encoding="utf-8",
    )
    config_file.chmod(0o600)
    return SimpleNamespace(
        oci_config_file=str(config_file),
        oci_config_profile="DEFAULT",
        oci_compartment_id=COMPARTMENT,
        oracle_user="rag_app",
    )


def _change(
    spec: OracleCredentialSpec,
    settings: Any,
    store: _Store,
    payload: OracleCredentialCreateRequest = CONFIRMED,
) -> Any:
    return change_credential(spec, settings, store, payload, REQUEST, diagnostics=lambda _exc: {})


def test_vector_chain_passes_the_compartment_and_keeps_secrets_in_binds() -> None:
    cursor = _Cursor()
    assert (
        create_credential(
            cursor,
            name=GRAPH.name,
            package=GRAPH.package,
            material=MATERIAL,
            recreate=False,
        )
        == "created"
    )
    [(sql, binds)] = cursor.calls
    assert "DBMS_VECTOR_CHAIN.CREATE_CREDENTIAL" in sql and "SECRETBODY" not in sql
    assert binds["credential_name"] == "RAG_OCI_CRED"
    assert json.loads(binds["params"]) == {
        "user_ocid": USER,
        "tenancy_ocid": TENANCY,
        "compartment_ocid": COMPARTMENT,
        "private_key": "SECRETBODY",
        "fingerprint": "aa:bb",
    }
    assert "SECRETBODY" not in repr(MATERIAL) and USER not in repr(MATERIAL)


@pytest.mark.parametrize("spec", [GRAPH, SELECT_AI], ids=["graph", "select-ai"])
def test_existing_credential_is_replaced_only_when_recreate_is_requested(
    spec: OracleCredentialSpec,
) -> None:
    cursor = _Cursor(exists=True)
    options: dict[str, Any] = {"name": spec.name, "package": spec.package, "material": MATERIAL}
    with pytest.raises(OracleCredentialAlreadyExistsError):
        create_credential(cursor, recreate=False, **options)
    assert cursor.calls == [] and cursor.exists
    assert create_credential(cursor, recreate=True, **options) == "recreated"
    # 内部のプロファイルも消えるよう、作成と同じ package で消す。
    assert [sql.split("(")[0] for sql, _ in cursor.calls] == [
        f"BEGIN {spec.package}.DROP_CREDENTIAL",
        f"BEGIN {spec.package}.CREATE_CREDENTIAL",
    ]


def test_failed_vector_chain_create_leaves_no_unusable_credential() -> None:
    cursor = _Cursor(create_error=RuntimeError("ORA-20046: failed"))
    with pytest.raises(RuntimeError, match="ORA-20046"):
        create_credential(
            cursor, name=GRAPH.name, package=GRAPH.package, material=MATERIAL, recreate=False
        )
    assert cursor.exists is False


def test_credential_created_by_another_request_is_kept() -> None:
    """存在の確認の後に別の要求が作った Credential を、後始末で消さない。"""
    cursor = _Cursor(create_error=RuntimeError("ORA-20000: error\nORA-20022: already exists"))
    with pytest.raises(OracleCredentialAlreadyExistsError):
        create_credential(
            cursor, name=GRAPH.name, package=GRAPH.package, material=MATERIAL, recreate=False
        )
    assert cursor.exists is True


@pytest.mark.parametrize("compartment", ["", "ocid1.vcn.oc1..example"])
def test_only_the_vector_chain_credential_requires_a_compartment(
    settings: SimpleNamespace, compartment: str
) -> None:
    settings.oci_compartment_id = compartment
    graph = read_credential(GRAPH, settings, _Store(), diagnostics=lambda _exc: {})
    assert (graph.oci_auth_ready, graph.missing_fields) == (False, ["compartment"])
    assert (graph.credential_name, graph.schema_name) == ("RAG_OCI_CRED", "RAG_APP")
    assert read_credential(
        SELECT_AI, settings, _Store(), diagnostics=lambda _exc: {}
    ).oci_auth_ready

    store = _Store()
    with pytest.raises(OracleCredentialError) as failure:
        _change(GRAPH, settings, store)
    assert (failure.value.status_code, failure.value.code) == (422, "GRAPH_OCI_CONFIG_INCOMPLETE")
    assert store.created == []


def test_change_passes_the_configured_compartment(settings: SimpleNamespace) -> None:
    store = _Store()
    data = _change(GRAPH, settings, store)
    assert (data.exists, data.operation) == (True, "created")
    assert store.created[0].compartment_ocid == COMPARTMENT


@pytest.mark.parametrize(
    ("store", "payload", "status_code", "code"),
    [
        (_Store(), OracleCredentialCreateRequest(), 422, "GRAPH_CONFIRMATION_REQUIRED"),
        (_Store(exists=True), CONFIRMED, 409, "GRAPH_CREDENTIAL_EXISTS"),
        (
            _Store(error=RuntimeError(f"ORA-20046: raw target {COMPARTMENT}")),
            CONFIRMED,
            502,
            "GRAPH_CREDENTIAL_CREATE_FAILED",
        ),
    ],
)
def test_change_failures_use_the_product_code_without_raw_oracle_text(
    settings: SimpleNamespace,
    caplog: pytest.LogCaptureFixture,
    store: _Store,
    payload: OracleCredentialCreateRequest,
    status_code: int,
    code: str,
) -> None:
    with caplog.at_level(logging.INFO), pytest.raises(OracleCredentialError) as failure:
        _change(GRAPH, settings, store, payload)
    assert (failure.value.status_code, failure.value.code) == (status_code, code)
    assert "raw target" not in failure.value.public_message
    for secret in (USER, TENANCY, COMPARTMENT):
        logged = caplog.text + str([record.__dict__ for record in caplog.records])
        assert secret not in logged and secret not in failure.value.public_message
