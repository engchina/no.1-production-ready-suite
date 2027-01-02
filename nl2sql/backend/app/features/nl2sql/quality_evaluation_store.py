"""品質評価の job/result の memory / Oracle repository。"""

from __future__ import annotations

import json
import logging
import threading
from collections import defaultdict
from collections.abc import Callable, Mapping
from contextlib import AbstractContextManager
from datetime import UTC, datetime, timedelta
from importlib import import_module
from typing import Any, Protocol

from pr_backend_core.api import (
    ListSort,
    offset_fetch_binds,
    offset_fetch_clause,
    sort_order_by_sql,
    sort_rows,
)
from pr_backend_core.name_order import natural_name_key
from pr_backend_core.oracle_name_order import natural_name_order_sql

from .oracle_lob import configure_clob_fetch_as_text, execute_with_clob
from .quality_evaluation_models import (
    QualityEvaluationJobRecord,
    QualityEvaluationListedJob,
    QualityEvaluationResult,
    QualityEvaluationStatus,
    QualityEvaluationVerdict,
)

logger = logging.getLogger(__name__)

_ACTIVE_STATUSES = {QualityEvaluationStatus.PENDING, QualityEvaluationStatus.RUNNING}
_UNFINISHED_STATUSES = {QualityEvaluationStatus.FAILED, QualityEvaluationStatus.CANCELLED}

# lease が切れてからこの時間を過ぎた実行中の job は引き継がず、中断として終える（#7363）。
# 再起動・再配備・DB の夜間の停止からは続けられる長さにする。上限の中で設定が変わった場合の、
# 設定の違う結果の混ざりは防がない。
STALE_JOB_AFTER = timedelta(hours=24)
STALE_JOB_MESSAGE = (
    "品質評価の実行が長い間止まっていたため、中断しました。もう一度実行してください。"
)


def _interrupt_if_stale(
    job: QualityEvaluationJobRecord, *, now: datetime
) -> QualityEvaluationJobRecord | None:
    """長く放置された実行中の job を、中断として終えた形にする。引き継いでよければ None。

    実行中だった試行は測っていないので、結果を作らずに一覧から外す。
    """
    if job.status != QualityEvaluationStatus.RUNNING:
        return None
    stopped_at = datetime.fromisoformat(job.lease_expires_at or job.updated_at)
    if now - stopped_at <= STALE_JOB_AFTER:
        return None
    logger.warning(
        "quality_evaluation_interrupted",
        extra={"job_id": job.job_id, "profile_id": job.profile_id},
    )
    return job.model_copy(
        update={
            "status": QualityEvaluationStatus.FAILED,
            "error_message": STALE_JOB_MESSAGE,
            "running_attempts": [],
            "lease_expires_at": None,
            "finished_at": now.isoformat(),
            "updated_at": now.isoformat(),
        },
        deep=True,
    )


def _with_result_counts(
    job: QualityEvaluationJobRecord, results: list[QualityEvaluationResult]
) -> QualityEvaluationJobRecord:
    """途中で終わった job の件数を、保存した結果から数え直す（#7370）。

    結果の保存と件数の更新は別の処理なので、その間に中止・失敗・中断すると件数が少ないまま残る。
    """
    return job.model_copy(
        update={
            "completed_attempts": len(results),
            "success_count": sum(item.generation_succeeded for item in results),
            "error_count": sum(bool(item.generation_error or item.judge_error) for item in results),
        },
        deep=True,
    )


def correct_rate(verdicts: list[QualityEvaluationVerdict]) -> float | None:
    """判定の正解率（正しい ÷ 全試行）。結果が無ければ None。"""
    if not verdicts:
        return None
    return verdicts.count(QualityEvaluationVerdict.CORRECT) / len(verdicts)


