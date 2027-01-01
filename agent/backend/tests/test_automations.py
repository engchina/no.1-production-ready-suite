"""業務 Agent の自動実行（スケジュール。#784・#1799）。"""

from __future__ import annotations

import contextlib
import json
import threading
from collections.abc import Callable, Iterator
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import pytest
from edit_version_support import latest_version
from pytest import MonkeyPatch
from security_support import ProductionAuth, client, enable_production_auth, login

from app.features.agent import automations
from app.features.agent.automations import (
    AutomationSchedule,
    ScheduleFrequency,
    automation_store,
    fire,
    next_run_after,
    scheduler_tick,
)
from app.features.agent.automations import _save as save_automation
from app.features.agent.control_plane_store import (
    FileItemStore,
    restore_control_plane,
    set_control_plane_store,
)
from app.features.agent.runtime import RunStatus, runtime_repository
from app.security.permissions import ADMIN, MENU_AUTOMATIONS
from app.security.service import set_security_service

# 2026-10-02（金）09:30 JST。
NOW = datetime(2026, 10, 2, 0, 30, tzinfo=UTC)
# 時間帯を明示した予定（既定の時間帯は UTC。#3274）。
TOKYO = "Asia/Tokyo"


def _jst(day: int, hour: int, minute: int = 0) -> datetime:
    return datetime(2026, 10, day, hour, minute, tzinfo=UTC) - timedelta(hours=9)


@pytest.mark.parametrize(
    ("schedule", "expected"),
    [
        (
            AutomationSchedule(timezone=TOKYO, frequency=ScheduleFrequency.DAILY, time="10:00"),
            _jst(2, 10),
        ),
        (
            AutomationSchedule(timezone=TOKYO, frequency=ScheduleFrequency.DAILY, time="09:00"),
            _jst(3, 9),
        ),
        # 金曜の 09:30 の後の平日の 09:00 は月曜。
        (
            AutomationSchedule(timezone=TOKYO, frequency=ScheduleFrequency.WEEKDAYS, time="09:00"),
            _jst(5, 9),
        ),
        # 毎週の水曜（2）と土曜（5）。
        (
            AutomationSchedule(
                timezone=TOKYO, frequency=ScheduleFrequency.WEEKLY, time="08:00", weekdays=[2, 5]
            ),
            _jst(3, 8),
        ),
        (
            AutomationSchedule(timezone=TOKYO, frequency=ScheduleFrequency.HOURLY, minute=15),
            _jst(2, 10, 15),
        ),
        (
            AutomationSchedule(timezone=TOKYO, frequency=ScheduleFrequency.HOURLY, minute=45),
            _jst(2, 9, 45),
        ),
    ],
    ids=[
        "daily-today",
        "daily-tomorrow",
        "weekdays-monday",
        "weekly",
        "hourly-next",
        "hourly-same",
    ],
)
def test_next_run_is_computed_in_the_timezone(
    schedule: AutomationSchedule, expected: datetime
) -> None:
    assert next_run_after(schedule, NOW) == expected


def test_invalid_schedules_are_rejected() -> None:
    with pytest.raises(ValueError, match="HH:MM"):
        AutomationSchedule(time="25:00")
    with pytest.raises(ValueError, match="曜日"):
        AutomationSchedule(frequency=ScheduleFrequency.WEEKLY, weekdays=[])
    with pytest.raises(ValueError, match="タイムゾーン"):
        AutomationSchedule(timezone="Mars/Olympus")


@pytest.fixture
def store(monkeypatch: MonkeyPatch, tmp_path: Path) -> Iterator[Path]:
    path = tmp_path / "items.json"
    set_control_plane_store(FileItemStore(path))
    automation_store.clear()
    # API の Run は作るだけで、このテストでは実行しない（実行は組み込み Runtime のテスト）。
    monkeypatch.setattr("app.features.agent.router._schedule_builtin_run", lambda _run: None)
    try:
        yield path
    finally:
        automation_store.clear()
        set_control_plane_store(None)
        repository: Any = runtime_repository
        with repository._lock:  # noqa: SLF001 - テストの後始末
            for run_id in [
                run_id
                for run_id, run in repository._runs.items()
                if run.metadata.get("automation_id")
            ]:
                repository._runs.pop(run_id)


BODY: dict[str, Any] = {
    "agent_id": "default",
    "name": "毎朝の売上の要約",
    "goal": "昨日の売上を要約してください。",
    "schedule": {"frequency": "daily", "time": "09:00", "timezone": "Asia/Tokyo"},
}


