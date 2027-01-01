"""共通の設定を 2 人が同時に開いて保存しても、先の人の変更を消さない（D-7584・#7588）。"""

from __future__ import annotations

from pathlib import Path
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from pydantic import BaseModel

from pr_system_settings import database, guardrails, oci, upload_storage
from pr_system_settings.answer_notice import (
    AnswerNoticeRecord,
    InMemoryAnswerNoticeStore,
    build_answer_notice_router,
)
from pr_system_settings.edit_version_coverage import latest_settings_headers
from pr_system_settings.env_file import locked_env_file, write_env_values

OCI = {"user": "", "fingerprint": "", "tenancy": "", "region": "ap-tokyo-1"}
STORAGE = {"object_storage_region": "ap-tokyo-1", "object_storage_namespace": "ns-a"}
ADB = {"adb_ocid": "ocid1.autonomousdatabase.oc1..synthetic", "region": "ap-tokyo-1"}
# (method, 設定, 先の人の保存, 後の人の保存)
CASES: list[tuple[str, str, dict[str, Any], dict[str, Any]]] = [
    (
        "PATCH",
        "guardrail",
        {"input_enabled": False, "output_enabled": False},
        {"input_enabled": True, "output_enabled": False},
    ),
    (
        "PATCH",
        "upload-storage",
        {"backend": "local", "local_storage_dir": "/u01/data/a"},
        {"backend": "local", "local_storage_dir": "/u01/data/b"},
    ),
    ("PATCH", "oci", OCI, {**OCI, "region": "ap-osaka-1"}),
    ("PATCH", "oci/object-storage", STORAGE, {**STORAGE, "object_storage_namespace": "ns-b"}),
    ("PATCH", "database", {"user": "a", "dsn": "db_tp"}, {"user": "b", "dsn": "db_tp"}),
    ("POST", "database/adb/settings", ADB, {**ADB, "region": "ap-osaka-1"}),
    ("PUT", "answer-notice", {"enabled": True, "text": "文 A"}, {"enabled": False}),
]


class _Settings(BaseModel):
    guardrails_input_enabled: bool = True
    guardrails_output_enabled: bool = True
    oci_config_file: str = ""
    oci_config_profile: str = "DEFAULT"
    oci_region: str = ""
    upload_storage_backend: str = "local"
    local_storage_dir: str = "/u01/data/first"
    object_storage_region: str = ""
    object_storage_namespace: str = ""
    object_storage_bucket: str = ""
    oracle_user: str = ""
    oracle_password: str = ""
    oracle_dsn: str = ""
    oracle_wallet_dir: str = ""
    oracle_wallet_password: str = ""
    oracle_adb_ocid: str = ""
    oracle_adb_region: str = ""

    @property
    def resolved_oracle_wallet_dir(self) -> str:
        return self.oracle_wallet_dir

    @property
    def resolved_oracle_adb_region(self) -> str:
        return self.oracle_adb_region


