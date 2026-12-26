"""検索・回答プロファイルの回答モデルを、後継のモデルへまとめて切り替える（#7235・D-7235）。"""

from __future__ import annotations

from collections.abc import Callable, Iterator
from datetime import UTC, datetime
from typing import Any

import pytest
from pr_system_settings.model import EnterpriseAiConfiguredModel
from pytest import MonkeyPatch

from app.clients import oracle as oracle_module
from app.clients.oracle import OracleClient, StoredSearchAnswerProfile
from app.config import get_settings
from app.main import app
from app.rag.search_answer_profile_config import (
    parse_search_answer_profile_config,
    validate_profile_answer_model,
)
from app.schemas.search_answer_profile import SearchAnswerProfileStatus
from app.security.permissions import MENU_SETTINGS_MODEL
from app.security.service import set_security_service
from tests.security_support import enable_production_auth, login
from tests.support import AsgiTestClient

OLD = "model-old"
NEW = "model-new"
REMOVED = "model-removed"

client = AsgiTestClient(app)


def _stored(profile_id: str, model_id: str | None) -> StoredSearchAnswerProfile:
    now = datetime(2026, 1, 1, tzinfo=UTC)
    return StoredSearchAnswerProfile(
        id=profile_id,
        name=f"プロファイル {profile_id}",
        status=SearchAnswerProfileStatus.ACTIVE,
        created_at=now,
        updated_at=now,
        profile_config={"knowledge_base_ids": ["kb-1"], "answer_model_id": model_id},
    )


@pytest.fixture
def profiles(monkeypatch: MonkeyPatch) -> Iterator[dict[str, StoredSearchAnswerProfile]]:
    """保存先の行の代わり。更新は本物の処理（行の lock の中の読み直しと書き込み）を通す。"""
    rows = {
        item.id: item
        for item in (
            _stored("a", OLD),
            _stored("b", REMOVED),
            _stored("c", NEW),
            _stored("d", None),
        )
    }
    settings = get_settings()
    monkeypatch.setattr(
        settings,
        "oci_enterprise_ai_models",
        [
            EnterpriseAiConfiguredModel(model_id=OLD),
            EnterpriseAiConfiguredModel(model_id=NEW, vision_enabled=True),
        ],
    )
    monkeypatch.setattr(settings, "oci_enterprise_ai_default_text_model", NEW)
    monkeypatch.setattr(settings, "oci_enterprise_ai_default_vision_model", NEW)

    async def list_stored(
        _self: OracleClient, *, status: SearchAnswerProfileStatus, **_kwargs: object
    ) -> list[StoredSearchAnswerProfile]:
        return [item for item in rows.values() if item.status == status]

    async def run_transaction(_self: OracleClient, operation: Callable[[Any], Any]) -> Any:
        return operation(None)

    def execute(_connection: object, sql: str, binds: dict[str, Any]) -> None:
        if sql.lstrip().startswith("UPDATE"):
            profile_id = binds["search_answer_profile_id"]
            rows[profile_id] = updated[-1]

    updated: list[StoredSearchAnswerProfile] = []

    def profile_binds(view: StoredSearchAnswerProfile) -> dict[str, Any]:
        updated.append(view)
        return {"search_answer_profile_id": view.id}

    monkeypatch.setattr(OracleClient, "_list_search_answer_profiles_with_oracle", list_stored)
    monkeypatch.setattr(OracleClient, "_run_transaction", run_transaction)
    monkeypatch.setattr(oracle_module, "_execute", execute)
    monkeypatch.setattr(oracle_module, "_search_answer_profile_binds", profile_binds)
    monkeypatch.setattr(
        oracle_module, "_select_search_answer_profile", lambda _connection, key: rows.get(key)
    )
    yield rows
    set_security_service(None)


def _usages(**kwargs: Any) -> dict[str, Any]:
    response = client.get("/api/settings/model/usages", params={"model_id": OLD}, **kwargs)
    assert response.status_code == 200, response.text
    data: dict[str, Any] = response.json()["data"]
    return data


def test_switch_updates_only_the_answer_model(
    profiles: dict[str, StoredSearchAnswerProfile],
) -> None:
    items = _usages()["items"]
    assert [(item["id"], item["model_id"], item["registered"]) for item in items] == [
        ("a", OLD, True),
        ("b", REMOVED, False),
    ]

    response = client.post(
        "/api/settings/model/usages/switch",
        json={
            "model_id": OLD,
            "successor_model_id": NEW,
            "items": [{key: item[key] for key in ("kind", "id", "model_id")} for item in items],
        },
    )

    assert response.status_code == 200, response.text
    assert [item["status"] for item in response.json()["data"]["results"]] == ["switched"] * 2
    assert {key: item.profile_config["answer_model_id"] for key, item in profiles.items()} == {
        "a": NEW,
        "b": NEW,
        "c": NEW,
        "d": None,
    }
    assert profiles["a"].profile_config["knowledge_base_ids"] == ["kb-1"]
    # 切り替えの後は、登録に無いモデルを指定したままの所も、古いモデルを使う所も無い。
    assert _usages()["items"] == []
    for item in profiles.values():
        validate_profile_answer_model(
            get_settings(), parse_search_answer_profile_config(item.profile_config)
        )


@pytest.mark.anyio
async def test_switch_keeps_a_model_changed_by_someone_else(
    profiles: dict[str, StoredSearchAnswerProfile],
) -> None:
    with pytest.raises(ValueError, match="ほかの操作で変更"):
        await OracleClient().switch_profile_answer_model("c", from_model_id=OLD, to_model_id=NEW)
    with pytest.raises(KeyError):
        await OracleClient().switch_profile_answer_model("z", from_model_id=OLD, to_model_id=NEW)
    assert profiles["c"].profile_config["answer_model_id"] == NEW


def test_names_need_the_profile_management_permission(
    profiles: dict[str, StoredSearchAnswerProfile], monkeypatch: MonkeyPatch
) -> None:
    del profiles
    auth = enable_production_auth(monkeypatch)
    auth.create_user("settings-only", [auth.create_role([MENU_SETTINGS_MODEL])])
    data = _usages(headers=login(client, "settings-only"))
    assert (data["items"], data["restricted_labels"]) == ([], ["検索・回答プロファイル"])
