"""実行の詳細の API（RAG 検索・Wiki 検索・Graph 検索。#1890・#6128）。

見え方は #1889・#1954 の規則（system_admin は全員の実行。それ以外は自分が実行した実行だけ）で、
Oracle の SQL の条件で絞る（`RunHistoryStore`）。範囲の外の実行は 404。一覧は 3 製品で共有する
実行履歴（`/api/run-history`。#7353）が返す。
"""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, HTTPException, Query
from pr_backend_core.observability.failure_diagnosis import read_failure_diagnosis
from pr_backend_core.observability.model_usage import parse_run_usage, run_usage_summary_fields
from pr_backend_core.observability.trace_bodies import BodyPage
from pr_backend_core.observability.trace_body_reader import CallBodySlot
from starlette.concurrency import run_in_threadpool

from app.api.routes.search import _stored_citation_rows
from app.clients.oracle import OracleClient
from app.clients.oracle_run_history import RunHistoryStore
from app.rag.personal_documents import PERSONAL_DOCUMENTS_KEY
from app.rag.request_context import current_audit_request_context
from app.rag.saved_evidence import withhold_saved_answer
from app.rag.trace_bodies import read_saved_trace_body
from app.rag.trace_store import TraceSnapshot, run_trace_snapshot, saved_run_trace
from app.schemas.common import ApiResponse
from app.schemas.history import RunDetail, RunSearchConditions, RunWikiSearch
from app.schemas.knowledge_base import KnowledgeBaseRef
from app.schemas.search import RetrievedChunk
from app.security.user_names import user_display_names

router = APIRouter()

RUN_NOT_FOUND_MESSAGE = (
    "実行が見つかりません。保持期間を過ぎて削除されたか、表示する権限がありません。"
)


async def _run_fields(row: dict[str, Any]) -> dict[str, Any]:
    """Oracle の行を詳細の項目にする（利用者の hash・UUID は返さない）。"""
    caller = current_audit_request_context().user_id_hash
    user_uuid = row.get("user_uuid")
    names = await run_in_threadpool(user_display_names, [str(user_uuid)]) if user_uuid else {}
    review = row.get("needs_human_review")
    return {
        **{
            key: value
            for key, value in row.items()
            if key not in {"user_id_hash", "user_uuid"} and not key.endswith("_json")
        },
        "answer_generated": bool(row.get("answer_generated")),
        "needs_human_review": None if review is None else bool(review),
        "executed_by_me": caller is not None and row.get("user_id_hash") == caller,
        # 実行した人の表示名は、見る人を問わず返す（#1954）。引けない利用者は空文字。
        "executor_display_name": names.get(str(user_uuid), "") if user_uuid else "",
    }


@router.get("/runs/{run_id}", response_model=ApiResponse[RunDetail])
async def get_run(run_id: str) -> ApiResponse[RunDetail]:
    """実行 1 件（質問の全文・回答・根拠・処理の段と時間・フィードバック）。"""
    oracle = OracleClient()
    store = RunHistoryStore(oracle)
    row = await store.get_run(run_id)
    if row is None:
        raise HTTPException(status_code=404, detail=RUN_NOT_FOUND_MESSAGE)
    raw_stages = row.get("stages_json")
    stages: dict[str, Any] = raw_stages if isinstance(raw_stages, dict) else {}
    detail: dict[str, Any] = {
        **await _run_fields(row),
        "error_code": _text_or_none(stages.get("error_code")),
        "failure_diagnosis": read_failure_diagnosis(stages.get("failure_diagnosis")),
        "storage_failures": [
            item for item in stages.get("storage_failures") or [] if isinstance(item, dict)
        ],
        "citations": _citations(row.get("citations_json")),
        "search_conditions": (
            _search_conditions(stages.get("conditions")) if row.get("surface") == "search" else None
        ),
        "personal_documents": stages.get(PERSONAL_DOCUMENTS_KEY) is True,
        "usage": parse_run_usage(stages.get("usage")),
        "graph_proof_available": row.get("surface") == "graph" and bool(stages.get("graph_proof")),
        "graph_search": stages.get("conditions") if row.get("surface") == "graph" else None,
        "graph_diagnostics": (
            stages["conditions"].get("diagnostics")
            if row.get("surface") == "graph"
            and current_audit_request_context().all_users_visible
            and isinstance(stages.get("conditions"), dict)
            else None
        ),
        "wiki_search": (
            _wiki_search(stages.get("conditions")) if row.get("surface") == "wiki" else None
        ),
    }
    detail["total_tokens"], detail["usage_measurement"] = run_usage_summary_fields(detail["usage"])
    detail["models"] = (detail["usage"].models if detail["usage"] is not None else None) or (
        [row["model_id"]] if row.get("model_id") else []
    )
    if detail["answer_generated"]:
        # 回答・引用・診断は回答の記録が正本（保持期間で消えていれば出さない）。
        record = await oracle.get_answer_record(run_id)
        if record is not None:
            detail["answer"] = record.get("answer")
            detail["answer_available"] = True
            detail["answer_notice"] = record.get("answer_notice") or None
            detail["citations"] = _citations(_stored_citation_rows(record.get("citations_json")))
            diagnostics = record.get("diagnostics_json")
            detail["answer_diagnostics"] = diagnostics if isinstance(diagnostics, dict) else None
    # 保存した根拠と診断は、見る人の今の権限で確かめ直す（見られない根拠は数だけ。#3252）。
    (
        detail["citations"],
        detail["withheld_evidence_count"],
        detail["answer_diagnostics"],
    ) = await withhold_saved_answer(oracle, detail["citations"], detail.get("answer_diagnostics"))
    detail["feedback"] = await store.list_run_feedback(run_id)
    return ApiResponse(data=RunDetail.model_validate(detail))


