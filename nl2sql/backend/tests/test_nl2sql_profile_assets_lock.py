"""業務プロファイルの反映・削除・保存が重なっても、Oracle の資産と食い違わない（#7610・#7611）。"""

from __future__ import annotations

import threading
import time
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from typing import Any

import pytest
from fastapi.testclient import TestClient

from app.features.nl2sql import ontology_worker, profile_sync, router
from app.features.nl2sql import service as service_module
from app.features.nl2sql.incremental_store import (
    PROFILE_ASSETS_LOCK_COLLECTION,
    IncrementalVersionConflict,
    MemoryIncrementalNl2SqlRepository,
    ProfileAssetsBusy,
)
from app.features.nl2sql.models import (
    Nl2SqlProfile,
    ProfileSelectAiConfig,
    ProfileSyncJobData,
    ProfileSyncJobRequest,
    SchemaCatalog,
    SchemaTable,
)
from app.features.nl2sql.ontology_store import InMemoryOntologyStore
from app.features.nl2sql.ontology_worker import OntologyWorker
from app.features.nl2sql.oracle_adapter import OracleAdapterError
from app.features.nl2sql.profile_sync import ProfileSyncService
from app.features.nl2sql.service import (
    Nl2SqlService,
    ProfileNotFoundError,
    ProfileOracleCleanupFailed,
    SelectAiDbProfileListRefreshSync,
)
from app.features.nl2sql.store import MemoryNl2SqlStore
from app.main import app

P1 = "p1"


class _Oracle:
    """DBMS_CLOUD_AI のプロファイルの代わり。1 回目の書き込みを合図まで止められる。"""

    def __init__(self) -> None:
        self.profiles: dict[str, list[dict[str, str]]] = {}
        self.hold_first = False
        self.entered, self.release = threading.Event(), threading.Event()
        self.writes = self.running = self.most_running = 0
        self.fail_drop: bool | str = False  # 名前を渡すと、その資産だけ失敗する
        self.before_drop: Callable[[], None] = lambda: None
        self.after_drop: Callable[[], None] = lambda: None
        self._lock = threading.Lock()

    def upsert_select_ai_profile_low_level(
        self, *, profile_name: str, attributes: dict[str, Any], description: str, original_name: str
    ) -> dict[str, object]:
        del description
        with self._lock:
            self.writes += 1
            self.running += 1
            self.most_running = max(self.most_running, self.running)
            first = self.writes == 1
        if first and self.hold_first:
            self.entered.set()
            assert self.release.wait(10)
        self.profiles.pop(original_name, None)
        self.profiles[profile_name] = attributes["object_list"]
        with self._lock:
            self.running -= 1
        return {"runtime": "oracle"}

    def get_select_ai_profile_detail(self, *, profile_name: str) -> dict[str, object]:
        return {"name": profile_name, "object_list": self.profiles.get(profile_name, [])}

    def drop_select_ai_profile(self, *, profile_name: str) -> dict[str, Any]:
        self.before_drop()
        if self.fail_drop is True or self.fail_drop == profile_name:
            raise OracleAdapterError("profile cleanup failed")
        self.profiles.pop(profile_name, None)
        self.after_drop()
        return {"runtime": "oracle"}

    def tables(self, profile_name: str = "PROFILE_A") -> list[str]:
        return [item["name"] for item in self.profiles.get(profile_name, [])]


class _Service(Nl2SqlService):
    """API か worker の 1 つの process。保存先と Oracle を共有し、cache は別に持つ。"""

    def __init__(self, oracle: _Oracle, repository: MemoryIncrementalNl2SqlRepository) -> None:
        super().__init__(store=MemoryNl2SqlStore())
        self._incremental_repository = repository
        vars(self)["_oracle_adapter"] = oracle
        self.audits: list[dict[str, Any]] = []

    def _use_oracle_runtime(self) -> bool:
        return True

    def _record_admin_audit(self, **kwargs: Any) -> None:
        self.audits.append(kwargs)

    def _submit_select_ai_db_profile_list_refresh_after_mutation(
        self, **_kwargs: object
    ) -> SelectAiDbProfileListRefreshSync:
        return SelectAiDbProfileListRefreshSync()


