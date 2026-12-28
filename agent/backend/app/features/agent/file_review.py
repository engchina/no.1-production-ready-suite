"""資料を選んで質問を送り直す面の、Agent の側の読み取り（#6057）。

面は、回答で AI に渡した RAG の資料（その実行の RAG の検索のすべて）を 1 つの一覧で出す。送り直しは
同じ質問の新しい実行で（`RunCreateRequest.file_scope`）、検索と回答はここでは行わない。
"""

import logging
from typing import Any

from fastapi import HTTPException
from pr_backend_core.file_review import FileReviewView
from starlette.concurrency import run_in_threadpool

from app.features.agent.answer_evidence import answer_evidence
from app.features.agent.answer_references import evidence_items
from app.features.agent.evidence_access import unreadable_documents
from app.features.agent.runtime import RunState, RunStep, run_answer_text
from app.features.agent.tools import ExternalToolError

RAG_TOOLS = {"rag__rag_chat": "rag_chat", "rag__rag_search": "rag_search"}
# 資料を選び直す面の上限を返す RAG の内部のツール（契約 rag-tools.json。`tools/list` に出ない）。
FILE_REVIEW_LIMITS_TOOL = "rag_file_review_limits"
# 画面の操作の印（RAG は Run の中のモデルの呼び出しと分けて記録する）。
FILE_REVIEW_PURPOSE = "file_review"

logger = logging.getLogger(__name__)


def source_tasks(run: RunState) -> dict[str, RunStep]:
    return {
        s.id: s
        for s in run.steps
        if s.status == "completed"
        and s.tool_call
        and s.tool_call.name in RAG_TOOLS
        and s.tool_result
        and s.tool_result.success
        and s.tool_result.output
        and s.tool_result.output.get("trace_id")
    }


def selection_limit(run: RunState | None, viewer: str) -> int | None:
    """資料を選び直す面で一度に選べる資料の数の上限（同期。thread で呼ぶ。#5981）。

    上限は RAG の設定 1 つで、Agent は自分の設定を持たない。画面を見ている利用者として RAG の
    内部のツールで読み、そのまま画面へ渡す。読めないとき（RAG の接続が無い・失敗した・値の形が
    違う）は None（画面は予備の値で選ばせ、選んだ資料つきの送り直しは実行を作る API が止める）。
    `run` は元の回答の実行（「選んだファイル」の質問は None。#7352）。
    """
    from app.features.agent.rag_figures import RunFigureUrlError, service_client

    try:
        client, trace = service_client(run, viewer, FILE_REVIEW_PURPOSE)
        output = client.call_tool(FILE_REVIEW_LIMITS_TOOL, {}, idempotent=True, trace_id=trace)
    except RunFigureUrlError:
        logger.warning(
            "agent_file_review_limit_unavailable",
            extra={"run_id": run.id if run else None, "error_code": "rag_connection_unavailable"},
        )
        return None
    except ExternalToolError as exc:
        logger.warning(
            "agent_file_review_limit_unavailable",
            extra={
                "run_id": run.id if run else None,
                "error_code": exc.details.get("error_code") or exc.code,
            },
        )
        return None
    value = output.get("selection_limit")
    if isinstance(value, int) and not isinstance(value, bool) and value >= 1:
        return value
    logger.warning(
        "agent_file_review_limit_unavailable",
        extra={"run_id": run.id if run else None, "error_code": "invalid_output"},
    )
    return None


def _citations(run: RunState) -> list[dict[str, Any]]:
    """その実行の RAG の検索で AI に渡した根拠（検索の順。同じ根拠は 1 つ）と、回答での引用の印。"""
    hits: dict[tuple[str, str], dict[str, Any]] = {}
    for step in source_tasks(run).values():
        call, result = step.tool_call, step.tool_result
        if call is None or result is None or not result.output:
            continue
        for hit in evidence_items(RAG_TOOLS[call.name], result.output):
            hits.setdefault((hit["document_id"], hit["chunk_id"]), hit)
    # 回答表示と同じ照合で、検索時と最終回答の引用を区別する。
    content = answer_evidence(run.steps, run_answer_text(run) or "")
    cited = {(item["document_id"], item["chunk_id"]) for item in content["items"] if item["cited"]}
    for key, hit in hits.items():
        hit["cited"] = key in cited
    return list(hits.values())


async def _readable_citations(run: RunState, viewer: str) -> list[dict[str, Any]]:
    hits = _citations(run)
    denied = await run_in_threadpool(
        unreadable_documents, run, viewer, {hit["document_id"] for hit in hits}
    )
    return [hit for hit in hits if hit["document_id"] not in denied]


async def read_review(run: RunState, viewer: str) -> FileReviewView:
    """資料を選ぶ面の状態（見る人が今見られる資料だけ）と、RAG の上限。"""
    citations = await _readable_citations(run, viewer)
    limit = await run_in_threadpool(selection_limit, run, viewer)
    return FileReviewView(citations=citations, selection_limit=limit)


async def original_passages(run: RunState, viewer: str, document_id: str) -> dict[str, str]:
    """MCP が長さを制限した根拠だけを、見ている利用者の権限で読み直す。"""
    from app.features.agent.rag_figures import SOURCE_PREVIEW_PURPOSE, service_client

    citations = [
        hit for hit in await _readable_citations(run, viewer) if hit["document_id"] == document_id
    ]
    if not citations:
        raise HTTPException(404, "資料が見つかりません。")
    client, trace = service_client(run, viewer, SOURCE_PREVIEW_PURPOSE)
    texts = {}
    for hit in citations:
        if not hit.get("truncated"):
            continue
        chunk_id = str(hit["chunk_id"])
        offset = 0
        parts = []
        while True:
            try:
                piece = await run_in_threadpool(
                    client.call_tool,
                    "rag_read_source",
                    {"document_id": document_id, "chunk_id": chunk_id, "offset": offset},
                    idempotent=True,
                    trace_id=trace,
                )
            except ExternalToolError as exc:
                raise HTTPException(409, "元の版の根拠を読み込めませんでした。") from exc
            if piece.get("document_id") != document_id or piece.get("chunk_id") != chunk_id:
                raise HTTPException(409, "元の版の根拠を確認できませんでした。")
            body = piece.get("text")
            if not isinstance(body, str) or piece.get("offset") != offset:
                raise HTTPException(502, "根拠の本文が返されませんでした。")
            next_offset = piece.get("next_offset")
            end = next_offset if isinstance(next_offset, int) else piece.get("text_length")
            if not isinstance(end, int) or end < offset or end - offset > len(body):
                raise HTTPException(502, "根拠の範囲を確認できませんでした。")
            # 続きの表に再掲される見出しを除き、原文上の範囲をつなぐ。
            parts.append(body[-(end - offset) :] if end > offset else "")
            if next_offset is None:
                break
            if end <= offset:
                raise HTTPException(502, "根拠の続きが返されませんでした。")
            offset = end
        texts[chunk_id] = "".join(parts)
    return texts
