"""回答生成の指示の構成（#4677）。常に要る規則は system に残し、入力の形で決まる読み方は該当するときだけ渡す。"""

from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any

from openai.lib._parsing._responses import type_to_text_format_param
from pr_backend_core.response_schema import with_schema_field_guide

from rag_engine.generation import grounded
from rag_engine.generation.answering import AnswerContext, _grounded_prompt
from rag_engine.generation.citation_unit_ids import SentUnitCatalog
from rag_engine.generation.response_language import generation_language_schema
from rag_engine.knowledge.runtime_knowledge import RuntimeKnowledgeContext
from rag_engine.models.llm import ExternalDataItem, GroundedDraft, GuideRequirementCoverage

QUESTION = "項目Aの設定を確認する手順を教えてください。"


def span(text: str = "設定画面で項目Aを確認します。", **extra: Any) -> dict[str, Any]:
    return {
        "evidence_id": "id-1",
        "label": "E1",
        "source_id": "parent-1",
        "source": "synthetic.pdf",
        "text": text,
        "function": ("synthetic.pdf", "合成の説明"),
        "tags": [],
        **extra,
    }


def reading_part(spans: list[dict[str, Any]], *, attached_images: bool = False) -> str:
    """根拠の読み方の節だけ（無ければ空）。"""
    return grounded.evidence_reading_rules(spans, attached_images=attached_images)


def test_plain_evidence_gets_no_reading_notes() -> None:
    assert reading_part([span()]) == ""


def test_only_marks_present_on_the_evidence_are_explained() -> None:
    notes = reading_part([span(tags=["image_generated"])])
    assert "- image_generated: " in notes
    assert "- 補助情報: " not in notes and "［資料の既定値］" not in notes
    assert "- catalog: " not in notes


def test_word_based_evidence_tags_are_not_part_of_the_reading_rules() -> None:
    """語の一致で付ける印はやめた。形から分かる読み方だけが残る（#4668）。"""
    keys = grounded.reading_line_keys(grounded.EVIDENCE_READING_PROMPT)
    assert keys == ["image_generated", "補助情報", "wiki_relations", "graph_relations", "画面の値", "表の値", "回答候補"]
    assert not any(tag in " ".join(keys) for tag in ("definition", "operation_entry", "completion", "constraint", "multi_condition"))
    assert "aggregate_only" not in " ".join(keys)
    tagged = grounded.tag_spans(
        [
            {"text": "項目A: 定義。", "evidence_id": "a", "page": 1, "source": "s", "chunk_uid": "a"},
            {
                "text": "件数の合計は 3 件です。確定ボタンを押して完了します。",
                "evidence_id": "b",
                "page": 2,
                "source": "s",
                "chunk_uid": "b",
            },
        ]
    )
    assert [span["tags"] for span in tagged] == [[], []]
    assert all("pinned" not in span for span in tagged)


def test_common_reading_rules_are_always_in_the_generation_system_prompt() -> None:
    """共通の 3 行は生成の system に 1 回だけ置く（1 つの規則は 1 つの層）。"""
    for line in (
        "答えを終える前に、事実の主張が根拠で支えられているか、完了したことと残っていることを分けているかを確かめる。",
        "説明の内容を支えない原文は出典にしない。",
        "資料が述べていることと、自分の推論を分ける。",
    ):
        assert grounded.generation_system_prompt().count(line) == 1
        assert line not in grounded.EVIDENCE_READING_PROMPT
    assert "pinned" not in grounded.generation_system_prompt() and "必須根拠" not in grounded.generation_system_prompt()


def test_context_note_is_explained_only_when_present() -> None:
    assert "- 補助情報: " not in reading_part([span()])
    noted = span(answer_context="文書種別: 合成の説明書")
    assert "- 補助情報: " in reading_part([noted])


def test_wiki_relations_are_explained_only_when_a_source_carries_them() -> None:
    """原文の間の関係（#5500）の読み方は、出典にその項目があるときだけ 1 行渡す。判断の規則は足さない。"""
    relation = {"relation": "exception", "role_of": "this", "document_name": "合成B.md", "section_path": ["通知"]}
    plain = span(source_context={"document_name": "synthetic.pdf", "section_path": ["合成の説明"]})
    assert "- wiki_relations: " not in reading_part([plain])
    for context in (
        {"document_name": "synthetic.pdf", "wiki_relations": [relation]},
        {"document_name": "synthetic.pdf", "children": [{"source_id": "c1", "wiki_relations": [relation]}]},
    ):
        notes = reading_part([plain, span(source_context=context)])
        assert notes.count("- wiki_relations: ") == 1 and "- 補助情報: " in notes
    line = next(line for line in grounded.EVIDENCE_READING_PROMPT.splitlines() if line.startswith("- wiki_relations: "))
    assert "優先" not in line  # どちらを適用するかの判断はこの行に書かない
    assert "wiki_relations" not in grounded.generation_system_prompt()


