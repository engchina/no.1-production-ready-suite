"""質問に使う業務ガイドと、質問に書かれた確認の答えを、1 回のモデルの呼び出しで決める（#7229）。

モデルは番号だけを返し、コードはその番号のガイド・選択肢があることを確かめる。公開したガイドが無ければ
呼ばない。呼び出しに失敗したら、ガイドを使わずに回答を続ける。
"""

from __future__ import annotations

import json
import logging
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, replace
from typing import Any, Literal

from pr_backend_core.observability.model_purpose import async_call_with_model_purpose
from pydantic import BaseModel, ConfigDict, Field
from rag_engine.resources.runtime import resolve_prompt

from app.clients.oci_enterprise_ai import OciEnterpriseAiClient
from app.config import Settings
from app.rag.support_guide_runtime import (
    GuideAnswer,
    GuideMatch,
    GuideTriple,
    condition_id,
)
from app.schemas.support_guide import text_key

logger = logging.getLogger(__name__)

GUIDE_SELECTION_SYSTEM_PROMPT = (
    "## Step 1: 合う業務ガイドを選ぶ\n"
    "質問（question）で利用者がいま知りたいこと・したいことが、when_to_use に書かれた場合に当たる"
    "ガイドを guides から 1 件選びます。\n"
    "- 話題や語が同じだけで、知りたいことが違うガイドは選びません。\n"
    "- 複数が当たるときは、知りたいことを最も具体的に扱うガイドを選びます。\n"
    "- confirmations は、利用者がそのガイドの確認に答えた文です。"
    "前の別の質問への答えのこともあるので、いまの質問に当たらないガイドは選びません。\n"
    "- 当たるガイドが無ければ、選びません。\n\n"
    "## Step 2: 確認の答えを読む\n"
    "選んだガイドの questions のうち、question か、そのガイドの confirmations に答えが書かれている"
    "ものだけに答えます。\n"
    "- 言い換えや具体的な対象の指定も、選択肢の意味に当たれば、その選択肢とします。\n"
    "- 書かれていない、複数の選択肢に当たる、仮定や否定だけの場合は、推測せず未回答にします。\n"
)


class _Output(BaseModel):
    model_config = ConfigDict(extra="forbid")


class SelectedAnswer(_Output):
    question_number: int = Field(description="選んだガイドの questions の number。")
    option_number: int = Field(description="答えに当たる options の number。未回答なら 0。")


class GuideSelection(_Output):
    guide_number: int = Field(description="選んだガイドの number。当たるガイドが無ければ 0。")
    answers: list[SelectedAnswer] = Field(description="答えが書かれている確認。無ければ空。")


@dataclass(frozen=True)
class SelectedGuide:
    """選んだ結果。``failed`` は、モデルの呼び出しに失敗して選べなかったとき。"""

    match: GuideMatch | None = None
    failed: bool = False

    def claims(self) -> dict[str, Any]:
        """確認の前に選んだ結果を送信へ渡す形（質問の token に署名して入れる）。"""
        if self.match is None:
            return {"guide_id": ""}
        return {
            "guide_id": self.match.guide_id,
            "revision": self.match.revision,
            "answers": {
                key: [answer.option.id, answer.source] for key, answer in self.match.answers.items()
            },
        }


def guide_client(settings: Settings) -> OciEnterpriseAiClient:
    return OciEnterpriseAiClient(settings=settings)


def _guide_payload(number: int, content: Any) -> dict[str, Any]:
    return {
        "number": number,
        "title": content.title,
        "when_to_use": content.when_to_use,
        "questions": [
            {
                "number": question_number,
                "question": question.question,
                "options": [
                    {"number": option_number, "label": option.label}
                    for option_number, option in enumerate(question.options, start=1)
                ],
            }
            for question_number, question in enumerate(content.questions, start=1)
        ],
    }


def _provided(
    guide: GuideTriple, provided: Mapping[str, str]
) -> tuple[dict[str, GuideAnswer], dict[str, str]]:
    """渡された確認の答えのうち、選択肢そのもの（question_id → 答え）と、読み取りが要る文。"""
    guide_id, _, content = guide
    exact: dict[str, GuideAnswer] = {}
    free: dict[str, str] = {}
    for question in content.questions:
        text = provided.get(condition_id(guide_id, question.id), "").strip()
        if not text:
            continue
        option = next((o for o in question.options if text_key(o.label) == text_key(text)), None)
        if option is None:
            free[question.id] = text
        else:
            exact[question.id] = GuideAnswer(option, "user")
    return exact, free


