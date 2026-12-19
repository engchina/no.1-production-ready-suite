"""独立した Oracle container の間で pytest の収集結果を分割する。"""

from __future__ import annotations

import hashlib
from typing import TYPE_CHECKING, Protocol

if TYPE_CHECKING:
    import pytest


class _Node(Protocol):
    @property
    def nodeid(self) -> str: ...


def shard_for(nodeid: str, count: int) -> int:
    if count < 1:
        raise ValueError("shard 数は 1 以上にしてください。")
    return int.from_bytes(hashlib.sha256(nodeid.encode()).digest()[:8], "big") % count


def pytest_addoption(parser: pytest.Parser) -> None:
    group = parser.getgroup("oracle-shard")
    group.addoption("--oracle-require-files", action="store_true")
    group.addoption("--oracle-shard-count", type=int, default=1)
    group.addoption("--oracle-shard-index", type=int, default=0)


def pytest_collection_modifyitems[Item: _Node](config: pytest.Config, items: list[Item]) -> None:
    count = config.getoption("--oracle-shard-count")
    index = config.getoption("--oracle-shard-index")
    if count < 1 or not 0 <= index < count:
        import pytest

        raise pytest.UsageError("Oracle shard の count / index が範囲外です。")
    # shard ごとに空になるファイルはあり得るため、分割前に全ファイルの収集を確かめる。
    if config.getoption("--oracle-require-files"):
        missing = set(config.args) - {item.nodeid.partition("::")[0] for item in items}
        if missing:
            import pytest

            raise pytest.UsageError("テストを収集できないファイル: " + ", ".join(sorted(missing)))

    selected: list[Item] = []
    deselected: list[Item] = []
    for item in items:
        target = selected if shard_for(item.nodeid, count) == index else deselected
        target.append(item)
    items[:] = selected
    config.hook.pytest_deselected(items=deselected)
