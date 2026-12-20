"""Select AI の設定一覧の更新を実 Oracle に保存し、他の worker と HTTP から読み直す。"""

from __future__ import annotations

import os
from collections.abc import Iterator
from concurrent.futures import Future, ThreadPoolExecutor
from contextlib import contextmanager
from dataclasses import dataclass
from threading import Event
from typing import Any
from uuid import uuid4

import httpx
import pytest
import test_revoked_profile_oracle_live as live
from test_nl2sql_db_admin_management import _MutableSelectAiProfileAdapter
from test_nl2sql_incremental_state import _incremental_service

from app.features.nl2sql import incremental_store, router, service
from app.features.nl2sql.incremental_store import OracleIncrementalNl2SqlRepository
from app.features.nl2sql.models import SelectAiDbProfileRefreshTarget as Target
from app.features.nl2sql.oracle_adapter import OracleAdapterError, OracleNl2SqlAdapter
from app.features.nl2sql.service import Nl2SqlService

pytestmark = pytest.mark.skipif(
    os.getenv("NL2SQL_RUN_ORACLE_INTEGRATION") != "1", reason="実 Oracle の結合検査のみ"
)
_PATH = "/api/nl2sql/select-ai/db-profiles"
_PAST = "2000-01-01T00:00:00Z"
server = live.server


@dataclass
class Cache:
    client: httpx.Client
    repo: OracleIncrementalNl2SqlRepository
    observer: OracleIncrementalNl2SqlRepository
    writer: Nl2SqlService
    peer: Nl2SqlService
    adapter: _MutableSelectAiProfileAdapter
    profiles: str
    jobs: str
    meta: str

    def submit(self, *targets: Target) -> str:
        return self.writer.start_select_ai_db_profile_refresh_job(
            dispatch=False, mode="targeted" if targets else "full", target_profiles=targets
        ).job_id

    def execute(self, key: str) -> bool:
        return self.writer._run_select_ai_db_profile_refresh_job(key)

    def complete(self, *targets: Target) -> dict[str, Any]:
        key = self.submit(*targets)
        assert self.execute(key)
        job = self.state(key)
        assert job["status"] == "done"
        return job

    def state(self, key: str) -> dict[str, Any]:
        doc = self.observer.get_document(self.jobs, key)
        assert doc is not None
        return doc

    def snapshot(self) -> tuple[list[dict[str, Any]], dict[str, Any]]:
        rows = self.observer.list_documents(self.profiles, limit=20)
        head = self.observer.get_document(self.meta, "head")
        assert head and head["profile_count"] == len(rows)
        return sorted(rows, key=lambda row: row["name"]), head

    def models(self) -> dict[str, str]:
        result = self.client.get(_PATH)
        assert result.status_code == 200
        data = result.json()["data"]
        assert not data["profile_list_refresh_required"]
        return {item["name"]: item["model"] for item in data["profiles"]}

    def progress(self, key: str) -> dict[str, Any]:
        response = self.client.get("/api/nl2sql/select-ai/db-profile-refresh-jobs/" + key)
        assert response.status_code == 200
        return dict(response.json()["data"])


