"""ジョブの中で行う SQL の生成前の確認（MCP の `nl2sql_query`。#1441・#6030）。

確認（LLM の要件の下書き・答えの反映）は呼び出しの待ち時間（`wait_seconds`）を超えることがある
ので、MCP の入口はジョブを作ってすぐ待ちに入り、worker がここで確認してから SQL を作る。確かめる
項目があれば SQL を作らずにジョブを終え（`needs_clarification` / `unanswerable`）、確認の状態
（`RequirementOutput`）をジョブに残す。`nl2sql_query` と `nl2sql_get_job` はそれを同じ形で返す。

持ち主・業務プロファイルの範囲・終わった確認の続きは、入口がジョブを作る前に確かめる。
"""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass
from types import SimpleNamespace

from fastapi import HTTPException
from pr_backend_core.observability.tracing import ObservedSpan, SpanDisplay, observed_span
from pydantic import BaseModel, Field

from app.features.nl2sql import ontology_router
from app.features.nl2sql.models import (
    AllowedObjects,
    JobCreateRequest,
    JobRequirementOutcome,
    JobRequirementStep,
)
from app.features.nl2sql.ontology_models import (
    QuerySessionStatus,
    RequirementPhase,
)
from app.features.nl2sql.ontology_router import (
    ClarificationAnswerRequest,
    QuerySessionApiCreate,
    QuerySessionData,
    RequirementApplyRequest,
)
from app.features.nl2sql.ontology_service import OntologyNotFoundError, OntologyServiceError
from app.features.nl2sql.sql_requirement import RequirementAiUnavailableError
from app.features.nl2sql.trace_spans import REQUIREMENT_SPAN, REQUIREMENT_STAGE

REQUIREMENT_AI_NOT_CONFIGURED_CODE = "REQUIREMENT_AI_NOT_CONFIGURED"
# この業務プロファイルの範囲では SQL を作れない（SQL の生成前の確認。#1441）。
REQUIREMENT_UNANSWERABLE_CODE = "REQUIREMENT_UNANSWERABLE"
# 変更できない（終了した・実行中の） SQL の生成前の確認の session。
CLOSED_SESSION_STATUSES = frozenset(
    {
        QuerySessionStatus.EXECUTING,
        QuerySessionStatus.DONE,
        QuerySessionStatus.ERROR,
        QuerySessionStatus.CANCELLED,
    }
)
_REQUIREMENT_SKIPPED_MESSAGE = (
    "OCI Enterprise AI が設定されていないため、回答前の確認をせずに SQL を生成しました。"
)
# 業務プロファイルの「曖昧な質問の扱い」が「前提を示して SQL を生成する」（#1839）で、
# 確認せずに作った。
_REQUIREMENT_ASSUMED_MESSAGE = (
    "業務プロファイルの方針（前提を示して SQL を生成する）により、確認せずに SQL を生成しました。"
    "回答では、確かめていない前提（AI の推測）を利用者に示してください。"
)
# 利用者が「確認せずに SQL を生成」を選んだ（`skip_clarification`。#1839）。
_REQUIREMENT_USER_SKIPPED_MESSAGE = (
    "利用者が確認せずに SQL を生成するよう選んだため、確認事項を聞かずに SQL を生成しました。"
    "回答では、確かめていない前提（AI の推測）を利用者に示してください。"
)


class RequirementCandidateOutput(BaseModel):
    id: str
    label: str
    description: str = ""
    # 表・列の物理名（論理名を括弧で添える）。
    refs: str = ""


class RequirementQuestionOutput(BaseModel):
    """利用者に確かめる 1 つの項目（表・列の物理名は refs）。"""

    item_id: str
    section: str = Field(
        description=(
            "SQL のどの部分か（select / from / join / where / period / group_by / order_by / "
            "limit / subquery / other）"
        )
    )
    label: str
    question: str
    reason: str = ""
    answer_kind: str = Field(description="single_select / multi_select / free_text")
    candidates: list[RequirementCandidateOutput] = Field(default_factory=list)
    # AI の今の理解（あれば）。
    value: str = ""
    refs: str = ""


