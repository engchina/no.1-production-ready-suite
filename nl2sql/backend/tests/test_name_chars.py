"""説明・会話の名前に使えない文字の検査（#7988）。業務プロファイルの名前は英数字だけなので別。"""

from __future__ import annotations

from typing import Any

import pytest
from pydantic import BaseModel, ValidationError

from app.features.nl2sql.models import (
    DbAdminChatUpdateRequest,
    ProfilePatchRequest,
    ProfileUpsertRequest,
)


@pytest.mark.parametrize(
    ("model", "values"), [(ProfileUpsertRequest, {"name": "SALES"}), (ProfilePatchRequest, {})]
)
def test_profile_text_rejects_unusable_chars(
    model: type[BaseModel], values: dict[str, Any]
) -> None:
    for field in ("category", "description"):
        for char in ("\x00", "\ud83d"):
            with pytest.raises(ValidationError, match="使えない文字（制御文字など）"):
                model.model_validate({**values, field: f"説明{char}"})
    parsed = model.model_validate({**values, "description": "1 行目\n2 行目"})
    assert parsed.model_dump()["description"] == "1 行目\n2 行目"


def test_chat_title_rejects_unusable_chars() -> None:
    assert DbAdminChatUpdateRequest.model_validate({"title": " 会話\n"}).title == "会話"
    with pytest.raises(ValidationError, match="名前に使えない文字"):
        DbAdminChatUpdateRequest.model_validate({"title": "会話\u200bA"})