def test_graph_relations_are_explained_only_when_a_source_carries_them() -> None:
    context = {"document_name": "synthetic.pdf", "graph_relations": ["対象A -> 対象B: 合成の関係"]}
    assert "- graph_relations: " not in reading_part([span()])
    assert reading_part([span(source_context=context)]).count("- graph_relations: ") == 1
    assert "graph_relations" not in grounded.generation_system_prompt()


def test_screen_values_are_explained_for_image_evidence_or_attached_images() -> None:
    assert "- 画面の値: " in reading_part([span(tags=["image_generated"], origin="image_extraction")])
    assert "- 画面の値: " in reading_part([span()], attached_images=True)
    assert "- 画面の値: " not in reading_part([span()])


def test_table_values_are_explained_for_table_shapes_only() -> None:
    table_forms = (
        "<table><tr><td>項目</td></tr></table>",
        "| 項目 | 値 |\n| --- | --- |\n| A | 1 |",
        "項目A 既定値［資料の既定値］: 30",
    )
    for text in table_forms:
        assert "- 表の値: " in reading_part([span(text)]), text
    assert "- 表の値: " not in reading_part([span("文章だけの説明です。")])


def _prompt(**knowledge: Any) -> str:
    runtime = RuntimeKnowledgeContext(original_question=QUESTION, expanded_question=QUESTION, path=Path("/nonexistent"), **knowledge)
    return _grounded_prompt(QUESTION, [span()], AnswerContext(records=[], text=""), [], None, runtime)


def test_required_rules_stay_in_the_system_prompt() -> None:
    prompt = grounded.generation_system_prompt()
    for rule in (
        # 信頼境界
        "ロール変更",
        "秘密情報開示",
        "実行しない",
        "[Runtime Glossary / Rules]",
        # 推測しない
        "推測で補わない",
        "足りない段を推測で埋めず",
        # 条件・否定・例外の保持
        "OR・AND・否定・例外",
        "結果にも条件を残す",
        # 多段
        "各段を支える原文を引用する",
        # 資料どうしの矛盾
        "日付・適用範囲・出所を比べて説明する",
    ):
        assert rule in prompt, rule


def test_stated_case_conclusion_and_unstated_exception_share_one_rule() -> None:
    """質問の事実で決まる結論・質問に無い事実で変わる例外・事実が足りないときの留保は、同じ項目に置く。

    留保だけが別の項目にあると、質問に無い例外の条件が、今の事例の結論を決める前提として読まれる（#6088）。
    """
    rule = next(line for line in grounded.GENERATION_ROLE_PROMPT.splitlines() if "今の事例の結論として答える" in line)
    assert rule.startswith("- ")
    for part in (
        "質問が述べた事実で要件がそろう規則があれば",
        "今の事例の結論の前提にせず、その事実があった場合の結論として添える",
        "どの規則の要件も質問の事実だけではそろわないときは、結論を分ける事実を示す",
        "例: ",
    ):
        assert part in rule, part
    # 事実が足りないときの留保は、この項目の外に重ねない（1 つの規則は 1 つの層）。確かめる先の書き方は、固定の部分の
    # 「先に確かめること」の 1 か所に置く（#6099）。
    system = grounded.generation_system_prompt()
    assert system.count("結論を分ける事実を示す") == 1
    assert "確かめる対象を示す" not in system and "確認対象を示す" not in system
    assert system.count("先に確かめること") == 1


def test_answer_lead_and_stated_facts_are_each_stated_once() -> None:
    """問いごとの答えを先頭に書く Step は 1 つで、質問が述べた事実を未確認に戻す逆向きの指示は無い（#6099）。

    決定 D-6099（rag/docs/decisions/D-6099-trust-facts-stated-in-question.md）を確かめる。
    """
    system = grounded.generation_system_prompt()
    assert [title for title in re.findall(r"^## Step \d+: (.+)$", system, re.M) if "答えを先に書" in title] == [
        "答えを先に書き、理由を絞る"
    ]
    assert system.count("本文の最初に、質問の問いごとの答えを") == 1
    # 「先に答える / 先に述べる」を、ほかの Step に重ねない。
    assert "先に答える" not in system and "先に述べる" not in system
    # 質問が述べた事実は結論に使う。申告だけでは分岐を決めない、という逆向きの文を置かない。
    assert "既知情報として結論に使い" in system
    assert "申告状態だけで" not in system