def _due(automation_id: str) -> None:
    """次回を過去にして、すぐに実行される状態にする。"""

    def mutate(item: Any) -> None:
        item.next_run_at = datetime.now(UTC) - timedelta(minutes=1)

    automation_store.change(automation_id, mutate)


def test_scheduled_automation_creates_runs_and_skips_while_the_previous_runs(store: Path) -> None:
    del store
    created = client.post("/api/automations", json=BODY)
    assert created.status_code == 200, created.text
    automation = created.json()["data"]
    assert automation["next_run_at"] is not None
    _due(automation["id"])

    [fired] = scheduler_tick()

    assert fired.result == "created"
    run = runtime_repository.get_run(str(fired.run_id))
    assert run.goal == "昨日の売上を要約してください。"
    assert run.metadata["automation_id"] == automation["id"]
    assert run.metadata["automation_trigger"] == "schedule"
    current = automation_store.get(automation["id"])
    assert current.last_result == "created" and current.last_run_id == run.id
    assert current.next_run_at is not None and current.next_run_at > datetime.now(UTC)

    # 前回の Run（queued のまま）が終わっていなければ、次の回は飛ばす。
    _due(automation["id"])
    [skipped] = scheduler_tick()
    assert (skipped.result, skipped.run_id) == ("skipped", None)
    # 終われば次の回は実行する。
    runtime_repository.cancel_run(run.id)
    _due(automation["id"])
    [again] = scheduler_tick()
    assert again.result == "created"

    detail = client.get(f"/api/automations/{automation['id']}").json()["data"]
    assert [item["run_id"] for item in detail["runs"]] == [again.run_id, run.id]
    assert detail["runs"][1]["status"] == RunStatus.CANCELLED
    assert detail["runs_total"] == 2


@pytest.mark.parametrize("first_trigger", ["manual", "schedule"])
def test_overlapping_starts_create_one_run(
    store: Path, monkeypatch: MonkeyPatch, first_trigger: str
) -> None:
    """Run を作っている途中に重なった回は飛ばす。別の自動実行は待たせない（#7602）。"""
    del store
    automation_id, other_id = (
        client.post("/api/automations", json=BODY).json()["data"]["id"] for _ in range(2)
    )
    entered, release = threading.Event(), threading.Event()
    create = runtime_repository.create_builtin_run
    held = threading.Lock()

    def slow_create(*args: Any, **kwargs: Any) -> Any:
        if held.acquire(blocking=False):  # 最初の 1 回だけ、作る直前で止める
            entered.set()
            assert release.wait(10)
        return create(*args, **kwargs)

    monkeypatch.setattr(runtime_repository, "create_builtin_run", slow_create)
    if first_trigger == "schedule":
        _due(automation_id)
    first: Callable[[], Any] = (
        (lambda: scheduler_tick()[0])
        if first_trigger == "schedule"
        else (lambda: fire(automation_id, trigger="manual"))
    )
    with ThreadPoolExecutor(1) as pool:
        started = pool.submit(first)
        try:
            assert entered.wait(10)
            overlapped = client.post(f"/api/automations/{automation_id}/run").json()["data"]
            other = fire(other_id, trigger="manual")
        finally:
            release.set()
        created = started.result(10)

    assert (overlapped["result"], overlapped["run_id"]) == ("skipped", None)
    assert (created.result, other.result) == ("created", "created")
    runs = [
        run.id
        for run in runtime_repository.list_runs()
        if run.metadata.get("automation_id") == automation_id
    ]
    assert runs == [created.run_id]
    assert automation_store.get(automation_id).last_run_id == created.run_id


def test_start_can_be_retried_after_an_error(store: Path, monkeypatch: MonkeyPatch) -> None:
    """Run を作る途中で失敗しても、次の回は実行できる（作成中の印を残さない。#7602）。"""
    del store
    automation_id = client.post("/api/automations", json=BODY).json()["data"]["id"]
    with monkeypatch.context() as patch:

        def broken(*_args: Any, **_kwargs: Any) -> Any:
            raise RuntimeError("保存先の失敗")

        patch.setattr(runtime_repository, "create_builtin_run", broken)
        with pytest.raises(RuntimeError, match="保存先の失敗"):
            fire(automation_id, trigger="manual")

    assert fire(automation_id, trigger="manual").result == "created"


