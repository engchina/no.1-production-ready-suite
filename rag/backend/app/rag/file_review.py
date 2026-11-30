"""資料を選んで質問を送り直すときの検索の範囲（#6053）。

範囲の作り方と、選べる資料の数の上限の確認。画面の送り直し（チャット・RAG 検索）と、
Agent が MCP で渡す ``file_selection`` が同じものを使う。
"""

import json

from fastapi import HTTPException
from pr_backend_core.file_review import selection_limit_message

from app.config import get_settings


def scoped_filters(
    original: dict[str, str], include: list[str], exclude: list[str]
) -> dict[str, str]:
    filters = dict(original)
    if include:
        allowed = set(include)
        if "include_document_ids" in filters:
            allowed.intersection_update(json.loads(filters["include_document_ids"]))
        filters["include_document_ids"] = json.dumps(sorted(allowed))
    blocked = set(exclude) | set(json.loads(filters.get("exclude_document_ids", "[]")))
    filters["exclude_document_ids"] = json.dumps(sorted(blocked))
    return filters


def ensure_selection_within_limit(count: int) -> None:
    """選んだ資料の数が設定の上限（`RAG_FILE_REVIEW_MAX_FILES`）を超えていれば 422（#5981）。"""
    limit = get_settings().rag_file_review_max_files
    if count > limit:
        raise HTTPException(422, selection_limit_message(limit))
