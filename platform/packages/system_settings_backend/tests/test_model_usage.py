"""登録モデルのサポート終了日・使っている所の一覧・後継への切り替え（#7235・D-7235）。"""

from __future__ import annotations

import json
from collections.abc import Callable, Sequence
from datetime import UTC, date, datetime, tzinfo
from pathlib import Path
from typing import Any

import pytest
from fastapi import FastAPI, Request
from fastapi.testclient import TestClient
from pr_backend_core.observability.audit_target import AuditTarget, audit_target_var
from test_model import PAYLOAD, FakeSettings, make_client, make_store

from pr_system_settings.audit_log.events import COMMON_AUDIT_EVENTS
from pr_system_settings.model import ModelSettingsStore, model_settings_data
from pr_system_settings.model_usage import (
    ModelSwitchError,
    ModelUsage,
    ModelUsageSource,
    build_model_usage_router,
)

OLD = "llm-a"
NEW = "llm-new"
VISION = "vlm-b"
REMOVED = "llm-removed"


class _Settings(FakeSettings):
    timezone: str = "Asia/Tokyo"


class _Product:
    """製品の参照の代わり（ID → モデル）。"""

    def __init__(self) -> None:
        self.models = {"p1": OLD, "p2": NEW, "p3": REMOVED, "p4": OLD, "p5": OLD}
        self.blocked = {"p4": "手で直してください。"}
        self.broken: set[str] = set()
        self.visible = True
        # 切り替えの途中に入る、別の人の保存。
        self.during_switch: Callable[[], None] = lambda: None

    async def list_usages(self, request: Request) -> Sequence[ModelUsage] | None:
        del request
        if not self.visible:
            return None
        return [
            ModelUsage(
                id=key,
                name=f"プロファイル {key}",
                model_id=model_id,
                blocked_reason=self.blocked.get(key, ""),
            )
            for key, model_id in self.models.items()
        ]

    async def switch(self, request: Request, usage: ModelUsage, successor: str) -> None:
        del request
        if usage.id in self.broken:
            raise RuntimeError("secret detail")
        if self.models[usage.id] != usage.model_id:
            raise ModelSwitchError("変更されています。")
        self.models[usage.id] = successor
        self.during_switch()


@pytest.fixture
def product() -> _Product:
    return _Product()


@pytest.fixture
def settings() -> _Settings:
    return _Settings()


@pytest.fixture
def client(tmp_path: Path, settings: _Settings, product: _Product) -> TestClient:
    store = make_store(tmp_path)
    _register(settings, store)

    async def free_text(request: Request) -> Sequence[ModelUsage] | None:
        del request
        return [ModelUsage(id="f1", name="自由入力", model_id="external", registered_only=False)]

    app = FastAPI()
    app.include_router(
        build_model_usage_router(
            get_settings=lambda: settings,
            store=store,
            sources=[
                ModelUsageSource("profile", "プロファイル", product.list_usages, product.switch),
                ModelUsageSource("free", "自由入力", free_text),
            ],
        ),
        prefix="/api/settings",
    )
    return TestClient(app)


def _register(settings: _Settings, store: ModelSettingsStore) -> None:
    payload = json.loads(json.dumps(PAYLOAD))
    payload["enterprise_ai"]["models"].append({"model_id": NEW, "display_name": "後継"})
    payload["enterprise_ai"]["default_judge_model_id"] = OLD
    saved = make_client(settings, store).patch("/api/settings/model", json=payload)
    assert saved.status_code == 200, saved.text


def _usages(client: TestClient, model_id: str = OLD) -> dict[str, Any]:
    response = client.get("/api/settings/model/usages", params={"model_id": model_id})
    assert response.status_code == 200, response.text
    data: dict[str, Any] = response.json()["data"]
    return data


def _refs(items: list[dict[str, Any]]) -> list[dict[str, str]]:
    return [
        {key: item[key] for key in ("kind", "id", "model_id")}
        for item in items
        if not item["blocked_reason"]
    ]


def _switch(client: TestClient, items: list[dict[str, str]], successor: str = NEW) -> Any:
    return client.post(
        "/api/settings/model/usages/switch",
        json={"model_id": OLD, "successor_model_id": successor, "items": items},
    )


