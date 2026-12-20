"""管理画面で変更した信頼を、別プロセスからの新しい HTTPS 接続で確かめる。"""

from __future__ import annotations

import multiprocessing
from collections.abc import Iterator
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path
from uuid import uuid4

import httpx
import pytest
import test_trusted_ca as ca
from cryptography import x509
from pr_backend_core.bounded_calls import ErrorKind, classify_error
from pr_backend_core.trusted_ca import configure_trusted_ca_dir
from test_ca_access_logging import _client

_store = ca._store
https_target = ca.private_ca_server
API = "/trusted-ca"


def _fetch(directory: Path, url: str) -> bool:
    configure_trusted_ca_dir(directory)
    try:
        response = ca._get(url)
    except httpx.ConnectError as exc:
        assert classify_error(exc).kind == ErrorKind.TLS
        return False
    assert response.status_code == 200 and response.text == "ok"
    return True


def _post(data: bytes, admin: bool = True) -> int:
    with _client(admin, uuid4().hex) as client:
        return int(client.post(API, files={"file": ("ca.pem", data)}).status_code)


def _remove(key: str, *, admin: bool = True) -> int:
    with _client(admin, uuid4().hex) as client:
        return int(client.delete(f"{API}/{key}").status_code)


class Site:
    def __init__(
        self, root: Path, target: tuple[str, x509.Certificate], worker: ProcessPoolExecutor
    ) -> None:
        self.url, cert = target
        self.pem = ca._pem(cert)
        self.root = root
        self.worker = worker

    def trusted(self) -> bool:
        return self.worker.submit(_fetch, self.root, self.url).result(timeout=20)

    def register(self, data: bytes | None = None) -> str:
        with _client(True, uuid4().hex) as client:
            response = client.post(API, files={"file": ("ca.pem", data or self.pem)})
        assert response.status_code == 200
        return str(response.json()["data"]["added"][0]["fingerprint_sha256"])


@pytest.fixture
def site(_store: Path, https_target: tuple[str, x509.Certificate]) -> Iterator[Site]:
    with ProcessPoolExecutor(1, mp_context=multiprocessing.get_context("spawn")) as worker:
        yield Site(_store, https_target, worker)


def test_worker_started_before_registration_sees_change(site: Site) -> None:
    """integration: component"""
    assert not site.trusted()
    key = site.register()
    assert site.trusted()
    with _client(True, uuid4().hex) as c:
        assert c.get(API).json()["data"][0]["fingerprint_sha256"] == key


def test_running_worker_drops_removed_trust(site: Site) -> None:
    """integration: component"""
    key = site.register()
    assert site.trusted()
    assert _remove(key) == 200
    assert not site.trusted()


def test_restarted_worker_observes_removal(site: Site) -> None:
    """integration: component"""
    key = site.register()
    assert site.trusted()
    assert _remove(key) == 200
    with ProcessPoolExecutor(1, mp_context=multiprocessing.get_context("spawn")) as other:
        assert not other.submit(_fetch, site.root, site.url).result(timeout=20)


def test_denied_upload_never_grants_trust(site: Site) -> None:
    """integration: component"""
    assert _post(site.pem, False) == 403
    assert not site.trusted()


def test_denied_deletion_preserves_trust(site: Site) -> None:
    """integration: component"""
    key = site.register()
    assert _remove(key, admin=False) == 403
    assert site.trusted()


def test_same_subject_different_ca_cannot_replace_issuer(site: Site) -> None:
    """integration: component"""
    key = site.register()
    other = site.register(ca._pem(ca._certificate("Test Private CA")[0]))
    assert other != key and site.trusted()
    assert _remove(key) == 200
    assert not site.trusted()


def test_deleting_unrelated_ca_keeps_current_connection_target(site: Site) -> None:
    """integration: component"""
    site.register()
    other = site.register(ca._pem(ca._certificate("Other CA")[0]))
    assert _remove(other) == 200
    assert site.trusted()


def test_malformed_upload_does_not_erase_registered_trust(site: Site) -> None:
    """integration: component"""
    site.register()
    assert _post(b"broken") == 422
    assert site.trusted()


def test_duplicate_registration_cannot_survive_single_delete(site: Site) -> None:
    """integration: component"""
    key = site.register()
    assert _post(site.pem) == 200
    assert _remove(key) == 200
    assert not site.trusted()


def test_reregister_after_removal_restores_same_fingerprint(site: Site) -> None:
    """integration: component"""
    key = site.register()
    assert _remove(key) == 200
    assert not site.trusted()
    assert site.register() == key and site.trusted()


def test_second_directory_has_independent_trust(site: Site) -> None:
    """integration: component"""
    site.register()
    assert site.trusted()
    isolated = site.root.with_name("isolated")
    assert not site.worker.submit(_fetch, isolated, site.url).result(timeout=20)
    assert site.trusted()