@router.get("/runs/{run_id}/trace", response_model=ApiResponse[TraceSnapshot])
async def get_run_trace(run_id: str) -> ApiResponse[TraceSnapshot]:
    """実行の処理の経過（共通の span の表の snapshot。#3226）。

    実行の詳細と同じ見え方で実行を開き（範囲の外は 404）、その実行の trace id で表を読む。
    """
    row = await RunHistoryStore(OracleClient()).get_run(run_id)
    if row is None:
        raise HTTPException(status_code=404, detail=RUN_NOT_FOUND_MESSAGE)
    return ApiResponse(data=await run_trace_snapshot(row))


@router.get(
    "/runs/{run_id}/trace/spans/{span_id}/{slot}/body", response_model=ApiResponse[BodyPage]
)
async def get_run_trace_body(
    run_id: str, span_id: str, slot: CallBodySlot, first_part: int = Query(default=0, ge=0)
) -> ApiResponse[BodyPage]:
    row = await RunHistoryStore(OracleClient()).get_run(run_id)
    if row is None:
        raise HTTPException(status_code=404, detail=RUN_NOT_FOUND_MESSAGE)
    page = await run_in_threadpool(
        read_saved_trace_body,
        saved_run_trace(row),
        "history",
        run_id,
        span_id=span_id,
        slot=slot,
        first_part=first_part,
    )
    if page is None:
        raise HTTPException(status_code=404, detail="記録本文が見つかりません。")
    return ApiResponse(data=page)


def _search_conditions(value: object) -> RunSearchConditions | None:
    """記録の RAG 検索の条件（#3309）。

    無い・壊れた記録は None（画面は質問とプロファイルだけを戻す）。
    """
    if not isinstance(value, dict):
        return None
    top_k = value.get("top_k")
    return RunSearchConditions(
        top_k=top_k if isinstance(top_k, int) and not isinstance(top_k, bool) else None,
        filters=_text_values(value.get("filters")),
        expanded=value.get("expanded") is True,
        model_id=model_id if isinstance(model_id := value.get("model_id"), str) else None,
    )


def _text_values(value: object) -> dict[str, str]:
    return {
        str(key): item
        for key, item in (value.items() if isinstance(value, dict) else ())
        if isinstance(item, str) and item
    }


def _wiki_search(value: object) -> RunWikiSearch:
    """記録の Wiki 検索の範囲と件数（#6128）。無い・壊れた値は空にする。"""
    conditions = value if isinstance(value, dict) else {}
    kbs = conditions.get("knowledge_bases")
    total = conditions.get("total")
    files = conditions.get("files")
    return RunWikiSearch(
        knowledge_bases=[
            KnowledgeBaseRef.model_validate(item)
            for item in (kbs if isinstance(kbs, list) else [])
            if isinstance(item, dict) and item.get("id")
        ],
        total=total if isinstance(total, int) and not isinstance(total, bool) else None,
        files=files if isinstance(files, int) else 0,
        filters=_text_values(conditions.get("filters")),
    )


def _text_or_none(value: object) -> str | None:
    return value if isinstance(value, str) and value else None


def _citations(value: object) -> list[RetrievedChunk]:
    if not isinstance(value, list):
        return []
    return [RetrievedChunk.model_validate(item) for item in value if isinstance(item, dict)]
