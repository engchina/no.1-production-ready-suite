"""承認時だけ、ツール権限と実行状態で接続と確定処理を共有する。"""

from collections.abc import Iterator
from contextlib import ExitStack, contextmanager
from contextvars import ContextVar
from typing import Any

# 承認と「今後は自動で実行」は同じ接続で書く。commit 前の設定はメモリに公開しない。
_approval: ContextVar[tuple[Any, ExitStack] | None] = ContextVar("approval", default=None)


@contextmanager
def approval_transaction(connection: Any) -> Iterator[None]:
    with ExitStack() as pending:
        token = _approval.set((connection, pending))
        try:
            yield
        finally:
            _approval.reset(token)


def approval_stack() -> ExitStack | None:
    transaction = _approval.get()
    return transaction[1] if transaction is not None else None


def approval_connection() -> Any | None:
    transaction = _approval.get()
    return transaction[0] if transaction is not None else None