@pytest.fixture
def cache(
    server: httpx.Client, live_catalog_adapter: OracleNl2SqlAdapter, monkeypatch: pytest.MonkeyPatch
) -> Iterator[Cache]:
    # 既存のキャッシュや実ジョブを一切対象にしない。辞書の応答だけ合成する。
    prefix = "test_" + uuid4().hex[:18]
    profiles, jobs, meta = prefix + "_p", prefix + "_j", prefix + "_m"
    monkeypatch.setattr(service, "_SELECT_AI_DB_PROFILE_COLLECTION", profiles)
    monkeypatch.setattr(service, "_SELECT_AI_DB_PROFILE_REFRESH_JOB_COLLECTION", jobs)
    monkeypatch.setattr(service, "_SELECT_AI_DB_PROFILE_REFRESH_META_COLLECTION", meta)
    repo = OracleIncrementalNl2SqlRepository(
        connection_factory=live_catalog_adapter.state_connection
    )
    observer = OracleIncrementalNl2SqlRepository(connection_factory=live_catalog_adapter.connection)
    writer, peer = _incremental_service(repo), _incremental_service(observer)
    adapter = _MutableSelectAiProfileAdapter({"A": {"attributes": {"model": "old"}}, "B": {}})
    for worker in (writer, peer):
        monkeypatch.setattr(worker, "_use_oracle_runtime", lambda: True)
        monkeypatch.setattr(worker, "_oracle_adapter", adapter)
    monkeypatch.setattr(router, "nl2sql_service", peer)
    case = Cache(server, repo, observer, writer, peer, adapter, profiles, jobs, meta)
    try:
        case.complete()
        assert case.models() == {"A": "old", "B": ""}
        adapter.profiles["A"]["attributes"] = {"model": "new"}
        del adapter.profiles["B"]
        adapter.profiles["C"] = {
            "name": "C",
            "status": "available",
            "attributes": {"model": "added"},
        }
        adapter.detail_calls.clear()
        adapter.name_fetch_calls.clear()
        yield case
    finally:
        with live_catalog_adapter.state_connection() as conn, conn.cursor() as cur:
            cur.execute(
                "DELETE FROM NL2SQL_STATE_DOCUMENTS WHERE COLLECTION IN (:p,:j,:m)",
                p=profiles,
                j=jobs,
                m=meta,
            )
            conn.commit()


@contextmanager
def fetching(cache: Cache, *, fail: bool = False) -> Iterator[tuple[str, Future[bool]]]:
    reached, release = Event(), Event()
    original = cache.adapter.get_select_ai_profile_detail

    def hold(*, profile_name: str) -> dict[str, Any]:
        detail = original(profile_name=profile_name)
        if not reached.is_set():
            reached.set()
            assert release.wait(45)
            if fail:
                raise OracleAdapterError("取得失敗")
        return detail

    with pytest.MonkeyPatch.context() as patch, ThreadPoolExecutor(max_workers=1) as pool:
        patch.setattr(cache.adapter, "get_select_ai_profile_detail", hold)
        key = cache.submit()
        work = pool.submit(cache.execute, key)
        try:
            assert reached.wait(30)
            yield key, work
        finally:
            release.set()


def test_same_job_cannot_be_claimed_twice(cache: Cache) -> None:
    with fetching(cache) as (key, work):
        assert not cache.peer._run_select_ai_db_profile_refresh_job(key)
        assert cache.progress(key)["status"] == "running"
        assert cache.models() == {"A": "old", "B": ""}
    assert work.result()
    assert cache.adapter.name_fetch_calls == [None]
    assert cache.models() == {"A": "new", "C": "added"}


def test_targeted_refresh_waits_for_full_refresh(cache: Cache) -> None:
    with fetching(cache) as (_, work):
        queued = cache.submit(Target(profile_name="A", expected_state="present"))
        assert not cache.peer._run_select_ai_db_profile_refresh_job(queued)
        assert cache.state(queued)["status"] == "pending"
    assert work.result()
    cache.adapter.profiles["A"]["attributes"] = {"model": "latest"}
    assert cache.peer._run_select_ai_db_profile_refresh_job(queued)
    assert cache.models() == {"A": "latest", "C": "added"}


@pytest.mark.parametrize("fail", [False, True])
def test_late_fetch_cannot_replace_next_generation(cache: Cache, fail: bool) -> None:
    with fetching(cache, fail=fail) as (key, work):
        cache.repo.patch_document(cache.jobs, key, {"deadline_at": _PAST})
        assert cache.progress(key)["error_code"] == "profile_list_refresh_timeout"
        cache.adapter.profiles["A"]["attributes"] = {"model": "latest"}
        fresh = cache.submit()
        assert cache.peer._run_select_ai_db_profile_refresh_job(fresh)
        snapshot = cache.snapshot()
    assert not work.result()
    assert cache.state(key)["status"] == "error" and cache.state(fresh)["status"] == "done"
    assert cache.models() == {"A": "latest", "C": "added"}
    assert cache.snapshot() == snapshot


