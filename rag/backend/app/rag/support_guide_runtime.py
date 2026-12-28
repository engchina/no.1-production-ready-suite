"""業務ガイドを回答に使う（#1238・#7229）。

使うガイドと、質問に書かれた確認の答えはモデルが読む（``support_guide_select``）。ここでは、その結果から
回答の進め方と、回答の材料に渡す手順を決める（モデルは呼ばない）。

- answer: 手順を選ぶのに要る確認がそろっている（確認の無いガイドを含む）。手順に沿って答える。
- clarify: 分からない確認を利用者に尋ねる（検索・MCP は回答を作らずに確認の質問を返す）。
- branch: 利用者が確認を飛ばした。場合ごとに分けて答える。

手順の「この場合だけ」（``cases``）が答えと合わない手順は、回答の材料から外す。手順は
runtime knowledge のルール（`pinned` で必ず使う）として渡し、手順ごとの検索にも使う。
"""

from __future__ import annotations

from collections.abc import Iterable, Mapping
from dataclasses import dataclass, field
from typing import Any, Literal

from rag_engine.generation.answer_envelope import ENVELOPE_SCHEMA_VERSION
from rag_engine.knowledge.runtime_knowledge import PINNED_RULE_TAG, SUPPORT_GUIDE_RULE_TAG

from app.schemas.support_guide import (
    SupportGuideContent,
    SupportGuideOption,
    SupportGuideQuestion,
    SupportGuideStep,
)

GuideDecision = Literal["answer", "branch", "clarify"]
# (guide_id, 公開の版, 内容)。
GuideTriple = tuple[str, int, SupportGuideContent]
# 公開の業務ガイドを読めなかった・使うガイドを選べなかったとき、回答の診断に残す key（ガイドを
# 使わずに回答は続ける。#1278）。
GUIDE_LOAD_FAILED_KEY = "guide_load_failed"
# 回答の診断の、業務ガイドの手順ごとの検索の記録の key（回答エンジンが置き、業務ガイドの記録へ
# 移す。#2395）。
GUIDE_STEP_RETRIEVAL_KEY = "guide_step_retrieval"
# 確認の id（``guide:<guide_id>:<question_id>``）の接頭辞。MCP・回答の記録で同じ。
GUIDE_CLARIFICATION_PREFIX = "guide:"
_STEP_TITLE_CHARS = 200


def condition_id(guide_id: str, question_id: str) -> str:
    return f"{GUIDE_CLARIFICATION_PREFIX}{guide_id}:{question_id}"


@dataclass(frozen=True)
class GuideAnswer:
    """確認の答え。source は user=利用者が答えた / question=質問の文に書いてあった。"""

    option: SupportGuideOption
    source: Literal["user", "question"]


@dataclass(frozen=True)
class GuideMatch:
    """この質問に使う業務ガイドと、分かっている確認の答え（question_id → 答え）。"""

    guide_id: str
    revision: int
    content: SupportGuideContent
    answers: Mapping[str, GuideAnswer] = field(default_factory=dict)
    # 利用者が確認を飛ばした（MCP の skip_clarification）。残った確認は場合ごとに分けて答える。
    interactive: bool = False

    def applies(self, step: SupportGuideStep) -> bool | None:
        """手順を使うか。確認の答えが分からず決まらなければ None。"""
        wanted: dict[str, set[str]] = {}
        for case in step.cases:
            wanted.setdefault(case.question_id, set()).add(case.option_id)
        undecided = False
        for question_id, option_ids in wanted.items():
            answer = self.answers.get(question_id)
            if answer is None:
                undecided = True
            elif answer.option.id not in option_ids:
                return False
        return None if undecided else True

    @property
    def steps(self) -> list[tuple[SupportGuideStep, bool | None]]:
        """回答に使う手順（答えと合わない手順を除く）と、使うと決まっているか。"""
        return [
            (step, applies)
            for step in self.content.steps
            if (applies := self.applies(step)) is not False
        ]

    @property
    def unknown(self) -> list[SupportGuideQuestion]:
        """分かっていない確認。答えても使う手順が変わらなくなった確認は尋ねない。"""
        used = {case.question_id for step in self.content.steps for case in step.cases}
        open_ids = {case.question_id for step, _ in self.steps for case in step.cases}
        return [
            question
            for question in self.content.questions
            if question.id not in self.answers
            and (question.id in open_ids or question.id not in used)
        ]

    @property
    def decision(self) -> GuideDecision:
        if not self.unknown:
            return "answer"
        return "branch" if self.interactive else "clarify"

    def summary(self) -> dict[str, Any]:
        """回答の記録・診断・MCP に残す要約。"""
        questions = {question.id: question for question in self.content.questions}
        return {
            "guide_id": self.guide_id,
            "revision": self.revision,
            "title": self.content.title,
            "decision": self.decision,
            "known_conditions": [
                {
                    "id": condition_id(self.guide_id, question_id),
                    "label": questions[question_id].question,
                    "value": answer.option.label,
                    "source": answer.source,
                }
                for question_id, answer in self.answers.items()
            ],
            "unknown_conditions": [
                {"id": condition_id(self.guide_id, question.id), "label": question.question}
                for question in self.unknown
            ],
        }


