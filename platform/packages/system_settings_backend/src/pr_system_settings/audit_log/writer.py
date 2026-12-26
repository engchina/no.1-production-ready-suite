"""監査ログの書き手（process ごとに 1 つ。#7231）。

- 記録は queue に積むだけで、応答を待たせない。1 本の thread がまとめて書く。
- DB に届かないときは `RETRY_SECONDS` まで書き直し、それでも書けなければ ERROR の診断ログに件数を
  残して捨てる（利用者の操作は止めない）。process が途中で落ちると、書く前の数件は失われる。
- 保存期間を過ぎた行は、書いた後に 1 日 1 回消す。
"""

from __future__ import annotations

import logging
import queue
import threading
import time
from collections.abc import Callable, Iterator
from datetime import UTC, datetime, timedelta
from typing import Final

from pr_backend_core.observability.audit_target import audit_target_var
from pr_backend_core.oracle_errors import is_oracle_connection_error, oracle_error_codes

from .records import AuditLogEntry, AuditLogQuery, AuditLogStore, InMemoryAuditLogStore

logger = logging.getLogger(__name__)

# `platform/.env.example` と 3 製品の Settings の既定（13 か月 = 約 396 日より長い）。0 は無期限。
AUDIT_LOG_DEFAULT_RETENTION_DAYS: Final = 400
AUDIT_LOG_RETENTION_DAYS_LIMIT: Final = 3650

QUEUE_SIZE: Final = 10_000
BATCH_SIZE: Final = 200
RETRY_SECONDS: Final = 300.0
RETRY_INTERVAL_SECONDS: Final = 2.0
PURGE_INTERVAL_SECONDS: Final = 86_400.0


class AuditLog:
    def __init__(self, store: AuditLogStore, *, retention_days: Callable[[], int]) -> None:
        self.store = store
        self._retention_days = retention_days
        self._queue: queue.Queue[AuditLogEntry] = queue.Queue(maxsize=QUEUE_SIZE)
        self._lock = threading.Lock()
        self._thread: threading.Thread | None = None
        self._stopping = threading.Event()
        self._next_purge_at = 0.0

    # ---- 記録 ----

    def record(self, entry: AuditLogEntry) -> None:
        if isinstance(self.store, InMemoryAuditLogStore):
            self.store.append([entry])
            return
        try:
            self._queue.put_nowait(entry)
        except queue.Full:
            _log_lost(1, "queue_full")
            return
        self._ensure_started()

    def record_now(self, entry: AuditLogEntry) -> None:
        """その場で書き、書けなければ例外にする（残せないなら操作を失敗にする管理 SQL の監査）。"""
        self.store.append([entry])
        target = audit_target_var.get()
        if target is not None:
            target.recorded = entry.result

    def _ensure_started(self) -> None:
        # 最初の記録のときに始める（gunicorn の fork の後に、worker ごとに 1 本になる）。
        if self._thread is not None and self._thread.is_alive():
            return
        with self._lock:
            if self._stopping.is_set() or (self._thread is not None and self._thread.is_alive()):
                return
            self._thread = threading.Thread(target=self._run, name="audit-log-writer", daemon=True)
            self._thread.start()

    def close(self, timeout: float = 5.0) -> None:
        """積んである記録を書いてから止める（製品の lifespan の終わり。接続 pool を閉じる前）。"""
        self._stopping.set()
        if self._thread is not None:
            self._thread.join(timeout)
        if not self._queue.empty():
            _log_lost(self._queue.qsize(), "shutdown")

    def _run(self) -> None:
        while True:
            try:
                batch = [self._queue.get(timeout=0.5)]
            except queue.Empty:
                if self._stopping.is_set():
                    return
                continue
            while len(batch) < BATCH_SIZE:
                try:
                    batch.append(self._queue.get_nowait())
                except queue.Empty:
                    break
            self._write(batch)
            self._purge_if_due()

    def _write(self, batch: list[AuditLogEntry]) -> None:
        deadline = time.monotonic() + RETRY_SECONDS
        while True:
            try:
                self.store.append(batch)
                return
            except Exception as exc:
                retry = is_oracle_connection_error(exc) and time.monotonic() < deadline
                if retry and not self._stopping.wait(RETRY_INTERVAL_SECONDS):
                    continue
                if len(batch) == 1 or is_oracle_connection_error(exc):
                    _log_lost(len(batch), "write_failed", exc)
                    return
                # 書けない行が 1 つあっても、同じまとまりのほかの行は残す。
                for entry in batch:
                    self._write([entry])
                return

    def _purge_if_due(self) -> None:
        now = time.monotonic()
        days = self._retention_days()
        if days <= 0 or now < self._next_purge_at:
            return
        self._next_purge_at = now + PURGE_INTERVAL_SECONDS
        try:
            deleted = self.store.purge(datetime.now(UTC) - timedelta(days=days))
        except Exception as exc:
            logger.warning("audit_log_purge_failed", extra=_error_fields(exc))
            return
        if deleted:
            logger.info("audit_log_purged", extra={"rows": deleted, "retention_days": days})

    # ---- 読み取り ----

    def search(
        self, query: AuditLogQuery, *, limit: int, offset: int
    ) -> tuple[list[AuditLogEntry], int]:
        return self.store.search(query, limit=limit, offset=offset)

    def iterate(self, query: AuditLogQuery) -> Iterator[AuditLogEntry]:
        return self.store.iterate(query)

    def get(self, log_id: str) -> AuditLogEntry | None:
        return self.store.get(log_id)


def _error_fields(exc: Exception) -> dict[str, object]:
    return {
        "error_type": type(exc).__name__,
        "error_codes": ",".join(oracle_error_codes(exc)) or None,
    }


def _log_lost(rows: int, reason: str, exc: Exception | None = None) -> None:
    """失った記録の件数と理由（記録の中身はログに出さない）。"""
    logger.error(
        "audit_log_lost",
        extra={"rows": rows, "reason": reason, **(_error_fields(exc) if exc else {})},
    )
