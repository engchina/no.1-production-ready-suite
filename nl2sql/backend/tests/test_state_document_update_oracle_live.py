"""実 Oracle で、1 つの文書の別々の項目を同時に保存しても両方が残る（#7594）。"""

from __future__ import annotations

import os
import threading
from uuid import uuid4

import pytest

from app.features.nl2sql.incremental_store import OracleIncrementalNl2SqlRepository
from app.features.nl2sql.oracle_adapter import OracleNl2SqlAdapter

pytestmark = pytest.mark.skipif(
    os.getenv("NL2SQL_RUN_ORACLE_INTEGRATION") != "1", reason="実 Oracle での結合検査のみ"
)


@pytest.mark.parametrize("exists", [True, False], ids=["existing", "first-save"])
def test_concurrent_updates_keep_both_items(
    exists: bool, live_catalog_adapter: OracleNl2SqlAdapter
) -> None:
    repo = OracleIncrementalNl2SqlRepository(
        connection_factory=live_catalog_adapter.state_connection
    )
    key = f"test-7594-{uuid4().hex}"
    if exists:
        repo.put_document("singletons", key, {"base": 1})
    errors: list[BaseException] = []

    def save(name: str) -> None:
        def mutate(current: dict[str, object]) -> dict[str, object]:
            # 先に読んだ側が書き終えるまで、もう片方は行の lock を待つ。
            threading.Event().wait(0.5)
            return {**current, name: 1}

        try:
            repo.update_document("singletons", key, mutate)
        except BaseException as exc:  # pragma: no cover - join の後に送出する
            errors.append(exc)

    threads = [threading.Thread(target=save, args=(name,)) for name in ("a", "b")]
    try:
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join(30)
        assert not errors, errors
        assert repo.get_document("singletons", key) == {
            **({"base": 1} if exists else {}),
            "a": 1,
            "b": 1,
        }
    finally:
        repo.delete_document("singletons", key)
