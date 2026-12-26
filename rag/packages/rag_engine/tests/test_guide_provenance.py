"""根拠の出所の分離（#2792）。資料の出典を付けるのは検索結果の原文と照合できた説明だけ。

業務ガイド（運用者が設定した答え方の指示）の文を、引いた根拠に無いまま書いた説明は資料の説明にしない。業務ガイドの
窓口・人へ引き継ぐ場合と、資料に無い手順（D-7256）は、システムが業務ガイドの設定から「業務ガイドの案内」の節に出す。
"""

from __future__ import annotations

from dataclasses import replace
from typing import Any

from rag_engine.generation import grounded
from rag_engine.generation.answer_models import AnswerRecord, AnswerResponse
from rag_engine.knowledge.runtime_knowledge import RuntimeKnowledgeContext
from rag_engine.models.llm import GroundedCitation, GroundedItem
from rag_engine.retrieval.guide_steps import GuidePlan
from tests.test_answer_flow_single_generation import _run_traced
from tests.test_grounded_answer import FakeModel, context, draft, item, record
from tests.test_grounded_answer import audit as make_audit
from tests.test_guide_step_fulfillment import (
    GUIDE,
    QUESTION,
    STEP_A,
    STEP_B,
    _ab_context,
    _ids,
    _knowledge,
    _run,
)

# 合成の業務ガイドの文（手順の目的）。資料（STEP_A・STEP_B）に無い方針を含む。
GUIDE_PURPOSE = "設定 A の値を入力する。値と区分の対応は資料に無いため、区分を推測せず窓口 X に確認するよう補足する。"
GUIDE_TEXT_CLAIM = "値と区分の対応は資料に無いため、区分を推測せず窓口 X に確認します。"


def _entry(text: str, quote: str = STEP_A) -> grounded.CheckedItem:
    return grounded.CheckedItem(
        GroundedItem(kind="rule", text=text, citations=[GroundedCitation(quote=quote, evidence_id="E1")]),
        span={"text": STEP_A, "evidence_id": "E1", "source": "操作説明.pdf", "page": 10, "function": ["設定画面"]},
    )


def test_guide_notes_are_rendered_from_the_guide_settings_without_a_document_citation() -> None:
    notes = grounded.guide_notice_lines("窓口 X", "対象の区分を特定できない場合\n現在の設定値を確かめる場合\n")
    rendered = grounded.render_answer("要約", [_entry("設定画面で設定 A の値を入力します。")], guide_notes=("合成ガイド", notes))

    labels = grounded.answer_labels()
    section = rendered.text.split(labels.guide_notes_section + "\n\n", 1)[1].split("\n\n", 1)[0]
    assert section.splitlines() == [
        labels.guide_notes_note("合成ガイド"),
        labels.item_bullet + labels.guide_handoff("窓口 X", "対象の区分を特定できない場合 現在の設定値を確かめる場合"),
    ]
    assert labels.citation_prefix not in section
    # 節の見出しと注記はシステムの体裁（主張の検査の対象にしない）。
    assert grounded.is_structural_line(labels.guide_notes_section)
    assert grounded.is_structural_line(labels.guide_notes_note("合成ガイド"))
    # 窓口と「人へ引き継ぐ場合」の両方があるときだけ出す。
    assert grounded.guide_notice_lines("", "条件") == grounded.guide_notice_lines("窓口 X", " \n") == []


def test_published_old_handoff_template_uses_the_new_default() -> None:
    """公開済みの言語資源に残る旧既定の型は新しい既定に読み替え、利用者が変えた型は残す（#7229）。"""
    from rag_parser_core.language import builtin_pack

    from rag_engine.generation import answer_labels

    pack = builtin_pack()

    def template(value: str) -> str:
        labels = {**pack.sections["answer_labels"], "guide_handoff_template": value}
        return answer_labels._build(replace(pack, sections={**pack.sections, "answer_labels": labels})).guide_handoff_template

    assert template(answer_labels.LEGACY_GUIDE_HANDOFF) == pack.text("answer_labels", "guide_handoff_template")
    assert template("連絡先 {contact}: {conditions}") == "連絡先 {contact}: {conditions}"


def test_plan_carries_the_guide_title_and_notices() -> None:
    plan = GuidePlan.from_payload(
        "guide",
        2,
        [{"id": "a", "title": "入力する", "purpose": "入力する\n値を選ぶ"}],
        title="合成ガイド",
        notices={"contact": "窓口 X", "handoff": "条件 1"},
    )
    assert plan is not None
    assert (plan.title, plan.contact, plan.handoff) == ("合成ガイド", "窓口 X", "条件 1")
    assert (plan.steps[0].title, plan.steps[0].purpose) == ("入力する", "入力する\n値を選ぶ")