def test_shutdown_only_interrupts_own_work(cache: Cache) -> None:
    previous = cache.snapshot()
    with fetching(cache) as (key, work):
        cache.peer.shutdown_select_ai_db_profile_refresh_jobs()
        assert cache.progress(key)["status"] == "running"
        cache.writer.shutdown_select_ai_db_profile_refresh_jobs()
        assert cache.progress(key)["error_code"] == "profile_list_refresh_interrupted"
    assert not work.result() and cache.snapshot() == previous


def test_legacy_pending_expiry_uses_creation_time(cache: Cache) -> None:
    key = cache.submit()
    old = cache.state(key)
    for field in ("worker_id", "lease_expires_at", "attempt", "deadline_at"):
        old.pop(field)
    old["created_at"] = _PAST
    cache.repo.put_document(cache.jobs, key, old, status="pending")
    assert cache.progress(key)["error_code"] == "profile_list_refresh_timeout"
    assert not cache.execute(key)
    assert not cache.adapter.name_fetch_calls
    assert cache.models() == {"A": "old", "B": ""}


def test_expired_lease_cannot_commit_after_last_ownership_check(
    cache: Cache, monkeypatch: pytest.MonkeyPatch
) -> None:
    previous = cache.snapshot()
    key = cache.submit()
    update = cache.repo.patch_document_if_current

    def expire(*args: Any, **kwargs: Any) -> dict[str, Any] | None:
        if kwargs.get("status") == "done":
            cache.observer.patch_document(cache.jobs, key, {"lease_expires_at": _PAST})
        return update(*args, **kwargs)

    monkeypatch.setattr(cache.repo, "patch_document_if_current", expire)
    assert not cache.execute(key)
    assert cache.progress(key)["error_code"] == "profile_list_refresh_timeout"
    assert cache.snapshot() == previous


def test_http_does_not_see_partial_writes(cache: Cache, monkeypatch: pytest.MonkeyPatch) -> None:
    written, release = Event(), Event()
    original = incremental_store._write_state_document

    def pause(cursor: Any, collection: str, identity: str, *args: Any) -> None:
        original(cursor, collection, identity, *args)
        if collection == cache.profiles and identity == "A":
            written.set()
            assert release.wait(45)

    monkeypatch.setattr(incremental_store, "_write_state_document", pause)
    previous = cache.snapshot()
    key = cache.submit()
    with ThreadPoolExecutor(max_workers=1) as pool:
        work = pool.submit(cache.execute, key)
        try:
            assert written.wait(30)
            assert cache.progress(key)["phase"] == "persisting"
            assert cache.models() == {"A": "old", "B": ""}
            assert cache.snapshot() == previous
        finally:
            release.set()
        assert work.result()
    assert cache.models() == {"A": "new", "C": "added"}
    assert cache.progress(key)["status"] == "done"


@pytest.mark.parametrize("at", ["profile", "head"])
def test_failed_publication_rolls_back_and_retries(cache: Cache, at: str) -> None:
    before = cache.snapshot()
    key = cache.submit()
    original = incremental_store._write_state_document

    def fail(cursor: Any, collection: str, identity: str, *args: Any) -> None:
        original(cursor, collection, identity, *args)
        if collection == (cache.profiles if at == "profile" else cache.meta):
            raise OSError("保存中断")

    with pytest.MonkeyPatch.context() as patch:
        patch.setattr(incremental_store, "_write_state_document", fail)
        assert not cache.execute(key)
    assert cache.progress(key)["error_code"] == "profile_list_refresh_failed"
    assert cache.snapshot() == before
    cache.complete()
    assert cache.models() == {"A": "new", "C": "added"}


