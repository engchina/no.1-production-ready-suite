"""RAG に登録済みの Excel・CSV の原本を `sandbox_run` に渡す（#7268。D-7268）。

- 渡せるのは、この Run の `rag_find_documents` が返した文書だけ。ID・名前・資料の範囲が合わない
  呼び出しは、利用者に承認を求める前に引数の誤りとして返す（`requested_files`）。
- 原本は承認の後に取る（`fetch_registered_files`。`sandbox_run` の handler）。呼ぶのは組み込みの
  接続 `rag` だけで、サービストークンの `sub` は Run の利用者、範囲は業務 Agent のデータの範囲。
  見える文書か・版が承認したときと同じかを、渡す直前にもう一度確かめる。
- `purpose=document_file` を入れた呼び出しにだけ RAG が URL を返す（モデルの呼び出しでは返さない）。
  URL・トークン・原本のファイルは、Run の記録・ログ・例外・モデルへの結果に入れない（承認した
  コマンドの出力は、先頭の行などを含めて、今までどおりモデルと Run の記録に入る）。
"""

from __future__ import annotations

import logging
import unicodedata
from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime
from pathlib import PurePath
from typing import Any
from urllib.parse import parse_qs, urlsplit

import httpx
from pr_backend_core.internal_http import http_client_options
from pr_system_settings.chat_attachments.limits import chat_attachment_limits, format_bytes

from app.features.agent.config import McpConnectionConfig, runtime_config_store
from app.features.agent.file_scope import (
    FILE_SCOPE_BLOCKED_MESSAGE,
    DocumentScope,
    run_file_scope,
)
from app.features.agent.timezones import resolve_timezone
from app.features.agent.tools import (
    MCP_TOOL_SEPARATOR,
    ExternalToolError,
    McpConnectionClient,
    ToolInvocationContext,
)
from app.settings import get_settings

logger = logging.getLogger(__name__)

RAG_CONNECTION_ID = "rag"
FIND_DOCUMENTS_TOOL = "rag_find_documents"
DOCUMENT_FILE_TOOL = "rag_get_document_file"
# RAG が原本の URL を作ってよい呼び出しの印（サービストークンの claim `purpose`。値は
# platform/docs/backend-standard.md の共通の規則）。
DOCUMENT_FILE_PURPOSE = "document_file"
ERROR_CODE = "sandbox.registered_file"
MAX_INPUT_FILES = 10

NOT_FOUND_IN_RUN_MESSAGE = (
    "登録済みの資料を名前で探すツールの、この実行の結果に無い資料です。先に探し、返された "
    "document_id と file_name をそのまま指定してください。"
)
NOT_AVAILABLE_MESSAGE = (
    "この資料の原本は渡せません（渡せるのは Excel・CSV で、大きさが上限に収まるものだけです）。"
)
SAME_NAME_MESSAGE = "同じ名前のファイルは 1 回に 1 つだけ渡せます。コマンドを分けてください。"
GONE_MESSAGE = (
    "資料が見つからないか、利用者がこの資料を見る権限がありません。コマンドは実行していません。"
)
CHANGED_MESSAGE = (
    "探した後に資料が更新されたため、渡していません。コマンドは実行していません。もう一度名前で"
    "探し、返された資料で実行し直してください。"
)
FAILED_MESSAGE = (
    "RAG から資料を取得できませんでした。コマンドは実行していません。時間をおいて試してください。"
)
_GONE = frozenset({"source_not_found", "MCP_TOOL_FORBIDDEN"})
_UNSUPPORTED = frozenset({"document_file_unsupported", "document_file_too_large"})


@dataclass(frozen=True)
class RegisteredFile:
    document_id: str
    file_name: str
    version: str
    # 本文を持つ文書の ID（同じ本文の重複の登録では、正本の ID）。
    read_document_id: str


def _error(message: str) -> ExternalToolError:
    return ExternalToolError(ERROR_CODE, message)


def _name(value: Any) -> str:
    return unicodedata.normalize("NFC", str(value or ""))