def _set_run_status(run_id: str, status: RunStatus) -> None:
    """Run の状態を変える（実行は組み込み Runtime のテスト。ここでは「前回」の元だけを見る）。"""
    repository: Any = runtime_repository
    with repository._lock:  # noqa: SLF001 - テストで Run の状態を進める
        repository._runs[run_id].status = status


@pytest.mark.parametrize(
    "status",
    [
        RunStatus.RUNNING,
        RunStatus.WAITING_APPROVAL,
        RunStatus.COMPLETED,
        RunStatus.FAILED,
        RunStatus.CANCELLED,
    ],
    ids=["running", "waiting-approval", "completed", "failed", "cancelled"],
)
def test_last_run_status_follows_the_run(store: Path, status: RunStatus) -> None:
    """「前回」は Run を作ったことではなく、前回の Run の今の状態を返す（#1812）。"""
    del store
    automation = client.post("/api/automations", json=BODY).json()["data"]
    assert automation["last_run_status"] is None
    fired = client.post(f"/api/automations/{automation['id']}/run").json()["data"]
    run_id = fired["run_id"]

    _set_run_status(run_id, status)

    [listed] = client.get("/api/automations").json()["data"]["automations"]
    detail = client.get(f"/api/automations/{automation['id']}").json()["data"]["automation"]
    for item in (listed, detail):
        assert (item["last_result"], item["last_run_id"]) == ("created", run_id)
        assert item["last_run_status"] == status
    # 表示のときに引く値で、自動実行の定義には保存しない。
    assert "last_run_status" not in automation_store.get(automation["id"]).model_dump()


def test_last_run_status_is_empty_when_the_run_is_gone_or_not_started(
    store: Path, monkeypatch: MonkeyPatch
) -> None:
    """Run を作れなかった・Run の記録が無いときは、状態を返さない（理由は last_message。#1812）。"""
    del store
    automation = client.post("/api/automations", json=BODY).json()["data"]
    fired = client.post(f"/api/automations/{automation['id']}/run").json()["data"]
    repository: Any = runtime_repository
    with repository._lock:  # noqa: SLF001 - 保存期間を過ぎて Run が消えた状態にする
        repository._runs.pop(fired["run_id"])
    [gone] = client.get("/api/automations").json()["data"]["automations"]
    assert (gone["last_result"], gone["last_run_status"]) == ("created", None)

    monkeypatch.setattr(automations, "owner_check", lambda _item: "利用者が無効です。")
    client.post(f"/api/automations/{automation['id']}/run")
    [refused] = client.get("/api/automations").json()["data"]["automations"]
    assert refused["last_result"] == "failed_to_start"
    assert refused["last_message"] == "利用者が無効です。"


def test_list_looks_up_run_statuses_at_once(store: Path, monkeypatch: MonkeyPatch) -> None:
    """一覧は前回の Run の状態を 1 回にまとめて引く（Run を 1 件ずつ取りに行かない。#1812）。"""
    del store
    for index in range(3):
        created = client.post("/api/automations", json={**BODY, "name": f"自動実行 {index}"})
        client.post(f"/api/automations/{created.json()['data']['id']}/run")
    repository: Any = runtime_repository
    lookups: list[list[str]] = []
    original = repository.run_statuses

    def counted(run_ids: Any) -> Any:
        lookups.append(list(run_ids))
        return original(run_ids)

    monkeypatch.setattr(repository, "run_statuses", counted)
    monkeypatch.setattr(
        repository, "get_run", lambda _run_id: pytest.fail("get_run を 1 件ずつ呼んだ")
    )

    items = client.get("/api/automations").json()["data"]["automations"]

    assert len(lookups) == 1 and len(lookups[0]) == 3
    assert {item["last_run_status"] for item in items} == {"queued"}


def test_disabled_automations_are_not_scheduled(store: Path) -> None:
    del store
    disabled = client.post("/api/automations", json={**BODY, "enabled": False}).json()["data"]
    assert disabled["next_run_at"] is None
    assert scheduler_tick() == []