def step_title(step: SupportGuideStep) -> str:
    """手順の表示名（内容の最初の行）。手順ごとの検索文にも使う。"""
    return next(line.strip() for line in step.instruction.splitlines() if line.strip())[
        :_STEP_TITLE_CHARS
    ]


def _case_text(content: SupportGuideContent, step: SupportGuideStep) -> str:
    parts = []
    for question in content.questions:
        wanted = {case.option_id for case in step.cases if case.question_id == question.id}
        labels = [option.label for option in question.options if option.id in wanted]
        if labels:
            parts.append(f"「{question.question}」が「{'」か「'.join(labels)}」")
    return "、".join(parts)


def guide_rule(match: GuideMatch) -> dict[str, Any]:
    """業務ガイドを runtime knowledge のルール（pinned）にする。"""
    content = match.content
    lines = [f"業務ガイド「{content.title}」（版 {match.revision}）に沿って答える。"]
    questions = {question.id: question.question for question in content.questions}
    known = [(questions[key], answer.option.label) for key, answer in match.answers.items()]
    if known:
        lines.append("分かっている条件: " + "、".join(f"{q}={a}" for q, a in known))
        # 合わない手順は外してある。資料にある別の場合の記載を混ぜないようにする（#1238）。
        lines.append(
            "資料にある、"
            + "、".join(f"「{q}」が「{a}」以外の場合" for q, a in known)
            + "に限った手順・注意は答えに含めない。"
        )
    if match.unknown:
        lines.append(
            "分かっていない条件（断定せず、場合ごとに分けて示す）: "
            + "、".join(
                f"{question.question}（{'／'.join(o.label for o in question.options)}）"
                for question in match.unknown
            )
        )
    for number, (step, applies) in enumerate(match.steps, start=1):
        case = f"（{_case_text(content, step)}のときだけ）" if applies is None else ""
        # 手順の id は、回答の材料の「手順ごとの根拠」（#2395）と対応させる印。
        lines.append(f"手順 {number}（{step.id}）{case}. {step.instruction}")
    if content.handoff:
        lines.append(f"人へ引き継ぐ場合: {content.handoff}")
    lines.append("案内した操作が実際に終わったとは書かない。")
    return {
        "id": f"guide-{match.guide_id}",
        "title": content.title,
        "triggers": [],
        "content": "\n".join(lines),
        "source": f"業務ガイド {match.guide_id}@{match.revision}",
        "tags": [PINNED_RULE_TAG, SUPPORT_GUIDE_RULE_TAG],
        "status": "approved",
    }


def guide_step_plan(match: GuideMatch) -> list[dict[str, Any]]:
    """手順ごとの検索（#2395）と充足の確認に渡す手順。

    資料が空の手順は絞り込みを付けない（プロファイルのナレッジベースのうち、質問した人が見られる資料の
    全体を検索する）。``required`` は、どの場合か決まらない手順だけ False（#2491）。
    """
    plan = []
    for step, applies in match.steps:
        title = step_title(step)
        plan.append(
            {
                "id": step.id,
                "title": title,
                "purpose": step.instruction if step.instruction != title else "",
                "required": applies is True,
                "case": f"{_case_text(match.content, step)}のとき" if applies is None else "",
                "references": [
                    reference.model_dump(
                        include={"document_id", "title", "page_ranges", "sheet_ranges"}
                    )
                    for reference in step.references
                ],
            }
        )
    return plan


def with_guide_rule(payload: Mapping[str, Any] | None, match: GuideMatch) -> dict[str, Any]:
    """用語・同義語の payload に業務ガイドのルールを足した写し。"""
    base = dict(payload or {})
    return {
        "schema_version": base.get("schema_version", 1),
        "terms": list(base.get("terms", [])),
        "rules": [guide_rule(match)],
    }


def clarification_questions(match: GuideMatch) -> list[dict[str, Any]]:
    """分かっていない確認の問いと選択肢（検索・MCP の needs_clarification）。"""
    return [
        {
            "condition_id": condition_id(match.guide_id, question.id),
            "label": question.question,
            "question": question.question,
            "options": [option.label for option in question.options],
        }
        for question in match.unknown
    ]


def short_circuit_answer(match: GuideMatch) -> str:
    """回答を作らずに返す確認の質問。"""
    return "\n".join(
        [
            f"「{match.content.title}」の進め方は場合によって変わるため、次を教えてください。",
            "",
            *(
                f"・{question.question}（{'／'.join(o.label for o in question.options)}）"
                for question in match.unknown
            ),
        ]
    )


def guide_settings(match: GuideMatch, *, contact: str, draft: bool = False) -> dict[str, Any]:
    """回答の工程へ渡す業務ガイドの内容（``Settings.rag_support_guide``）。"""
    return {
        **match.summary(),
        # 下書きで試した回答で、下書きの版を使ったとき（#1288）。
        **({"draft": True} if draft else {}),
        "clarifications": clarification_questions(match),
        "step_plan": guide_step_plan(match),
        # 回答の「業務ガイドの案内」の節（#2792。資料と分けて出す）。
        "notices": {"contact": contact, "handoff": match.content.handoff},
        "short_answer": short_circuit_answer(match) if match.decision == "clarify" else "",
    }