@pytest.fixture
def client(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> TestClient:
    settings = _Settings(
        oci_config_file=str(tmp_path / "oci" / "config"), oracle_wallet_dir=str(tmp_path / "wallet")
    )

    async def adb_info(_settings: Any) -> database.AdbInfoData:
        return database.AdbInfoData(status="success", message="")

    async def test_connection(_settings: Any) -> None: ...

    monkeypatch.setattr(guardrails, "guardrail_readiness_code", lambda _settings: None)
    monkeypatch.setattr(database, "load_adb_info", adb_info)
    source: dict[str, Any] = {
        "get_settings": lambda: settings,
        "env_file": lambda: tmp_path / ".env",
    }
    notice = InMemoryAnswerNoticeStore()
    app = FastAPI()
    for router in (
        guardrails.build_guardrail_router(**source),
        upload_storage.build_upload_storage_router(**source),
        oci.build_oci_router(**source),
        database.build_database_router(**source, test_connection=test_connection),
        build_answer_notice_router(
            load=lambda: notice.load() or AnswerNoticeRecord(), save=notice.save
        ),
    ):
        app.include_router(router, prefix="/api/settings")
    return TestClient(app)


cases = pytest.mark.parametrize(
    ("method", "name", "first", "second"), CASES, ids=[case[1] for case in CASES]
)


@cases
def test_second_editor_is_told_instead_of_overwriting(
    client: TestClient, method: str, name: str, first: dict[str, Any], second: dict[str, Any]
) -> None:
    url = f"/api/settings/{name}"
    opened = latest_settings_headers(client, url)  # 2 人とも同じ内容を開いた。
    assert client.request(method, url, json=first).status_code == 428

    saved = client.request(method, url, json=first, headers=opened)
    assert saved.status_code == 200, saved.text
    after_first = latest_settings_headers(client, url)
    assert after_first != opened

    refused = client.request(method, url, json=second, headers=opened)
    assert refused.status_code == 409
    assert refused.json()["detail"]["code"] == "EDIT_CONFLICT"
    assert latest_settings_headers(client, url) == after_first

    again = client.request(method, url, json=second, headers=after_first)
    assert again.status_code == 200, again.text


@pytest.mark.parametrize(
    ("method", "name", "first", "second"), CASES[:-1], ids=[case[1] for case in CASES[:-1]]
)
def test_failed_save_can_be_retried_with_the_same_version(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
    method: str,
    name: str,
    first: dict[str, Any],
    second: dict[str, Any],
) -> None:
    url = f"/api/settings/{name}"
    opened = latest_settings_headers(client, url)

    def fail(*_args: object, **_kwargs: object) -> None:
        raise OSError("disk full")

    with monkeypatch.context() as patch:
        for module in (guardrails, upload_storage, oci, database):
            patch.setattr(module, "write_env_values", fail)
        assert client.request(method, url, json=first, headers=opened).status_code == 500
    assert latest_settings_headers(client, url) == opened
    assert client.request(method, url, json=first, headers=opened).status_code == 200


def test_oci_config_write_failure_restores_the_env_file(
    client: TestClient, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """OCI config に書けなければ `.env` のリージョンも戻し、同じ入力のまま保存し直せる。"""
    url = "/api/settings/oci"
    env_file = tmp_path / ".env"
    before = "# 合成\nPLATFORM_OCI_REGION=ap-osaka-1\nOTHER=1\n"
    env_file.write_text(before, encoding="utf-8")
    opened = latest_settings_headers(client, url)

    def fail(path: Path) -> None:
        raise OSError("disk full")

    with monkeypatch.context() as patch:
        patch.setattr(oci, "_ensure_private_directory", fail)
        assert client.patch(url, json=OCI, headers=opened).status_code == 500
    assert env_file.read_text(encoding="utf-8") == before
    assert client.patch(url, json=OCI, headers=opened).status_code == 200
    assert "PLATFORM_OCI_REGION=ap-tokyo-1" in env_file.read_text(encoding="utf-8")


def test_saving_one_section_does_not_conflict_with_the_other(client: TestClient) -> None:
    """同じ画面の別の区画（OCI 認証と Object Storage）の保存は、互いに競合にしない。"""
    storage = latest_settings_headers(client, "/api/settings/oci/object-storage")
    auth = latest_settings_headers(client, "/api/settings/oci")
    assert client.patch("/api/settings/oci", json=OCI, headers=auth).status_code == 200
    saved = client.patch("/api/settings/oci/object-storage", json=STORAGE, headers=storage)
    assert saved.status_code == 200


def test_env_lock_can_be_nested_in_the_same_thread(tmp_path: Path) -> None:
    path = tmp_path / ".env"
    with locked_env_file(path):
        write_env_values(path, {"A": "1"}, section_comment="# a")
    write_env_values(path, {"A": "2"}, section_comment="# a")
    assert "A=2" in path.read_text(encoding="utf-8")
