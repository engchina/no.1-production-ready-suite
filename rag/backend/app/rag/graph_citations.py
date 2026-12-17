"""検索・回答プロファイル内の原文を起点に、明示された参照だけを返す。"""

from typing import Annotated, Literal

from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field, StringConstraints

from app.clients.graph_authorized import get_profile_scope
from app.clients.oracle import OracleClient, OracleConnectionProtocol
from app.config import get_settings
from app.rag import graph_citation_plan, graph_citation_scope
from app.rag.graph_references import ReferenceInput
from app.rag.input_guardrail import check_question_text

_Key = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=128, pattern=r"^[^,]+$")
]


class ManualCitation(ReferenceInput):
    kb_ids: list[_Key] | None = Field(default=None, min_length=1, max_length=200)


class CitationQuestion(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    profile_id: str = Field(min_length=1, max_length=128)
    kb_ids: list[_Key] | None = Field(default=None, min_length=1, max_length=200)
    question: str = Field(min_length=1, max_length=4096)
    confirm_cost: bool = Field(strict=True)


class CitationResult(graph_citation_scope.CitationPreview):
    strategy: Literal["manual", "select_ai"]


def _snapshot(
    conn: OracleConnectionProtocol, request: ManualCitation | CitationQuestion
) -> tuple[list[str], tuple[graph_citation_scope.Candidate, ...]]:
    allowed = get_profile_scope(conn, request.profile_id)
    keys = sorted(allowed if request.kb_ids is None else set(request.kb_ids))
    if not keys or any(key not in allowed or "," in key for key in keys):
        raise KeyError
    return keys, graph_citation_scope.catalog(conn, keys)


async def citations(request: ManualCitation | CitationQuestion) -> CitationResult:
    settings = get_settings()
    if isinstance(request, CitationQuestion) and (
        not request.confirm_cost
        or not settings.graph_citation_policy_json
        or settings.graph_select_ai_hourly_calls <= 0
    ):
        raise HTTPException(422, "Select AI の設定と料金の確認が必要です。")
    db = OracleClient()
    try:
        keys, candidates = await db._run_transaction(lambda conn: _snapshot(conn, request))
        if not candidates:
            raise KeyError

        def current(conn: OracleConnectionProtocol) -> bool:
            return _snapshot(conn, request) == (keys, candidates)

        if isinstance(request, CitationQuestion):
            checked = await check_question_text(request.question, settings)
            if checked.backend_degraded:
                raise HTTPException(503, "質問の安全チェックを完了できませんでした。")
            if not checked.allowed or not checked.sanitized_text.strip():
                raise HTTPException(422, "質問の内容を確認してください。")
            index = await graph_citation_plan.choose(
                request.profile_id,
                keys,
                checked.sanitized_text,
                [c.heading for c in candidates],
                still_current=current,
            )
            if index is None or not 0 <= index < len(candidates):
                raise HTTPException(422, "参照の起点を決定できません。原文を選択してください。")
            candidate = candidates[index]
            if not await db._run_transaction(current):
                raise KeyError
        else:
            candidate = graph_citation_scope.manual(candidates, request.kb_id, request.source_id)
        preview = await graph_citation_scope.walk(request.profile_id, keys, candidate)
        if not await db._run_transaction(current):
            raise KeyError
        return CitationResult(
            strategy="manual" if isinstance(request, ManualCitation) else "select_ai",
            **preview.model_dump(),
        )
    except KeyError as exc:
        raise HTTPException(404, "対象が見つかりません。") from exc
