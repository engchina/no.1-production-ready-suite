"""信頼する CA 証明書の登録と、外部への HTTPS の検証に効くこと（#6469）。

テストの中で作った私有 CA の HTTPS の接続先に、登録の前は検証の失敗、登録の後は接続でき、
削除の後はまた失敗する（再起動なし）ことを確かめる。宛先は 127.0.0.1（内部。``trust_env=False``）。
"""

from __future__ import annotations

import datetime as dt
import http.server
import ipaddress
import ssl
import threading
from collections.abc import Iterator
from dataclasses import dataclass
from pathlib import Path

import httpx
import pytest
from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.x509.oid import NameOID
from fastapi import FastAPI, Request
from fastapi.testclient import TestClient
from pr_backend_core.bounded_calls import ErrorKind, classify_error
from pr_backend_core.internal_http import http_client_options
from pr_backend_core.trusted_ca import configure_trusted_ca_dir

from pr_system_settings.trusted_ca import (
    add_trusted_ca_certificates,
    build_trusted_ca_router,
    delete_trusted_ca_certificate,
    list_trusted_ca_certificates,
)


def _name(common_name: str) -> x509.Name:
    return x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, common_name)])


def _certificate(
    subject: str,
    *,
    issuer: tuple[str, ec.EllipticCurvePrivateKey] | None = None,
    days: int = 30,
    ca: bool = True,
) -> tuple[x509.Certificate, ec.EllipticCurvePrivateKey]:
    key = ec.generate_private_key(ec.SECP256R1())
    issuer_name, issuer_key = issuer or (subject, key)
    now = dt.datetime.now(dt.UTC)
    builder = (
        x509.CertificateBuilder()
        .subject_name(_name(subject))
        .issuer_name(_name(issuer_name))
        .public_key(key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(now - dt.timedelta(days=1))
        .not_valid_after(now + dt.timedelta(days=days))
        .add_extension(x509.BasicConstraints(ca=ca, path_length=None), critical=True)
    )
    if not ca:
        builder = builder.add_extension(
            x509.SubjectAlternativeName([x509.IPAddress(ipaddress.ip_address("127.0.0.1"))]),
            critical=False,
        )
    return builder.sign(issuer_key, hashes.SHA256()), key


def _pem(certificate: x509.Certificate) -> bytes:
    return certificate.public_bytes(serialization.Encoding.PEM)


@pytest.fixture(autouse=True)
def _store(tmp_path: Path) -> Iterator[Path]:
    directory = tmp_path / "trusted-ca"
    configure_trusted_ca_dir(directory)
    yield directory
    configure_trusted_ca_dir(tmp_path / "unused")


@pytest.fixture
def private_ca_server(tmp_path: Path) -> Iterator[tuple[str, x509.Certificate]]:
    """テストの私有 CA が発行した証明書で待ち受ける HTTPS の接続先。"""
    ca, ca_key = _certificate("Test Private CA")
    server_cert, server_key = _certificate(
        "127.0.0.1", issuer=("Test Private CA", ca_key), ca=False
    )
    cert_file = tmp_path / "server.pem"
    key_file = tmp_path / "server.key"
    cert_file.write_bytes(_pem(server_cert))
    key_file.write_bytes(
        server_key.private_bytes(
            serialization.Encoding.PEM,
            serialization.PrivateFormat.PKCS8,
            serialization.NoEncryption(),
        )
    )

    class Handler(http.server.BaseHTTPRequestHandler):
        def do_GET(self) -> None:
            self.send_response(200)
            self.end_headers()
            self.wfile.write(b"ok")

        def log_message(self, *args: object) -> None:
            return

    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    context.load_cert_chain(cert_file, key_file)
    server.socket = context.wrap_socket(server.socket, server_side=True)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        yield f"https://127.0.0.1:{server.server_address[1]}/", ca
    finally:
        server.shutdown()
        server.server_close()


def _get(url: str) -> httpx.Response:
    with httpx.Client(timeout=5, **http_client_options(url)) as client:
        return client.get(url)


def test_registered_ca_is_trusted_without_restart(
    private_ca_server: tuple[str, x509.Certificate],
) -> None:
    url, ca = private_ca_server

    with pytest.raises(httpx.ConnectError) as before:
        _get(url)
    assert classify_error(before.value).kind == ErrorKind.TLS

    result = add_trusted_ca_certificates(_pem(ca), added_by="admin")
    assert _get(url).text == "ok"

    assert delete_trusted_ca_certificate(result.added[0].fingerprint_sha256)
    with pytest.raises(httpx.ConnectError):
        _get(url)


def test_client_options_are_unchanged_without_registration() -> None:
    assert http_client_options("https://example.com/") == {}
    assert http_client_options("http://127.0.0.1:8000/") == {"trust_env": False}


def test_bundle_is_split_and_duplicates_are_skipped() -> None:
    first, _ = _certificate("CA One")
    second, _ = _certificate("CA Two", days=-1)
    bundle = _pem(first) + _pem(second)

    result = add_trusted_ca_certificates(bundle, added_by="admin")
    assert [item.subject for item in result.added] == ["CN=CA One", "CN=CA Two"]
    again = add_trusted_ca_certificates(
        first.public_bytes(serialization.Encoding.DER), added_by="admin"
    )
    assert again.added == []
    assert again.skipped_fingerprints == [result.added[0].fingerprint_sha256]

    listed = list_trusted_ca_certificates()
    assert [(item.subject, item.expired) for item in listed] == [
        ("CN=CA One", False),
        ("CN=CA Two", True),
    ]


@dataclass
class _Principal:
    login_user_id: str
    is_system_admin: bool


def _client(principal: _Principal) -> TestClient:
    def current_principal(request: Request) -> _Principal:
        return principal

    app = FastAPI()
    app.include_router(build_trusted_ca_router(current_principal=current_principal))
    return TestClient(app)


def test_api_is_for_system_admin_only() -> None:
    client = _client(_Principal("user", is_system_admin=False))
    ca, _ = _certificate("CA")
    assert client.get("/trusted-ca").status_code == 403
    response = client.post("/trusted-ca", files={"file": ("ca.pem", _pem(ca))})
    assert response.status_code == 403
    assert client.delete("/trusted-ca/AA").status_code == 403
    assert list_trusted_ca_certificates() == []


def test_api_uploads_lists_and_deletes() -> None:
    client = _client(_Principal("admin", is_system_admin=True))
    ca, _ = _certificate("CA")

    uploaded = client.post("/trusted-ca", files={"file": ("ca.crt", _pem(ca))})
    assert uploaded.status_code == 200
    fingerprint = uploaded.json()["data"]["added"][0]["fingerprint_sha256"]

    listed = client.get("/trusted-ca").json()["data"]
    assert [(item["subject"], item["added_by"]) for item in listed] == [("CN=CA", "admin")]

    invalid = client.post("/trusted-ca", files={"file": ("ca.pem", b"not a certificate")})
    assert invalid.status_code == 422

    assert client.delete(f"/trusted-ca/{fingerprint}").status_code == 200
    assert client.delete(f"/trusted-ca/{fingerprint}").status_code == 404


def test_registration_keeps_environment_trust(
    private_ca_server: tuple[str, x509.Certificate],
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """登録で verify を渡しても、環境の SSL_CERT_FILE で足した信頼を外さない（足すだけ）。"""
    url, ca = private_ca_server
    bundle = tmp_path / "environment-ca.pem"
    bundle.write_bytes(_pem(ca))
    monkeypatch.setenv("SSL_CERT_FILE", str(bundle))
    other, _ = _certificate("Other CA")

    add_trusted_ca_certificates(_pem(other), added_by="admin")
    assert _get(url).text == "ok"