def _guide_knowledge() -> RuntimeKnowledgeContext:
    return replace(
        _knowledge(GUIDE),
        guide_step_contracts=(
            {"step_id": "s1", "purpose": "設定 A の値を入力する。", "requirements": []},
            {"step_id": "s2", "purpose": "反映ボタンで確定する。", "requirements": []},
        ),
        guide_title="合成ガイド",
        guide_notices=tuple(grounded.guide_notice_lines("窓口 X", "区分を特定できない場合")),
    )


def _answer_text(knowledge: RuntimeKnowledgeContext) -> str:
    ctx = _ab_context()
    ids = _ids(ctx, knowledge)
    model = FakeModel(
        [
            draft(
                item(ids[STEP_A], "設定画面で設定 A の値を入力します。", STEP_A),
                item(ids[STEP_B], "反映画面で反映ボタンを押して確定します。", STEP_B),
                summary="設定 A を入力して反映します。",
            )
        ],
        [make_audit((0, "supported", "matched", ""), (1, "supported", "matched", ""))],
    )
    return _run(model, ctx, knowledge).response.answer_text


def test_guide_notes_stay_after_the_document_sections() -> None:
    labels = grounded.answer_labels()
    text = _answer_text(_guide_knowledge())

    assert text.count(labels.guide_notes_section) == 1
    assert text.index(labels.guide_notes_section) > text.index("設定画面で設定 A の値を入力します。")


# ---- 資料に無い手順（#7256・D-7256） ------------------------------------------------------------

GUIDE_ONLY_PLAN = GuidePlan.from_payload(
    "guide",
    1,
    [
        {"id": "s1", "title": "設定 A を入力する"},
        {
            "id": "s2",
            "title": "窓口に電話する",
            "purpose": "窓口に電話する\n受付番号を控える",
            "required": False,
            "case": "「種別」が「B」のとき",
        },
    ],
    title="合成ガイド",
)


def _guide_only_answer(guide_only_steps: Any, *records: AnswerRecord) -> tuple[AnswerResponse, list[str]]:
    assert GUIDE_ONLY_PLAN is not None
    knowledge = replace(
        _knowledge(GUIDE),
        guide_step_contracts=GUIDE_ONLY_PLAN.step_contracts,
        guide_title=GUIDE_ONLY_PLAN.title,
        guide_step_notes=GUIDE_ONLY_PLAN.step_notes,
    )
    response, _calls, prompts = _run_traced(
        QUESTION,
        context(*records),
        lambda units: {
            "answer_body": f"設定画面で値を入力します。[{units[STEP_A]}]",
            "response_kind": "answered",
            "confidence": "high",
            "guide_only_steps": guide_only_steps,
        },
        runtime_knowledge=knowledge,
    )
    return response, prompts


def test_steps_missing_from_the_documents_are_copied_from_the_guide_without_a_citation() -> None:
    labels = grounded.answer_labels()
    # ガイドに無い id は捨てる。手順の文はモデルに書かせず、業務ガイドから写す。
    response, prompts = _guide_only_answer(["s2", "unknown"], record(0, STEP_A, "設定画面"))
    body, notes = response.answer_text.split("\n\n" + labels.guide_notes_section + "\n\n")
    assert body.startswith("設定画面で値を入力します。") and labels.citation_prefix in body
    assert notes.splitlines() == [
        labels.guide_notes_note("合成ガイド"),
        labels.item_bullet + "「種別」が「B」のとき: 窓口に電話する 受付番号を控える",
    ]
    assert "- guide_only_steps: " in prompts[0]


def test_steps_found_in_the_documents_are_not_repeated_as_guide_notes() -> None:
    response, _prompts = _guide_only_answer([], record(0, STEP_A, "設定画面"))
    assert grounded.answer_labels().guide_notes_section not in response.answer_text


def test_without_any_evidence_every_step_is_shown_as_a_guide_note() -> None:
    response, prompts = _guide_only_answer([])
    notes = response.answer_text.split(grounded.answer_labels().guide_notes_section, 1)[1]
    assert prompts == []
    assert "設定 A を入力する" in notes and "窓口に電話する 受付番号を控える" in notes


def test_when_generation_fails_every_step_is_shown_as_a_guide_note() -> None:
    # 一覧でない値は形式の不合格。再試行も同じなので生成に失敗し、どの手順が資料に無いか分からない。
    response, prompts = _guide_only_answer("s2", record(0, STEP_A, "設定画面"))
    notes = response.answer_text.split(grounded.answer_labels().guide_notes_section, 1)[1]
    assert len(prompts) > 1 and response.generation_trace["generation_failure"]
    assert "設定 A を入力する" in notes and "窓口に電話する 受付番号を控える" in notes


def test_only_answers_with_a_guide_ask_for_guide_only_steps() -> None:
    guided, plain = (grounded.generation_output_model(QUESTION, guided=value).model_json_schema()["properties"] for value in (True, False))
    assert set(guided) - set(plain) == {"guide_only_steps"}