def test_committed_refresh_not_replayed_on_lost_ack(
    cache: Cache, monkeypatch: pytest.MonkeyPatch
) -> None:
    update = cache.repo.patch_document_if_current
    committed = []

    def lose(*args: Any, **kwargs: Any) -> dict[str, Any] | None:
        saved = update(*args, **kwargs)
        if saved and kwargs.get("status") == "done":
            committed.append(saved["job_id"])
            raise OSError("保存応答の中断")
        return saved

    monkeypatch.setattr(cache.repo, "patch_document_if_current", lose)
    key = cache.submit()
    cache.execute(key)
    assert committed == [key]
    assert cache.progress(key)["status"] == "done"
    assert not cache.peer._run_select_ai_db_profile_refresh_job(key)
    assert cache.models() == {"A": "new", "C": "added"}
    assert cache.adapter.name_fetch_calls == [None]


def test_targeted_rename_preserves_unrelated_entries(cache: Cache) -> None:
    targets = cache.writer._select_ai_db_profile_upsert_refresh_targets(
        profile_name="C", original_name="B"
    )
    saved = cache.complete(*targets)
    assert (saved["changed_profiles"], saved["deleted_profiles"]) == (1, 1)
    assert cache.adapter.name_fetch_calls == [{"B", "C"}]
    assert cache.adapter.detail_calls == ["C"]
    assert cache.models() == {"A": "old", "C": "added"}
    assert cache.snapshot()[1]["mode"] == "targeted"
    assert cache.client.get(_PATH + "/B").json()["data"]["profile"]["status"] == "not_found"


@pytest.mark.parametrize(
    "inconsistent",
    [
        Target(profile_name="B", expected_state="present"),
        Target(profile_name="A", expected_state="absent"),
    ],
)
def test_unconfirmed_change_requires_full_refresh(cache: Cache, inconsistent: Target) -> None:
    before = cache.snapshot()
    key = cache.submit(inconsistent, Target(profile_name="C", expected_state="present"))
    assert not cache.execute(key)
    assert cache.progress(key)["requires_full_refresh"]
    assert not cache.adapter.detail_calls
    assert cache.snapshot() == before
    cache.complete()
    assert cache.models() == {"A": "new", "C": "added"}


def test_missing_detail_cannot_apply_other_updates(
    cache: Cache, monkeypatch: pytest.MonkeyPatch
) -> None:
    before = cache.snapshot()
    key = cache.submit(Target(profile_name="A"), Target(profile_name="C"))
    lookup = cache.adapter.get_select_ai_profile_detail

    def vanished(*, profile_name: str) -> dict[str, Any]:
        if profile_name == "C":
            raise OracleAdapterError("取得中に削除されました")
        return lookup(profile_name=profile_name)

    monkeypatch.setattr(cache.adapter, "get_select_ai_profile_detail", vanished)
    assert not cache.execute(key)
    assert cache.adapter.detail_calls == ["A"]
    assert cache.progress(key)["requires_full_refresh"]
    assert cache.snapshot() == before


def test_empty_dictionary_is_initialized_after_full_refresh(cache: Cache) -> None:
    cache.adapter.profiles.clear()
    saved = cache.complete()
    assert saved["deleted_profiles"] == 2
    assert cache.models() == {}
    assert cache.snapshot()[1]["profile_count"] == 0


def test_unchanged_refresh_does_not_rewrite_profiles(
    cache: Cache, monkeypatch: pytest.MonkeyPatch
) -> None:
    cache.complete()
    original = incremental_store._write_state_document
    writes = []

    def record(cursor: Any, collection: str, identity: str, *args: Any) -> None:
        original(cursor, collection, identity, *args)
        if collection == cache.profiles:
            writes.append(identity)

    monkeypatch.setattr(incremental_store, "_write_state_document", record)
    saved = cache.complete()
    assert saved["scanned_profiles"] == 2
    assert saved["changed_profiles"] == saved["deleted_profiles"] == 0
    assert writes == []
    assert cache.models() == {"A": "new", "C": "added"}


def test_duplicate_selectors_keep_explicit_expectation(cache: Cache) -> None:
    key = cache.submit(
        Target(profile_name=" b ", expected_state="present"), Target(profile_name="B")
    )
    assert not cache.execute(key)
    assert cache.adapter.name_fetch_calls == [{"B"}]
    assert cache.progress(key)["requires_full_refresh"]
    assert cache.models() == {"A": "old", "B": ""}