_GUIDE_SUMMARY_KEYS = (
    "guide_id",
    "revision",
    "title",
    "decision",
    "known_conditions",
    "unknown_conditions",
    "draft",
)


def _guide_summary(guide: Mapping[str, Any]) -> dict[str, Any]:
    return {key: guide[key] for key in _GUIDE_SUMMARY_KEYS if key in guide}


def guide_short_circuit_outcome(guide: Mapping[str, Any]) -> Any:
    """確認の質問を、回答（AnswerOutcome）の形にする（引用なし・モデルを呼ばない）。"""
    from app.rag.answer_engine import AnswerOutcome

    summary = _guide_summary(guide)
    envelope = {
        "schema_version": ENVELOPE_SCHEMA_VERSION,
        "outcome": "needs_clarification",
        "requests": [],
        "items": [],
        "conditions": [],
        "gaps": [],
        "confirmations": [],
        # 段落の印・外した段落・回答全体の警告（#2738）。確認は本文の段落を検証しない。
        "reference_materials": [],
        "handoff_reasons": ["clarification"],
        "clarifications": list(guide.get("clarifications") or []),
        "guide": summary,
    }
    return AnswerOutcome(
        answer=str(guide.get("short_answer") or ""),
        citations=[],
        diagnostics={
            "answer_flow": "support_guide",
            "outcome": "needs_clarification",
            "envelope": envelope,
            "guide": summary,
            "needs_human_review": False,
            "insufficient_reason": "",
        },
        context_text="",
    )


def apply_guide_to_diagnostics(diagnostics: dict[str, Any], guide: Mapping[str, Any]) -> None:
    """回答の記録に業務ガイドの版・確認の答えを残す。場合ごとに答えたときは「答えた」を条件付きにする。

    業務ガイドを読めなかった・選べなかったときは ``guide_load_failed`` を残す（ガイドを使わずに
    答えたことを、ガイドが無かったときと区別する。#1278）。
    """
    if guide.get(GUIDE_LOAD_FAILED_KEY):
        diagnostics[GUIDE_LOAD_FAILED_KEY] = True
        return
    summary = _guide_summary(guide)
    # 手順ごとの検索の記録（#2395）は、回答の記録の業務ガイドの記録に置く（回答の構造 envelope
    # には出さない）。
    retrieval = diagnostics.pop(GUIDE_STEP_RETRIEVAL_KEY, None)
    diagnostics["guide"] = (
        {**summary, "step_retrieval": retrieval} if isinstance(retrieval, dict) else summary
    )
    envelope = diagnostics.get("envelope")
    if isinstance(envelope, dict):
        envelope["guide"] = summary
        if guide.get("decision") == "branch" and envelope.get("outcome") == "answered":
            envelope["outcome"] = "conditional"
            diagnostics["outcome"] = "conditional"
            unknown = [str(item.get("label")) for item in guide.get("unknown_conditions") or []]
            envelope["conditions"] = list(
                dict.fromkeys([*envelope.get("conditions", []), *unknown])
            )


# 下書きで試す（#1288）。回答の記録・診断の key と、trace_id の接頭辞（利用者の回答の履歴・
# フィードバック・評価から外すのに使う。uuid の hex 32 字と合わせて 64 字に収まる）。
GUIDE_PREVIEW_KEY = "guide_preview"
GUIDE_PREVIEW_TRACE_PREFIX = "guide-preview-"


@dataclass(frozen=True)
class GuidePreview:
    """公開の版の代わりに、1 回の回答だけに使う下書き（#1288）。公開の版・保存は変えない。"""

    guide_id: str
    draft_revision: int
    content: SupportGuideContent
    published_revision: int | None = None

    def marker(self) -> dict[str, Any]:
        """回答の記録・診断に残す印（どのガイドのどの下書きの版で試したか）。"""
        return {
            "guide_id": self.guide_id,
            "draft_revision": self.draft_revision,
            "published_revision": self.published_revision,
        }


def with_draft(guides: Iterable[GuideTriple], preview: GuidePreview) -> list[GuideTriple]:
    """公開のガイドのうち、試すガイドだけを下書きに置き換えた一覧（未公開なら足す）。

    ほかの公開のガイドと並べて選ばせ、公開したときと同じガイドが選ばれるかを確かめる。
    """
    return [
        *(item for item in guides if item[0] != preview.guide_id),
        (preview.guide_id, preview.draft_revision, preview.content),
    ]


def is_guide_preview_trace(trace_id: str) -> bool:
    """下書きで試した回答の trace_id か。"""
    return trace_id.startswith(GUIDE_PREVIEW_TRACE_PREFIX)


def is_guide_preview_record(diagnostics: object) -> bool:
    """回答の記録の診断が、下書きで試した回答のものか。"""
    return isinstance(diagnostics, Mapping) and bool(diagnostics.get(GUIDE_PREVIEW_KEY))
