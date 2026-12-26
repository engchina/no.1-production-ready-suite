"""監査ログの検索・CSV・画面を開いた記録の API（3 製品共通。#7231）。

どの製品から開いても 3 製品分を返す（表は共有）。閲覧は `menu.audit_logs` の権限で、製品の manifest
が判定する。画面を開いた記録はログインしている利用者なら誰でも送る（自分の分だけ）。
"""

import csv
import re
from collections.abc import Callable, Iterator, Mapping
from datetime import UTC, date, datetime, time, timedelta
from io import StringIO
from itertools import chain, islice
from typing import Annotated, Any
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, Query, Request
from fastapi.responses import StreamingResponse
from pr_backend_core import ApiResponse
from pr_backend_core.observability.audit_target import set_audit_target
from pr_backend_core.schemas import Page
from pr_backend_core.timezones import UtcDatetime, configured_timezone
from pydantic import BaseModel, ConfigDict, Field

from ..auth.domain import Principal
from ..auth.errors import ROUTE_FORBIDDEN_CODE, SecurityApiError
from .records import (
    AuditAction,
    AuditCategory,
    AuditLogEntry,
    AuditLogQuery,
    AuditProduct,
    AuditResult,
)
from .writer import AuditLog

MAX_PAGE_SIZE = 100
# 時間帯の計算が年の範囲を外れない下限（記録はこれより新しい）。
MIN_DATE = date(2000, 1, 1)
CSV_ROWS_PER_CHUNK = 500
PRODUCT_NAMES: Mapping[str, str] = {"rag": "RAG", "nl2sql": "NL2SQL", "agent": "Agent"}
RESULT_NAMES: Mapping[str, str] = {"success": "成功", "failure": "失敗"}
CSV_HEADER = (
    "日時",
    "ログイン ID",
    "氏名",
    "所属",
    "製品",
    "画面",
    "操作",
    "対象",
    "対象 ID",
    "結果",
    "HTTP ステータス",
    "IP アドレス",
    "API キー",
    "リクエスト ID",
    # 詳しい行だけの項目（SQL の全文・理由・エラーの本文は出さない。#7232）。
    "SQL の種類",
    "影響行数",
    "所要時間（ミリ秒）",
)


