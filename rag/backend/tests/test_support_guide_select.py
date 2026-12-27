"""使う業務ガイドの選択（D-7229）と、検索・チャットの入口での使い方。モデル・Oracle はスタブ。"""

from __future__ import annotations

import asyncio
from datetime import UTC, datetime
from typing import Any, cast

import pytest
from pytest import MonkeyPatch

from app.api.routes import search as search_route
from app.api.routes import search_answer_profile_knowledge as knowledge_route
from app.config import Settings, get_settings
from app.main import app
from app.rag.chat_question_token import (
    add_guide_selection,
    issue_question_token,
    read_guide_selection,
    read_question_token,
)
from app.rag.pipeline import BASIC_FLOW
from app.rag.support_guide_runtime import GUIDE_LOAD_FAILED_KEY, GuidePreview, condition_id
from app.rag.support_guide_select import SelectedGuide, restore_guide, select_guide
from app.schemas.search import SearchRequest
from tests.search_answer_profile_support import FakeKnowledgeOracle
from tests.support import AsgiTestClient
from tests.support_guide_support import (
    GUIDES,
    SelectionModel,
    export_guide,
    grant_guide,
    guide_store,
    install_model,
)

client = AsgiTestClient(app)
QUESTION = "アクセス権限を付与したい"
TARGET = condition_id("g-grant", "q1")
SECRET = "synthetic-signing-key-" * 3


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


async def test_chat_answer_keeps_the_guide_without_the_model(monkeypatch: MonkeyPatch) -> None:
    model = install_model(monkeypatch, SelectionModel(2))
    # 全角・空白の違いは同じ選択肢とみなす。
    selected = await select_guide(
        GUIDES,
        "別の話題",
        {TARGET: "個別の 利用者"},
        get_settings(),
        interactive=True,
        just_answered=True,
    )
    assert _answers(selected) == {"q1": ("個別の利用者", "user")}
    assert model.contexts == []


async def test_chat_free_text_answer_is_read_for_the_same_guide(monkeypatch: MonkeyPatch) -> None:
    # 確認を出したガイドだけを渡し、モデルが別の番号を返しても変えない。
    model = install_model(monkeypatch, SelectionModel(0, (1, 2)))
    provided = {TARGET: "部署の全員です"}
    selected = await select_guide(GUIDES, QUESTION, provided, get_settings(), just_answered=True)
    assert _answers(selected) == {"q1": ("グループ", "user")}
    assert model.contexts[0]["confirmations"] == [
        {
            "guide_number": 1,
            "question": GUIDES[0][2].questions[0].question,
            "answer": "部署の全員です",
        }
    ]
    assert [item["title"] for item in model.contexts[0]["guides"]] == [GUIDES[0][2].title]

    model.output = RuntimeError("synthetic")
    failed = await select_guide(GUIDES, QUESTION, provided, get_settings(), just_answered=True)
    assert failed.failed is False and _answers(failed) == {}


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


