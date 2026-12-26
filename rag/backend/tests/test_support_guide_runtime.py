"""業務ガイドを回答に使う（#1238・D-7229）。場合分け・進め方・確認・回答の材料・MCP。

内容は架空の「サンプル業務ポータル」の例だけを使う。
"""

from __future__ import annotations

import json
import unicodedata
from pathlib import Path
from typing import Any

import pytest
from pytest import MonkeyPatch
from rag_engine.knowledge.runtime_knowledge import (
    MAX_TEXT_CHARS,
    RUNTIME_KNOWLEDGE_FILE_NAME,
    build_runtime_knowledge_context,
)

from app.api.routes import search as search_route
from app.mcp import tools as mcp_tools
from app.rag.answer_engine import guide_step_plan as engine_guide_step_plan
from app.rag.search_answer_profile_config import SearchAnswerProfileConfig
from app.rag.support_guide_runtime import (
    GUIDE_LOAD_FAILED_KEY,
    GUIDE_PREVIEW_KEY,
    GUIDE_PREVIEW_TRACE_PREFIX,
    GuideAnswer,
    GuideMatch,
    GuidePreview,
    apply_guide_to_diagnostics,
    condition_id,
    guide_clarification,
    guide_clarification_record,
    guide_rule,
    guide_settings,
    guide_short_circuit_outcome,
    guide_step_plan,
    is_guide_preview_record,
    is_guide_preview_trace,
    resolve_guide_clarification,
    with_draft,
    with_guide_rule,
)
from app.schemas.search import SearchDiagnostics, SearchResponse
from app.schemas.support_guide import SupportGuideContent
from tests.support_guide_support import GUIDES, grant_guide
from tests.test_mcp_api import _call, _token, auth  # noqa: F401 - fixture を使う

TARGET = condition_id("g-grant", "q1")


def _match(
    content: SupportGuideContent | None = None,
    *,
    interactive: bool = False,
    **answers: str,
) -> GuideMatch:
    """``q1="o2"`` のように、確認の答えを選択肢の id で渡す。"""
    content = content or grant_guide()
    options = {q.id: {o.id: o for o in q.options} for q in content.questions}
    return GuideMatch(
        "g-grant",
        2,
        content,
        {key: GuideAnswer(options[key][value], "user") for key, value in answers.items()},
        interactive,
    )


# ---- この場合だけ ---------------------------------------------------------------------------


def _two_questions() -> SupportGuideContent:
    def question(number: int) -> dict[str, Any]:
        return {
            "id": f"q{number}",
            "question": f"確認 {number}",
            "options": [{"id": f"o{i}", "label": f"値 {i}"} for i in (1, 2, 3)],
        }

    return grant_guide(
        questions=[question(1), question(2), question(3)],
        steps=[
            {"id": "all", "instruction": "全部の場合"},
            {
                "id": "case",
                "instruction": "確認 1 が値 1 か値 2 で、確認 2 が値 1 の場合",
                "cases": [
                    {"question_id": "q1", "option_id": "o1"},
                    {"question_id": "q1", "option_id": "o2"},
                    {"question_id": "q2", "option_id": "o1"},
                ],
            },
        ],
    )


@pytest.mark.parametrize(
    ("answers", "applies"),
    [
        ({}, None),
        ({"q1": "o2"}, None),
        ({"q1": "o2", "q2": "o1"}, True),
        ({"q1": "o3"}, False),
        ({"q1": "o1", "q2": "o2"}, False),
    ],
)
def test_same_question_is_or_and_different_questions_are_and(
    answers: dict[str, str], applies: bool | None
) -> None:
    match = _match(_two_questions(), interactive=False, **answers)
    assert match.applies(match.content.steps[0]) is True
    assert match.applies(match.content.steps[1]) is applies
    assert [step.id for step, _ in match.steps] == (
        ["all"] if applies is False else ["all", "case"]
    )