class _Suite:
    def __init__(self, monkeypatch: pytest.MonkeyPatch, mode: str) -> None:
        self.settings = SimpleNamespace(
            nl2sql_ontology_worker_mode=mode,
            nl2sql_profile_sync_job_timeout_seconds=300.0,
            nl2sql_ontology_worker_claim_timeout_seconds=3900.0,
        )
        monkeypatch.setattr("app.features.nl2sql.profile_sync.get_settings", lambda: self.settings)
        monkeypatch.setattr(ProfileSyncService, "assert_ready", lambda _self: None)
        monkeypatch.setattr(service_module, "_PROFILE_ASSETS_POLL_SECONDS", 0.01)
        self.oracle = _Oracle()
        self.repository = MemoryIncrementalNl2SqlRepository()
        self.store = InMemoryOntologyStore()
        self.api = _Service(self.oracle, self.repository)
        self.api.create_profile(
            Nl2SqlProfile(
                id=P1,
                name="PROFILE_A",
                allowed_tables=["APP.OLD_T"],
                select_ai_config=ProfileSelectAiConfig(profile_name="PROFILE_A"),
            )
        )
        self.sync = ProfileSyncService(service=self.api, store_provider=lambda: self.store)
        self.threads: list[threading.Thread] = []

    def save(self, *tables: str, name: str = "PROFILE_A") -> Nl2SqlProfile:
        def patch(profile: Nl2SqlProfile) -> Nl2SqlProfile:
            config = profile.select_ai_config.model_copy(update={"profile_name": name})
            return profile.model_copy(
                update={"name": name, "allowed_tables": list(tables), "select_ai_config": config}
            )

        return self.api.update_profile(P1, patch)

    def start(self, key: str) -> str:
        request = ProfileSyncJobRequest(confirmation="ADMIN_EXECUTE")
        return self.sync.start(P1, request, idempotency_key=key).job_id

    def worker(self) -> threading.Thread:
        """別の process の worker が、次の 1 件を処理する。"""
        service = _Service(self.oracle, self.repository)
        sync = ProfileSyncService(service=service, store_provider=lambda: self.store)
        worker = OntologyWorker(SimpleNamespace(store=self.store), None, sync)
        return self.run(worker.process_one)

    def run(self, target: Callable[[], object]) -> threading.Thread:
        thread = threading.Thread(target=target, daemon=True)
        thread.start()
        self.threads.append(thread)
        return thread

    def finish(self) -> None:
        self.oracle.release.set()
        for thread in self.threads:
            thread.join(10)
            assert not thread.is_alive()

    def done(self, job_id: str) -> ProfileSyncJobData:
        for _ in range(1000):
            job = self.sync.get(job_id)
            assert job is not None
            if job.status.value in {"succeeded", "failed", "cancelled"}:
                return job
            time.sleep(0.01)
        raise AssertionError(job)

    def delete(self) -> None:
        self.api.delete_profile_with_oracle_cleanup(
            P1, expected_etag=self.api.reload_profile(P1).etag
        )


@pytest.fixture
def suite(monkeypatch: pytest.MonkeyPatch) -> _Suite:
    return _Suite(monkeypatch, "external")


@pytest.mark.parametrize("mode", ["inprocess", "external"])
def test_latest_profile_remains_when_reflections_overlap(
    monkeypatch: pytest.MonkeyPatch, mode: str
) -> None:
    """古い反映を Oracle への書き込みの前で止めても、最後に残るのは新しい内容（#7610）。"""
    suite = _Suite(monkeypatch, mode)
    suite.oracle.hold_first = True
    old = suite.start("old")
    if mode == "external":
        suite.worker()
    assert suite.oracle.entered.wait(10)
    suite.save("APP.NEW_T")  # 反映中の保存はできる
    new = suite.start("new")
    if mode == "external":
        suite.worker()
    time.sleep(0.05)
    assert suite.oracle.writes == 1  # 2 つ目は、1 つ目が終わるまで Oracle に書かない
    waiting = suite.sync.get(new)
    assert waiting is not None and waiting.status.value == "queued"
    suite.finish()

    assert [suite.done(job).status.value for job in (old, new)] == ["succeeded", "succeeded"]
    assert suite.oracle.most_running == 1
    assert suite.oracle.tables() == ["NEW_T"]


