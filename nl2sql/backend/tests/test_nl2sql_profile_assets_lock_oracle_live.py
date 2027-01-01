"""実 Oracle で、業務プロファイルの反映・削除・保存を同時に始めても食い違わない（#7610・#7611）。

通常 CI では実行しない。`NL2SQL_RUN_ORACLE_INTEGRATION=1` の明示指定時だけ、一意な名前の一時の
業務プロファイルを作り、finally で消す。DBMS_CLOUD_AI は呼ばず、資産の書き込みは記録だけにする。
"""

from __future__ import annotations

import os
import threading
import time
import uuid
from collections.abc import Callable, Iterator
from concurrent.futures import ThreadPoolExecutor
from contextlib import suppress
from functools import partial
from typing import Any

import pytest

from app.features.nl2sql.incremental_store import (
    PROFILE_ASSETS_LOCK_COLLECTION,
    IncrementalVersionConflict,
    OracleIncrementalNl2SqlRepository,
    ProfileAssetsBusy,
)
from app.features.nl2sql.models import Nl2SqlProfile
from app.features.nl2sql.oracle_adapter import OracleNl2SqlAdapter
from app.features.nl2sql.service import Nl2SqlService
from app.features.nl2sql.store import MemoryNl2SqlStore
from app.settings import get_settings

pytestmark = pytest.mark.skipif(
    os.getenv("NL2SQL_RUN_ORACLE_INTEGRATION") != "1",
    reason="NL2SQL_RUN_ORACLE_INTEGRATION=1 の明示指定が必要です。",
)


@pytest.fixture
def repository() -> OracleIncrementalNl2SqlRepository:
    adapter = OracleNl2SqlAdapter(get_settings())
    return OracleIncrementalNl2SqlRepository(connection_factory=adapter.state_connection)


@pytest.fixture
def profile(repository: OracleIncrementalNl2SqlRepository) -> Iterator[Nl2SqlProfile]:
    tag = uuid.uuid4().hex[:10]
    saved = repository.save_profile(
        Nl2SqlProfile(id=f"t7610_{tag}", name=f"T7610_{tag}"), expected_etag=None
    )
    try:
        yield saved
    finally:
        with suppress(KeyError):
            latest = repository.get_profile(saved.id)
            repository.delete_profile(saved.id, expected_etag=latest.etag if latest else None)


def _together(*targets: Callable[[], Any]) -> list[Any]:
    """同時に始めて、結果か、断られた例外を返す。"""
    barrier = threading.Barrier(len(targets))

    def run(target: Callable[[], Any]) -> Any:
        barrier.wait(30)
        try:
            return target()
        except (ProfileAssetsBusy, IncrementalVersionConflict) as exc:
            return exc

    with ThreadPoolExecutor(len(targets)) as pool:
        return list(pool.map(run, targets))


def _service(repository: OracleIncrementalNl2SqlRepository) -> Nl2SqlService:
    service = Nl2SqlService(store=MemoryNl2SqlStore())
    service._incremental_repository = repository
    return service


def test_processes_write_the_assets_one_at_a_time_on_oracle(
    repository: OracleIncrementalNl2SqlRepository, profile: Nl2SqlProfile
) -> None:
    running: list[int] = []
    overlaps: list[int] = []

    def write(service: Nl2SqlService) -> None:
        with service.profile_assets_lock(profile.id, "sync", wait_seconds=60):
            running.append(1)
            overlaps.append(len(running))
            time.sleep(0.1)
            running.pop()

    services = [_service(repository) for _ in range(4)]
    _together(*[partial(write, service) for service in services])

    assert overlaps == [1, 1, 1, 1]


def test_only_the_save_or_the_delete_succeeds_on_oracle(
    repository: OracleIncrementalNl2SqlRepository, profile: Nl2SqlProfile
) -> None:
    """保存と削除の開始が同時でも、片方だけが成立する。"""
    for turn in range(10):
        current = repository.get_profile(profile.id)
        assert current is not None
        changed = current.model_copy(update={"description": f"保存 {turn}"})
        owner = uuid.uuid4().hex
        saved, claimed = _together(
            partial(repository.save_profile, changed, expected_etag=current.etag),
            partial(
                repository.claim_profile_assets,
                profile.id,
                owner=owner,
                operation="delete",
                expected_etag=current.etag,
            ),
        )
        latest = repository.get_profile(profile.id)
        assert latest is not None
        if claimed is None:
            assert isinstance(saved, ProfileAssetsBusy) and latest.etag == current.etag
        else:
            assert isinstance(claimed, IncrementalVersionConflict)
            assert latest.description == f"保存 {turn}"
        repository.patch_document_if_current(
            PROFILE_ASSETS_LOCK_COLLECTION,
            profile.id,
            {"expires_at": ""},
            expected={"owner": owner},
        )


def test_delete_removes_the_lock_on_oracle(
    repository: OracleIncrementalNl2SqlRepository, profile: Nl2SqlProfile
) -> None:
    _service(repository).delete_profile_with_oracle_cleanup(profile.id, expected_etag=profile.etag)

    assert repository.get_profile(profile.id) is None
    assert repository.get_document(PROFILE_ASSETS_LOCK_COLLECTION, profile.id) is None
