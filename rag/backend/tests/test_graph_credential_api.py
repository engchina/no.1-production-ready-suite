"""Graph Credential の API（#7005）。共通の処理の細部は platform のテストが確かめる。"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa

from app.api.routes import graph_credential
from app.config import get_settings
from app.main import app
from tests.security_support import enable_production_auth, login
from tests.support import AsgiTestClient

client = AsgiTestClient(app)
PATH = "/api/settings/graph-credential"
COMPARTMENT = "ocid1.compartment.oc1..example"


class _Database:
    """USER_CREDENTIALS の 1 行だけを持つ偽の接続（connection と cursor を兼ねる）。"""

    def __init__(self) -> None:
        self.exists = False
        self.calls: list[tuple[str, Any]] = []
        self.commits = 0
        self.closed = 0
        self.row: tuple[Any, ...] = ()

    def cursor(self) -> _Database:
        return self

    def execute(self, sql: str, params: Any = None) -> None:
        if "SYS_CONTEXT" in sql:
            self.row = ("RAG_APP",)
        elif "USER_CREDENTIALS" in sql:
            self.row = (int(self.exists),)
        else:
            self.calls.append((sql, params))
            self.exists = "CREATE_CREDENTIAL" in sql

    def fetchone(self) -> tuple[Any, ...]:
        return self.row

    def commit(self) -> None:
        self.commits += 1

    def close(self) -> None:
        self.closed += 1


@pytest.fixture
def database(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> _Database:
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
    config = tmp_path / "config"
    config.write_text(
        "[DEFAULT]\nuser=ocid1.user.oc1..example\ntenancy=ocid1.tenancy.oc1..example\n"
        f"fingerprint={'aa:' * 15}aa\nregion=ap-osaka-1\nkey_file={key_file}\n",
        encoding="utf-8",
    )
    config.chmod(0o600)
    settings = get_settings()
    monkeypatch.setattr(settings, "oci_config_file", str(config))
    monkeypatch.setattr(settings, "oci_config_profile", "DEFAULT")
    monkeypatch.setattr(settings, "oci_compartment_id", COMPARTMENT)
    fake = _Database()

    class _Client:
        def acquire_connection(self) -> _Database:
            return fake

    monkeypatch.setattr(graph_credential, "OracleClient", _Client)
    return fake


def test_menu_permission_can_create_and_recreate(
    monkeypatch: pytest.MonkeyPatch, database: _Database
) -> None:
    auth = enable_production_auth(monkeypatch)
    auth.user_with_permissions("credential_admin", ["menu.settings_graph_credential"])
    headers = login(client, "credential_admin")

    status = client.get(PATH, headers=headers)
    assert status.status_code == 200, status.text
    assert status.json()["data"] == {
        "credential_name": "RAG_OCI_CRED",
        "schema_name": "RAG_APP",
        "exists": False,
        "oci_auth_ready": True,
        "missing_fields": [],
        "operation": None,
    }

    body = {"confirmation": "ADMIN_EXECUTE", "recreate": False}
    created = client.post(PATH, headers=headers, json=body)
    assert created.status_code == 200, created.text
    assert created.json()["data"]["operation"] == "created"
    [(sql, binds)] = database.calls
    assert "DBMS_VECTOR_CHAIN.CREATE_CREDENTIAL" in sql
    params = json.loads(binds["params"])
    assert params["compartment_ocid"] == COMPARTMENT
    for secret in params.values():
        assert secret not in created.text

    duplicate = client.post(PATH, headers=headers, json=body)
    assert duplicate.status_code == 409
    assert duplicate.json()["error_code"] == "GRAPH_CREDENTIAL_EXISTS"
    assert len(database.calls) == 1

    recreated = client.post(PATH, headers=headers, json=body | {"recreate": True})
    assert recreated.json()["data"]["operation"] == "recreated"
    assert database.commits == 2
    assert database.closed > 0


def test_other_menu_permission_is_forbidden(
    monkeypatch: pytest.MonkeyPatch, database: _Database
) -> None:
    auth = enable_production_auth(monkeypatch)
    auth.user_with_permissions("model_admin", ["menu.settings_model"])
    headers = login(client, "model_admin")
    assert client.get(PATH, headers=headers).status_code == 403
    response = client.post(PATH, headers=headers, json={"confirmation": "ADMIN_EXECUTE"})
    assert response.status_code == 403
    assert database.calls == []


def test_missing_compartment_is_reported_before_oracle_is_changed(
    monkeypatch: pytest.MonkeyPatch, database: _Database
) -> None:
    monkeypatch.setattr(get_settings(), "oci_compartment_id", "")
    assert client.get(PATH).json()["data"]["missing_fields"] == ["compartment"]
    response = client.post(PATH, json={"confirmation": "ADMIN_EXECUTE"})
    assert response.status_code == 422
    assert response.json()["error_code"] == "GRAPH_OCI_CONFIG_INCOMPLETE"
    assert database.calls == []
