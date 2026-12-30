"""質問テンプレートの API（3 製品共通。#7273）。

「共通」（持ち主なし）は全員が使い、製品の管理の権限を持つ人だけが変える。「個人」の見え方は
「AI 活用」のデータと同じ（`auth/visibility.py`）: 本人だけ。system_admin は閲覧と削除だけで、
内容は変えられない。
"""

from __future__ import annotations

import re
import uuid
from collections.abc import Callable, Sequence
from dataclasses import dataclass, replace
from datetime import datetime
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, Header, Query, Request, Response
from pr_backend_core import ApiResponse
from pr_backend_core.api import ListSort, OffsetParams, offset_params, sort_params
from pr_backend_core.observability.audit_target import set_audit_target
from pr_backend_core.schemas import Page
from pr_backend_core.timezones import UtcDatetime, configured_timezone
from pydantic import BaseModel, ConfigDict, Field, field_validator

from ..auth.domain import Principal
from ..auth.errors import ROUTE_FORBIDDEN_CODE, SecurityApiError
from ..auth.router import parse_if_match_version
from ..auth.service import AuthService
from ..auth.visibility import (
    OTHERS_CONTENT_FORBIDDEN_CODE,
    OTHERS_CONTENT_FORBIDDEN_STATUS,
    OWNER_NOT_FOUND_STATUS,
    can_access_user_data,
    can_add_user_content,
    can_view_all_users_data,
    owner_filter_user_uuid,
)
from ..docx_document import DOCX_MEDIA_TYPE
from .export import CSV_MEDIA_TYPE, ExportRow, templates_csv, templates_docx
from .records import (
    BODY_MAX_CHARS,
    DESCRIPTION_MAX_CHARS,
    NAME_MAX_CHARS,
    PRODUCT_ORDER,
    QuestionTemplate,
    QuestionTemplateKind,
    QuestionTemplateProduct,
    QuestionTemplateQuery,
)

MAX_PAGE_SIZE = 100
ExportFormat = Literal["docx", "csv"]
# Word（XML）に書けない文字も断る。本文だけは改行とタブを使える。
_CONTROL_CHAR_RE = re.compile(r"[\x00-\x08\x0b-\x1f\x7f\ufffe\uffff]")


def _text(value: str, *, multiline: bool = False) -> str:
    normalized = value.replace("\r\n", "\n").replace("\r", "\n")
    if _CONTROL_CHAR_RE.search(normalized) or (not multiline and re.search(r"[\n\t]", normalized)):
        raise ValueError("制御文字は使えません。")
    return normalized if multiline else normalized.strip()


