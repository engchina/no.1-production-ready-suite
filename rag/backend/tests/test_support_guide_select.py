"""使う業務ガイドの選択（D-7229）と、検索・MCP の入口での使い方。モデル・Oracle はスタブ。"""

from __future__ import annotations

from typing import Any

import pytest
from pytest import MonkeyPatch

from app.api.routes import search as search_route
from app.api.routes import search_answer_profile_knowledge as knowledge_route
from app.config import get_settings
from app.rag.pipeline import BASIC_FLOW
from app.rag.support_guide_runtime import GUIDE_LOAD_FAILED_KEY, GuidePreview, condition_id
from app.rag.support_guide_select import SelectedGuide, select_guide
from app.schemas.search import SearchRequest
from tests.search_answer_profile_support import FakeKnowledgeOracle
from tests.support_guide_support import (
    GUIDES,
    SelectionModel,
    export_guide,
    grant_guide,
    guide_store,
    install_model,
)

QUESTION = "アクセス権限を付与したい"
TARGET = condition_id("g-grant", "q1")


def _answers(selected: SelectedGuide) -> dict[str, tuple[str, str]]:
    assert selected.match is not None
    return {key: (item.option.label, item.source) for key, item in selected.match.answers.items()}


# ---- 選択 ----------------------------------------------------------------------------------


async def test_no_published_guide_does_not_call_the_model(monkeypatch: MonkeyPatch) -> None:
    model = install_model(monkeypatch, SelectionModel())
    selected = await select_guide([], QUESTION, {}, get_settings())
    assert (selected.match, selected.failed, model.contexts) == (None, False, [])


async def test_model_chooses_by_when_to_use_and_reads_the_answer(monkeypatch: MonkeyPatch) -> None:
    model = install_model(monkeypatch, SelectionModel(1, (1, 2)))
    selected = await select_guide(GUIDES, "部署の全員に権限を付けたい", {}, get_settings())
    assert selected.match is not None
    assert (selected.match.guide_id, selected.match.revision) == ("g-grant", 2)
    assert _answers(selected) == {"q1": ("グループ", "question")}
    [context] = model.contexts
    assert [(item["number"], item["when_to_use"]) for item in context["guides"]] == [
        (1, GUIDES[0][2].when_to_use),
        (2, GUIDES[1][2].when_to_use),
    ]
    assert model.kwargs[0]["response_schema_name"] == "support_guide_selection"


@pytest.mark.parametrize("number", [0, -1, 3])
async def test_no_match_or_unknown_number_uses_no_guide(
    monkeypatch: MonkeyPatch, number: int
) -> None:
    install_model(monkeypatch, SelectionModel(number, (1, 1)))
    selected = await select_guide(GUIDES, QUESTION, {}, get_settings())
    assert (selected.match, selected.failed) == (None, False)


async def test_unknown_question_and_option_numbers_are_ignored(monkeypatch: MonkeyPatch) -> None:
    install_model(monkeypatch, SelectionModel(1, (0, 1), (2, 1), (1, 0), (1, 9)))
    selected = await select_guide(GUIDES, QUESTION, {}, get_settings())
    assert _answers(selected) == {}


@pytest.mark.parametrize("output", [RuntimeError("synthetic"), "JSON ではない応答"])
async def test_failure_continues_without_a_guide(
    monkeypatch: MonkeyPatch, caplog: pytest.LogCaptureFixture, output: Any
) -> None:
    model = install_model(monkeypatch, SelectionModel())
    model.output = output
    selected = await select_guide(GUIDES, QUESTION, {}, get_settings())
    assert (selected.match, selected.failed) == (None, True)
    # 質問は記録しない。
    assert QUESTION not in caplog.text


async def test_provided_option_ignores_width_and_spaces(monkeypatch: MonkeyPatch) -> None:
    install_model(monkeypatch, SelectionModel(1, (1, 2)))
    # 全角・空白の違いは同じ選択肢とみなし、モデルの読み取りより優先する。
    selected = await select_guide(GUIDES, QUESTION, {TARGET: "個別の 利用者"}, get_settings())
    assert _answers(selected) == {"q1": ("個別の利用者", "user")}


async def test_free_text_answer_is_read_by_the_model(monkeypatch: MonkeyPatch) -> None:
    model = install_model(monkeypatch, SelectionModel(1, (1, 2)))
    provided = {TARGET: "部署の全員です"}
    selected = await select_guide(GUIDES, QUESTION, provided, get_settings())
    assert _answers(selected) == {"q1": ("グループ", "user")}
    assert model.contexts[0]["confirmations"] == [
        {
            "guide_number": 1,
            "question": GUIDES[0][2].questions[0].question,
            "answer": "部署の全員です",
        }
    ]


