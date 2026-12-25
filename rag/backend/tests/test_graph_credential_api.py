"""Graph Credential の API（#7005）。共通の処理の細部は platform のテストが確かめる。"""

from __future__ import annotations

import json
from pathlib import Path
from types import SimpleNamespace
from typing import Any
from unittest.mock import Mock

import pytest
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa

from app.api.routes import graph_credential
from app.clients import graph_credential as credential_check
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
    assert client.post(PATH + "/check", headers=headers).status_code == 403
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


@pytest.mark.parametrize(
    ("codes", "registered", "expected"),
    [
        ("", 1, "OK"),
        ("ORA-20000 DRG-50857 ORA-20002 ORA-20401", 1, "DENIED"),
        ("ORA-20000 DRG-50857 ORA-20002 ORA-20001", 0, "MISSING"),
        ("ORA-20000 DRG-50857 ORA-20002 ORA-20001", 1, "UNKNOWN"),
        ("ORA-20000 DRG-50857 ORA-20002 ORA-20404", 1, "MODEL"),
        ("DPY-4024", 1, "UNKNOWN"),
    ],
)
def test_check_embeds_once_on_a_new_connection_without_leaking_the_message(
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
    codes: str,
    registered: int,
    expected: str,
) -> None:
    """新しい接続で 1 回だけ埋め込み、結果を番号で見分ける（D-7199）。"""
    connection = SimpleNamespace(call_timeout=0, close=Mock())
    embedded: list[dict[str, Any]] = []

    # 使い回す接続は前の鍵を覚えているので、共有 pool から借りない。
    oracle = SimpleNamespace(open_dedicated_connection=lambda: connection)
    monkeypatch.setattr(graph_credential, "OracleClient", lambda: oracle)

    def fetch(conn: object, sql: str, binds: dict[str, Any]) -> dict[str, int]:
        assert conn is connection
        if "user_credentials" in sql:
            return {"found": registered}
        embedded.append(json.loads(binds["params"]))
        if codes:
            raise RuntimeError(codes + " https://example.invalid/secret")
        return {"dimensions": 1536}

    monkeypatch.setattr(credential_check, "_fetch_one", fetch)
    monkeypatch.setattr(get_settings(), "oci_genai_embedding_model", "synthetic")
    response = client.post(PATH + "/check")
    assert response.status_code == 200, response.text
    assert response.json()["data"]["status"] == expected
    [params] = embedded
    assert params["credential_name"] == "RAG_OCI_CRED" and params["model"] == "synthetic"
    assert "example.invalid" not in response.text + caplog.text
    assert 0 < connection.call_timeout <= 15_000
    connection.close.assert_called_once()


def test_check_needs_an_embedding_model_before_calling_oci(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(graph_credential, "OracleClient", lambda: SimpleNamespace())
    monkeypatch.setattr(get_settings(), "oci_genai_embedding_model", " ")
    assert client.post(PATH + "/check").json()["data"]["status"] == "MODEL_UNSET"


def test_check_reports_an_unavailable_database(monkeypatch: pytest.MonkeyPatch) -> None:
    oracle = SimpleNamespace(
        open_dedicated_connection=Mock(side_effect=RuntimeError("DPY-6005: 合成の接続の失敗"))
    )
    monkeypatch.setattr(graph_credential, "OracleClient", lambda: oracle)
    monkeypatch.setattr(get_settings(), "oci_genai_embedding_model", "synthetic")
    response = client.post(PATH + "/check")
    assert response.status_code == 503
    assert "合成の接続" not in response.text
