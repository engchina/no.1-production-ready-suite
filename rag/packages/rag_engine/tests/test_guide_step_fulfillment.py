"""業務ガイドの手順ごとの充足（#2491）を、合成の資料と決定論の LLM の差し替えで確かめる。

手順 A → B のガイドで、手順 B の根拠を回答の材料に取れているのに、B の説明が「参考情報」（原文のみ提示）に
留まった回答を、全手順を充足したとして確定しない。根拠が材料にあれば B を対象に作り直し、直らなければ
本文の不足と回答の構造の要求（`guide:<手順 id>`）に示す。
"""

import unittest
from collections.abc import Callable
from dataclasses import replace
from pathlib import Path

from rag_engine.config import get_settings
from rag_engine.dependencies import AnswerDependencies, bind_dependencies
from rag_engine.generation.answer_models import AnswerContext, AnswerRecord, AnswerResponse, GroundedAnswer
from rag_engine.generation.answering import _grounded_spans, synthesize_grounded_answer
from rag_engine.knowledge.runtime_knowledge import RuntimeKnowledgeContext
from rag_engine.retrieval.guide_steps import GuidePlan
from tests.test_grounded_answer import FakeModel, context, record

QUESTION = "設定 A を変更する手順を教えてください"
STEP_A = "設定画面で設定 A の値を入力します。"
STEP_B = "入力したあとは、反映画面で反映ボタンを押して変更を確定します。"


def _record(index: int, text: str, function: str, uid: str) -> AnswerRecord:
    return replace(record(index, text, function, page=10 + index, source="操作説明.pdf"), chunk_uid=uid)


def _context(*records: AnswerRecord) -> AnswerContext:
    return context(*records)


def _knowledge(
    guide_steps: tuple[tuple[str, str, tuple[str, ...]], ...],
    optional: tuple[str, ...] = (),
) -> RuntimeKnowledgeContext:
    return RuntimeKnowledgeContext(
        original_question=QUESTION,
        expanded_question=QUESTION,
        path=Path("rk.json"),
        guide_steps=guide_steps,
        guide_optional_steps=tuple(optional),
    )


def _run(model: Callable[..., object], ctx: AnswerContext, knowledge: RuntimeKnowledgeContext, question: str = QUESTION) -> GroundedAnswer:
    def unused(*a: object, **k: object) -> object:
        return (_ for _ in ()).throw(AssertionError("unexpected I/O"))

    with bind_dependencies(AnswerDependencies(unused, unused, model, unused, unused)):
        return synthesize_grounded_answer(question, ctx, get_settings(), image_prompt_mode="text_only", runtime_knowledge=knowledge)


def _ids(ctx: AnswerContext, knowledge: RuntimeKnowledgeContext, question: str = QUESTION) -> dict[str, str]:
    return {span["text"]: span["evidence_id"] for span in _grounded_spans(question, ctx, (), knowledge)}


def _drafts(model: FakeModel) -> list[str]:
    return [prompt for name, prompt in model.prompts if name.endswith("GroundedDraftWire")]


def _requests(response: AnswerResponse) -> dict[str, str]:
    return {entry["id"]: entry["status"] for entry in response.envelope["requests"]}


GUIDE = (("s1", "設定 A を入力する", ("run:a",)), ("s2", "反映ボタンで確定する", ("run:b",)))


def _ab_context() -> AnswerContext:
    return _context(_record(0, STEP_A, "設定画面", "run:a"), _record(1, STEP_B, "反映画面", "run:b"))


class GuidePlanRequiredTest(unittest.TestCase):
    def test_required_flag_from_payload(self) -> None:
        plan = GuidePlan.from_payload(
            "g",
            1,
            [{"id": "s1", "title": "A"}, {"id": "s2", "title": "B", "required": False}, {"id": "s3", "title": "C", "required": True}],
        )
        assert plan is not None
        self.assertEqual([step.required for step in plan.steps], [True, False, True])
        self.assertEqual(plan.optional_step_ids, ("s2",))


if __name__ == "__main__":
    unittest.main()