def _found_documents(run: Any, before: datetime | None) -> dict[str, dict[str, Any]]:
    """この Run で名前で探して見つかった文書（ID → 最後の結果）。`before` より後の結果は見ない。"""
    found: dict[str, dict[str, Any]] = {}
    for step in run.steps:
        output = step.tool_result.output if step.tool_result is not None else None
        if (
            step.tool_call is None
            or step.tool_call.name
            != f"{RAG_CONNECTION_ID}{MCP_TOOL_SEPARATOR}{FIND_DOCUMENTS_TOOL}"
            or not isinstance(output, dict)
            or (before is not None and (step.completed_at is None or step.completed_at > before))
        ):
            continue
        for item in output.get("documents") or []:
            if isinstance(item, dict) and isinstance(item.get("document_id"), str):
                found[item["document_id"]] = item
    return found


def requested_files(
    arguments: dict[str, Any], run: Any, *, before: datetime | None = None
) -> list[RegisteredFile]:
    """呼び出しが指した登録済みの資料（渡せないものがあれば `ExternalToolError`）。

    `before` は承認を求めた時刻。承認した人が見た資料の版を、その前に探した結果で決める。
    """
    requested = arguments.get("registered_files") or []
    if not requested:
        return []
    attachments = arguments.get("input_files") or []
    max_files = chat_attachment_limits(get_settings()).max_files
    if len(requested) > max_files or len(requested) + len(attachments) > MAX_INPUT_FILES:
        raise _error(
            f"登録済みの資料は 1 回に {max_files} 件まで、添付と合わせて "
            f"{MAX_INPUT_FILES} 件までです。"
        )
    found = _found_documents(run, before)
    scope = DocumentScope.of(run_file_scope(run.metadata))
    names = {_name(item["file_name"]) for item in attachments}
    files: list[RegisteredFile] = []
    for item in requested:
        document = found.get(item["document_id"])
        name = _name(item["file_name"])
        if document is None or _name(document.get("file_name")) != name:
            raise _error(NOT_FOUND_IN_RUN_MESSAGE)
        if scope is not None and scope.blocked_item(document):
            raise _error(FILE_SCOPE_BLOCKED_MESSAGE)
        # 名前は Sandbox の中のファイル名になる。フォルダーの外を指す名前は受けない。
        if document.get("file_available") is not True or PurePath(name).name != name:
            raise _error(NOT_AVAILABLE_MESSAGE)
        if name in names:
            raise _error(SAME_NAME_MESSAGE)
        names.add(name)
        files.append(
            RegisteredFile(
                item["document_id"],
                name,
                str(document.get("version") or ""),
                str(document.get("read_document_id") or item["document_id"]),
            )
        )
    return files


def _uploaded(document: dict[str, Any]) -> str:
    try:
        uploaded_at = datetime.fromisoformat(str(document.get("uploaded_at")))
    except ValueError:
        return ""
    return f"{uploaded_at.astimezone(resolve_timezone(None)):%Y-%m-%d %H:%M} 登録"


def same_name_notes(arguments: dict[str, Any], run: Any) -> dict[str, str] | None:
    """渡す資料のうち、同じ名前の別の資料が見つかっているものの説明（文書 ID → 説明）。

    承認する人が見分けられるよう、ナレッジベースの名前を出す。それも同じなら、登録の日時を足す。
    値は名前で探した結果だけから取り、モデルが書いた値は使わない。
    """
    found = _found_documents(run, None)
    requested = arguments.get("registered_files")
    notes: dict[str, str] = {}
    for item in requested if isinstance(requested, list) else []:
        key = item.get("document_id") if isinstance(item, dict) else None
        document = found.get(key) if isinstance(key, str) else None
        if key is None or document is None:
            continue
        name = _name(document.get("file_name"))
        others = [
            other
            for other_id, other in found.items()
            if other_id != key
            and name in map(_name, [other.get("file_name"), *(other.get("other_names") or [])])
        ]
        if not others:
            continue
        bases = document.get("knowledge_bases") or []
        parts = ["・".join(bases)]
        if not bases or any((other.get("knowledge_bases") or []) == bases for other in others):
            parts.append(_uploaded(document))
        if note := "、".join(part for part in parts if part):
            notes[key] = note
    return notes or None


def _check_thread_scope(files: list[RegisteredFile], run: Any) -> None:
    """承認を待つ間に、利用者が会話で外した資料を渡さない（この Run の分岐の除外を見る。#7236）。"""
    from app.features.agent.runtime import runtime_repository

    if run.thread_id is None:
        return
    thread = runtime_repository.get_thread(
        run.thread_id, user_uuid=None, all_users=True, run_id=run.id
    )
    excluded = {item.document_id for item in thread.excluded_documents}
    if any(excluded & {item.document_id, item.read_document_id} for item in files):
        raise _error(FILE_SCOPE_BLOCKED_MESSAGE)