@pytest.mark.parametrize("interactive", [False, True])
async def test_carried_answers_do_not_keep_the_previous_guide(
    monkeypatch: MonkeyPatch, interactive: bool
) -> None:
    """MCP・Agent は前の質問で答えた条件も渡す。ガイドは今の質問で選び直す（確認を
    返させない MCP も同じ）。"""

    async def select(text: str) -> SelectedGuide:
        return await select_guide(GUIDES, text, provided, get_settings(), interactive=interactive)

    provided = {TARGET: "グループ"}
    model = install_model(monkeypatch, SelectionModel(0))
    assert (await select("別の話題")).match is None
    assert len(model.contexts[0]["guides"]) == len(GUIDES)
    assert model.contexts[0]["confirmations"][0]["guide_number"] == 1

    install_model(monkeypatch, SelectionModel(2))
    other = await select("別の話題")
    assert other.match is not None and other.match.guide_id == GUIDES[1][0]

    # 今の質問に当たれば、渡した答えをモデルの読み取りより優先する。
    install_model(monkeypatch, SelectionModel(1, (1, 1)))
    same = await select(QUESTION)
    assert _answers(same) == {"q1": ("グループ", "user")}


# ---- 確認の前に選んだ結果を送信へ渡す ----------------------------------------------------------


# ---- 入口 ----------------------------------------------------------------------------------


def _request(**values: Any) -> SearchRequest:
    return SearchRequest(**{"query": QUESTION, "search_answer_profile_id": "bv-1", **values})


@pytest.fixture
def oracle(monkeypatch: MonkeyPatch) -> FakeKnowledgeOracle:
    fake = FakeKnowledgeOracle(support_guide_enabled=True)
    monkeypatch.setattr(search_route, "OracleClient", lambda: fake)
    monkeypatch.setattr(knowledge_route, "OracleClient", lambda: fake)
    monkeypatch.setattr(search_route, "SupportGuideStore", guide_store(GUIDES))
    return fake


@pytest.mark.usefixtures("system_access", "oracle")
@pytest.mark.parametrize("broken", ["store", "model"])
async def test_load_or_selection_failure_is_recorded(monkeypatch: MonkeyPatch, broken: str) -> None:
    model = install_model(monkeypatch, SelectionModel(1))
    if broken == "store":
        monkeypatch.setattr(
            search_route, "SupportGuideStore", guide_store(RuntimeError("synthetic"))
        )
    else:
        model.output = RuntimeError("synthetic")
    _, settings, _, applied = await search_route._resolve_query_context(_request(), get_settings())
    assert applied == "bv-1"
    assert settings.rag_support_guide == {GUIDE_LOAD_FAILED_KEY: True}


@pytest.mark.usefixtures("system_access")
async def test_guides_are_skipped_when_off_basic_or_files_are_selected(
    monkeypatch: MonkeyPatch, oracle: FakeKnowledgeOracle
) -> None:
    """OFF・画面の RAG 検索・ファイルか分類で絞った質問では、業務ガイドを使わない（D-7188）。"""

    async def forbidden(*_args: Any, **_kwargs: Any) -> Any:
        raise AssertionError("業務ガイドを処理しない")

    monkeypatch.setattr(search_route, "load_published_guides", forbidden)
    monkeypatch.setattr(search_route, "select_guide", forbidden)
    resolve = search_route._resolve_query_context
    _, settings, _, _ = await resolve(_request(), get_settings(), flow=BASIC_FLOW)
    assert settings.rag_support_guide == {}
    for files in (
        {"filters": {"include_document_ids": '["doc-1"]'}},
        {"required_document_ids": ["doc-1"]},
        # 分類で絞った質問も同じ扱い（D-7271）。
        {"filters": {"large_category": "経理"}},
        {"filters": {"middle_category": '[["経理", "申請"]]'}},
    ):
        _, settings, _, _ = await resolve(_request(**files), get_settings())
        assert settings.rag_support_guide_enabled is False

    oracle.support_guide_enabled = False
    _, settings, _, _ = await resolve(
        _request(), get_settings().model_copy(update={"rag_support_guide_enabled": True})
    )
    assert (settings.rag_support_guide_enabled, settings.rag_support_guide) == (False, {})


@pytest.mark.usefixtures("system_access", "oracle")
async def test_preview_replaces_only_the_tried_guide(monkeypatch: MonkeyPatch) -> None:
    """下書きで試す（#1288）: 選ぶときだけ下書きを使い、回答の記録に印を残す。"""
    # with_draft は試すガイドを一覧の末尾に置く。
    model = install_model(monkeypatch, SelectionModel(2))
    preview = GuidePreview("g-grant", 7, grant_guide(title="改訂"), published_revision=2)
    _, settings, _, _ = await search_route._resolve_query_context(
        _request(), get_settings(), guide_preview=preview
    )
    guide = settings.rag_support_guide
    assert (guide["guide_id"], guide["revision"], guide["draft"]) == ("g-grant", 7, True)
    assert settings.rag_guide_preview == preview.marker()
    assert [item["title"] for item in model.contexts[0]["guides"]] == [
        export_guide().title,
        "改訂",
    ]
    model.output = {"guide_number": 1, "answers": []}
    _, settings, _, _ = await search_route._resolve_query_context(
        _request(), get_settings(), guide_preview=preview
    )
    assert settings.rag_support_guide["guide_id"] == "g-export"
    assert "draft" not in settings.rag_support_guide
