"""検索命中と独立したガイドの必須範囲を実行入力まで保持する。実I/Oは0。"""

from pathlib import Path

from rag_engine.generation import answering
from rag_engine.generation.guide_authority import authoritative_guide_inputs
from rag_engine.knowledge.runtime_knowledge import RuntimeKnowledgeContext
from rag_engine.retrieval.guide_steps import GuidePlan, GuideStep
from tests.test_guide_steps import context

QUESTION = "設定の方法は？"


def plan() -> GuidePlan:
    return GuidePlan(
        guide_id="synthetic-guide",
        revision=3,
        steps=(
            GuideStep(step_id="open", title="画面を開く"),
            GuideStep(step_id="change", title="内容を変更する", purpose="内容を変更する\n対象を選んで変更を確定する"),
            GuideStep(step_id="conditional", title="条件付きの確認", required=False),
        ),
    )


def test_scope_keeps_all_steps_and_their_text_without_claiming_support() -> None:
    rows = plan().task_scope
    assert [row["step_id"] for row in rows] == ["open", "change", "conditional"]
    assert [row["required"] for row in rows] == [True, True, False]
    # 手順の全文は要件だけに入れる（全文が題名と同じなら空なので題名）。
    assert "対象を選んで" not in str(rows)
    contracts = plan().step_contracts
    assert contracts[0]["requirements"] == [{"id": "open:0", "text": "画面を開く", "kind": "completion"}]
    assert contracts[1]["requirements"] == [{"id": "change:0", "text": "内容を変更する\n対象を選んで変更を確定する", "kind": "completion"}]
    empty = GuidePlan(guide_id="empty", revision=1, steps=(GuideStep(step_id="empty", title=""),))
    assert empty.step_contracts[0]["requirements"] == []
    assert all(row["guide_id"] == "synthetic-guide" and row["revision"] == 3 for row in rows)
    assert not any("support" in row or "evidence_ids" in row for row in rows)


def test_scope_reaches_generation_without_any_material_association() -> None:
    runtime = RuntimeKnowledgeContext(
        original_question=QUESTION, expanded_question=QUESTION, path=Path("synthetic.json"), guide_task_scope=plan().task_scope
    )
    assert not runtime.has_matches
    prompt = answering._grounded_prompt(QUESTION, [], context(), (), None, runtime, template="{{question}}\n{{answer_context}}")
    assert '"guide_id": "synthetic-guide"' in prompt
    assert '"step_id": "conditional"' in prompt
    assert '"required": false' in prompt


def test_generation_keeps_the_contract_of_every_step_in_the_scope() -> None:
    contracts = plan().step_contracts
    assert authoritative_guide_inputs(plan().task_scope, (), contracts)[2] == contracts
    # 要件の無い手順も落とさない。
    assert authoritative_guide_inputs(plan().task_scope, (), ())[2][0] == {"step_id": "open", "requirements": []}