class AuditLogItem(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    log_id: str
    occurred_at: UtcDatetime
    category: AuditCategory
    action: AuditAction
    product: AuditProduct
    screen: str
    operation: str
    target_id: str
    target_name: str
    result: AuditResult
    http_status: int | None
    login_user_id: str
    user_name: str
    user_affiliation: str
    api_key_name: str
    client_ip: str
    request_id: str
    detail: dict[str, Any]
    has_restricted: bool


class AuditLogDetail(AuditLogItem):
    """1 件の詳細。`restricted`（SQL の全文など）は system_admin だけに返す。"""

    restricted: dict[str, Any] | None = None


class PageViewRequest(BaseModel):
    """開いた画面。画面の名前は受け取らず、画面を開く権限のコードから決める（偽れない）。"""

    model_config = ConfigDict(extra="forbid")
    permission: str = Field(min_length=1, max_length=128, pattern=r"^[a-z0-9_.]+$")


def csv_cell(value: object) -> str:
    """表計算ソフトで開いても、数式として実行せず、番号の先頭の 0 を落とさない値にする。

    数式の対策は OWASP の CSV injection。画面の `csvCell`（`lists/csv.ts`）と同じ規則にする。
    """
    text = "" if value is None else str(value)
    if re.fullmatch(r"0[0-9]+", text):
        return f'="{text}"'
    return "'" + text if text.startswith(("=", "+", "-", "@", "\t", "\r")) else text


def _csv_chunks(entries: Iterator[AuditLogEntry], timezone: ZoneInfo) -> Iterator[str]:
    header: tuple[object, ...] | None = CSV_HEADER
    while True:
        rows = list(islice(entries, CSV_ROWS_PER_CHUNK))
        if header is None and not rows:
            return
        buffer = StringIO()
        writer = csv.writer(buffer)
        if header is not None:
            # BOM が無いと、日本語の Excel が Shift_JIS として読む。
            buffer.write("\ufeff")
            writer.writerow(header)
            header = None
        for entry in rows:
            writer.writerow(
                csv_cell(value)
                for value in (
                    entry.occurred_at.astimezone(timezone).strftime("%Y-%m-%d %H:%M:%S"),
                    entry.login_user_id,
                    entry.user_name,
                    entry.user_affiliation,
                    PRODUCT_NAMES.get(entry.product, entry.product),
                    entry.screen,
                    entry.operation,
                    entry.target_name,
                    entry.target_id,
                    RESULT_NAMES[entry.result],
                    entry.http_status,
                    entry.client_ip,
                    entry.api_key_name,
                    entry.request_id,
                    ", ".join(entry.detail.get("statement_types") or ()),
                    entry.detail.get("affected_rows"),
                    entry.detail.get("duration_ms"),
                )
            )
        yield buffer.getvalue()


def build_audit_log_router(
    *,
    audit_log: Callable[[], AuditLog],
    get_settings: Callable[[], object],
    current_principal: Callable[[Request], Principal],
    menu_labels: Mapping[str, str],
) -> APIRouter:
    """`menu_labels` は画面を開く権限（権限カタログのメニュー権限など。コード → 画面の名前）。"""
    router = APIRouter(prefix="/audit-logs", tags=["audit-logs"])

    def query_from(
        category: AuditCategory,
        date_from: Annotated[date | None, Query(ge=MIN_DATE)] = None,
        date_to: Annotated[date | None, Query(ge=MIN_DATE)] = None,
        product: AuditProduct | None = None,
        action: AuditAction | None = None,
        result: AuditResult | None = None,
        keyword: Annotated[str, Query(max_length=200)] = "",
    ) -> AuditLogQuery:
        """日付はシステムの時間帯の 1 日（両端を含む）。"""
        if date_from and date_to and date_from > date_to:
            raise SecurityApiError(
                422,
                "期間の開始日は終了日以前の日付にしてください。",
                code="AUDIT_LOG_PERIOD_INVALID",
            )
        timezone = configured_timezone(get_settings())

        def midnight(day: date) -> datetime:
            return datetime.combine(day, time(), tzinfo=timezone).astimezone(UTC)

        return AuditLogQuery(
            category=category,
            occurred_from=midnight(date_from) if date_from else None,
            occurred_before=(
                midnight(date_to + timedelta(days=1)) if date_to and date_to < date.max else None
            ),
            product=product,
            action=action,
            result=result,
            keyword=keyword,
        )

    @router.get("", response_model=ApiResponse[Page[AuditLogItem]])
    def list_audit_logs(
        query: Annotated[AuditLogQuery, Depends(query_from)],
        limit: Annotated[int, Query(ge=1, le=MAX_PAGE_SIZE)] = MAX_PAGE_SIZE,
        offset: Annotated[int, Query(ge=0)] = 0,
    ) -> ApiResponse[Page[AuditLogItem]]:
        entries, total = audit_log().search(query, limit=limit, offset=offset)
        return ApiResponse(
            data=Page(
                items=[AuditLogItem.model_validate(entry) for entry in entries],
                total=total,
                limit=limit,
                offset=offset,
                has_next=offset + len(entries) < total,
            )
        )

    @router.get("/export.csv", response_class=StreamingResponse)
    def export_audit_logs(
        query: Annotated[AuditLogQuery, Depends(query_from)],
    ) -> StreamingResponse:
        chunks = _csv_chunks(audit_log().iterate(query), configured_timezone(get_settings()))
        # 最初の分は応答を始める前に読む（DB のエラーを途中で切れた CSV にせず、503 で返す）。
        first = next(chunks)
        return StreamingResponse(
            chain([first], chunks),
            media_type="text/csv; charset=utf-8",
            headers={
                "Content-Disposition": f'attachment; filename="audit-log-{query.category}.csv"'
            },
        )

    @router.get("/{log_id}", response_model=ApiResponse[AuditLogDetail])
    def get_audit_log(log_id: str, request: Request) -> ApiResponse[AuditLogDetail]:
        entry = audit_log().get(log_id)
        if entry is None:
            raise SecurityApiError(404, "監査ログが見つかりません。", code="AUDIT_LOG_NOT_FOUND")
        detail = AuditLogDetail.model_validate(entry)
        detail.has_restricted = bool(entry.restricted)
        if not current_principal(request).is_system_admin:
            detail.restricted = None
        return ApiResponse(data=detail)

    @router.post("/page-views", response_model=ApiResponse[dict[str, bool]])
    def record_page_view(
        payload: PageViewRequest, request: Request
    ) -> ApiResponse[dict[str, bool]]:
        label = menu_labels.get(payload.permission)
        if label is None:
            raise SecurityApiError(422, "画面の指定が正しくありません。", code="AUDIT_PAGE_UNKNOWN")
        set_audit_target(name=label)
        if payload.permission not in current_principal(request).permissions:
            raise SecurityApiError(
                403, "この機能を利用する権限がありません。", code=ROUTE_FORBIDDEN_CODE
            )
        return ApiResponse(data={"recorded": True})

    return router