def _file_token(client: McpConnectionClient, item: RegisteredFile, trace_id: str | None) -> str:
    """RAG に、今の権限と版を確かめた短命の URL を作らせ、そのトークンだけを返す。"""
    try:
        output = client.call_tool(
            DOCUMENT_FILE_TOOL,
            {"document_id": item.document_id},
            idempotent=True,
            trace_id=trace_id,
        )
    except ExternalToolError as exc:
        code = str(exc.details.get("error_code") or "")
        logger.warning("agent_registered_file_refused", extra={"error_code": code or exc.code})
        raise _error(
            GONE_MESSAGE
            if code in _GONE
            else NOT_AVAILABLE_MESSAGE
            if code in _UNSUPPORTED
            else FAILED_MESSAGE
        ) from None
    if not item.version or output.get("version") != item.version:
        raise _error(CHANGED_MESSAGE)
    tokens = parse_qs(urlsplit(str(output.get("download_url") or "")).query).get("file")
    if not tokens:
        raise _error(FAILED_MESSAGE)
    return tokens[0]


def _download(
    config: McpConnectionConfig, token: str, max_bytes: int, check_aborted: Callable[[], None]
) -> bytes:
    """原本を取る。

    送り先は接続の設定の URL（応答の URL の host は使わない）。
    """
    url = str(config.base_url or "").rstrip("/")
    data = bytearray()
    try:
        with (
            httpx.Client(timeout=config.timeout_seconds, **http_client_options(url)) as client,
            client.stream("GET", url, params={"file": token}) as response,
        ):
            if response.status_code in {403, 404}:
                raise _error(GONE_MESSAGE)
            if response.status_code == 409:
                raise _error(CHANGED_MESSAGE)
            if response.status_code != 200:
                logger.warning(
                    "agent_registered_file_failed", extra={"status_code": response.status_code}
                )
                raise _error(FAILED_MESSAGE)
            for chunk in response.iter_bytes(1024 * 1024):
                check_aborted()
                data += chunk
                if len(data) >= max_bytes:
                    raise _error(
                        f"資料が大きすぎます（{format_bytes(max_bytes)}未満のファイルだけ渡せます）。"
                    )
    except httpx.HTTPError as exc:  # 例外の文は URL（トークン）を含むので、外へ出さない
        logger.warning("agent_registered_file_failed", extra={"error_type": type(exc).__name__})
        raise _error(FAILED_MESSAGE) from None
    return bytes(data)


def fetch_registered_files(
    arguments: dict[str, Any],
    run: Any,
    context: ToolInvocationContext,
    check_aborted: Callable[[], None],
) -> list[tuple[str, bytes]]:
    """渡す登録済みの資料の、名前と中身。1 つでも渡せなければ、どれも渡さない。"""
    if not arguments.get("registered_files"):
        return []
    approval = next((item for item in run.approvals if item.id == context.approval_id), None)
    files = requested_files(arguments, run, before=approval.created_at if approval else None)
    _check_thread_scope(files, run)
    config = runtime_config_store.get_mcp(RAG_CONNECTION_ID)
    denied = f"{RAG_CONNECTION_ID}{MCP_TOOL_SEPARATOR}{DOCUMENT_FILE_TOOL}"
    if (
        config.effective_auth_mode() != "service_token"
        or denied in runtime_config_store.get_tool_policy().deny
    ):
        raise _error("この RAG の接続では、登録済みの資料を渡せません。")
    client = McpConnectionClient(
        config, context=context, extra_claims={"purpose": DOCUMENT_FILE_PURPOSE}
    )
    max_bytes = chat_attachment_limits(get_settings()).max_bytes
    # 全部の権限と版を先に確かめてから取る（途中で断るときに、ほかの資料も取らない）。
    tokens = []
    for item in files:
        check_aborted()
        tokens.append(_file_token(client, item, context.trace_id))
    return [
        (item.file_name, _download(config, token, max_bytes, check_aborted))
        for item, token in zip(files, tokens, strict=True)
    ]