def test_question_that_no_longer_changes_the_steps_is_not_asked() -> None:
    content = _two_questions()
    # q3 はどの手順も使わないが、利用者が書いた確認なので尋ねる。
    assert [q.id for q in _match(content).unknown] == ["q1", "q2", "q3"]
    # q1 で手順が外れたら、その手順だけが使う q2 は尋ねない。
    assert [q.id for q in _match(content, q1="o3").unknown] == ["q3"]


def test_decision_is_answer_clarify_or_branch() -> None:
    assert _match(q1="o2").decision == "answer"
    assert _match().decision == "clarify"
    assert _match(interactive=True).decision == "branch"
    assert GuideMatch(*GUIDES[1]).decision == "answer"


# ---- 回答の材料 ------------------------------------------------------------------------------


def test_rule_drops_other_cases_and_marks_undecided_steps() -> None:
    known = guide_rule(_match(q1="o1"))["content"]
    assert "部門長の承認" not in known
    assert "手順 1（s1）. 詳細画面の権限タブを開く\n手順 2（s3）. 権限を選んで付与する" in known
    assert "「個別の利用者」以外の場合に限った手順・注意は答えに含めない。" in known
    assert "分かっていない条件" not in known

    unknown = guide_rule(_match(interactive=True))["content"]
    assert "場合ごとに分けて示す" in unknown and "個別の利用者／グループ" in unknown
    question = grant_guide().questions[0].question
    assert f"手順 2（s2）（「{question}」が「グループ」のときだけ）. 部門長の承認を得る" in unknown
    assert "人へ引き継ぐ場合: 承認者が不在のとき。" in unknown
    # 資料に無い手順の扱いは、回答の生成の指示（guide_only_steps）だけに書く（D-7256）。
    assert "資料で確かめられない" not in unknown


def test_long_rule_reaches_the_generation_input_to_its_last_line(tmp_path: Path) -> None:
    """800 字を超える業務ガイドのルールも、最後の制約の行まで生成の入力に渡す（#3838）。"""
    guide = grant_guide(
        steps=[
            {"id": f"s{index}", "instruction": f"合成の手順 {index} の操作を行う。" * 5}
            for index in range(1, 13)
        ]
    )
    match = _match(guide, q1="o2")
    rule = guide_rule(match)
    assert len(rule["content"]) > MAX_TEXT_CHARS
    payload = with_guide_rule({"terms": [{"term": "x"}]}, match)
    assert payload["terms"] == [{"term": "x"}]
    (tmp_path / RUNTIME_KNOWLEDGE_FILE_NAME).write_text(
        json.dumps({**payload, "terms": []}, ensure_ascii=False), encoding="utf-8"
    )
    prompt = build_runtime_knowledge_context("権限を付与したい", tmp_path).prompt_context()
    assert "[Runtime Glossary / Rules]" in prompt
    # 読み込みは NFKC で正規化し、改行を空白に畳む（他のルールと同じ）。行は落とさない。
    for line in rule["content"].split("\n"):
        assert " ".join(unicodedata.normalize("NFKC", line).split()) in prompt


def test_step_plan_and_notices_reach_the_engine() -> None:
    plan = guide_step_plan(_match())
    assert [(step["id"], step["title"], step["required"]) for step in plan] == [
        ("s1", "詳細画面の権限タブを開く", True),
        ("s2", "部門長の承認を得る", False),
        ("s3", "権限を選んで付与する", True),
    ]
    # 使うと決まらない手順だけ、どの場合かを渡す（「業務ガイドの案内」に出すときに添える。D-7256）。
    question = grant_guide().questions[0].question
    assert [step["case"] for step in plan] == ["", f"「{question}」が「グループ」のとき", ""]
    assert plan[0]["purpose"] == ""
    assert plan[1]["purpose"] == "部門長の承認を得る\n承認の前に付与しない。"
    # 資料の無い手順は絞り込まない（プロファイルのナレッジベースの、見られる資料の全体）。
    assert plan[0]["references"] == []
    assert plan[1]["references"] == [
        {
            "document_id": "doc-1",
            "title": "運用手順書",
            "page_ranges": [{"page_start": 3, "page_end": 3}],
            "sheet_ranges": [],
        }
    ]
    assert [step["id"] for step in guide_step_plan(_match(q1="o1"))] == ["s1", "s3"]

    settings = guide_settings(_match(interactive=True), contact="窓口 X")
    assert settings["notices"] == {"contact": "窓口 X", "handoff": "承認者が不在のとき。"}
    assert settings["short_answer"] == "" and "draft" not in settings
    engine_plan = engine_guide_step_plan(settings)
    assert engine_plan is not None
    assert engine_plan.optional_step_ids == ("s2",)
    assert (engine_plan.title, engine_plan.contact) == (grant_guide().title, "窓口 X")