def test_save_without_a_new_job_is_reflected_by_the_running_one(suite: _Suite) -> None:
    suite.oracle.hold_first = True
    job = suite.start("old")
    suite.worker()
    assert suite.oracle.entered.wait(10)
    saved = suite.save("APP.NEW_T")
    suite.finish()

    done = suite.done(job)
    assert done.status.value == "succeeded" and done.profile_etag == saved.etag
    assert suite.oracle.tables() == ["NEW_T"]


def test_rename_while_reflecting_leaves_only_the_new_name(suite: _Suite) -> None:
    suite.save("APP.OLD_T", name="PROFILE_B")  # 名前を変えた反映の間に、もう一度変える
    suite.oracle.profiles["PROFILE_A"] = []
    suite.oracle.hold_first = True
    job = suite.start("b")
    suite.worker()
    assert suite.oracle.entered.wait(10)
    suite.save("APP.OLD_T", name="PROFILE_C")
    suite.finish()

    assert suite.done(job).status.value == "succeeded"
    assert set(suite.oracle.profiles) == {"PROFILE_C"}
    assert suite.api.reload_profile(P1).select_ai_config.previous_profile_name == ""


def test_worker_reads_the_profile_another_process_saved(suite: _Suite) -> None:
    """worker の cache が古くても、保存先の最新の内容を書く。"""
    service = _Service(suite.oracle, suite.repository)
    sync = ProfileSyncService(service=service, store_provider=lambda: suite.store)
    assert sync.run_persisted(suite.start("old")).status.value == "succeeded"
    service.get_profile(P1)
    suite.save("APP.NEW_T")

    assert sync.run_persisted(suite.start("new")).status.value == "succeeded"
    assert suite.oracle.tables() == ["NEW_T"]


def test_delete_waits_for_the_running_reflection(suite: _Suite) -> None:
    """反映が Oracle に書く直前に削除しても、資産が残らない（#7611）。"""
    suite.oracle.hold_first = True
    suite.start("old")
    suite.worker()
    assert suite.oracle.entered.wait(10)
    suite.run(suite.delete)
    time.sleep(0.05)
    assert suite.repository.get_profile(P1) is not None
    suite.finish()

    assert suite.repository.get_profile(P1) is None
    assert suite.oracle.profiles == {}
    assert suite.repository.get_document(PROFILE_ASSETS_LOCK_COLLECTION, P1) is None


@pytest.mark.parametrize("edited", [False, True])
def test_delete_continues_after_the_reflection_of_a_rename(suite: _Suite, edited: bool) -> None:
    """反映が旧名の印を消して版が進んでも削除でき、ほかの人が保存した内容は消さない（#7611）。"""
    name = "PROFILE_A" if edited else "PROFILE_B"
    suite.save("APP.OLD_T", name=name)
    suite.oracle.hold_first = True
    suite.start("b")
    suite.worker()
    assert suite.oracle.entered.wait(10)
    conflicts: list[str] = []

    def delete() -> None:
        try:
            suite.delete()
        except IncrementalVersionConflict as exc:
            conflicts.append(exc.current_etag)

    suite.run(delete)
    time.sleep(0.05)
    if edited:
        suite.save("APP.NEW_T", name=name)
    suite.finish()

    remaining = suite.repository.get_profile(P1)
    assert (remaining is not None) == bool(conflicts) == edited
    assert suite.oracle.tables(name) == (["NEW_T"] if edited else [])