def test_schedule_is_the_only_trigger(store: Path) -> None:
    """トリガーはスケジュールだけ（#1799）。省略したスケジュールは既定（毎日 09:00）にする。"""
    created = client.post("/api/automations", json={**BODY, "schedule": None})
    assert created.status_code == 422
    defaulted = client.post(
        "/api/automations", json={key: value for key, value in BODY.items() if key != "schedule"}
    )
    assert defaulted.status_code == 200, defaulted.text
    automation = defaulted.json()["data"]
    assert automation["schedule"]["frequency"] == "daily"
    assert automation["schedule"]["time"] == "09:00"
    assert automation["next_run_at"] is not None
    # トリガーの種類・Webhook の秘密は応答にも保存先にも無い。
    stored = json.loads(store.read_text())["automation"][automation["id"]]
    for document in (automation, stored):
        assert not {"trigger", "webhook_token_hash", "webhook_token_prefix"} & set(document)
    # Webhook の受け口と秘密の発行の API は無い。
    assert client.post(f"/api/hooks/{automation['id']}", json={}).status_code == 404
    assert client.post(f"/api/automations/{automation['id']}/webhook-token").status_code == 404


def test_owner_that_cannot_run_the_agent_does_not_start(
    store: Path, monkeypatch: MonkeyPatch
) -> None:
    del store
    automation = client.post("/api/automations", json=BODY).json()["data"]
    monkeypatch.setattr(automations, "owner_check", lambda _item: "利用者が無効です。")
    fired = client.post(f"/api/automations/{automation['id']}/run").json()["data"]
    assert (fired["result"], fired["run_id"], fired["message"]) == (
        "failed_to_start",
        None,
        "利用者が無効です。",
    )
    assert automation_store.get(automation["id"]).last_result == "failed_to_start"


def test_goal_blocked_by_the_guardrail_does_not_start(
    store: Path, monkeypatch: MonkeyPatch
) -> None:
    """保存した目標は発火のたびに Run を作る前に検査し、止めたら Run を作らない（#5109）。"""
    from guardrail_support import ATTACK, enable_guardrails

    del store
    automation = client.post("/api/automations", json={**BODY, "goal": ATTACK}).json()["data"]
    oci = enable_guardrails(monkeypatch)
    before = len(runtime_repository.list_runs())

    fired = client.post(f"/api/automations/{automation['id']}/run").json()["data"]
    _due(automation["id"])
    [scheduled] = scheduler_tick()

    for result in (fired, scheduled.model_dump()):
        assert (result["result"], result["run_id"]) == ("failed_to_start", None)
        assert "安全チェック" in result["message"]
    assert oci.calls == [ATTACK, ATTACK]
    assert len(runtime_repository.list_runs()) == before
    assert automation_store.get(automation["id"]).last_result == "failed_to_start"


def test_manual_run(store: Path) -> None:
    del store
    automation = client.post("/api/automations", json=BODY).json()["data"]
    fired = client.post(f"/api/automations/{automation['id']}/run")
    assert fired.status_code == 200, fired.text
    run = runtime_repository.get_run(fired.json()["data"]["run_id"])
    assert run.metadata["automation_trigger"] == "manual"


def test_detail_returns_recent_runs_and_the_total(store: Path) -> None:
    """詳細は新しい順の直近 10 件と、画面の件数に使う全体の件数を返す（#4558）。"""
    del store
    automation = client.post("/api/automations", json=BODY).json()["data"]
    run_ids: list[str] = []
    for _ in range(automations.RECENT_RUNS_LIMIT + 2):
        fired = client.post(f"/api/automations/{automation['id']}/run")
        assert fired.status_code == 200, fired.text
        run_id = fired.json()["data"]["run_id"]
        assert run_id, fired.text
        run_ids.append(run_id)
        # 前回の Run が終わっていなくても次を作れるように、終わった状態にする。
        runtime_repository.cancel_run(run_id)

    detail = client.get(f"/api/automations/{automation['id']}").json()["data"]
    assert detail["runs_total"] == automations.RECENT_RUNS_LIMIT + 2
    assert len(detail["runs"]) == automations.RECENT_RUNS_LIMIT
    assert {item["run_id"] for item in detail["runs"]} <= set(run_ids)


def test_automations_are_restored_without_catching_up_missed_runs(store: Path) -> None:
    del store
    automation = client.post("/api/automations", json=BODY).json()["data"]
    _due(automation["id"])

    automation_store.clear()
    restored = restore_control_plane()

    assert restored["automation"] == 1
    current = automation_store.get(automation["id"])
    # 停止中に過ぎた回は実行せず、次回へ送る。
    assert current.next_run_at is not None and current.next_run_at > datetime.now(UTC)
    assert scheduler_tick() == []


@pytest.fixture
def auth(monkeypatch: MonkeyPatch) -> Iterator[ProductionAuth]:
    yield enable_production_auth(monkeypatch)
    set_security_service(None)