# ---- 確認 ----------------------------------------------------------------------------------


def test_short_circuit_returns_the_questions_without_an_answer() -> None:
    outcome = guide_short_circuit_outcome(guide_settings(_match(), contact="窓口 X"))
    assert outcome.citations == []
    assert "個別の利用者／グループ" in outcome.answer
    envelope = outcome.diagnostics["envelope"]
    assert envelope["outcome"] == "needs_clarification"
    assert envelope["clarifications"] == [
        {
            "condition_id": TARGET,
            "label": grant_guide().questions[0].question,
            "question": grant_guide().questions[0].question,
            "options": ["個別の利用者", "グループ"],
        }
    ]
    assert envelope["guide"]["unknown_conditions"][0]["id"] == TARGET


def test_branch_answer_becomes_conditional() -> None:
    diagnostics: dict[str, Any] = {"outcome": "answered", "envelope": {"outcome": "answered"}}
    apply_guide_to_diagnostics(
        diagnostics, guide_settings(_match(interactive=True), contact="窓口 X")
    )
    assert diagnostics["outcome"] == diagnostics["envelope"]["outcome"] == "conditional"
    assert diagnostics["envelope"]["conditions"] == [grant_guide().questions[0].question]
    known = {"outcome": "answered", "envelope": {"outcome": "answered"}}
    apply_guide_to_diagnostics(known, guide_settings(_match(q1="o2"), contact="窓口 X"))
    assert known["outcome"] == "answered"
    guide = known["guide"]
    assert isinstance(guide, dict)
    assert guide["known_conditions"] == [
        {
            "id": TARGET,
            "label": grant_guide().questions[0].question,
            "value": "グループ",
            "source": "user",
        }
    ]


def test_guide_load_failure_is_recorded_in_answer_diagnostics() -> None:
    diagnostics: dict[str, Any] = {"outcome": "answered", "envelope": {"outcome": "answered"}}
    apply_guide_to_diagnostics(diagnostics, {GUIDE_LOAD_FAILED_KEY: True})
    assert diagnostics[GUIDE_LOAD_FAILED_KEY] is True
    assert "guide" not in diagnostics
    assert diagnostics["outcome"] == "answered"


def test_chat_clarification_round_trip() -> None:
    found = guide_clarification(_match())
    assert found is not None
    guide_condition_id, title, clarification = found
    assert (guide_condition_id, title) == (TARGET, grant_guide().title)
    assert [option.id for option in clarification.options] == ["o1", "o2"]
    assert guide_clarification(_match(q1="o1")) is None

    resolved = resolve_guide_clarification(GUIDES, TARGET, ["o2"])
    assert resolved is not None
    assert resolved[0] == {TARGET: "グループ"}
    assert "選んだ答え: グループ" in resolved[1]
    assert resolve_guide_clarification(GUIDES, TARGET, ["missing"]) is None
    assert resolve_guide_clarification(GUIDES, TARGET, []) is None
    assert resolve_guide_clarification(GUIDES, condition_id("gone", "q1"), ["o1"]) is None
    # 自由入力だけの答えは値にせず、前提の文で渡す。
    other = resolve_guide_clarification(GUIDES, TARGET, [], "外部の協力会社")
    assert other is not None
    assert other[0] == {} and "外部の協力会社" in other[1]

    question = grant_guide().questions[0].question
    assert guide_clarification_record(GUIDES, TARGET, ["o1"], " 補足 ") == {
        "outcome": "answered",
        "entries": [{"prompt": question, "selected": ["個別の利用者"], "other_text": "補足"}],
    }
    assert guide_clarification_record(GUIDES, TARGET, None) == {
        "outcome": "skipped",
        "entries": [{"prompt": question}],
    }


