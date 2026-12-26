"""Select AI のモデルを使っている業務プロファイルの一覧（#7235・D-7235）。"""

from __future__ import annotations

from types import SimpleNamespace
from typing import Any, cast

import pytest
from fastapi import Request

from app.features.nl2sql.models import Nl2SqlProfile
from app.features.nl2sql.service import Nl2SqlService
from app.features.nl2sql.store import MemoryNl2SqlStore
from app.features.settings import router as settings_router
from app.settings import get_settings


def _request(*permissions: str) -> Request:
    principal = SimpleNamespace(has_permission=lambda code: code in permissions)
    return cast(Request, SimpleNamespace(state=SimpleNamespace(principal=principal)))


@pytest.mark.anyio
async def test_profiles_are_listed_but_not_switched(monkeypatch: pytest.MonkeyPatch) -> None:
    service = Nl2SqlService(store=MemoryNl2SqlStore())
    for profile_id, model in (("a", "model-a"), ("b", "")):
        profile: dict[str, Any] = {"id": profile_id, "name": f"profile_{profile_id}"}
        service.create_profile(
            Nl2SqlProfile.model_validate({**profile, "select_ai_config": {"model": model}})
        )
    monkeypatch.setattr(settings_router, "nl2sql_service", service)
    monkeypatch.setattr(settings_router, "current_principal", lambda item: item.state.principal)
    monkeypatch.setattr(get_settings(), "nl2sql_select_ai_model", "model-default")

    usages = await settings_router._profile_model_usages(_request("nl2sql.profiles.manage"))

    assert usages is not None
    own = {item.id: item for item in usages if item.id in {"a", "b"}}
    # 値の無いプロファイルは、実際に使う全体の値で数える。
    assert {key: item.model_id for key, item in own.items()} == {
        "a": "model-a",
        "b": "model-default",
    }
    # データベースへの反映が要るので、手で直す理由を付ける。登録モデルには限らない。
    assert all(item.blocked_reason and not item.registered_only for item in own.values())
    assert await settings_router._profile_model_usages(_request()) is None