async def select_guide(
    guides: Sequence[GuideTriple],
    text: str,
    provided: Mapping[str, str],
    settings: Settings,
    *,
    interactive: bool = False,
    just_answered: bool = False,
) -> SelectedGuide:
    """質問に使う業務ガイドを選ぶ。

    ``provided`` は確認の id → 答え。``just_answered``（チャットで確認に答えた直後）なら、
    その確認を出したガイドを使い続ける。MCP などでは前の質問の答えの
    こともあるので、ガイドは質問で選び直す。
    """
    answered = {guide[0]: _provided(guide, provided) for guide in guides}
    pinned = next((g for g in guides if just_answered and any(answered[g[0]])), None)
    candidates = [pinned] if pinned is not None else list(guides)
    if not candidates:
        return SelectedGuide()
    base: GuideMatch | None = None
    if pinned is not None:
        base = GuideMatch(*pinned, answers=answered[pinned[0]][0], interactive=interactive)
        if not base.unknown:
            return SelectedGuide(base)
    # ponytail: 公開のガイドを全部 1 回の入力に並べる。数百件で入力が大きすぎるようになったら、
    # 先に検索で絞る。
    context = json.dumps(
        {
            "question": text,
            "confirmations": [
                {
                    "guide_number": number,
                    "question": question.question,
                    "answer": provided[condition_id(guide_id, question.id)].strip(),
                }
                for number, (guide_id, _, content) in enumerate(candidates, start=1)
                for question in content.questions
                if any(question.id in answers for answers in answered[guide_id])
            ],
            "guides": [
                _guide_payload(number, content)
                for number, (_, _, content) in enumerate(candidates, start=1)
            ],
        },
        ensure_ascii=False,
    )
    try:
        raw = await async_call_with_model_purpose(
            "guide.select",
            guide_client(settings).generate,
            "",
            context,
            instruction="質問に使う業務ガイドを選び、確認の答えを読み取ってください。",
            system_prompt=resolve_prompt(
                "support_guide_select.system", GUIDE_SELECTION_SYSTEM_PROMPT
            ),
            response_schema=GuideSelection.model_json_schema(),
            response_schema_name="support_guide_selection",
        )
        output = GuideSelection.model_validate_json(raw)
    except Exception:  # 業務ガイドは補助。選べなくても回答は続ける。質問は記録しない。
        logger.warning("support guide selection failed")
        return SelectedGuide(base, failed=base is None)
    if pinned is None and not 1 <= output.guide_number <= len(candidates):
        return SelectedGuide()
    guide_id, revision, content = pinned or candidates[output.guide_number - 1]
    exact, free = answered[guide_id]
    answers: dict[str, GuideAnswer] = {}
    for item in output.answers:
        if not 1 <= item.question_number <= len(content.questions):
            continue
        question = content.questions[item.question_number - 1]
        if 1 <= item.option_number <= len(question.options):
            source: Literal["user", "question"] = "user" if question.id in free else "question"
            answers[question.id] = GuideAnswer(question.options[item.option_number - 1], source)
    return SelectedGuide(GuideMatch(guide_id, revision, content, {**answers, **exact}, interactive))


def restore_guide(
    guides: Sequence[GuideTriple],
    claims: Mapping[str, Any],
    provided: Mapping[str, str],
    *,
    interactive: bool,
) -> SelectedGuide | None:
    """確認の前に選んだ結果（``SelectedGuide.claims``）に、確認の答えを足す（モデルを呼び直さない）。

    その後にガイドの公開の版が変わった・答えが自由入力で読み取りが要るなら None（選び直す）。
    """
    guide_id = claims.get("guide_id")
    if not guide_id:
        return SelectedGuide()
    guide = next((g for g in guides if g[0] == guide_id and g[1] == claims.get("revision")), None)
    if guide is None:
        return None
    exact, free = _provided(guide, provided)
    if free:
        return None
    match = GuideMatch(*guide, interactive=interactive)
    options = {q.id: {o.id: o for o in q.options} for q in match.content.questions}
    answers = {
        key: GuideAnswer(options[key][option_id], source)
        for key, (option_id, source) in claims.get("answers", {}).items()
    }
    return SelectedGuide(replace(match, answers={**answers, **exact}))
