"""名前・説明に使えない文字の検査（#7988）。入力でだけ断り、保存済みのものは読める。"""

from __future__ import annotations

from typing import Any

import pytest
from pydantic import BaseModel, ValidationError

from app.schemas.document_category import DocumentCategoryCreate, DocumentCategoryUpdate
from app.schemas.knowledge_base import KnowledgeBaseCreateRequest, KnowledgeBaseUpdateRequest
from app.schemas.search_answer_profile import (
    SearchAnswerProfileCreateRequest,
    SearchAnswerProfileUpdateRequest,
)
from app.schemas.support_guide import SupportGuideContent, SupportGuideCreateRequest


@pytest.mark.parametrize(
    ("model", "values", "has_description"),
    [
        (KnowledgeBaseCreateRequest, {"description": "説明"}, True),
        (KnowledgeBaseUpdateRequest, {}, True),
        (SearchAnswerProfileCreateRequest, {"description": "説明"}, True),
        (SearchAnswerProfileUpdateRequest, {}, True),
        (DocumentCategoryCreate, {}, False),
        (DocumentCategoryUpdate, {}, False),
    ],
)
def test_names_and_descriptions_reject_unusable_chars(
    model: type[BaseModel], values: dict[str, Any], has_description: bool
) -> None:
    for char in ("\n", "\x00", "\u200b", "\u202e", "\ud83d"):
        with pytest.raises(ValidationError, match="名前に使えない文字"):
            model.model_validate({**values, "name": f"名前{char}A"})
    valid = {**values, "name": "名前 👨\u200d👩\u200d👧"}
    model.model_validate(valid)
    if not has_description:
        return
    parsed = model.model_validate({**valid, "description": "1 行目\n2 行目"})
    assert parsed.model_dump()["description"] == "1 行目\n2 行目"
    with pytest.raises(ValidationError, match="使えない文字（制御文字など）"):
        model.model_validate({**valid, "description": "説明\ud83d"})


def test_support_guide_title_is_checked_only_on_input() -> None:
    content = {"title": "業務\u200bガイド"}
    assert SupportGuideContent.model_validate(content).title == "業務\u200bガイド"
    with pytest.raises(ValidationError, match="名前に使えない文字"):
        SupportGuideCreateRequest.model_validate({"draft": content})