class QuestionTemplateContent(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: str = Field(min_length=1, max_length=NAME_MAX_CHARS)
    description: str = Field(default="", max_length=DESCRIPTION_MAX_CHARS)
    body: str = Field(min_length=1)
    products: list[QuestionTemplateProduct] = Field(min_length=1, max_length=len(PRODUCT_ORDER))

    @field_validator("name", "description")
    @classmethod
    def _single_line(cls, value: str) -> str:
        return _text(value)

    @field_validator("name")
    @classmethod
    def _name_required(cls, value: str) -> str:
        if not value:
            raise ValueError("名前を入力してください。")
        return value

    @field_validator("body")
    @classmethod
    def _body(cls, value: str) -> str:
        body = _text(value, multiline=True)
        if not body.strip():
            raise ValueError("本文を入力してください。")
        if len(body) > BODY_MAX_CHARS:
            raise ValueError(f"本文は {BODY_MAX_CHARS} 文字以内で入力してください。")
        return body

    def applied_to(self, template: QuestionTemplate) -> QuestionTemplate:
        return replace(
            template,
            name=self.name,
            description=self.description,
            body=self.body,
            products=tuple(product for product in PRODUCT_ORDER if product in self.products),
        )


class QuestionTemplateCreate(QuestionTemplateContent):
    kind: QuestionTemplateKind = "personal"


class QuestionTemplateUpdate(QuestionTemplateContent):
    version: int = Field(ge=1)


class QuestionTemplateItem(BaseModel):
    template_id: str
    kind: QuestionTemplateKind
    name: str
    description: str
    body: str
    products: list[QuestionTemplateProduct]
    # 個人のテンプレートの持ち主。system_admin にだけ返す。
    owner_name: str | None
    can_edit: bool
    can_delete: bool
    version: int
    updated_at: UtcDatetime | None


class QuestionTemplatePage(Page[QuestionTemplateItem]):
    can_manage_shared: bool
    # 他の利用者の個人のテンプレートも返しているか（system_admin。画面は「利用者」の列を出す）。
    includes_others: bool


class QuestionTemplateDeleted(BaseModel):
    template_id: str


@dataclass(frozen=True, slots=True)
class _Filters:
    kind: QuestionTemplateKind | None = None
    product: QuestionTemplateProduct | None = None
    keyword: Annotated[str, Query(max_length=200)] = ""
    # 質問に使える物だけ（共通と自分の個人。system_admin にも他の利用者の物を混ぜない）。
    usable: bool = False


def _not_found() -> SecurityApiError:
    return SecurityApiError(
        OWNER_NOT_FOUND_STATUS,
        "質問テンプレートが見つかりません。",
        code="QUESTION_TEMPLATE_NOT_FOUND",
    )


def _changed() -> SecurityApiError:
    return SecurityApiError(
        409,
        "ほかの操作で変更されています。最新の内容を読み込んでください。",
        code="QUESTION_TEMPLATE_VERSION_CONFLICT",
    )


def _audit(template: QuestionTemplate) -> None:
    """監査ログの対象。個人のテンプレートの名前は本人のデータなので残さない。"""
    set_audit_target(
        target_id=template.template_id,
        name=template.name if template.kind == "shared" else "個人のテンプレート",
    )


def build_question_templates_router(
    *,
    get_service: Callable[[], AuthService],
    get_settings: Callable[[], object],
    current_principal: Callable[[Request], Principal],
    manage_permission: str,
) -> APIRouter:
    """`manage_permission` は、共通のテンプレートを変えられる製品の権限のコード。"""
    router = APIRouter(prefix="/question-templates", tags=["question-templates"])

    def can_edit(principal: Principal, template: QuestionTemplate) -> bool:
        if template.owner_user_uuid is None:
            return principal.has_permission(manage_permission)
        return can_add_user_content(principal, template.owner_user_uuid)

    def can_delete(principal: Principal, template: QuestionTemplate) -> bool:
        if template.owner_user_uuid is None:
            return principal.has_permission(manage_permission)
        return can_access_user_data(principal, template.owner_user_uuid)

    def readable(principal: Principal, template_id: str) -> QuestionTemplate:
        template = get_service().question_templates.get(template_id)
        if template is None or (
            template.owner_user_uuid is not None
            and not can_access_user_data(principal, template.owner_user_uuid)
        ):
            raise _not_found()
        return template

    def require_manage_shared(principal: Principal) -> None:
        if not principal.has_permission(manage_permission):
            raise SecurityApiError(
                403, "共通のテンプレートを変更する権限がありません。", code=ROUTE_FORBIDDEN_CODE
            )

    def owner_names(principal: Principal, templates: Sequence[QuestionTemplate]) -> dict[str, str]:
        if not can_view_all_users_data(principal):
            return {}
        owners = {row.owner_user_uuid for row in templates if row.owner_user_uuid is not None}
        identities = get_service().display_identities(sorted(owners))
        return {
            owner: identities[owner].display_name if owner in identities else "" for owner in owners
        }

    def items(
        principal: Principal, templates: Sequence[QuestionTemplate]
    ) -> list[QuestionTemplateItem]:
        names = owner_names(principal, templates)
        return [
            QuestionTemplateItem(
                template_id=row.template_id,
                kind=row.kind,
                name=row.name,
                description=row.description,
                body=row.body,
                products=list(row.products),
                owner_name=names.get(row.owner_user_uuid or ""),
                can_edit=can_edit(principal, row),
                can_delete=can_delete(principal, row),
                version=row.version,
                updated_at=row.updated_at,
            )
            for row in templates
        ]

    def item(principal: Principal, template_id: str) -> QuestionTemplateItem:
        return items(principal, [readable(principal, template_id)])[0]

    def query_from(principal: Principal, filters: _Filters) -> QuestionTemplateQuery:
        return QuestionTemplateQuery(
            owner_user_uuid=(
                principal.user_uuid if filters.usable else owner_filter_user_uuid(principal)
            ),
            kind=filters.kind,
            product=filters.product,
            keyword=filters.keyword,
        )

    def file_response(
        principal: Principal, templates: Sequence[QuestionTemplate], export_format: ExportFormat
    ) -> Response:
        timezone = configured_timezone(get_settings())
        names = owner_names(principal, templates)
        with_owner = can_view_all_users_data(principal)

        def local(value: datetime | None) -> datetime | None:
            return None if value is None else value.astimezone(timezone)

        rows = [
            ExportRow(
                template=row,
                updated_at=local(row.updated_at),
                owner_name=names.get(row.owner_user_uuid or "", "") if with_owner else None,
            )
            for row in templates
        ]
        content, media_type = (
            (templates_docx(rows), DOCX_MEDIA_TYPE)
            if export_format == "docx"
            else (templates_csv(rows, with_owner=with_owner), CSV_MEDIA_TYPE)
        )
        return Response(
            content,
            media_type=media_type,
            headers={
                "Content-Disposition": f'attachment; filename="question-templates.{export_format}"'
            },
        )

    @router.get("", response_model=ApiResponse[QuestionTemplatePage])
    def list_question_templates(
        request: Request,
        filters: Annotated[_Filters, Depends()],
        paging: Annotated[
            OffsetParams, Depends(offset_params(default=MAX_PAGE_SIZE, max_limit=MAX_PAGE_SIZE))
        ],
        sort: Annotated[
            ListSort | None, Depends(sort_params("name", "kind", "updated_at", default="name"))
        ],
    ) -> ApiResponse[QuestionTemplatePage]:
        principal = current_principal(request)
        templates, total = get_service().question_templates.search(
            query_from(principal, filters), limit=paging.limit, offset=paging.offset, sort=sort
        )
        return ApiResponse(
            data=QuestionTemplatePage(
                items=items(principal, templates),
                total=total,
                limit=paging.limit,
                offset=paging.offset,
                has_next=paging.offset + len(templates) < total,
                can_manage_shared=principal.has_permission(manage_permission),
                includes_others=can_view_all_users_data(principal) and not filters.usable,
            )
        )

    @router.get("/export", response_class=Response)
    def export_question_templates(
        request: Request,
        filters: Annotated[_Filters, Depends()],
        export_format: Annotated[ExportFormat, Query(alias="format")],
    ) -> Response:
        principal = current_principal(request)
        templates, total = get_service().question_templates.search(query_from(principal, filters))
        set_audit_target(name=f"{'Word' if export_format == 'docx' else 'CSV'}・{total} 件")
        return file_response(principal, templates, export_format)

    @router.get("/{template_id}", response_model=ApiResponse[QuestionTemplateItem])
    def get_question_template(
        template_id: str, request: Request
    ) -> ApiResponse[QuestionTemplateItem]:
        return ApiResponse(data=item(current_principal(request), template_id))

    @router.get("/{template_id}/export", response_class=Response)
    def export_question_template(
        template_id: str,
        request: Request,
        export_format: Annotated[ExportFormat, Query(alias="format")],
    ) -> Response:
        principal = current_principal(request)
        template = readable(principal, template_id)
        _audit(template)
        return file_response(principal, [template], export_format)

    @router.post("", response_model=ApiResponse[QuestionTemplateItem], status_code=201)
    def create_question_template(
        payload: QuestionTemplateCreate, request: Request
    ) -> ApiResponse[QuestionTemplateItem]:
        principal = current_principal(request)
        if payload.kind == "shared":
            require_manage_shared(principal)
        template = payload.applied_to(
            QuestionTemplate(
                template_id=str(uuid.uuid4()),
                owner_user_uuid=None if payload.kind == "shared" else principal.user_uuid,
                name="",
                description="",
                body="",
                products=(),
            )
        )
        _audit(template)
        get_service().question_templates.create(template)
        return ApiResponse(data=item(principal, template.template_id))

    @router.patch("/{template_id}", response_model=ApiResponse[QuestionTemplateItem])
    def update_question_template(
        template_id: str, payload: QuestionTemplateUpdate, request: Request
    ) -> ApiResponse[QuestionTemplateItem]:
        principal = current_principal(request)
        template = readable(principal, template_id)
        _audit(template)
        if template.kind == "shared":
            require_manage_shared(principal)
        elif not can_edit(principal, template):
            raise SecurityApiError(
                OTHERS_CONTENT_FORBIDDEN_STATUS,
                "他の利用者のテンプレートは変更できません。",
                code=OTHERS_CONTENT_FORBIDDEN_CODE,
            )
        if not get_service().question_templates.update(
            payload.applied_to(template), expected_version=payload.version
        ):
            raise _changed()
        return ApiResponse(data=item(principal, template_id))

    @router.delete("/{template_id}", response_model=ApiResponse[QuestionTemplateDeleted])
    def delete_question_template(
        template_id: str,
        request: Request,
        if_match: Annotated[str | None, Header(alias="If-Match")] = None,
    ) -> ApiResponse[QuestionTemplateDeleted]:
        principal = current_principal(request)
        template = readable(principal, template_id)
        _audit(template)
        if template.kind == "shared":
            require_manage_shared(principal)
        if not get_service().question_templates.delete(
            template_id, expected_version=parse_if_match_version(if_match)
        ):
            raise _changed()
        return ApiResponse(data=QuestionTemplateDeleted(template_id=template_id))

    return router
