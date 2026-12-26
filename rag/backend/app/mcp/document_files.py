"""登録済みの文書を名前で探し、Excel・CSV の原本を渡す MCP のツール（#7268）。

- ``rag_find_documents``: 見られる文書を名前で探す。見え方は文書を読むツールと同じ条件
  （``_oracle_access_predicates``）で、見られない文書は存在も示さない。
- ``rag_get_document_file``: Excel・CSV の原本を取る短命の URL を返す。中身は結果に入れない。
  サービストークン（業務 Agent）では、claim ``purpose`` = ``document_file`` の呼び出しでだけ
  作る（利用者の承認の後に Agent の backend が呼ぶ。モデルの呼び出しでは作らない）。

取得（``GET /api/mcp?file=…``）は ``app.api.routes.mcp``。
"""

from __future__ import annotations

import hashlib
import unicodedata
from datetime import UTC, datetime
from pathlib import PurePath

from fastapi import Request
from pr_backend_core.mcp import McpTool, McpToolError
from pr_system_settings.auth.api_keys import mcp_public_url
from pr_system_settings.auth.dependencies import service_token_profile_scope
from pr_system_settings.chat_attachments.limits import chat_attachment_limits, format_bytes
from pydantic import BaseModel, ConfigDict, Field, field_validator
from rag_engine.retrieval.character_forms import fold_width

from app.api.errors import SOURCE_NOT_FOUND_CODE
from app.clients.oracle import DocumentNameRow, OracleClient
from app.config import get_settings
from app.db_read_failures import read_or_raise
from app.mcp import MCP_OUTPUT_SCHEMA_VERSION
from app.mcp.profile_scope import within_profile_scope
from app.rag.document_file_url import issue_document_file_token
from app.rag.personal_documents import PERSONAL_DOCUMENT_LABEL
from app.rag.rate_limit import enforce_rate_limit
from app.rag.signed_url import SignedUrlUnavailableError
from app.schemas.document import DocumentSummary
from app.security.permissions import MENU_CHAT, MENU_SEARCH

DOCUMENT_FILE_NOT_ALLOWED_CODE = "document_file_not_allowed"
DOCUMENT_FILE_UNSUPPORTED_CODE = "document_file_unsupported"
DOCUMENT_FILE_TOO_LARGE_CODE = "document_file_too_large"
DOCUMENT_FILE_UNAVAILABLE_CODE = "document_file_unavailable"
# サービストークンの claim `purpose`（platform/docs/backend-standard.md）。
DOCUMENT_FILE_PURPOSE = "document_file"
# 原本を取る URL の query（`GET /api/mcp?file=`。Agent の成果物の URL と同じ形）。
DOCUMENT_FILE_QUERY = "file"
# 原本を渡す形式（会話の添付が表として読む形式と同じ）。
FILE_EXTENSIONS = frozenset({".xlsx", ".xlsm", ".xls", ".csv"})
FIND_DOCUMENTS_DEFAULT = 20
FIND_DOCUMENTS_MAX = 50
READ_PERMISSIONS = frozenset({MENU_SEARCH, MENU_CHAT})
DOCUMENT_NOT_FOUND_MESSAGE = "文書が見つかりません。削除されたか、利用できる範囲の外です。"
NOT_MATCHED_NEXT_STEP = (
    "## Step 1: 語を減らして探し直す\n"
    "名前に当たる文書が見つかりません。名前の一部の短い語だけにして、もう一度だけ探してください。"
    "それでも無ければ、見つからないことを利用者に伝えてください。"
)
TRUNCATED_NEXT_STEP = (
    "## Step 1: 名前で絞る\nほかにも当たる文書があります。名前の語を足して絞ってください。"
)