async def test_selection_travels_in_the_token_and_expires_with_the_revision(
    monkeypatch: MonkeyPatch,
) -> None:
    install_model(monkeypatch, SelectionModel(1, (1, 1)))
    selected = await select_guide(GUIDES, QUESTION, {}, get_settings())
    token = issue_question_token(SECRET, {"query": "合成"}, QUESTION)
    assert read_guide_selection(SECRET, token) is None
    token = add_guide_selection(SECRET, token, selected.claims())
    assert read_question_token(SECRET, token, {"query": "合成"}) == QUESTION
    claims = read_guide_selection(SECRET, token)
    assert claims is not None
    assert read_guide_selection(SECRET, token + "x") is None

    restored = restore_guide(GUIDES, claims, {}, interactive=True)
    assert restored is not None and restored.match is not None
    assert restored.match.interactive is True
    assert _answers(restored) == {"q1": ("個別の利用者", "question")}
    # 確認への答えは、質問から読んだ値より優先する。
    answered = restore_guide(GUIDES, claims, {TARGET: "グループ"}, interactive=True)
    assert answered is not None and _answers(answered) == {"q1": ("グループ", "user")}
    # 自由入力の答えは読み取りが要るので、選び直す。
    assert restore_guide(GUIDES, claims, {TARGET: "部署の全員"}, interactive=True) is None
    # 合うガイドが無かった結果も引き継ぐ。
    assert restore_guide(GUIDES, SelectedGuide().claims(), {}, interactive=True) == SelectedGuide()
    # 公開の版が変わった・公開をやめたら選び直す。
    assert (
        restore_guide([("g-grant", 3, grant_guide())], claims, {}, interactive=True)
        is None
        is restore_guide(GUIDES[1:], claims, {}, interactive=True)
    )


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
async def test_send_uses_the_selection_and_reselects_when_the_guide_changed(
    monkeypatch: MonkeyPatch,
) -> None:
    model = install_model(monkeypatch, SelectionModel(2))
    selection = {"guide_id": "g-grant", "revision": 2, "answers": {}}
    _, settings, _, _ = await search_route._resolve_query_context(
        _request(conditions={TARGET: "グループ"}),
        get_settings(),
        interactive=True,
        guide_selection=selection,
    )
    used: Any = settings.rag_support_guide
    assert (used["guide_id"], used["decision"]) == ("g-grant", "answer")
    assert [step["id"] for step in used["step_plan"]] == ["s1", "s2", "s3"]
    assert model.contexts == []

    _, settings, _, _ = await search_route._resolve_query_context(
        _request(), get_settings(), interactive=True, guide_selection={**selection, "revision": 1}
    )
    assert settings.rag_support_guide["guide_id"] == "g-export"
    assert len(model.contexts) == 1

    # 確認に答えた直後なら、版が変わっていてもその確認を出したガイドを使う。
    _, settings, _, _ = await search_route._resolve_query_context(
        _request(conditions={TARGET: "グループ"}),
        get_settings(),
        interactive=True,
        guide_selection={**selection, "revision": 1},
        guide_just_answered=True,
    )
    assert settings.rag_support_guide["guide_id"] == "g-grant"
    assert len(model.contexts) == 1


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


def _suggest(query: str = QUESTION) -> dict[str, Any]:
    response = client.post(
        "/api/search-answer-profiles/bv-1/clarifications/suggest", json={"query": query}
    )
    assert response.status_code == 200
    data: dict[str, Any] = response.json()["data"]
    return data


@pytest.mark.usefixtures("oracle")
def test_chat_suggestion_asks_only_the_unknown_question(monkeypatch: MonkeyPatch) -> None:
    settings: Settings = get_settings()
    monkeypatch.setattr(settings, "app_service_token_secret", SECRET)
    monkeypatch.setattr(settings, "rag_history_rewrite_enabled", False)
    model = install_model(monkeypatch, SelectionModel(1))
    data = _suggest()
    assert data["suggestion"]["guide_condition_id"] == TARGET
    assert data["suggestion"]["guide_title"] == GUIDES[0][2].title
    clarification = data["suggestion"]["clarification"]
    assert [option["label"] for option in clarification["options"]] == ["個別の利用者", "グループ"]
    assert read_guide_selection(SECRET, data["question_context_token"]) == {
        "guide_id": "g-grant",
        "revision": 2,
        "answers": {},
    }

    model.output = {
        "guide_number": 1,
        "answers": [{"question_number": 1, "option_number": 2}],
    }
    known = _suggest()
    assert known["suggestion"] is None
    assert read_guide_selection(SECRET, known["question_context_token"]) == {
        "guide_id": "g-grant",
        "revision": 2,
        "answers": {"q1": ["o2", "question"]},
    }

    # 選べなかったときは token に入れず、送信で選び直す。
    model.output = RuntimeError("synthetic")
    failed = _suggest()
    assert failed["suggestion"] is None
    assert read_guide_selection(SECRET, failed["question_context_token"]) is None