def test_delete_is_refused_when_the_reflection_does_not_end(
    suite: _Suite, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(service_module, "_PROFILE_DELETE_WAIT_SECONDS", 0.05)
    suite.oracle.hold_first = True
    suite.start("old")
    suite.worker()
    assert suite.oracle.entered.wait(10)
    with pytest.raises(ProfileAssetsBusy, match="反映中です"):
        suite.delete()
    suite.finish()

    assert suite.repository.get_profile(P1) is not None
    assert suite.oracle.tables() == ["OLD_T"]


@pytest.mark.parametrize("moment", ["before_drop", "after_drop"])
def test_save_is_refused_while_deleting(suite: _Suite, moment: str) -> None:
    """資産を消す前と後のどちらで保存しても断り、削除だけが成立する（#7611）。"""
    suite.start("old")
    suite.worker().join(10)
    refused: list[str] = []

    def save() -> None:
        with pytest.raises(ProfileAssetsBusy) as caught:
            suite.save("APP.NEW_T")
        refused.append(str(caught.value))

    setattr(suite.oracle, moment, save)
    suite.delete()

    assert refused == ["この業務プロファイルは削除中です。一覧で削除の結果を確かめてください。"]
    assert suite.repository.get_profile(P1) is None
    assert suite.oracle.profiles == {}


def test_profile_stays_usable_when_the_asset_cleanup_fails(suite: _Suite) -> None:
    suite.oracle.fail_drop = True
    with pytest.raises(ProfileOracleCleanupFailed):
        suite.delete()
    suite.save("APP.NEW_T")
    suite.oracle.fail_drop = False
    suite.delete()
    assert suite.repository.get_profile(P1) is None


def _rename_after_reflection(suite: _Suite) -> None:
    """資産 PROFILE_A を反映した後、名前を PROFILE_B に変える（まだ反映しない）。"""
    suite.start("a")
    suite.worker().join(10)
    assert suite.oracle.tables() == ["OLD_T"]
    suite.save("APP.OLD_T", name="PROFILE_B")


def _take_the_old_name(suite: _Suite) -> None:
    """ほかの業務プロファイルが、空いた名前 PROFILE_A を使って反映する。"""
    suite.api.create_profile(
        Nl2SqlProfile(
            id="p2",
            name="PROFILE_A",
            allowed_tables=["APP.OTHER_T"],
            select_ai_config=ProfileSelectAiConfig(profile_name="PROFILE_A"),
        )
    )
    suite.oracle.profiles["PROFILE_A"] = [{"owner": "APP", "name": "OTHER_T"}]


def test_delete_before_the_reflection_of_a_rename_leaves_no_assets(suite: _Suite) -> None:
    """名前を変えて反映の前に削除しても、前の名前の資産が残らない（#7623）。"""
    _rename_after_reflection(suite)
    suite.delete()

    assert suite.oracle.profiles == {}
    assert suite.repository.get_profile(P1) is None


@pytest.mark.parametrize("failed", ["PROFILE_A", "PROFILE_B"])
def test_profile_remains_when_one_of_the_renamed_assets_cannot_be_deleted(
    suite: _Suite, failed: str
) -> None:
    """前と今の名前のどちらかの資産を消せなければ業務プロファイルを残し、やり直せる（#7623）。"""
    _rename_after_reflection(suite)
    suite.oracle.fail_drop = failed
    with pytest.raises(ProfileOracleCleanupFailed):
        suite.delete()
    assert suite.repository.get_profile(P1) is not None
    # 前の名前だけ消えたら、監査に一部の成功と失敗の内容を残す。
    assert [
        (item["detail"]["success_count"], item["detail"]["error_count"], item["error_message"])
        for item in suite.api.audits
    ] == ([(1, 1, "profile cleanup failed")] if failed == "PROFILE_B" else [])

    suite.oracle.fail_drop = False
    suite.delete()
    assert suite.oracle.profiles == {} and suite.repository.get_profile(P1) is None


@pytest.mark.parametrize("operation", ["delete", "reflect"])
def test_old_name_used_by_another_profile_is_kept(suite: _Suite, operation: str) -> None:
    """前の名前をほかの業務プロファイルが使っていたら、その資産を消さない（#7623）。"""
    _rename_after_reflection(suite)
    _take_the_old_name(suite)
    if operation == "delete":
        suite.delete()
    else:
        job = suite.start("b")
        suite.worker().join(10)
        assert suite.done(job).status.value == "succeeded"
        assert suite.oracle.tables("PROFILE_B") == ["OLD_T"]

    assert suite.oracle.tables("PROFILE_A") == ["OTHER_T"]


def test_job_waiting_behind_a_delete_is_cancelled(suite: _Suite) -> None:
    job = suite.start("old")

    def run_worker() -> None:
        suite.worker()
        time.sleep(0.05)

    suite.oracle.before_drop = run_worker
    suite.delete()
    suite.finish()

    done = suite.done(job)
    assert (done.status.value, done.error_code) == ("cancelled", "PROFILE_DELETED")
    assert suite.oracle.writes == 0


def test_waiting_job_expires_without_touching_oracle(suite: _Suite) -> None:
    suite.settings.nl2sql_ontology_worker_claim_timeout_seconds = 0.2
    job = suite.start("old")
    with suite.api.profile_assets_lock(P1, "sync"):
        suite.worker().join(10)
    done = suite.done(job)
    assert done.error_code == "PROFILE_SYNC_NOT_STARTED" and not done.started_at
    assert "まだ反映していません" in done.error_message_ja
    assert suite.oracle.writes == 0


def test_waiting_time_is_not_counted_in_the_run_deadline(suite: _Suite) -> None:
    """待った時間が実行の期限を超えていても、動き始めてから期限を数える（#7612）。"""
    suite.settings.nl2sql_profile_sync_job_timeout_seconds = 1.0
    job = suite.start("old")
    time.sleep(1.1)
    suite.worker().join(10)
    done = suite.done(job)
    assert done.status.value == "succeeded"
    assert done.deadline_at > done.started_at > done.created_at


def test_queued_job_of_a_dead_process_runs_after_restart(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """inprocess: 受け付けた process が始める前に落ちても、次に読んだときに動く。"""
    suite = _Suite(monkeypatch, "external")
    job = suite.start("old")
    suite.settings.nl2sql_ontology_worker_mode = "inprocess"
    assert suite.done(job).status.value == "succeeded"
    assert suite.oracle.tables() == ["OLD_T"]


def test_shutdown_before_the_start_says_nothing_was_reflected(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    suite = _Suite(monkeypatch, "inprocess")
    with suite.api.profile_assets_lock(P1, "delete"):
        job = suite.start("old")
        suite.sync.shutdown()
    done = suite.done(job)
    assert done.error_code == "PROFILE_SYNC_NOT_STARTED"
    assert suite.oracle.writes == 0


@pytest.mark.parametrize("cause", ["shutdown", "wait_limit"])
def test_interruption_that_meets_the_start_does_not_deny_the_reflection(
    suite: _Suite, monkeypatch: pytest.MonkeyPatch, cause: str
) -> None:
    """中断の保存の直前に動き始めた反映を、「まだ反映していません」と知らせない（#7612）。"""
    suite.oracle.hold_first = True
    job = suite.start("old")
    original = suite.store.save_job

    def save(document: Any, **kwargs: Any) -> dict[str, Any]:
        if document["status"] == "failed" and not suite.threads:
            suite.settings.nl2sql_ontology_worker_claim_timeout_seconds = 3900.0
            suite.worker()
            assert suite.oracle.entered.wait(10)
        return original(document, **kwargs)

    monkeypatch.setattr(suite.store, "save_job", save)
    if cause == "shutdown":
        suite.sync._inprocess_jobs.add(job)
        suite.sync.shutdown()
    else:
        suite.settings.nl2sql_ontology_worker_claim_timeout_seconds = 0.0
        suite.sync.get(job)
    suite.finish()

    done = suite.done(job)
    assert suite.oracle.writes == 1 and done.started_at
    assert done.error_code == ("PROFILE_SYNC_INTERRUPTED" if cause == "shutdown" else "")


@pytest.mark.parametrize("cause", ["stopped", "database_error"])
def test_claimed_job_that_never_started_is_picked_up_soon(
    suite: _Suite, monkeypatch: pytest.MonkeyPatch, cause: str
) -> None:
    """拾われた後、始める前に止まった反映を、待ちの上限まで残さない（#7612）。"""
    job = suite.start("old")
    if cause == "stopped":
        assert OntologyWorker(SimpleNamespace(store=suite.store), None).claim_next()
    else:
        with monkeypatch.context() as broken:
            broken.setattr(_Service, "_claim_profile_assets", lambda *_a, **_k: 1 / 0)
            suite.worker().join(10)
    suite.worker().join(10)
    waiting = suite.sync.get(job)
    assert (
        waiting is not None and waiting.status.value == "queued"
    )  # 生きているかもしれない間は奪わない
    monkeypatch.setattr(ontology_worker, "UNSTARTED_SYNC_CLAIM_SECONDS", 0.0)
    suite.oracle.hold_first = True
    suite.worker()
    assert suite.oracle.entered.wait(10)
    suite.worker().join(10)  # 動き始めた反映は拾い直さない
    suite.finish()

    assert suite.done(job).status.value == "succeeded"
    assert suite.oracle.writes == 1


def test_waiting_worker_keeps_its_claim(suite: _Suite, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(profile_sync, "_CLAIM_RENEW_SECONDS", 0.02)
    job = suite.start("old")
    claims: set[float] = set()
    with suite.api.profile_assets_lock(P1, "delete"):
        suite.worker()
        for _ in range(500):
            document = suite.store.get_job(job)
            assert document is not None
            claims.add(float(document.get("claimed_at") or 0.0))
            if len(claims) > 3:
                break
            time.sleep(0.01)
    suite.finish()

    assert len(claims) > 3
    assert suite.done(job).status.value == "succeeded"


@pytest.mark.parametrize("operation", ["sync", "delete"])
def test_next_run_starts_after_the_lease_of_a_dead_process(suite: _Suite, operation: Any) -> None:
    """途中で落ちた実行の印は、期限の後に次の反映・保存・削除が置き換える。"""
    suite.repository.claim_profile_assets(P1, owner="dead", operation=operation)
    with pytest.raises(ProfileAssetsBusy), suite.api.profile_assets_lock(P1, "sync"):
        pass
    past = (datetime.now(UTC) - timedelta(seconds=1)).isoformat()
    suite.repository.patch_document(PROFILE_ASSETS_LOCK_COLLECTION, P1, {"expires_at": past})

    suite.save("APP.NEW_T")
    job = suite.start("new")
    suite.worker().join(10)
    assert suite.done(job).status.value == "succeeded"
    assert suite.oracle.tables() == ["NEW_T"]
    suite.delete()
    assert suite.oracle.profiles == {}


def test_running_process_keeps_extending_the_lease(
    suite: _Suite, monkeypatch: pytest.MonkeyPatch
) -> None:
    for module in ("service", "incremental_store"):
        monkeypatch.setattr(f"app.features.nl2sql.{module}.PROFILE_ASSETS_LEASE_SECONDS", 0.2)
    with suite.api.profile_assets_lock(P1, "delete"):
        time.sleep(0.5)
        with pytest.raises(ProfileAssetsBusy):
            suite.save("APP.NEW_T")
    suite.save("APP.NEW_T")


def test_late_end_of_an_old_run_keeps_the_lock_of_the_next_one(suite: _Suite) -> None:
    """期限が切れた実行が後から終わっても、次の実行の印を外さない。"""
    past = (datetime.now(UTC) - timedelta(seconds=1)).isoformat()
    with suite.api.profile_assets_lock(P1, "sync"):
        suite.repository.patch_document(PROFILE_ASSETS_LOCK_COLLECTION, P1, {"expires_at": past})
        suite.repository.claim_profile_assets(P1, owner="next", operation="delete")
    with pytest.raises(ProfileAssetsBusy, match="削除中です"):
        suite.save("APP.NEW_T")


def test_profile_without_the_incremental_store_is_also_locked() -> None:
    service = Nl2SqlService(store=MemoryNl2SqlStore())
    service._incremental_repository = None
    service.create_profile(Nl2SqlProfile(id=P1, name="PROFILE_A"))
    with (
        service.profile_assets_lock(P1, "delete"),
        pytest.raises(ProfileAssetsBusy, match="削除中です"),
    ):
        service.update_profile(P1, lambda profile: profile)
    service.update_profile(P1, lambda profile: profile)


def test_reading_an_old_profile_while_deleting_does_not_fail(
    suite: _Suite, caplog: pytest.LogCaptureFixture
) -> None:
    """読み取りのときの範囲の移行は、削除中なら保存せずに、読んだ内容を返す。"""
    profile = suite.api.get_profile(P1)
    old = profile.model_copy(
        update={"id": "old", "name": "OLD", "allowed_tables": [], "object_scope_version": 1}
    )
    suite.repository.save_profile(old, expected_etag=None)
    suite.repository.claim_profile_assets("old", owner="x", operation="delete")
    table = SchemaTable(owner="APP", table_name="NEW_T", logical_name="NEW_T")
    suite.api._catalog = SchemaCatalog(refreshed_at="now", tables=[table])
    assert suite.api.reload_profile("old").id == "old"
    assert "migration_persist_failed" not in caplog.text


def test_missing_profile_has_no_lock(suite: _Suite) -> None:
    with pytest.raises(ProfileNotFoundError), suite.api.profile_assets_lock("none", "sync"):
        pass


def test_api_returns_409_with_the_reason(suite: _Suite, monkeypatch: pytest.MonkeyPatch) -> None:
    """保存・取り込み・アーカイブ・Oracle の資産の API は、どれも同じ 409 を返す。"""
    monkeypatch.setattr(router, "nl2sql_service", suite.api)
    monkeypatch.setattr(router, "_assert_select_ai_credential_ready", lambda: None)
    monkeypatch.setattr(service_module, "_PROFILE_DELETE_WAIT_SECONDS", 0.0)
    client = TestClient(app)
    base = f"/api/nl2sql/profiles/{P1}"
    suite.api.update_profile(
        P1, lambda item: item.model_copy(update={"glossary": {"用語": "説明"}})
    )
    material = suite.api.export_profile_learning_material_xlsx(P1)[1]
    etag = {"If-Match": f'"{suite.api.get_profile(P1).etag}"'}

    def assets() -> list[Any]:
        body = {"confirmation": "ADMIN_EXECUTE"}
        return [
            client.post(f"{base}/select-ai-profile", json=body),
            client.post(f"/api/nl2sql/select-ai/profiles/refresh?profile_id={P1}"),
            client.post("/api/nl2sql/select-ai/assets/cleanup", json={**body, "profile_id": P1}),
        ]

    with suite.api.profile_assets_lock(P1, "delete"):
        responses = [
            client.patch(base, json={"description": "x"}, headers=etag),
            client.post(f"{base}/archive"),
            client.delete(base, headers=etag),
            client.post(f"{base}/restore"),
            client.post(
                f"{base}/learning-material/import",
                files={"file": ("m.xlsx", material)},
            ),
            *assets(),
        ]
    for response in responses:
        assert response.status_code == 409, response.text
        assert response.json()["problem"]["code"] == "PROFILE_DELETING"
        assert "削除中です" in response.json()["problem"]["detail"]
    with suite.api.profile_assets_lock(P1, "sync"):
        assert client.patch(base, json={"description": "x"}, headers=etag).status_code == 200
        codes = [(item.status_code, item.json()["problem"]["code"]) for item in assets()]
    assert codes == [(409, "PROFILE_SYNC_RUNNING")] * 3