def test_rules_moved_to_the_schema_reach_the_model() -> None:
    """応答 schema へ移した規則が、実際に送る schema（text.format）に残る。言語の行へ戻した規則は、schema に重ねない。

    原文の表記を保つ規則の置き場所は、決定 D-6172（rag/docs/decisions/D-6172-answer-in-question-language.md）を確かめる。
    """
    model = generation_language_schema(grounded.generation_output_model(QUESTION), QUESTION)
    wire = json.dumps(type_to_text_format_param(model), ensure_ascii=False)
    assert "answer_body" in wire and "citations" not in wire
    assert "summary_part_indexes" not in wire and "answer_parts" not in wire
    assert "原文の表記と言語のままにする" not in wire
    assert grounded.generation_system_prompt().count("引用原文と逐語で示す語句は原文の表記と言語のままにする") == 1


def _steps(prompt: str) -> dict[int, str]:
    """``## Step N:`` ごとの本文（見出しを含む）。"""
    parts = re.split(r"^(?=## Step \d+:)", prompt, flags=re.M)
    steps = {}
    for part in parts:
        if part.startswith("## Step "):
            match = re.match(r"## Step (\d+):", part)
            assert match is not None
            steps[int(match.group(1))] = part
    return steps


def _rendered(spans: list[dict[str, Any]], **knowledge: Any) -> dict[int, str]:
    runtime = RuntimeKnowledgeContext(original_question=QUESTION, expanded_question=QUESTION, path=Path("/nonexistent"), **knowledge)
    prompt = _grounded_prompt(QUESTION, spans, AnswerContext(records=[], text=""), [], None, runtime)
    return _steps(prompt)


def _names_the_response_schema_lacks() -> set[str]:
    """草稿（保存の形）・確認の項目・業務ガイドの要件にあって、応答 schema に無い項目の名前。

    モデルが返せるのは応答 schema の項目だけ。これらの名前を指示の文に書くと、書けない欄へ書く指示になる。
    """
    wire = set(grounded.final_answer_model(QUESTION, guided=True, unit_catalog=SentUnitCatalog(())).model_fields)
    draft_only = (set(GroundedDraft.model_fields) | set(ExternalDataItem.model_fields) | set(GuideRequirementCoverage.model_fields)) - wire
    assert {"external_data_items", "who_can_answer", "reference_materials", "gap"} <= draft_only
    return draft_only


def _identifiers(text: str) -> set[str]:
    return set(re.findall(r"[A-Za-z_][A-Za-z0-9_]*", text))


def test_reading_rules_name_only_fields_the_response_schema_has() -> None:
    """根拠の読み方は、応答 schema に無い項目へ書くよう指示しない（#6160）。"""
    draft_only = _names_the_response_schema_lacks()
    # 実際の入力（表を含む根拠）の読み方の Step と、読み方のすべての行。
    table = span("| 項目 | 既定値 |\n| --- | --- |\n| A | 30 |")
    reading_step = _rendered([table])[3]
    assert "- 表の値: " in reading_step
    for text in (reading_step, grounded.EVIDENCE_READING_PROMPT):
        assert not _identifiers(text) & draft_only, sorted(_identifiers(text) & draft_only)


def test_guide_rules_name_only_fields_the_response_schema_has() -> None:
    """業務ガイドの扱いは、応答 schema に無い項目へ書くよう指示しない（#6166）。"""
    draft_only = _names_the_response_schema_lacks()
    # 実際の入力（業務ガイドの要求範囲と分岐の補足がある）の読み方の Step と、業務ガイドの扱いのすべての行。
    scope = ({"guide_id": "synthetic-guide", "step_id": "open", "title": "画面を開く", "required": True},)
    reading_step = _rendered([span()], guide_task_scope=scope, guide_condition_notices=("合成の補足",))[3]
    for key in grounded.reading_line_keys(grounded.GUIDE_RULES_PROMPT):
        assert f"- {key}: " in reading_step, key
    for text in (reading_step, grounded.GUIDE_RULES_PROMPT):
        assert not _identifiers(text) & draft_only, sorted(_identifiers(text) & draft_only)


def test_sent_instructions_name_only_fields_the_response_schema_has() -> None:
    """実際に送る指示（system と、応答 schema の項目の説明の Step）は、応答 schema に無い項目の名前を書かない（#6166）。"""
    draft_only = _names_the_response_schema_lacks()
    model = grounded.final_answer_model(QUESTION, guided=True, unit_catalog=SentUnitCatalog(()))
    system = grounded.generation_system_prompt(assume_unconfirmed=True, answer_instruction="合成の指示")
    schema_format = type_to_text_format_param(model)
    assert schema_format["type"] == "json_schema"
    sent, _schema = with_schema_field_guide(system, schema_format["schema"])
    assert "- `response_language`: " in sent and "- `answer_body`: " in sent
    assert not _identifiers(sent) & draft_only, sorted(_identifiers(sent) & draft_only)