class RequirementOutput(BaseModel):
    """SQL の生成前の確認の状態（#1441）。"""

    session_id: str
    status: str = Field(
        description=(
            "needs_answer / ready / unanswerable / applied / cancelled / skipped"
            "（OCI Enterprise AI が無い構成・業務プロファイルの方針が"
            "「前提を示して SQL を生成する」・skip_clarification で確かめなかった）"
        )
    )
    question: RequirementQuestionOutput | None = None
    remaining_count: int = 0
    answered_count: int = 0
    select_from_clear: bool = False
    minimum_missing: list[str] = Field(default_factory=list)
    # 確かめた要件のまとめと、それを書き直した質問の文（表・列は物理名）。
    summary: str = ""
    clarified_question: str = ""
    sql_skeleton: str = ""
    message: str = ""


def requirement_output(data: QuerySessionData) -> RequirementOutput:
    """SQL の生成前の確認の session を、呼び出し元（Agent）に返す形にする（表・列は物理名）。"""

    session = data.session
    state = data.requirement_state
    draft = session.requirement
    if session.status == QuerySessionStatus.CANCELLED:
        status = "cancelled"
    elif session.requirement_applied_at is not None:
        status = "applied"
    elif state is not None:
        status = state.status.value
    else:
        status = RequirementPhase.UNANSWERABLE.value
    item = state.current_item if state is not None else None
    question = None
    if item is not None and status == RequirementPhase.NEEDS_ANSWER.value:
        question = RequirementQuestionOutput(
            item_id=item.id,
            section=item.section.value,
            label=item.label_ja,
            question=item.question_ja or item.label_ja,
            reason=item.reason_ja,
            answer_kind=item.answer_kind.value,
            candidates=[
                RequirementCandidateOutput(
                    id=candidate.id,
                    label=candidate.label_ja,
                    description=candidate.description_ja,
                    refs=candidate.refs_ja,
                )
                for candidate in item.candidates
            ],
            value=item.value_ja,
            refs=item.refs_ja,
        )
    return RequirementOutput(
        session_id=session.id,
        status=status,
        question=question,
        remaining_count=len(state.unresolved_items) if state is not None else 0,
        answered_count=state.answered_count if state is not None else 0,
        select_from_clear=state.select_from_clear if state is not None else False,
        minimum_missing=list(state.minimum_missing_ja) if state is not None else [],
        summary=state.summary_ja if state is not None else "",
        clarified_question=draft.clarified_question_ja if draft is not None else "",
        sql_skeleton=(state.sql_skeleton if state is not None else "")
        or (draft.sql_skeleton if draft is not None else ""),
        message=state.message_ja if state is not None else "",
    )


def _requirement_ready(data: QuerySessionData) -> bool:
    """SQL の生成に進める（確認の要る項目が無く、SELECT と FROM が明確）か。

    画面は再検査の回数の上限に達したら残った項目を AI に任せて進められるが、MCP（Agent）は
    確認の要るものが無くなるまで 1 問ずつ聞く（#1441）。
    """

    state = data.requirement_state
    return (
        state is not None
        and state.status == RequirementPhase.READY
        and state.select_from_clear
        and not state.unresolved_items
        and state.can_apply
    )


@dataclass(frozen=True)
class RequirementDecision:
    """確認の結果。`job_request` があれば SQL を作り、無ければ `outcome` で終える。"""

    requirement: RequirementOutput
    job_request: JobCreateRequest | None = None
    outcome: JobRequirementOutcome = ""
    error_code: str | None = None
    error_message: str | None = None


def confirm_in_job(
    request: JobCreateRequest,
    *,
    actor_user_uuid: str,
    actor_is_system_admin: bool,
    profile_assumes: bool,
    apply_answer: bool,
    cancellation_check: Callable[[], bool] | None = None,
) -> RequirementDecision:
    """ジョブの中の確認の工程（span）。確認の LLM の呼び出しがこの工程の子になる（#3477）。"""

    step = request.requirement_step or JobRequirementStep()
    with observed_span(
        REQUIREMENT_SPAN,
        attributes={"pr.stage": REQUIREMENT_STAGE},
        display=SpanDisplay(kind=REQUIREMENT_STAGE),
        cancellation_check=cancellation_check,
    ) as trace:
        trace.set_call_input(
            lambda: {
                "question": request.question,
                "profile_id": request.profile_id,
                "row_limit": request.row_limit,
                "requirement_session_id": step.session_id,
                "clarification_answer": step.answer.model_dump(mode="json")
                if step.answer is not None
                else None,
                "skip_clarification": step.skip_clarification,
            }
        )
        try:
            decision = decide_requirement(
                request,
                actor_user_uuid=actor_user_uuid,
                actor_is_system_admin=actor_is_system_admin,
                profile_assumes=profile_assumes,
                apply_answer=apply_answer,
                trace=trace,
            )
        except BaseException as exc:
            error_type = type(exc).__name__
            trace.set_call_output(lambda: {"returned": False, "error_type": error_type})
            raise
        trace.set_call_output(
            lambda: (
                {
                    "next_step": "create_generation_job",
                    "job_request": decision.job_request.model_dump(mode="json"),
                    "requirement": decision.requirement.model_dump(mode="json"),
                }
                if decision.job_request is not None
                else {
                    "next_step": "return_confirmation_result",
                    "result": {
                        "status": decision.outcome,
                        "requirement": decision.requirement.model_dump(mode="json"),
                    },
                }
            )
        )
    return decision