def _canonical_json(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"), sort_keys=True)


def _read_lob(value: Any) -> str:
    if value is None:
        return ""
    reader = getattr(value, "read", None)
    raw = reader() if callable(reader) else value
    if isinstance(raw, (Mapping, list, tuple)):
        return _canonical_json(raw)
    if isinstance(raw, bytes):
        return raw.decode("utf-8")
    return str(raw or "")


class QualityEvaluationRepository(Protocol):
    mode: str

    def save_job(
        self, job: QualityEvaluationJobRecord, *, workbook: bytes | None = None
    ) -> QualityEvaluationJobRecord:
        """job を保存する。`workbook`（投入した Excel の原本）は同じ transaction で保存する。"""
        ...

    def get_workbook(self, job_id: str) -> bytes | None:
        """job に投入した Excel の原本。保存していない job は None。"""
        ...

    def save_job_if_active(
        self, job: QualityEvaluationJobRecord
    ) -> QualityEvaluationJobRecord | None: ...

    def save_job_if_worker_current(
        self, job: QualityEvaluationJobRecord, *, worker_id: str, attempt_no: int
    ) -> QualityEvaluationJobRecord | None: ...

    def get_job(self, job_id: str) -> QualityEvaluationJobRecord | None: ...

    def list_jobs(
        self,
        *,
        offset: int,
        limit: int,
        profile_ids: set[str] | None = None,
        sort: ListSort | None = None,
    ) -> tuple[list[QualityEvaluationListedJob], int]: ...

    def delete_job(self, job_id: str) -> QualityEvaluationJobRecord | None: ...

    def claim_job(
        self, *, worker_id: str, lease_seconds: float, job_id: str | None = None
    ) -> QualityEvaluationJobRecord | None:
        """待機中か lease が切れた job を 1 件取得する。長く放置された job は中断にして飛ばす。"""
        ...

    def save_result(self, result: QualityEvaluationResult) -> bool: ...

    def save_result_if_worker_current(
        self, result: QualityEvaluationResult, *, worker_id: str, attempt_no: int
    ) -> bool: ...

    def has_result(self, *, job_id: str, case_no: int, repetition_no: int) -> bool: ...

    def list_results(
        self, *, job_id: str, offset: int, limit: int, sort: ListSort | None = None
    ) -> tuple[list[QualityEvaluationResult], int]: ...

    def all_results(self, job_id: str) -> list[QualityEvaluationResult]: ...


_CASE_ID_SQL = "JSON_VALUE(PAYLOAD_JSON, '$.case_id' RETURNING VARCHAR2(4000) NULL ON ERROR)"
# ケース別結果の、列見出しでの並べ替え（#7461。`GET /quality-evaluations/{job_id}/results`）。
RESULT_SORT_SQL: dict[str, str | tuple[str, ...]] = {
    "case": (natural_name_order_sql(_CASE_ID_SQL), _CASE_ID_SQL),
    "repetition": "REPETITION_NO",
    "judgement": "VERDICT",
    "elapsed": "JSON_VALUE(PAYLOAD_JSON, '$.total_elapsed_ms' RETURNING NUMBER NULL ON ERROR)",
}
_RESULT_SORT_VALUES: dict[str, Callable[[QualityEvaluationResult], Any]] = {
    "case": lambda item: natural_name_key(item.case_id),
    "repetition": lambda item: item.repetition_no,
    "judgement": lambda item: item.verdict.value,
    "elapsed": lambda item: item.total_elapsed_ms,
}

# 過去の評価の一覧の並べ替え（`GET /quality-evaluations`。D-7494）。`rates` は結果の表を評価ごとに
# 1 回でまとめたもの。終わっていない評価は、途中の値を出さない。
_CORRECT_RATE_SQL = (
    "CASE WHEN jobs.STATUS NOT IN ('pending', 'running') THEN rates.CORRECT_RATE END"
)
_LISTED_JOBS_SQL = (
    "NL2SQL_EVALUATION_JOBS jobs LEFT JOIN (SELECT JOB_ID, "
    "AVG(CASE VERDICT WHEN 'correct' THEN 1 ELSE 0 END) CORRECT_RATE "
    "FROM NL2SQL_EVALUATION_RESULTS GROUP BY JOB_ID) rates ON rates.JOB_ID = jobs.JOB_ID"
)
JOB_SORT_SQL: dict[str, str | tuple[str, ...]] = {
    "created_at": "jobs.CREATED_AT",
    "profile": natural_name_order_sql(
        "JSON_VALUE(jobs.PAYLOAD_JSON, '$.profile_name' RETURNING VARCHAR2(4000) NULL ON ERROR)"
    ),
    "status": "jobs.STATUS",
    "case_count": (
        "JSON_VALUE(jobs.PAYLOAD_JSON, '$.cases.size()' RETURNING NUMBER NULL ON ERROR)"
    ),
    "correct_rate": _CORRECT_RATE_SQL,
}
_JOB_SORT_VALUES: dict[str, Callable[[QualityEvaluationListedJob], Any]] = {
    "created_at": lambda item: item.job.created_at,
    "profile": lambda item: natural_name_key(item.job.profile_name),
    "status": lambda item: item.job.status.value,
    "case_count": lambda item: len(item.job.cases),
    "correct_rate": lambda item: item.correct_rate,
}


class MemoryQualityEvaluationRepository:
    mode = "memory"

    def __init__(self) -> None:
        self._lock = threading.RLock()
        self._jobs: dict[str, QualityEvaluationJobRecord] = {}
        self._results: dict[tuple[str, int, int], QualityEvaluationResult] = {}
        self._workbooks: dict[str, bytes] = {}

    def save_job(
        self, job: QualityEvaluationJobRecord, *, workbook: bytes | None = None
    ) -> QualityEvaluationJobRecord:
        with self._lock:
            self._jobs[job.job_id] = job.model_copy(deep=True)
            if workbook is not None:
                self._workbooks[job.job_id] = workbook
            return job.model_copy(deep=True)

    def get_workbook(self, job_id: str) -> bytes | None:
        with self._lock:
            return self._workbooks.get(job_id)

    def save_job_if_active(
        self, job: QualityEvaluationJobRecord
    ) -> QualityEvaluationJobRecord | None:
        with self._lock:
            current = self._jobs.get(job.job_id)
            if current is None or current.status not in {
                QualityEvaluationStatus.PENDING,
                QualityEvaluationStatus.RUNNING,
            }:
                return None
            return self._save_counted_locked(job)

    def save_job_if_worker_current(
        self, job: QualityEvaluationJobRecord, *, worker_id: str, attempt_no: int
    ) -> QualityEvaluationJobRecord | None:
        with self._lock:
            current = self._jobs.get(job.job_id)
            if (
                current is None
                or current.status != QualityEvaluationStatus.RUNNING
                or current.worker_id != worker_id
                or current.attempt_no != attempt_no
            ):
                return None
            return self._save_counted_locked(job)

    def _save_counted_locked(self, job: QualityEvaluationJobRecord) -> QualityEvaluationJobRecord:
        if job.status in _UNFINISHED_STATUSES:
            job = _with_result_counts(job, self.all_results(job.job_id))
        self._jobs[job.job_id] = job.model_copy(deep=True)
        return job.model_copy(deep=True)

    def get_job(self, job_id: str) -> QualityEvaluationJobRecord | None:
        with self._lock:
            job = self._jobs.get(job_id)
            return job.model_copy(deep=True) if job else None

    def list_jobs(
        self,
        *,
        offset: int,
        limit: int,
        profile_ids: set[str] | None = None,
        sort: ListSort | None = None,
    ) -> tuple[list[QualityEvaluationListedJob], int]:
        with self._lock:
            jobs = sorted(
                (
                    item
                    for item in self._jobs.values()
                    if profile_ids is None or (item.profile_id or "default") in profile_ids
                ),
                key=lambda item: (item.created_at, item.job_id),
                reverse=True,
            )
            verdicts: dict[str, list[QualityEvaluationVerdict]] = defaultdict(list)
            for result in self._results.values():
                verdicts[result.job_id].append(result.verdict)
            listed = sort_rows(
                (
                    QualityEvaluationListedJob(
                        item,
                        correct_rate(verdicts[item.job_id])
                        if item.status not in _ACTIVE_STATUSES
                        else None,
                    )
                    for item in jobs
                ),
                sort,
                _JOB_SORT_VALUES,
            )
            return [
                item._replace(job=item.job.model_copy(deep=True))
                for item in listed[offset : offset + limit]
            ], len(listed)

    def delete_job(self, job_id: str) -> QualityEvaluationJobRecord | None:
        with self._lock:
            job = self._jobs.pop(job_id, None)
            if job is None:
                return None
            self._workbooks.pop(job_id, None)
            self._results = {
                key: result for key, result in self._results.items() if key[0] != job_id
            }
            return job.model_copy(deep=True)

    def claim_job(
        self, *, worker_id: str, lease_seconds: float, job_id: str | None = None
    ) -> QualityEvaluationJobRecord | None:
        now = datetime.now(UTC)
        with self._lock:
            candidates = sorted(
                self._jobs.values(), key=lambda item: (item.created_at, item.job_id)
            )
            for current in candidates:
                if job_id and current.job_id != job_id:
                    continue
                expired = (
                    not current.lease_expires_at
                    or datetime.fromisoformat(current.lease_expires_at.replace("Z", "+00:00"))
                    <= now
                )
                if current.status != QualityEvaluationStatus.PENDING and not (
                    current.status == QualityEvaluationStatus.RUNNING and expired
                ):
                    continue
                interrupted = _interrupt_if_stale(current, now=now)
                if interrupted is not None:
                    self._save_counted_locked(interrupted)
                    continue
                claimed = current.model_copy(
                    update={
                        "status": QualityEvaluationStatus.RUNNING,
                        "started_at": current.started_at or now.isoformat(),
                        "worker_id": worker_id,
                        "heartbeat_at": now.isoformat(),
                        "lease_expires_at": (
                            now + timedelta(seconds=max(30.0, lease_seconds))
                        ).isoformat(),
                        "attempt_no": current.attempt_no + 1,
                        "updated_at": now.isoformat(),
                    },
                    deep=True,
                )
                self._jobs[claimed.job_id] = claimed
                return claimed.model_copy(deep=True)
        return None

    def save_result(self, result: QualityEvaluationResult) -> bool:
        key = (result.job_id, result.case_no, result.repetition_no)
        with self._lock:
            if key in self._results:
                return False
            self._results[key] = result.model_copy(deep=True)
            return True

    def save_result_if_worker_current(
        self, result: QualityEvaluationResult, *, worker_id: str, attempt_no: int
    ) -> bool:
        key = (result.job_id, result.case_no, result.repetition_no)
        with self._lock:
            current = self._jobs.get(result.job_id)
            if (
                current is None
                or current.status != QualityEvaluationStatus.RUNNING
                or current.worker_id != worker_id
                or current.attempt_no != attempt_no
                or key in self._results
            ):
                return False
            self._results[key] = result.model_copy(deep=True)
            return True

    def has_result(self, *, job_id: str, case_no: int, repetition_no: int) -> bool:
        with self._lock:
            return (job_id, case_no, repetition_no) in self._results

    def list_results(
        self, *, job_id: str, offset: int, limit: int, sort: ListSort | None = None
    ) -> tuple[list[QualityEvaluationResult], int]:
        with self._lock:
            results = sorted(
                (item for key, item in self._results.items() if key[0] == job_id),
                key=lambda item: (item.case_no, item.repetition_no),
            )
            results = sort_rows(results, sort, _RESULT_SORT_VALUES)
            return [item.model_copy(deep=True) for item in results[offset : offset + limit]], len(
                results
            )

    def all_results(self, job_id: str) -> list[QualityEvaluationResult]:
        return self.list_results(job_id=job_id, offset=0, limit=1_000_000)[0]


class OracleQualityEvaluationRepository:
    mode = "oracle"

    def __init__(self, *, connection_factory: Callable[[], AbstractContextManager[Any]]) -> None:
        self._connection_factory = connection_factory

    @staticmethod
    def _job_binds(job: QualityEvaluationJobRecord) -> dict[str, Any]:
        payload = _canonical_json(job.model_dump(mode="json"))
        return {
            "job_id": job.job_id,
            "status": job.status.value,
            "profile_id": job.profile_id,
            "worker_id": job.worker_id or None,
            "heartbeat_at": datetime.fromisoformat(job.heartbeat_at) if job.heartbeat_at else None,
            "lease_expires_at": (
                datetime.fromisoformat(job.lease_expires_at) if job.lease_expires_at else None
            ),
            "attempt_no": job.attempt_no,
            "payload": payload,
        }

    def save_job(
        self, job: QualityEvaluationJobRecord, *, workbook: bytes | None = None
    ) -> QualityEvaluationJobRecord:
        binds = self._job_binds(job)
        with self._connection_factory() as connection, connection.cursor() as cursor:
            try:
                execute_with_clob(
                    cursor,
                    "MERGE INTO NL2SQL_EVALUATION_JOBS t USING (SELECT :job_id JOB_ID FROM DUAL) s "
                    "ON (t.JOB_ID = s.JOB_ID) WHEN MATCHED THEN UPDATE SET "
                    "t.STATUS = :status, t.PROFILE_ID = :profile_id, t.WORKER_ID = :worker_id, "
                    "t.HEARTBEAT_AT = :heartbeat_at, t.LEASE_EXPIRES_AT = :lease_expires_at, "
                    "t.ATTEMPT_NO = :attempt_no, t.PAYLOAD_JSON = :payload, "
                    "t.UPDATED_AT = SYSTIMESTAMP WHEN NOT MATCHED THEN INSERT "
                    "(JOB_ID, STATUS, PROFILE_ID, WORKER_ID, HEARTBEAT_AT, LEASE_EXPIRES_AT, "
                    "ATTEMPT_NO, PAYLOAD_JSON) VALUES (:job_id, :status, :profile_id, :worker_id, "
                    ":heartbeat_at, :lease_expires_at, :attempt_no, :payload)",
                    binds,
                )
                if workbook is not None:
                    # 中身は 32,767 byte を超える。型を指定しないと bind が RAW になる。
                    cursor.setinputsizes(content=import_module("oracledb").DB_TYPE_BLOB)
                    cursor.execute(
                        "INSERT INTO NL2SQL_EVALUATION_WORKBOOKS (JOB_ID, CONTENT) "
                        "VALUES (:job_id, :content)",
                        {"job_id": job.job_id, "content": workbook},
                    )
                connection.commit()
            except Exception:
                connection.rollback()
                raise
        return job.model_copy(deep=True)

    def get_workbook(self, job_id: str) -> bytes | None:
        with self._connection_factory() as connection, connection.cursor() as cursor:
            cursor.execute(
                "SELECT CONTENT FROM NL2SQL_EVALUATION_WORKBOOKS WHERE JOB_ID = :job_id",
                {"job_id": job_id},
            )
            row = cursor.fetchone()
            # BLOB は接続を閉じる前に読む。
            return bytes(row[0].read()) if row else None

    def save_job_if_active(
        self, job: QualityEvaluationJobRecord
    ) -> QualityEvaluationJobRecord | None:
        binds = self._job_binds(job)
        with self._connection_factory() as connection, connection.cursor() as cursor:
            try:
                execute_with_clob(
                    cursor,
                    "UPDATE NL2SQL_EVALUATION_JOBS SET STATUS = :status, "
                    "PROFILE_ID = :profile_id, WORKER_ID = :worker_id, "
                    "HEARTBEAT_AT = :heartbeat_at, LEASE_EXPIRES_AT = :lease_expires_at, "
                    "ATTEMPT_NO = :attempt_no, PAYLOAD_JSON = :payload, "
                    "UPDATED_AT = SYSTIMESTAMP WHERE JOB_ID = :job_id "
                    "AND STATUS IN ('pending', 'running')",
                    binds,
                )
                if getattr(cursor, "rowcount", 0) == 0:
                    connection.commit()
                    return None
                saved = self._recount_if_unfinished(connection, job)
                connection.commit()
                return saved
            except Exception:
                connection.rollback()
                raise

    def save_job_if_worker_current(
        self, job: QualityEvaluationJobRecord, *, worker_id: str, attempt_no: int
    ) -> QualityEvaluationJobRecord | None:
        binds = {
            **self._job_binds(job),
            "expected_worker_id": worker_id,
            "expected_attempt_no": attempt_no,
        }
        with self._connection_factory() as connection, connection.cursor() as cursor:
            try:
                execute_with_clob(
                    cursor,
                    "UPDATE NL2SQL_EVALUATION_JOBS SET STATUS = :status, "
                    "PROFILE_ID = :profile_id, WORKER_ID = :worker_id, "
                    "HEARTBEAT_AT = :heartbeat_at, LEASE_EXPIRES_AT = :lease_expires_at, "
                    "ATTEMPT_NO = :attempt_no, PAYLOAD_JSON = :payload, "
                    "UPDATED_AT = SYSTIMESTAMP WHERE JOB_ID = :job_id "
                    "AND STATUS = 'running' AND WORKER_ID = :expected_worker_id "
                    "AND ATTEMPT_NO = :expected_attempt_no",
                    binds,
                )
                if getattr(cursor, "rowcount", 0) == 0:
                    connection.commit()
                    return None
                saved = self._recount_if_unfinished(connection, job)
                connection.commit()
                return saved
            except Exception:
                connection.rollback()
                raise

    def _recount_if_unfinished(
        self, connection: Any, job: QualityEvaluationJobRecord
    ) -> QualityEvaluationJobRecord:
        """中止・失敗で保存した job の件数を、同じ transaction で結果から数え直す。

        呼び出し元の UPDATE が job の行を lock した後に読む。結果の保存も同じ行を先に lock する
        （``save_result_if_worker_current``）ので、数えた後に結果は増えない。
        """
        if job.status not in _UNFINISHED_STATUSES:
            return job.model_copy(deep=True)
        # claim_job の cursor は 1 行ずつ読む設定なので、別の cursor で読む。
        with connection.cursor() as cursor:
            counted = _with_result_counts(job, self._select_results(cursor, job.job_id))
            execute_with_clob(
                cursor,
                "UPDATE NL2SQL_EVALUATION_JOBS SET PAYLOAD_JSON = :payload WHERE JOB_ID = :job_id",
                {
                    "payload": _canonical_json(counted.model_dump(mode="json")),
                    "job_id": job.job_id,
                },
            )
        return counted

    def get_job(self, job_id: str) -> QualityEvaluationJobRecord | None:
        with self._connection_factory() as connection, connection.cursor() as cursor:
            configure_clob_fetch_as_text(cursor)
            cursor.execute(
                "SELECT PAYLOAD_JSON FROM NL2SQL_EVALUATION_JOBS WHERE JOB_ID = :job_id",
                {"job_id": job_id},
            )
            row = cursor.fetchone()
            raw = _read_lob(row[0]) if row else ""
        return QualityEvaluationJobRecord.model_validate_json(raw) if raw else None

    def list_jobs(
        self,
        *,
        offset: int,
        limit: int,
        profile_ids: set[str] | None = None,
        sort: ListSort | None = None,
    ) -> tuple[list[QualityEvaluationListedJob], int]:
        profile_values = sorted(profile_ids) if profile_ids is not None else None
        if profile_values == []:
            return [], 0
        where_sql = ""
        filter_binds: dict[str, Any] = {}
        if profile_values is not None:
            placeholders: list[str] = []
            for index, profile_id in enumerate(profile_values):
                bind_name = f"profile_id_{index}"
                placeholders.append(f":{bind_name}")
                filter_binds[bind_name] = profile_id
            where_sql = (
                f" WHERE COALESCE(NULLIF(PROFILE_ID, ''), 'default') IN ({', '.join(placeholders)})"
            )
        with self._connection_factory() as connection, connection.cursor() as cursor:
            configure_clob_fetch_as_text(cursor)
            cursor.execute(
                "SELECT COUNT(*) FROM NL2SQL_EVALUATION_JOBS" + where_sql,  # nosec B608
                filter_binds,
            )
            total = int(cursor.fetchone()[0])
            order_by = sort_order_by_sql(
                sort, JOB_SORT_SQL, default="jobs.CREATED_AT DESC, jobs.JOB_ID DESC"
            )
            cursor.execute(
                # 並びと offset_fetch_clause は定数の文（利用者の入力は bind で渡す）。
                f"SELECT jobs.PAYLOAD_JSON, {_CORRECT_RATE_SQL} "  # nosec B608
                f"FROM {_LISTED_JOBS_SQL}{where_sql} ORDER BY {order_by} " + offset_fetch_clause(),
                {**filter_binds, **offset_fetch_binds(offset=offset, limit=limit)},
            )
            rows = [(_read_lob(row[0]), row[1]) for row in cursor.fetchall()]
        jobs = [
            QualityEvaluationListedJob(
                QualityEvaluationJobRecord.model_validate_json(raw),
                None if rate is None else float(rate),
            )
            for raw, rate in rows
        ]
        return jobs, total

    def delete_job(self, job_id: str) -> QualityEvaluationJobRecord | None:
        with self._connection_factory() as connection, connection.cursor() as cursor:
            configure_clob_fetch_as_text(cursor)
            try:
                cursor.execute(
                    "SELECT PAYLOAD_JSON FROM NL2SQL_EVALUATION_JOBS WHERE JOB_ID = :job_id",
                    {"job_id": job_id},
                )
                row = cursor.fetchone()
                if row is None:
                    connection.commit()
                    return None
                current = QualityEvaluationJobRecord.model_validate_json(_read_lob(row[0]))
                cursor.execute(
                    "DELETE FROM NL2SQL_EVALUATION_JOBS WHERE JOB_ID = :job_id",
                    {"job_id": job_id},
                )
                connection.commit()
                return current
            except Exception:
                connection.rollback()
                raise

    def claim_job(
        self, *, worker_id: str, lease_seconds: float, job_id: str | None = None
    ) -> QualityEvaluationJobRecord | None:
        now = datetime.now(UTC)
        lease = now + timedelta(seconds=max(30.0, lease_seconds))
        predicate = (
            "(STATUS = 'pending' OR (STATUS = 'running' AND "
            "(LEASE_EXPIRES_AT IS NULL OR LEASE_EXPIRES_AT <= SYSTIMESTAMP)))"
        )
        select_binds: dict[str, Any] = {}
        if job_id:
            predicate += " AND JOB_ID = :job_id"
            select_binds["job_id"] = job_id
        sql = (
            "SELECT JOB_ID, PAYLOAD_JSON FROM NL2SQL_EVALUATION_JOBS WHERE "  # nosec B608
            + predicate
            + " ORDER BY CREATED_AT, JOB_ID FOR UPDATE SKIP LOCKED"
        )
        with self._connection_factory() as connection, connection.cursor() as cursor:
            configure_clob_fetch_as_text(cursor)
            try:
                # SKIP LOCKED の lock は fetch 時に取得される。Oracle で禁止される
                # FETCH FIRST との併用を避け、内部 fetch を 1 行へ限定する。
                cursor.prefetchrows = 0
                cursor.arraysize = 1
                while True:
                    cursor.execute(sql, select_binds)
                    row = cursor.fetchone()
                    if row is None:
                        connection.commit()
                        return None
                    current = QualityEvaluationJobRecord.model_validate_json(_read_lob(row[1]))
                    interrupted = _interrupt_if_stale(current, now=now)
                    if interrupted is None:
                        break
                    # 中断にした job は次の検索の対象から外れる（同じ job を繰り返さない）。
                    execute_with_clob(
                        cursor,
                        "UPDATE NL2SQL_EVALUATION_JOBS SET STATUS = :status, "
                        "LEASE_EXPIRES_AT = NULL, PAYLOAD_JSON = :payload, "
                        "UPDATED_AT = SYSTIMESTAMP WHERE JOB_ID = :job_id",
                        {
                            "status": interrupted.status.value,
                            "payload": _canonical_json(interrupted.model_dump(mode="json")),
                            "job_id": str(row[0]),
                        },
                    )
                    self._recount_if_unfinished(connection, interrupted)
                    connection.commit()
                claimed = current.model_copy(
                    update={
                        "status": QualityEvaluationStatus.RUNNING,
                        "started_at": current.started_at or now.isoformat(),
                        "worker_id": worker_id,
                        "heartbeat_at": now.isoformat(),
                        "lease_expires_at": lease.isoformat(),
                        "attempt_no": current.attempt_no + 1,
                        "updated_at": now.isoformat(),
                    },
                    deep=True,
                )
                execute_with_clob(
                    cursor,
                    "UPDATE NL2SQL_EVALUATION_JOBS SET STATUS = 'running', "
                    "WORKER_ID = :worker_id, HEARTBEAT_AT = :heartbeat_at, "
                    "LEASE_EXPIRES_AT = :lease_expires_at, ATTEMPT_NO = ATTEMPT_NO + 1, "
                    "PAYLOAD_JSON = :payload, UPDATED_AT = SYSTIMESTAMP WHERE JOB_ID = :job_id",
                    {
                        "worker_id": worker_id,
                        "heartbeat_at": now,
                        "lease_expires_at": lease,
                        "payload": _canonical_json(claimed.model_dump(mode="json")),
                        "job_id": str(row[0]),
                    },
                )
                connection.commit()
                return claimed
            except Exception:
                connection.rollback()
                raise

    def save_result(self, result: QualityEvaluationResult) -> bool:
        payload = _canonical_json(result.model_dump(mode="json"))
        with self._connection_factory() as connection, connection.cursor() as cursor:
            try:
                execute_with_clob(
                    cursor,
                    "INSERT INTO NL2SQL_EVALUATION_RESULTS "
                    "(RESULT_ID, JOB_ID, CASE_NO, REPETITION_NO, RESULT_STATUS, "
                    "VERDICT, PAYLOAD_JSON) VALUES (:result_id, :job_id, :case_no, "
                    ":repetition_no, :result_status, :verdict, :payload)",
                    {
                        "result_id": result.result_id,
                        "job_id": result.job_id,
                        "case_no": result.case_no,
                        "repetition_no": result.repetition_no,
                        "result_status": (
                            "error"
                            if result.generation_error or result.judge_error
                            else "completed"
                        ),
                        "verdict": result.verdict.value,
                        "payload": payload,
                    },
                )
                connection.commit()
                return True
            except Exception as exc:
                connection.rollback()
                if "ORA-00001" in str(exc).upper():
                    return False
                raise

    def save_result_if_worker_current(
        self, result: QualityEvaluationResult, *, worker_id: str, attempt_no: int
    ) -> bool:
        payload = _canonical_json(result.model_dump(mode="json"))
        with self._connection_factory() as connection, connection.cursor() as cursor:
            try:
                # 中止・失敗の確定と前後しないよう、job の行を先に lock する（#7370）。
                cursor.execute(
                    "SELECT 1 FROM NL2SQL_EVALUATION_JOBS WHERE JOB_ID = :job_id FOR UPDATE",
                    {"job_id": result.job_id},
                )
                execute_with_clob(
                    cursor,
                    "INSERT INTO NL2SQL_EVALUATION_RESULTS "
                    "(RESULT_ID, JOB_ID, CASE_NO, REPETITION_NO, RESULT_STATUS, "
                    "VERDICT, PAYLOAD_JSON) SELECT :result_id, :job_id, :case_no, "
                    ":repetition_no, :result_status, :verdict, :payload FROM DUAL WHERE EXISTS "
                    "(SELECT 1 FROM NL2SQL_EVALUATION_JOBS WHERE JOB_ID = :job_id "
                    "AND STATUS = 'running' AND WORKER_ID = :worker_id "
                    "AND ATTEMPT_NO = :attempt_no)",
                    {
                        "result_id": result.result_id,
                        "job_id": result.job_id,
                        "case_no": result.case_no,
                        "repetition_no": result.repetition_no,
                        "result_status": (
                            "error"
                            if result.generation_error or result.judge_error
                            else "completed"
                        ),
                        "verdict": result.verdict.value,
                        "payload": payload,
                        "worker_id": worker_id,
                        "attempt_no": attempt_no,
                    },
                )
                inserted = getattr(cursor, "rowcount", 0) > 0
                connection.commit()
                return inserted
            except Exception as exc:
                connection.rollback()
                if "ORA-00001" in str(exc).upper():
                    return False
                raise

    def has_result(self, *, job_id: str, case_no: int, repetition_no: int) -> bool:
        with self._connection_factory() as connection, connection.cursor() as cursor:
            cursor.execute(
                "SELECT 1 FROM NL2SQL_EVALUATION_RESULTS WHERE JOB_ID = :job_id "
                "AND CASE_NO = :case_no "
                "AND REPETITION_NO = :repetition_no FETCH FIRST 1 ROWS ONLY",
                {
                    "job_id": job_id,
                    "case_no": case_no,
                    "repetition_no": repetition_no,
                },
            )
            return cursor.fetchone() is not None

    def list_results(
        self, *, job_id: str, offset: int, limit: int, sort: ListSort | None = None
    ) -> tuple[list[QualityEvaluationResult], int]:
        with self._connection_factory() as connection, connection.cursor() as cursor:
            configure_clob_fetch_as_text(cursor)
            cursor.execute(
                "SELECT COUNT(*) FROM NL2SQL_EVALUATION_RESULTS WHERE JOB_ID = :job_id",
                {"job_id": job_id},
            )
            total = int(cursor.fetchone()[0])
            order_by = sort_order_by_sql(sort, RESULT_SORT_SQL, default="CASE_NO, REPETITION_NO")
            cursor.execute(
                # 並びと offset_fetch_clause は定数の文（利用者の入力は bind で渡す）。
                "SELECT PAYLOAD_JSON FROM NL2SQL_EVALUATION_RESULTS WHERE JOB_ID = :job_id "  # nosec B608
                f"ORDER BY {order_by} " + offset_fetch_clause(),
                {"job_id": job_id, **offset_fetch_binds(offset=offset, limit=limit)},
            )
            rows = cursor.fetchall()
            raw_results = [_read_lob(row[0]) for row in rows]
        results = [QualityEvaluationResult.model_validate_json(raw) for raw in raw_results]
        return results, total

    @staticmethod
    def _select_results(cursor: Any, job_id: str) -> list[QualityEvaluationResult]:
        configure_clob_fetch_as_text(cursor)
        cursor.execute(
            "SELECT PAYLOAD_JSON FROM NL2SQL_EVALUATION_RESULTS WHERE JOB_ID = :job_id "
            "ORDER BY CASE_NO, REPETITION_NO",
            {"job_id": job_id},
        )
        return [
            QualityEvaluationResult.model_validate_json(_read_lob(row[0]))
            for row in cursor.fetchall()
        ]

    def all_results(self, job_id: str) -> list[QualityEvaluationResult]:
        with self._connection_factory() as connection, connection.cursor() as cursor:
            return self._select_results(cursor, job_id)