def test_with_draft_replaces_or_adds_the_guide_and_marks_preview_records() -> None:
    preview = GuidePreview("g-grant", 5, grant_guide(title="改訂"))
    replaced = with_draft(GUIDES, preview)
    assert [(gid, rev) for gid, rev, _ in replaced] == [("g-export", 1), ("g-grant", 5)]
    added = with_draft([GUIDES[1]], preview)
    assert [gid for gid, _, _ in added] == ["g-export", "g-grant"]
    assert is_guide_preview_trace(GUIDE_PREVIEW_TRACE_PREFIX + "a" * 32)
    assert len(GUIDE_PREVIEW_TRACE_PREFIX + "a" * 32) <= 64
    assert not is_guide_preview_trace("a" * 32)
    assert is_guide_preview_record({GUIDE_PREVIEW_KEY: preview.marker()})
    assert not is_guide_preview_record({"confidence": "high"})
    assert not is_guide_preview_record(None)


# ---- MCP ---------------------------------------------------------------------------------


class _Profile:
    id = "bv-1"
    status = "ACTIVE"
    config = SearchAnswerProfileConfig.model_validate(
        {"knowledge_base_ids": ["kb-1"], "query": {"support_guide_enabled": True}}
    )


class _FakeOracle:
    async def get_search_answer_profile(self, profile_id: str) -> Any:
        return _Profile() if profile_id == "bv-1" else None

    async def get_search_answer_profile_knowledge(self, _profile_id: str, _kind: str) -> None:
        return None


@pytest.mark.usefixtures("auth")
def test_mcp_chat_returns_guide_clarifications(auth: Any, monkeypatch: MonkeyPatch) -> None:  # noqa: F811
    """業務ガイドの確認は rag_chat が返す（#5352。rag_search は業務ガイドを使わない）。"""

    async def no_faq_candidates(_arguments: Any) -> list[Any]:
        return []

    monkeypatch.setattr(mcp_tools, "OracleClient", _FakeOracle)
    monkeypatch.setattr(mcp_tools, "_approved_faq_suggestions", no_faq_candidates)
    user = auth.user_with_permissions("chatter", ["menu.chat"])
    outcome = guide_short_circuit_outcome(guide_settings(_match(), contact="窓口 X"))
    captured: dict[str, Any] = {}

    async def fake_run(request: Any, **_: Any) -> SearchResponse:
        captured["conditions"] = request.conditions
        return SearchResponse(
            answer=outcome.answer,
            citations=[],
            trace_id="t-1",
            elapsed_ms=1.0,
            diagnostics=SearchDiagnostics(answer=outcome.diagnostics),
        )

    monkeypatch.setattr(search_route, "_run_search_with_timeout", fake_run)
    result = _call(
        "rag_chat",
        {
            "query": "アクセス権限を付与したい",
            "search_answer_profile_id": "bv-1",
            "conditions": {"guide:other:q1": "はい"},
        },
        _token(user.user_uuid),
    )["structuredContent"]
    assert captured["conditions"] == {"guide:other:q1": "はい"}
    assert result["outcome"] == "needs_clarification"
    assert result["clarifications"][0]["condition_id"] == TARGET
    assert result["guide"]["guide_id"] == "g-grant"
    assert result["guide"]["unknown_conditions"][0]["id"] == TARGET
    assert result["evidence"] == []
