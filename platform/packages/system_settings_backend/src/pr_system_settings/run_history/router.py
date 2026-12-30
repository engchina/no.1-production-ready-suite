"""実行履歴の一覧の API（3 製品共通。#7353）。

見え方は `auth/visibility.py` の `can_access_run` と同じ: 実行した人と会話の持ち主だけ。
system_admin は全員の分。どの製品で開いても同じ一覧にするので、製品の対象範囲では絞らない
（本人の質問と対象の名前だけを出す。詳細は、持ち主の製品が今の対象範囲で確かめる）。
"""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, Query, Request
from pr_backend_core import ApiResponse
from pr_backend_core.api import ListSort, OffsetParams, offset_params, sort_params
from pr_backend_core.schemas import Page
from pr_backend_core.timezones import UtcDatetime
from pydantic import BaseModel

from ..auth.domain import Principal
from ..auth.service import AuthService
from ..auth.visibility import (
    DEFAULT_RUN_EXECUTOR_FILTER,
    RunExecutorFilter,
    can_view_all_users_data,
)
from .records import RunHistoryQuery, RunKind, RunProduct, RunStatus

MAX_PAGE_SIZE = 100


class RunHistoryItem(BaseModel):
    product: RunProduct
    run_id: str
    kind: RunKind
    status: RunStatus
    question: str | None
    target_name: str
    models: list[str]
    total_tokens: int | None
    usage_measurement: str | None
    executed_by_me: bool
    # 実行した人の表示名。削除済みの利用者は空。
    executor_display_name: str
    started_at: UtcDatetime
    elapsed_ms: int | None


class RunHistoryPage(Page[RunHistoryItem]):
    unfiltered_total: int
    evaluation_total: int
    others_visible: bool


@dataclass(frozen=True, slots=True)
class _Filters:
    keyword: Annotated[str, Query(max_length=200)] = ""
    status: RunStatus | None = None
    kind: RunKind | Literal["not_evaluation"] | None = None
    since: datetime | None = None
    executor: RunExecutorFilter = DEFAULT_RUN_EXECUTOR_FILTER


def build_run_history_router(
    *, get_service: Callable[[], AuthService], current_principal: Callable[[Request], Principal]
) -> APIRouter:
    router = APIRouter(prefix="/run-history", tags=["run-history"])

    @router.get("", response_model=ApiResponse[RunHistoryPage])
    def list_run_history(
        request: Request,
        filters: Annotated[_Filters, Depends()],
        paging: Annotated[
            OffsetParams, Depends(offset_params(default=MAX_PAGE_SIZE, max_limit=MAX_PAGE_SIZE))
        ],
        sort: Annotated[
            ListSort | None,
            Depends(
                sort_params(
                    "started_at", "elapsed_ms", default="started_at", default_descending=True
                )
            ),
        ],
    ) -> ApiResponse[RunHistoryPage]:
        principal = current_principal(request)
        service = get_service()
        result = service.run_history.search(
            RunHistoryQuery(
                viewer_user_uuid=principal.user_uuid,
                all_users=can_view_all_users_data(principal),
                keyword=filters.keyword,
                status=filters.status,
                kind=filters.kind,
                since=filters.since,
                executor=filters.executor,
            ),
            limit=paging.limit,
            offset=paging.offset,
            sort=sort,
        )
        names = service.display_identities(
            sorted({row.executor_user_uuid for row in result.items if row.executor_user_uuid})
        )
        return ApiResponse(
            data=RunHistoryPage(
                items=[
                    RunHistoryItem(
                        product=row.product,
                        run_id=row.run_id,
                        kind=row.kind,
                        status=row.status,
                        question=row.question,
                        target_name=row.target_name,
                        models=list(row.models),
                        total_tokens=row.total_tokens,
                        usage_measurement=row.usage_measurement,
                        executed_by_me=row.executor_user_uuid == principal.user_uuid,
                        executor_display_name=(
                            names[row.executor_user_uuid].display_name
                            if row.executor_user_uuid in names
                            else ""
                        ),
                        started_at=row.started_at,
                        elapsed_ms=row.elapsed_ms,
                    )
                    for row in result.items
                ],
                total=result.total,
                limit=paging.limit,
                offset=paging.offset,
                has_next=paging.offset + len(result.items) < result.total,
                unfiltered_total=result.unfiltered_total,
                evaluation_total=result.evaluation_total,
                others_visible=result.others_visible,
            )
        )

    return router
