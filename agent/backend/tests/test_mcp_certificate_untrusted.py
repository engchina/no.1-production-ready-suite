"""接続先の証明書を検証できない MCP / A2A は、未到達と分けて示す（#6469）。

私有 CA・自己署名の証明書の接続先は「接続できません」ではなく、信頼する CA 証明書の登録を
案内する `<service>.certificate_untrusted` で返る（送り直しても同じなので再試行しない）。
"""

from __future__ import annotations

import datetime as dt
import http.server
import ipaddress
import ssl
import threading
from collections.abc import Iterator
from pathlib import Path

import pytest
from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.x509.oid import NameOID
from pr_backend_core.trusted_ca import configure_trusted_ca_dir
from pr_system_settings.trusted_ca import add_trusted_ca_certificates

import app.features.agent.tools as tools_module
from app.features.agent.tools import ExternalToolError


@pytest.fixture
def self_signed_server(tmp_path: Path) -> Iterator[tuple[str, bytes]]:
    configure_trusted_ca_dir(tmp_path / "trusted-ca")
    key = ec.generate_private_key(ec.SECP256R1())
    name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "127.0.0.1")])
    now = dt.datetime.now(dt.UTC)
    certificate = (
        x509.CertificateBuilder()
        .subject_name(name)
        .issuer_name(name)
        .public_key(key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(now - dt.timedelta(days=1))
        .not_valid_after(now + dt.timedelta(days=1))
        .add_extension(
            x509.SubjectAlternativeName([x509.IPAddress(ipaddress.ip_address("127.0.0.1"))]),
            critical=False,
        )
        .sign(key, hashes.SHA256())
    )
    cert_file = tmp_path / "server.pem"
    key_file = tmp_path / "server.key"
    cert_file.write_bytes(certificate.public_bytes(serialization.Encoding.PEM))
    key_file.write_bytes(
        key.private_bytes(
            serialization.Encoding.PEM,
            serialization.PrivateFormat.PKCS8,
            serialization.NoEncryption(),
        )
    )
    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), http.server.BaseHTTPRequestHandler)
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    context.load_cert_chain(cert_file, key_file)
    server.socket = context.wrap_socket(server.socket, server_side=True)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        yield (
            f"https://127.0.0.1:{server.server_address[1]}/api/mcp",
            certificate.public_bytes(serialization.Encoding.PEM),
        )
    finally:
        server.shutdown()
        server.server_close()
        configure_trusted_ca_dir(tmp_path / "unused")


def _post(url: str) -> ExternalToolError:
    with pytest.raises(ExternalToolError) as exc:
        tools_module._post_mcp_message(
            service_code="a2a",
            service_label="A2A の接続先",
            url=url,
            payload={"jsonrpc": "2.0", "id": 1, "method": "ping"},
            headers={},
            timeout_seconds=5.0,
            max_retries=2,
        )
    return exc.value


def test_untrusted_certificate_is_not_reported_as_unreachable(
    self_signed_server: tuple[str, bytes],
) -> None:
    error = _post(self_signed_server[0])
    assert error.code == "a2a.certificate_untrusted"
    assert "信頼する CA 証明書" in error.message


def test_hostname_mismatch_does_not_ask_to_register_a_ca(
    self_signed_server: tuple[str, bytes],
) -> None:
    """CA を登録しても直らない失敗（ホスト名の不一致）は、登録を案内しない。"""
    url, pem = self_signed_server
    add_trusted_ca_certificates(pem, added_by="admin")
    error = _post(url.replace("127.0.0.1", "localhost"))
    assert error.code == "a2a.certificate_invalid"
    assert "ホスト名" in error.message