def decide_requirement(
    request: JobCreateRequest,
    *,
    actor_user_uuid: str,
    actor_is_system_admin: bool,
    profile_assumes: bool,
    apply_answer: bool,
    trace: ObservedSpan,
) -> RequirementDecision:
    """確認を始める・続ける（同期。LLM を呼ぶ）。

    `profile_assumes` は業務プロファイルの「曖昧な質問の扱い」が「前提を示して SQL を生成する」
    か（#1839）。

    `apply_answer` が偽（引き継いだ実行）なら答えを反映し直さない。前の実行が反映していれば
    次の項目、していなければ同じ項目を聞き直す（同じ答えで次の項目に答えない）。
    """

    step = request.requirement_step or JobRequirementStep()
    # 確認を終えたジョブの要求（引き継いだ実行は確認し直さない）。
    base = request.model_copy(update={"requirement_step": None})
    skipped_message = (
        _REQUIREMENT_USER_SKIPPED_MESSAGE
        if step.skip_clarification
        else _REQUIREMENT_ASSUMED_MESSAGE
    )

    def skipped(message: str) -> RequirementDecision:
        # 自動の下書きを利用者の確認済み条件へ昇格させない。原質問と Profile の許可範囲で作る。
        trace.set_status("skipped")
        return RequirementDecision(
            requirement=RequirementOutput(session_id="", status="skipped", message=message),
            job_request=base,
        )

    fresh = not step.session_id and step.answer is None
    if fresh and (step.skip_clarification or profile_assumes):
        return skipped(skipped_message)
    try:
        data = _requirement_step(
            request,
            step,
            actor_user_uuid=actor_user_uuid,
            actor_is_system_admin=actor_is_system_admin,
            apply_answer=apply_answer,
        )
    except RequirementAiUnavailableError as exc:
        if exc.code != REQUIREMENT_AI_NOT_CONFIGURED_CODE or step.session_id:
            raise
        # OCI Enterprise AI を設定していない構成（Select AI だけ・ローカルの決定論）は、
        # SQL の生成前の確認をせずに SQL を作る。確かめていないことを requirement で返す。
        return skipped(_REQUIREMENT_SKIPPED_MESSAGE)
    if data.session.requirement_applied_at is None:
        # 業務プロファイルの方針が「前提を示して SQL を生成する」か、利用者が「確認せずに
        # SQL を生成」を選んだ（skip_clarification）なら聞かない（#1839）。要件を反映できる
        # （確認事項が無い・再検査の上限で残りを AI に任せられる）なら反映し、できないなら
        # 確認を使わずに作る（画面の「確認せずに SQL を生成」と同じ）。
        assume = step.skip_clarification or profile_assumes
        state = data.requirement_state
        if assume and not _requirement_ready(data) and not (state is not None and state.can_apply):
            if data.session.status not in CLOSED_SESSION_STATUSES:
                ontology_router.ontology_runtime.cancel_session(data.session.id)
            return skipped(skipped_message)
        if not _requirement_ready(data) and not assume:
            requirement = requirement_output(data)
            if requirement.question is not None:
                # 確認の要る項目がある: SQL を作らずに 1 問だけ返す。
                return RequirementDecision(requirement=requirement, outcome="needs_clarification")
            # 聞く項目が無いのに SELECT / FROM が決まらない・範囲で答えられない: 閉じて返す。
            if data.session.status not in CLOSED_SESSION_STATUSES:
                ontology_router.ontology_runtime.cancel_session(data.session.id)
            return RequirementDecision(
                requirement=requirement.model_copy(update={"status": "unanswerable"}),
                outcome="unanswerable",
                error_code=REQUIREMENT_UNANSWERABLE_CODE,
                error_message=requirement.message or None,
            )
        data = ontology_router.ontology_runtime.apply_requirement(
            data.session.id,
            RequirementApplyRequest(base_version=data.session.current_intent_version),
        )
    if data.session.requirement is None:  # pragma: no cover - guided の session は必ず下書きを持つ
        raise RuntimeError("回答前の確認の要件がありません。")
    # 確かめた要件（構造化した要件と書き直した質問の文）で job を作る。質問の文は
    # 利用者の質問のままにし、書き直した文は生成にだけ使う（`generation_question`。#1727）。
    job_request = _with_requirement(
        base.model_copy(
            update={
                "question": data.session.original_question,
                "requirement_session_id": data.session.id,
            }
        ),
        SimpleNamespace(user_uuid=actor_user_uuid, is_system_admin=actor_is_system_admin)
        if actor_user_uuid
        else None,
    )
    if job_request.sql_requirement is not None:
        # 確認の LLM の呼び出しはこのジョブの trace の中で数えた（各ターンのジョブが自分の分を
        # 持つ）。session が集めた利用量を足すと二重に数える（#3552 は確認がジョブの外のとき）。
        job_request = job_request.model_copy(
            update={
                "sql_requirement": job_request.sql_requirement.model_copy(update={"usage": None})
            }
        )
    return RequirementDecision(requirement=requirement_output(data), job_request=job_request)


