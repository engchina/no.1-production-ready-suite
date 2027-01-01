"""Messages API の HTTP の client: 信頼する CA 証明書（#6469）と、429 の順番待ち（#7639）。

登録と判定は ``pr_backend_core.trusted_ca``（製品の backend にはある）。この package は
``pr_backend_core`` に依存しないため、無いとき（単体で使うとき）は SDK の既定にする。
"""

from __future__ import annotations

import importlib
import ssl
from typing import Any

import anthropic


def _trusted_context() -> ssl.SSLContext | None:
    try:
        module = importlib.import_module("pr_backend_core.trusted_ca")
    except ImportError:
        return None
    context = module.trusted_ssl_context()
    return context if isinstance(context, ssl.SSLContext) else None


def default_http_client() -> anthropic.DefaultHttpxClient | None:
    """登録した CA があれば検証に足した client。無ければ ``None``（SDK の既定）。"""
    context = _trusted_context()
    return anthropic.DefaultHttpxClient(verify=context) if context is not None else None


def default_async_http_client() -> anthropic.DefaultAsyncHttpxClient | None:
    context = _trusted_context()
    return anthropic.DefaultAsyncHttpxClient(verify=context) if context is not None else None


def _leave_rate_limit_to_queue(response: Any) -> None:
    """順番待ち（``pr_backend_core.ai_queue``）が待つ呼び出しの 429 を、SDK にやり直させない。"""
    try:
        module = importlib.import_module("pr_backend_core.llm_request_params_httpx")
    except ImportError:
        return
    module.leave_rate_limit_to_queue(response)


async def _aleave_rate_limit_to_queue(response: Any) -> None:
    _leave_rate_limit_to_queue(response)


def sdk_http_client(given: anthropic.DefaultHttpxClient | None) -> anthropic.DefaultHttpxClient:
    """SDK に渡す client（``given`` が無ければ既定）。"""
    client = given or default_http_client() or anthropic.DefaultHttpxClient()
    client.event_hooks["response"].append(_leave_rate_limit_to_queue)
    return client


def sdk_async_http_client(
    given: anthropic.DefaultAsyncHttpxClient | None,
) -> anthropic.DefaultAsyncHttpxClient:
    client = given or default_async_http_client() or anthropic.DefaultAsyncHttpxClient()
    client.event_hooks["response"].append(_aleave_rate_limit_to_queue)
    return client