class FindDocumentsInput(BaseModel):
    """登録済みの文書を名前で探す条件。"""

    model_config = ConfigDict(extra="forbid")

    name: str = Field(
        ...,
        min_length=1,
        max_length=200,
        description=(
            "文書の名前（ファイル名）か、その一部。空白で区切ると、すべての語を名前に含む文書を"
            "探す。英字の大文字・小文字と全角・半角の違いは同じとみなし、記号は字のとおりに探す。"
        ),
    )
    limit: int = Field(
        default=FIND_DOCUMENTS_DEFAULT,
        ge=1,
        le=FIND_DOCUMENTS_MAX,
        description="返す文書の数の上限。",
    )
    include_superseded: bool = Field(
        default=False,
        description=(
            "新しい版に置き換えた文書（旧版）も探すか。既定（false）は今の版だけを探す。旧版・"
            "改定前の版を名指しされたときは true を渡す。"
        ),
    )

    @field_validator("name")
    @classmethod
    def _not_blank(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("name が空白だけです。文書の名前を渡してください。")
        return value


class FoundDocument(BaseModel):
    """名前の当たった、利用者が見られる文書。"""

    document_id: str
    file_name: str
    read_document_id: str = Field(
        description=(
            "本文を rag_outline・rag_read_document で読むときに渡す id。ふつうは document_id と"
            "同じで、本文の取り込みを省いた重複の登録では、本文を持つ正本の id。"
        )
    )
    other_names: list[str] = Field(
        default_factory=list,
        description="同じ内容で別の名前の登録のうち、探した語に当たった名前。",
    )
    knowledge_bases: list[str] = Field(
        default_factory=list, description="文書が入っているナレッジベースの名前。"
    )
    uploaded_at: datetime
    file_size_bytes: int | None = None
    version: str = Field(
        description="文書の版の印（内容が変わるか、新しい版が登録されると変わる）。"
    )
    superseded: bool = Field(description="新しい版に置き換えられた旧版か。")
    readable: bool = Field(
        description="本文を rag_outline・rag_read_document で読めるか（取り込みが済んでいるか）。"
    )
    file_available: bool = Field(
        description="Excel・CSV の原本を渡せるか（形式と大きさが合うか）。"
    )


class FindDocumentsOutput(BaseModel):
    schema_version: int = Field(
        default=MCP_OUTPUT_SCHEMA_VERSION, description="出力の形の版（変わったら上がる）。"
    )
    documents: list[FoundDocument] = Field(description="名前の順。")
    truncated: bool = Field(default=False, description="limit を超える文書が当たったか。")
    next_step: str | None = Field(default=None, description="次にすること。")


class DocumentFileInput(BaseModel):
    """原本を取る文書。"""

    model_config = ConfigDict(extra="forbid")

    document_id: str = Field(
        ..., min_length=1, max_length=128, description="rag_find_documents が返した文書の id。"
    )


class DocumentFileOutput(BaseModel):
    """原本を取る URL と、渡すファイルの情報（中身は入れない）。"""

    schema_version: int = Field(
        default=MCP_OUTPUT_SCHEMA_VERSION, description="出力の形の版（変わったら上がる）。"
    )
    document_id: str
    file_name: str
    file_size_bytes: int | None = None
    version: str = Field(description="文書の版の印（rag_find_documents の version と同じ）。")
    download_url: str = Field(
        description=(
            "原本を取る URL（GET。認証の header は要らない）。取るたびに権限と版を確かめ直す。"
        )
    )
    expires_at: datetime = Field(description="URL の期限（UTC）。")


def fold_name(text: str) -> str:
    """名前を比べる形（濁点の分かれ・全角と半角・英字の大文字と小文字をそろえる）。"""
    return fold_width(unicodedata.normalize("NFC", text)).casefold()


def document_version(document: DocumentSummary, *, superseded: bool) -> str:
    """版の印。内容の hash と、旧版かから作る（内容の hash は返さない）。"""
    content = document.content_sha256 or f"{document.id}:{document.file_size_bytes}"
    return hashlib.sha256(f"{content}:{superseded}".encode()).hexdigest()[:16]


def _same_file(row: DocumentNameRow, other: DocumentNameRow | None) -> bool:
    return (
        other is not None
        and row.content_sha256 is not None
        and row.content_sha256 == other.content_sha256
    )


def _file_registrations(rows: list[DocumentNameRow], document_id: str) -> list[DocumentNameRow]:
    """文書のファイルを利用者に見せている登録。無ければ、渡さない。

    利用できるナレッジベースに文書自身が属さない正本には、本文に正本を使う（自前の索引が無い）
    同じファイルの重複からだけ届く。自前の索引がある重複からは、検索と同じく届かない。
    """
    own = next((row for row in rows if row.document_id == document_id), None)
    if own is None or own.direct:
        return [own] if own else []
    return [
        row
        for row in rows
        if row.direct and row.source_document_id == document_id and _same_file(row, own)
    ]


async def document_file_version(oracle: OracleClient, document: DocumentSummary) -> str:
    """渡せる原本の版。利用者の登録から届かない文書は、無い文書と同じ失敗にする。"""
    registrations = _file_registrations(await oracle.list_document_names(document.id), document.id)
    if not registrations:
        raise McpToolError(SOURCE_NOT_FOUND_CODE, DOCUMENT_NOT_FOUND_MESSAGE, status=404)
    return document_version(document, superseded=all(row.superseded for row in registrations))


def _is_table_file(file_name: str) -> bool:
    return PurePath(file_name).suffix.lower() in FILE_EXTENSIONS


def _max_bytes() -> int:
    return chat_attachment_limits(get_settings()).max_bytes


def _matched(
    rows: list[DocumentNameRow], name: str, *, include_superseded: bool
) -> dict[str, list[tuple[DocumentNameRow, str]]]:
    """名前の当たった文書の ID → 当たった登録と、当たった名前（名前の順）。

    重複の登録は、本文に正本を使い（自前の索引が無い）、ファイルも正本と同じ（内容の hash が
    同じ）ときだけ正本にまとめる。自前の索引がある重複は、検索の結果にも会話で外す資料にも自分の
    ID で出るので、別の文書として返す。

    利用できるナレッジベースに文書自身が属さない正本の名前に当たったときは、正本を使う重複の登録に
    当たったとみなす（正本を単独では返さない）。旧版かは、当たった登録ごとに判定する
    （本文に使う正本が旧版なら、その登録も旧版。検索と同じ）。
    """
    terms = fold_name(name).split()
    by_id = {row.document_id: row for row in rows}
    by_source: dict[str, list[DocumentNameRow]] = {}
    for row in rows:
        if row.direct:
            by_source.setdefault(row.source_document_id, []).append(row)
    found: dict[str, list[tuple[DocumentNameRow, str]]] = {}
    for matched in rows:
        folded = fold_name(matched.file_name)
        if not all(term in folded for term in terms):
            continue
        for row in [matched] if matched.direct else by_source.get(matched.document_id, []):
            if row.superseded and not include_superseded:
                continue
            source = row.source_document_id
            key = source if _same_file(row, by_id.get(source)) else row.document_id
            found.setdefault(key, []).append((row, matched.file_name))
    return found


async def find_documents(arguments: FindDocumentsInput) -> FindDocumentsOutput:
    oracle = OracleClient()
    # ponytail: 見られる文書の名前を全部読んで比べる。10 万件を超えて遅くなったら SQL で絞る。
    names = await oracle.list_document_names()
    found = _matched(names, arguments.name, include_superseded=arguments.include_superseded)
    ids = list(found)[: arguments.limit]
    rows = [row for key in ids for row, _name in found[key]]
    related = [key for row in rows for key in (row.document_id, row.source_document_id)]
    details = {
        item.summary.id: item for item in await oracle.list_named_documents([*ids, *related])
    }
    documents = []
    for document_id in ids:
        if (item := details.get(document_id)) is None:
            continue
        summary = item.summary
        hits = [row for row, _name in found[document_id]]
        # まとめた登録の本文の ID はどれも同じ。
        body = details.get(hits[0].source_document_id, item)
        registrations = _file_registrations(names, document_id)
        documents.append(
            FoundDocument(
                document_id=summary.id,
                file_name=summary.file_name,
                read_document_id=body.summary.id,
                other_names=sorted(
                    {file_name for _row, file_name in found[document_id]} - {summary.file_name}
                ),
                # 個人用のナレッジベースの名前は ID なので、印を出す（#7274）。
                # 正本が利用者の範囲の外のナレッジベースにだけあるときも、当たった登録の所属を出す。
                knowledge_bases=list(
                    [PERSONAL_DOCUMENT_LABEL]
                    if summary.personal
                    else dict.fromkeys(
                        ref.name
                        for key in [document_id, *(row.document_id for row in hits)]
                        if key in details
                        for ref in details[key].summary.knowledge_bases
                    )
                ),
                uploaded_at=summary.uploaded_at,
                file_size_bytes=summary.file_size_bytes,
                version=document_version(
                    summary, superseded=all(row.superseded for row in registrations)
                ),
                superseded=all(row.superseded for row in hits),
                readable=body.readable,
                file_available=(
                    _is_table_file(summary.file_name)
                    and (summary.file_size_bytes or 0) < _max_bytes()
                ),
            )
        )
    truncated = len(found) > len(ids)
    next_step = TRUNCATED_NEXT_STEP if truncated else None if documents else NOT_MATCHED_NEXT_STEP
    return FindDocumentsOutput(documents=documents, truncated=truncated, next_step=next_step)


def check_document_file(document: DocumentSummary | None) -> DocumentSummary:
    """原本を渡せる文書か（見えない文書と無い文書は、同じ失敗にする）。"""
    if document is None:
        raise McpToolError(SOURCE_NOT_FOUND_CODE, DOCUMENT_NOT_FOUND_MESSAGE, status=404)
    if not _is_table_file(document.file_name):
        raise McpToolError(
            DOCUMENT_FILE_UNSUPPORTED_CODE,
            "原本を渡せるのは Excel・CSV だけです。ほかの形式は rag_read_document で本文を読んで"
            "ください。",
            status=422,
        )
    check_file_size(document.file_size_bytes or 0)
    return document


def check_file_size(size: int) -> None:
    """渡せる大きさか（上限は会話の添付と同じ）。"""
    if size >= (limit := _max_bytes()):
        raise McpToolError(
            DOCUMENT_FILE_TOO_LARGE_CODE,
            f"原本を渡せるのは、1 つ {format_bytes(limit)} 未満のファイルです。",
            status=422,
        )


def _check_caller(request: Request) -> tuple[str, str | None]:
    """URL を作ってよい呼び出しの、利用者と API キーの ID。"""
    subject = getattr(getattr(request.state, "principal", None), "user_uuid", None)
    key = getattr(request.state, "api_key", None)
    claims = getattr(request.state, "service_token_claims", None)
    allowed = (
        key is not None
        or get_settings().local_debug_enabled
        or (isinstance(claims, dict) and claims.get("purpose") == DOCUMENT_FILE_PURPOSE)
    )
    if not isinstance(subject, str) or not subject or not allowed:
        raise McpToolError(
            DOCUMENT_FILE_NOT_ALLOWED_CODE,
            "この呼び出しでは、原本の URL を作れません（利用者が承認した操作でだけ作ります）。",
            status=403,
        )
    return subject, getattr(key, "key_id", None)


def document_file_tools(request: Request) -> list[McpTool]:
    async def find(arguments: FindDocumentsInput) -> FindDocumentsOutput:
        enforce_rate_limit("search", request)
        return await read_or_raise(
            lambda: find_documents(arguments),
            timeout_seconds=get_settings().db_read_timeout_seconds,
            log_label="mcp_find_documents",
        )

    async def file(arguments: DocumentFileInput) -> DocumentFileOutput:
        enforce_rate_limit("search", request)
        subject, key_id = _check_caller(request)
        oracle = OracleClient()
        document = check_document_file(await oracle.get_document_summary(arguments.document_id))
        version = await document_file_version(oracle, document)
        settings = get_settings()
        try:
            token, expires_at = issue_document_file_token(
                settings.app_service_token_secret,
                subject=subject,
                document_id=document.id,
                version=version,
                api_key_id=key_id,
                profile_ids=service_token_profile_scope(request),
            )
        except SignedUrlUnavailableError as exc:
            raise McpToolError(DOCUMENT_FILE_UNAVAILABLE_CODE, str(exc), status=503) from None
        base = mcp_public_url(request, "rag", settings.app_public_base_url)
        return DocumentFileOutput(
            document_id=document.id,
            file_name=document.file_name,
            file_size_bytes=document.file_size_bytes,
            version=version,
            download_url=f"{base}?{DOCUMENT_FILE_QUERY}={token}",
            expires_at=datetime.fromtimestamp(expires_at, UTC),
        )

    return [
        McpTool(
            name="rag_find_documents",
            title="登録済みの文書を名前で探す",
            description=(
                "登録済みの文書を名前（ファイル名）で探し、document_id・ナレッジベース・版を"
                "返します（旧版は include_superseded が true のときだけ）。利用者が文書を名前で"
                "指定したときに使います。内容から探すときは rag_search を使います。同じ名前の文書が"
                "複数当たったら、どれを使うかを利用者に確かめてください。"
            ),
            input_model=FindDocumentsInput,
            handler=within_profile_scope(request, find),
            output_model=FindDocumentsOutput,
            permissions=(READ_PERMISSIONS,),
        ),
        McpTool(
            name="rag_get_document_file",
            title="Excel・CSV の原本の取得",
            description=(
                "登録済みの Excel・CSV の原本を取る、短い期限の URL を返します"
                "（中身は返しません）。"
                "全部の行をプログラムで集計するときに使います。本文を読むだけなら"
                " rag_read_document を使います。"
            ),
            input_model=DocumentFileInput,
            handler=within_profile_scope(request, file),
            output_model=DocumentFileOutput,
            permissions=(READ_PERMISSIONS,),
        ),
    ]