def _with_requirement(req: JobCreateRequest, principal: object) -> JobCreateRequest:
    """回答前の確認で反映した要件を job に入れる（#1439）。

    session を検査し（本人・同じ業務プロファイル・反映済み・同じ質問の文）、構造化した要件を
    `sql_requirement` に、要件で選んだ表を `allowed_objects` の範囲にする。
    """

    try:
        spec = ontology_router.ontology_runtime.applied_requirement_spec(
            req.requirement_session_id or "",
            actor_user_uuid=str(getattr(principal, "user_uuid", "")),
            actor_is_system_admin=principal is None
            or bool(getattr(principal, "is_system_admin", False)),
            profile_id=req.profile_id or "",
            question=req.question,
        )
    except OntologyNotFoundError as exc:
        raise HTTPException(status_code=404, detail=exc.message_ja) from exc
    except OntologyServiceError as exc:
        raise HTTPException(status_code=409, detail=exc.message_ja) from exc
    requested = {name for name in req.allowed_objects.table_names if name.strip()}
    tables = [table for table in spec.tables if not requested or table in requested]
    if not tables:
        raise HTTPException(
            status_code=409,
            detail="回答前の確認で選んだ表が、今回の対象の表に含まれていません。",
        )
    allowed = AllowedObjects(
        table_names=tables,
        columns={
            table: columns
            for table, columns in req.allowed_objects.columns.items()
            if table in tables
        },
        enforce_table_scope=True,
    )
    return req.model_copy(update={"sql_requirement": spec, "allowed_objects": allowed})


def _requirement_step(
    request: JobCreateRequest,
    step: JobRequirementStep,
    *,
    actor_user_uuid: str,
    actor_is_system_admin: bool,
    apply_answer: bool,
) -> QuerySessionData:
    """SQL の生成前の確認を始める・続ける（#1441。SQL はまだ作らない）。"""

    if not step.session_id:
        # 業務プロファイルは呼び出し元が profile_id で明示して選んだ（推薦の確認を省く）。
        return ontology_router.ontology_runtime.create_session(
            QuerySessionApiCreate(
                question=request.question,
                profile_id=request.profile_id or "",
                row_limit=request.row_limit,
            ),
            actor_user_uuid=actor_user_uuid,
            actor_is_system_admin=actor_is_system_admin,
            input_checked=True,
        )
    data = ontology_router.ontology_runtime.get_session(step.session_id)
    if (
        step.answer is None
        or not apply_answer
        or data.session.requirement_applied_at is not None
        or data.session.status in CLOSED_SESSION_STATUSES
    ):
        return data
    answer = step.answer
    return ontology_router.ontology_runtime.answer_clarification(
        data.session.id,
        ClarificationAnswerRequest(
            # 会話は 1 問ずつ進むので、今の版に答える（古い版の上書きは session が防ぐ）。
            base_version=data.session.current_intent_version,
            item_id=answer.item_id,
            selected_candidate_ids=list(dict.fromkeys(answer.selected_candidate_ids)),
            free_text=answer.free_text.strip(),
        ),
        input_checked=True,
    )
