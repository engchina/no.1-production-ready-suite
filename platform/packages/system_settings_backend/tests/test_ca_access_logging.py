"""管理 API から変更した信頼設定とアクセス記録を照合する。"""

from __future__ import annotations

import json
import logging
from uuid import uuid4

import httpx
import pytest
import test_trusted_ca as ca
from cryptography import x509
from fastapi import FastAPI, Request
from fastapi.testclient import TestClient
from pr_backend_core.logging import StructuredFormatter
from pr_backend_core.observability.metrics import MetricsMiddleware

from pr_system_settings.trusted_ca import build_trusted_ca_router

_store = ca._store
https_target = ca.private_ca_server


def _client(admin: bool, token: str) -> TestClient:
    def principal(request: Request) -> ca._Principal:
        return ca._Principal("admin" if admin else "user", is_system_admin=admin)

    app = FastAPI()
    app.add_middleware(MetricsMiddleware)
    app.include_router(build_trusted_ca_router(current_principal=principal))
    return TestClient(
        app, headers={"Authorization": f"Bearer {token}", "Cookie": f"session={token}"}
    )


def test_trust_changes_follow_admin_requests(
    https_target: tuple[str, x509.Certificate], caplog: pytest.LogCaptureFixture
) -> None:
    """integration: component"""
    url, certificate = https_target
    pem = ca._pem(certificate)
    token = uuid4().hex
    files = {"file": ("ca.pem", pem)}
    path = "/trusted-ca"
    with (
        caplog.at_level(logging.INFO, logger="pr_backend_core.http"),
        _client(False, token) as user,
        _client(True, token) as admin,
    ):
        assert user.post(path, files=files).status_code == 403
        with pytest.raises(httpx.ConnectError):
            ca._get(url)
        assert admin.post(path, files={"file": ("invalid.pem", token.encode())}).status_code == 422
        created = admin.post(path, files=files)
        assert created.status_code == 200
        fingerprint = created.json()["data"]["added"][0]["fingerprint_sha256"]
        assert ca._get(url).text == "ok"
        assert user.delete(f"{path}/{fingerprint}").status_code == 403
        assert ca._get(url).text == "ok"
        listed = admin.get(path).json()["data"]
        assert [item["added_by"] for item in listed] == ["admin"]
        assert admin.delete(f"{path}/{fingerprint}").status_code == 200
        with pytest.raises(httpx.ConnectError):
            ca._get(url)

    formatter = StructuredFormatter(
        service_name="synthetic",
        service_version="1",
        environment="test",
        component="api",
        max_record_bytes=8192,
    )
    lines = [formatter.format(r) for r in caplog.records if r.name == "pr_backend_core.http"]
    deletion = path + "/{fingerprint}"
    records = [json.loads(line) for line in lines]
    assert [(r["http_method"], r["http_route"], r["http_status"]) for r in records] == [
        ("POST", path, 403),
        ("POST", path, 422),
        ("POST", path, 200),
        ("DELETE", deletion, 403),
        ("GET", path, 200),
        ("DELETE", deletion, 200),
    ]
    for line in lines:
        assert token not in line
        assert pem.splitlines()[1].decode() not in line
        assert fingerprint not in line
