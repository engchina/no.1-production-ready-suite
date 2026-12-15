"""信頼する CA 証明書を足した Messages API の HTTP の client（#6469）。

登録と判定は ``pr_backend_core.trusted_ca``（製品の backend にはある）。この package は
``pr_backend_core`` に依存しないため、無いとき（単体で使うとき）は SDK の既定にする。
"""

from __future__ import annotations

import importlib
import ssl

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
