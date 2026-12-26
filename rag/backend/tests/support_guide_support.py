"""業務ガイドのテストの合成の内容（架空の「サンプル業務ポータル」）と、選択のモデルの代わり。"""

from __future__ import annotations

import json
from typing import Any

from pytest import MonkeyPatch

from app.rag import support_guide_select
from app.schemas.support_guide import SupportGuideContent


def grant_payload(**overrides: Any) -> dict[str, Any]:
    """付与先（個別・グループ）で手順が変わる業務ガイド。"""
    return {
        "title": "アクセス権限を付与する",
        "when_to_use": "利用者かグループにアクセス権限を付けたいとき。",
        "questions": [
            {
                "id": "q1",
                "question": "権限の付与先は、個別の利用者ですか、グループですか？",
                "options": [
                    {"id": "o1", "label": "個別の利用者"},
                    {"id": "o2", "label": "グループ"},
                ],
            }
        ],
        "steps": [
            {"id": "s1", "instruction": "詳細画面の権限タブを開く"},
            {
                "id": "s2",
                "instruction": "部門長の承認を得る\n承認の前に付与しない。",
                "references": [
                    {
                        "document_id": "doc-1",
                        "title": "運用手順書",
                        "page_ranges": [{"page_start": 3}],
                    }
                ],
                "cases": [{"question_id": "q1", "option_id": "o2"}],
            },
            {"id": "s3", "instruction": "権限を選んで付与する"},
        ],
        "handoff": "承認者が不在のとき。",
        **overrides,
    }


def grant_guide(**overrides: Any) -> SupportGuideContent:
    return SupportGuideContent.model_validate(grant_payload(**overrides))


def export_guide() -> SupportGuideContent:
    return SupportGuideContent.model_validate(
        {
            "title": "地域別集計表を出力する",
            "when_to_use": "地域別の集計表を取り出したいとき。",
            "steps": [{"id": "s1", "instruction": "集計メニューから出力する"}],
        }
    )


GUIDES = [("g-grant", 2, grant_guide()), ("g-export", 1, export_guide())]


class SelectionModel:
    """使うガイドを選ぶモデルの代わり。``guide``（0 は合うものなし）と答えを決めて返す。"""

    def __init__(self, guide: int = 1, *answers: tuple[int, int]) -> None:
        self.output: Any = {
            "guide_number": guide,
            "answers": [{"question_number": q, "option_number": o} for q, o in answers],
        }
        self.contexts: list[dict[str, Any]] = []
        self.kwargs: list[dict[str, Any]] = []

    async def generate(self, _prompt: str, context: str, **kwargs: Any) -> str:
        self.contexts.append(json.loads(context))
        self.kwargs.append(kwargs)
        if isinstance(self.output, Exception):
            raise self.output
        return self.output if isinstance(self.output, str) else json.dumps(self.output)


def install_model(monkeypatch: MonkeyPatch, model: SelectionModel) -> SelectionModel:
    monkeypatch.setattr(support_guide_select, "guide_client", lambda _settings: model)
    return model


def guide_store(guides: Any) -> type:
    """公開の業務ガイドを返す保存先の代わり（例外を渡せば読み込みに失敗する）。"""

    class _Store:
        def __init__(self, _oracle: object) -> None:
            pass

        async def published_contents(self, _profile: str) -> list[Any]:
            if isinstance(guides, Exception):
                raise guides
            return list(guides)

    return _Store