def test_chat_suggestion_reads_only_the_branch(monkeypatch: MonkeyPatch) -> None:
    """D-7236: 補完を使わないときも、ガイドの照合に別の分岐の発話を入れない。"""
    from app.api.routes import chat as chat_route
    from app.clients.oracle import StoredMessage
    from tests.test_chat_api import FakeChatOracle

    fake = FakeChatOracle()
    knowledge = FakeKnowledgeOracle(support_guide_enabled=True)
    monkeypatch.setattr(fake, "get_search_answer_profile", knowledge.get_search_answer_profile)
    monkeypatch.setattr(knowledge_route, "OracleClient", lambda: fake)
    monkeypatch.setattr(chat_route, "_ensure_caller_owns", lambda _conversation: None)
    monkeypatch.setattr(get_settings(), "rag_history_rewrite_enabled", False)
    conversation = asyncio.run(fake.create_conversation(search_answer_profile_id="bv-1"))
    for message_id, parent in (("最初の質問", "root"), ("別の分岐の質問", "root")):
        question = StoredMessage(
            message_id,
            conversation.id,
            "USER",
            message_id,
            created_at=datetime.now(UTC),
            parent_message_id=parent,
        )
        asyncio.run(fake.append_message(question))
    queries: list[str] = []

    async def prepared(*_args: Any, **_kwargs: Any) -> tuple[str, None]:
        return QUESTION, None

    async def guides(*_args: Any) -> tuple[list[Any], bool]:
        return GUIDES, False

    async def select(_guides: Any, query: str, *_args: Any) -> SelectedGuide:
        queries.append(query)
        return SelectedGuide()

    monkeypatch.setattr(chat_route, "prepare_chat_question", prepared)
    monkeypatch.setattr(knowledge_route, "load_published_guides", guides)
    monkeypatch.setattr(knowledge_route, "select_guide", select)
    cases: list[tuple[str | None, str]] = [
        ("最初の質問", f"最初の質問\n{QUESTION}"),
        ("root", QUESTION),
        (None, f"別の分岐の質問\n{QUESTION}"),
    ]
    for parent_id, expected in cases:
        response = client.post(
            "/api/search-answer-profiles/bv-1/clarifications/suggest",
            json={
                "query": QUESTION,
                "conversation_id": conversation.id,
                "parent_message_id": parent_id,
            },
        )
        assert response.status_code == 200, response.text
        assert queries[-1] == expected


def test_chat_suggestion_is_silent_when_guides_are_off(
    monkeypatch: MonkeyPatch, oracle: FakeKnowledgeOracle
) -> None:
    oracle.support_guide_enabled = False
    model = install_model(monkeypatch, SelectionModel(1))
    assert _suggest()["suggestion"] is None
    assert model.contexts == []


@pytest.mark.parametrize("skipped", [False, True])
async def test_off_ignores_a_previous_guide_confirmation(
    skipped: bool, monkeypatch: MonkeyPatch
) -> None:
    from app.api.routes import chat as chat_route
    from app.schemas.chat import ChatMessageRequest
    from tests.test_chat_api import FakeChatOracle

    oracle = FakeChatOracle()
    monkeypatch.setattr(
        oracle, "get_search_answer_profile", FakeKnowledgeOracle().get_search_answer_profile
    )
    conversation = await oracle.create_conversation(search_answer_profile_id="bv-1")

    async def forbidden(*_args: Any, **_kwargs: Any) -> Any:
        raise AssertionError("OFF へ切り替えた後は、前のガイドの確認も使わない")

    async def resolve(request: SearchRequest, settings: Any, **kwargs: Any) -> Any:
        request = await kwargs["question_gate"](request, settings) or request
        return request, settings, None, "bv-1"

    monkeypatch.setattr(chat_route, "_published_guides", forbidden)
    monkeypatch.setattr(chat_route, "_resolve_query_context", resolve)
    answer = (
        {"skipped_guide_condition_id": TARGET}
        if skipped
        else {"clarification": {"guide_condition_id": TARGET, "option_ids": ["o1"]}}
    )
    prepared = await chat_route._prepare_chat_turn(
        cast(Any, oracle),
        conversation,
        ChatMessageRequest.model_validate({"content": "合成の質問", **answer}),
        get_settings().model_copy(update={"rag_history_rewrite_enabled": False}),
    )
    assert prepared.scope is None
    assert prepared.request.conditions == {}
    assert prepared.user_message.clarification is None