def test_end_of_support_date_is_saved_and_blank_means_unset(tmp_path: Path) -> None:
    settings = _Settings()
    client = make_client(settings, make_store(tmp_path))
    payload = json.loads(json.dumps(PAYLOAD))
    payload["enterprise_ai"]["models"][0]["end_of_support_date"] = "2027-03-31"
    payload["enterprise_ai"]["models"][1]["end_of_support_date"] = ""

    saved = client.patch("/api/settings/model", json=payload)

    assert saved.status_code == 200, saved.text
    models = saved.json()["data"]["settings"]["enterprise_ai"]["models"]
    assert [model["end_of_support_date"] for model in models] == ["2027-03-31", None]
    document = json.loads((tmp_path / "model-settings.json").read_text(encoding="utf-8"))
    assert [model["end_of_support_date"] for model in document["enterprise_ai"]["models"]] == [
        "2027-03-31",
        None,
    ]
    reloaded = _Settings()
    make_store(tmp_path).load(reloaded)
    assert reloaded.oci_enterprise_ai_models[0].end_of_support_date == date(2027, 3, 31)

    payload["enterprise_ai"]["models"][0]["end_of_support_date"] = "2027-02-30"
    assert client.patch("/api/settings/model", json=payload).status_code == 422


@pytest.mark.parametrize(
    ("now", "expected"),
    [
        (datetime(2026, 12, 31, 14, 59, tzinfo=UTC), date(2026, 12, 31)),
        (datetime(2026, 12, 31, 15, 0, tzinfo=UTC), date(2027, 1, 1)),
    ],
)
def test_today_follows_the_common_timezone(
    monkeypatch: pytest.MonkeyPatch, now: datetime, expected: date
) -> None:
    """終了日の判定に使う「今日」は共通の時間帯の日付（日本時間の 0 時に変わる）。"""

    class _Clock:
        @staticmethod
        def now(tz: tzinfo | None = None) -> datetime:
            return now.astimezone(tz)

    monkeypatch.setattr("pr_backend_core.timezones.datetime", _Clock)

    assert model_settings_data(_Settings()).today == expected


def test_usages_list_this_model_and_unregistered_ones(client: TestClient) -> None:
    data = _usages(client)

    assert [
        (item["kind"], item["id"], item["registered"], item["blocked_reason"])
        for item in data["items"]
    ] == [
        ("default_model", "default_text_model_id", True, ""),
        ("default_model", "default_judge_model_id", True, ""),
        ("profile", "p1", True, ""),
        ("profile", "p3", False, ""),
        ("profile", "p4", True, "手で直してください。"),
        ("profile", "p5", True, ""),
    ]
    assert data["restricted_labels"] == []
    # 登録モデルから選ばない所は、そのモデルを見ているときだけ出す。
    assert "f1" in [item["id"] for item in _usages(client, "external")["items"]]


def test_usages_hide_names_without_permission(client: TestClient, product: _Product) -> None:
    product.visible = False
    data = _usages(client)

    assert {item["kind"] for item in data["items"]} == {"default_model"}
    assert data["restricted_labels"] == ["プロファイル"]
    [result] = _switch(client, [{"kind": "profile", "id": "p1", "model_id": OLD}]).json()["data"][
        "results"
    ]
    assert result["status"] == "failed"
    assert product.models["p1"] == OLD


def test_switch_leaves_no_reference_to_the_old_or_unregistered_model(
    client: TestClient, settings: _Settings, product: _Product
) -> None:
    """切り替えの後、一覧に残るのは手で直す所だけで、登録に無いモデルを指す所は無い。"""
    response = _switch(client, _refs(_usages(client)["items"]))

    assert response.status_code == 200, response.text
    assert {item["status"] for item in response.json()["data"]["results"]} == {"switched"}
    assert product.models == {"p1": NEW, "p2": NEW, "p3": NEW, "p4": OLD, "p5": NEW}
    assert settings.oci_enterprise_ai_default_text_model == NEW
    assert settings.oci_enterprise_ai_default_judge_model == NEW
    assert settings.oci_enterprise_ai_default_vision_model == VISION
    assert settings.oci_enterprise_ai_api_key == "sk-new"
    assert [item["id"] for item in _usages(client)["items"]] == ["p4"]


def test_switch_repairs_defaults_that_are_not_registered(
    client: TestClient, settings: _Settings
) -> None:
    """既定が 2 つとも登録に無くても、1 回の保存で直せる。"""
    settings.oci_enterprise_ai_default_text_model = REMOVED
    settings.oci_enterprise_ai_default_vision_model = REMOVED

    items = [item for item in _usages(client)["items"] if not item["registered"]]
    response = _switch(client, _refs(items), successor=VISION)

    assert {item["status"] for item in response.json()["data"]["results"]} == {"switched"}
    assert settings.oci_enterprise_ai_default_text_model == VISION
    assert settings.oci_enterprise_ai_default_vision_model == VISION


