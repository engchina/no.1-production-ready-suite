"""要求・裏の処理の開始時に公開版を固定し、終了まで同じ完全設定を使う。"""

import logging
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from pr_backend_core.oracle_errors import is_oracle_connection_error, is_oracle_pool_wait_timeout

from app.db_read_failures import database_read_failure
from app.rag.language_pack_releases import bind_release
from app.rag.published_language import initialized_release_store

logger = logging.getLogger(__name__)


@asynccontextmanager
async def published_language_scope() -> AsyncIterator[None]:
    store = await initialized_release_store()
    release = await store.current()
    with bind_release(release):
        yield


async def published_language_dependency() -> AsyncIterator[None]:
    try:
        store = await initialized_release_store()
        release = await store.current()
    except Exception as exc:
        # 画面の読み取りより先に失敗しても、画面が見分けられる 503 にする（#4217・#7098）。
        if is_oracle_pool_wait_timeout(exc) or is_oracle_connection_error(exc):
            logger.exception(
                "published_language_read_failed", extra={"exception_type": type(exc).__name__}
            )
            raise database_read_failure(exc) from exc
        raise
    with bind_release(release):
        yield