def test_automation_permissions(auth: ProductionAuth, store: Path) -> None:
    del store
    auth.user_with_permissions("viewer-784", [MENU_AUTOMATIONS], agent_ids=["default"])
    viewer = login("viewer-784")
    assert client.post("/api/automations", json=BODY, headers=viewer).status_code == 403
    admin = auth.user_with_permissions("admin-784", [ADMIN])
    created = client.post("/api/automations", json=BODY, headers=login("admin-784"))
    assert created.status_code == 200, created.text
    automation = created.json()["data"]
    assert automation["run_as_user_uuid"] == admin.user_uuid
    assert [
        item["id"]
        for item in client.get("/api/automations", headers=viewer).json()["data"]["automations"]
    ] == [automation["id"]]
    assert (
        client.post(f"/api/automations/{automation['id']}/run", headers=viewer).status_code == 403
    )
    # 利用できない業務 Agent の自動実行は見えない。
    auth.user_with_permissions("other-784", [MENU_AUTOMATIONS], agent_ids=["sales"])
    other = login("other-784")
    assert client.get("/api/automations", headers=other).json()["data"]["automations"] == []
    assert client.get(f"/api/automations/{automation['id']}", headers=other).status_code == 404


def test_unpublished_agents_cannot_be_automated(store: Path) -> None:
    """自動実行は利用者の Run なので、公開した版の無い業務 Agent は選べない（#792）。"""
    del store
    draft_id = "automation-792-draft"
    created = client.post(
        "/api/agents", json={"id": draft_id, "name": "下書きの Agent", "instructions": "答える。"}
    )
    assert created.status_code == 200, created.text
    try:
        refused = client.post("/api/automations", json={**BODY, "agent_id": draft_id})
        assert refused.status_code == 422
        assert "公開していない業務 Agent" in refused.text
        automation = client.post("/api/automations", json=BODY).json()["data"]
        moved = client.put(
            f"/api/automations/{automation['id']}",
            headers=latest_version(client, f"/api/automations/{automation['id']}"),
            json={**BODY, "agent_id": draft_id},
        )
        assert moved.status_code == 422
    finally:
        with contextlib.suppress(KeyError, ValueError):
            runtime_repository.delete_agent(draft_id)


@pytest.mark.parametrize(
    "name, expected",
    [
        ("+00:00", "2026-10-02T09:00:00+00:00"),
        ("+05:30", "2026-10-02T03:30:00+00:00"),
        ("-03:30", "2026-10-02T12:30:00+00:00"),
    ],
)
def test_browser_offset_schedule(name: str, expected: str) -> None:
    from app.features.agent.automations import AutomationSchedule, next_run_after

    schedule = AutomationSchedule(time="09:00", timezone=name)
    assert next_run_after(schedule, datetime(2026, 10, 2, tzinfo=UTC)).isoformat() == expected


def test_user_edit_survives_a_run_record_saved_at_the_same_time(
    store: Path, monkeypatch: MonkeyPatch
) -> None:
    """スケジューラが実行の記録を保存している間の利用者の変更を、前の値で戻さない（#7594）。"""
    created = automation_store.create(
        automations.AutomationInput.model_validate(BODY), owner="u1", now=NOW
    )
    entered, release = threading.Event(), threading.Event()

    def slow_save(item: Any) -> None:
        if threading.current_thread().name == "scheduler":
            entered.set()
            release.wait(5)
        save_automation(item)

    monkeypatch.setattr(automations, "_save", slow_save)
    edited = automations.AutomationInput.model_validate({**BODY, "goal": "新しい目標"})
    scheduler = threading.Thread(
        name="scheduler",
        target=lambda: automation_store.change(
            created.id, lambda item: setattr(item, "last_run_id", "run-1")
        ),
    )
    editor = threading.Thread(target=lambda: automation_store.update(created.id, edited, now=NOW))
    scheduler.start()
    assert entered.wait(5)
    editor.start()
    editor.join(0.2)  # 直列でないと、利用者の保存がここで先に終わる。
    release.set()
    scheduler.join(5)
    editor.join(5)

    item = automation_store.get(created.id)
    assert (item.goal, item.last_run_id) == ("新しい目標", "run-1")
    stored = json.loads(store.read_text(encoding="utf-8"))["automation"][created.id]
    assert (stored["goal"], stored["last_run_id"]) == ("新しい目標", "run-1")