def test_switch_reports_each_failure_and_continues(
    client: TestClient, settings: _Settings, product: _Product
) -> None:
    settings.oci_enterprise_ai_default_vision_model = REMOVED
    product.broken.add("p1")
    target = AuditTarget()
    token = audit_target_var.set(target)
    try:
        response = _switch(
            client,
            [
                {"kind": "default_model", "id": "default_vision_model_id", "model_id": REMOVED},
                {"kind": "profile", "id": "p1", "model_id": OLD},
                {"kind": "profile", "id": "p2", "model_id": OLD},
                {"kind": "profile", "id": "p4", "model_id": OLD},
                {"kind": "profile", "id": "p5", "model_id": OLD},
            ],
        )
    finally:
        audit_target_var.reset(token)

    results = response.json()["data"]["results"]
    assert [(item["id"], item["status"]) for item in results] == [
        ("default_vision_model_id", "failed"),
        ("p1", "failed"),
        ("p2", "failed"),
        ("p4", "failed"),
        ("p5", "switched"),
    ]
    assert "画像入力に対応していません" in results[0]["message"]
    assert "secret detail" not in response.text
    assert results[3]["message"] == "手で直してください。"
    assert product.models["p5"] == NEW
    # 監査ログ: 切り替えたモデルと所の名前を残し、失敗があれば失敗にする。
    assert target.failed is True
    assert target.target_name.startswith(f"{OLD} → {NEW} / 失敗: 既定の画像対応モデル、")
    assert target.target_name.endswith(" / 切り替え: プロファイル p5")
    # 失敗した所は、直した後にもう一度切り替えられる。
    product.broken.clear()
    retried = _switch(client, [{"kind": "profile", "id": "p1", "model_id": OLD}])
    assert retried.json()["data"]["results"][0]["status"] == "switched"


_DEFAULTS_AND_P1 = [
    {"kind": "default_model", "id": "default_text_model_id", "model_id": OLD},
    {"kind": "default_model", "id": "default_judge_model_id", "model_id": OLD},
    {"kind": "profile", "id": "p1", "model_id": OLD},
]


def _save_elsewhere(tmp_path: Path, **changes: object) -> Callable[[], None]:
    """別のプロセス（別の Settings と store）で、モデル設定の一部を変えて保存する。"""

    def save() -> None:
        other, store = _Settings(), make_store(tmp_path)
        store.load(other, refresh_secret=True)
        admin = make_client(other, store)
        payload = admin.get("/api/settings/model").json()["data"]["settings"]
        payload["enterprise_ai"].update(changes)
        saved = admin.patch("/api/settings/model", json=payload)
        assert saved.status_code == 200, saved.text

    return save


def test_switch_keeps_a_default_that_someone_changed_meanwhile(
    client: TestClient, settings: _Settings, product: _Product, tmp_path: Path
) -> None:
    """製品の切り替えの間に保存された既定は上書きせず、変わっていない欄だけを切り替える。"""
    product.during_switch = _save_elsewhere(tmp_path, default_text_model_id=VISION)

    results = _switch(client, _DEFAULTS_AND_P1).json()["data"]["results"]

    assert [(item["status"], item["message"]) for item in results] == [
        ("failed", "ほかの操作で変更されています。"),
        ("switched", ""),
        ("switched", ""),
    ]
    assert settings.oci_enterprise_ai_default_text_model == VISION
    assert settings.oci_enterprise_ai_default_judge_model == NEW


def test_switch_reports_a_successor_removed_meanwhile(
    client: TestClient, settings: _Settings, product: _Product, tmp_path: Path
) -> None:
    """途中で後継の登録が消えたら、500 にせず、残りの件を 1 件ずつの失敗にして監査に残す。"""
    models = [
        {"model_id": OLD, "display_name": "旧"},
        {"model_id": VISION, "display_name": "画像", "vision_enabled": True},
    ]
    product.during_switch = _save_elsewhere(tmp_path, models=models)
    target = AuditTarget()
    token = audit_target_var.set(target)
    try:
        response = _switch(
            client, [*_DEFAULTS_AND_P1, {"kind": "profile", "id": "p5", "model_id": OLD}]
        )
    finally:
        audit_target_var.reset(token)

    assert response.status_code == 200, response.text
    results = response.json()["data"]["results"]
    assert [item["status"] for item in results] == ["failed", "failed", "switched", "failed"]
    missing = "後継のモデルは登録モデルにありません。"
    assert [results[index]["message"] for index in (0, 1, 3)] == [missing] * 3
    assert product.models["p5"] == OLD
    assert target.failed is True
    assert settings.oci_enterprise_ai_default_text_model == OLD


@pytest.mark.parametrize("successor", [OLD, REMOVED])
def test_switch_rejects_an_invalid_successor(
    client: TestClient, product: _Product, successor: str
) -> None:
    response = _switch(client, [{"kind": "profile", "id": "p1", "model_id": OLD}], successor)

    assert response.status_code == 422
    assert product.models["p1"] == OLD


def test_switch_is_recorded_in_the_audit_log() -> None:
    event = COMMON_AUDIT_EVENTS[("POST", "/settings/model/usages/switch")]
    assert event is not None
    assert event.operation == "後継のモデルに切り替え"
