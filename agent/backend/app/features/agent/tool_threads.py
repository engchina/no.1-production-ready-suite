"""ツールの呼び出しを動かす専用の thread（#7604）。

ツールは同期の関数で、呼び先（RAG・NL2SQL・外部の MCP・Sandbox）の応答を待つ間、thread を 1 本
占有する。asyncio の既定の executor（`min(32, CPU + 4)`）で動かすと、ツールを待つ Run が増えた
だけで使い切り、同じ executor を使うほかの処理（Run の準備・取消の確認・モデルの接続の名前解決）も
待つ。RAG の回答の thread（`app.rag.answer_threads`）と同じ形で分ける。
"""

from __future__ import annotations

import asyncio
import contextvars
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor

# 同時に動かすツールの数の上限（RAG の回答の thread と同じ）。thread は応答を待つだけなので、CPU の
# 数に合わせない。超えた分は、空くまで executor の中で待つ。
TOOL_THREAD_WORKERS = 32

# thread は必要になったときに作られる（ここでは 1 本も作らない）。
_executor = ThreadPoolExecutor(max_workers=TOOL_THREAD_WORKERS, thread_name_prefix="agent-tool")


async def run_tool_in_thread[T](call: Callable[[], T]) -> T:
    """`call` をツールの専用の thread で動かす（文脈の引き継ぎは `asyncio.to_thread` と同じ）。"""
    context = contextvars.copy_context()
    return await asyncio.get_running_loop().run_in_executor(_executor, context.run, call)
