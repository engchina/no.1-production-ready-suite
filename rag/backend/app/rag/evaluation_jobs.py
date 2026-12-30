"""品質評価の job（非同期の実行・進捗・取り消し。#390）。

golden set の評価（`/run`）は、ケースごとに回答生成（最長
`rag_answer_timeout_seconds`）を行うため、同期の HTTP の待ちに収まらない。job にして、投入 →
状態の取得（進捗: 終わったケースの数 / 全体・今のケース・経過時間）→ 結果の流れにする。

実行と保存:
- job は投入を受けた backend のプロセスの中で `asyncio` の task として動く（取込 job のような
  別の worker には渡さない）。評価は request の文脈（利用者・対象範囲。監査にも使う）で検索する
  ため、投入した request の文脈をそのまま使う。job の表に質問・回答・根拠の本文は保存しない
  （#4107）。アップロードした Excel の本体は別に保存する（#4212。`evaluation_source_workbooks`）。
- 状態は Oracle の `rag_evaluation_jobs` に保存する（Gunicorn の複数の worker のどれに状態の取得・
  取り消しが届いても同じ結果にするため）。Oracle の接続設定が無い開発環境では、プロセスの中の
  memory に保存する。
- 実行中のプロセスは `EVALUATION_JOB_HEARTBEAT_SECONDS` ごとに heartbeat を DB の時刻で書く。
  プロセスが止まって heartbeat が `EVALUATION_JOB_STALE_SECONDS` を超えて途絶えた job は、状態の
  取得・投入のときに失敗にする（別のプロセスは引き継がない。評価はやり直せばよいため）。
- 取り消しは job の行を CANCELLED にする。実行中のプロセスは、次の heartbeat か進捗の更新で
  RUNNING でなくなったことを知り、評価の task を止める（同じプロセスならすぐに止める）。
- job 全体の時間の上限は、投入時の回答の回数（ケース × 往復）×
  `rag_answer_timeout_seconds` と `rag_evaluation_job_timeout_seconds`（最小値。既定 3600 秒）の
  大きいほうで、`RAG_EVALUATION_JOB_TIMEOUT_MAX_SECONDS`（86400 秒）を超えない（#1430。
  `evaluation_job_time_limit_seconds`）。評価はケースを 1 件ずつ回答するため、固定の上限では
  推論型のモデル（1 回の回答が数分）の評価が問の数に応じて打ち切られる。上限に達したら、
  実行中のケースを打ち切り、残りのケースは実行せずに失敗として記録して結果を返す（#383 と同じ）。
- 結果は回答の診断を外して保存する（`app.rag.evaluation_result_storage`。#4107）。保存に失敗したら、
  heartbeat を続けたまま書き直し、それでも書けなければ理由を job の失敗として残す（#4103）。
  全ケースが終わった評価を、heartbeat の途絶（プロセスの停止）に見せない。
- ケースが終わるたびに結果を `rag_evaluation_job_case_results` に 1 行ずつ保存する（#4208）。最後の
  保存の失敗・致命的な失敗・取り消し・プロセスの停止でも、終わったケースは残り、`partial_result` で
  返す。ケースの保存の失敗は評価を止めない（最後の結果には入る）。

見え方（#4811）:
- job に使った検索・回答プロファイル（主・比べる）と実行した利用者の UUID を記録する。
  プロファイルの分かる job は、そのプロファイルをすべて今使える利用者が見られる（NL2SQL の
  品質評価と同じ。system_admin は対象範囲の制限が無いので全部）。見えない job は 404。
- プロファイルの分からない job（プロファイルを使わない評価と、記録の無い古い行）は、実行した本人
  （tenant と user の hash の一致）と system_admin だけが見られる。
- 取り消しは、見える job のうち実行した本人と system_admin だけ（ほかの利用者は 403）。
"""

from __future__ import annotations

import asyncio
import contextlib
import logging
import math
import os
import socket
import uuid
from collections.abc import Awaitable, Callable, Iterable, Mapping
from dataclasses import dataclass, field, replace
from datetime import UTC, datetime, timedelta
from typing import Any, Protocol, cast

from pr_backend_core.api import ListSort, sort_rows
from pr_backend_core.bounded_calls import BoundedCallAborted

from app.clients.oracle import OracleClient, oracle_error_log_fields
from app.config import RAG_EVALUATION_JOB_TIMEOUT_MAX_SECONDS, Settings
from app.rag.evaluation import EvaluationProgressCallback, summarize_case_results
from app.rag.evaluation_paired import compare_paired
from app.rag.evaluation_result_storage import case_result_for_storage, without_answer_diagnostics
from app.rag.request_context import current_audit_request_context
from app.schemas.evaluation import (
    EVALUATION_ANSWER_MODES,
    EvaluationAnswerMode,
    EvaluationCase,
    EvaluationCaseResult,
    EvaluationComparison,
    EvaluationJob,
    EvaluationJobKind,
    EvaluationJobStatus,
    EvaluationJobSummary,
    EvaluationMetrics,
)

logger = logging.getLogger(__name__)

# 実行中のプロセスが heartbeat を書く間隔（秒）。
EVALUATION_JOB_HEARTBEAT_SECONDS = 10.0
# heartbeat がこれを超えて途絶えた RUNNING の job は、プロセスが止まったとみなして失敗にする（秒）。
EVALUATION_JOB_STALE_SECONDS = 120.0
# 完了の保存に失敗したときの書き直しの間隔（秒）。
EVALUATION_JOB_FINISH_RETRY_SECONDS: tuple[float, ...] = (5.0, 15.0, 30.0, 60.0)
# 同時に実行する品質評価の job の数の上限（全プロセスの合計）。評価は LLM を何度も呼ぶため、
# 画面と nightly が同時に動く程度に抑える。
EVALUATION_JOB_MAX_RUNNING = 2
# 終わった job の保持期間（日）。0 は無期限で、自動では削除しない（実行の記録は残す。#3235）。
EVALUATION_JOB_RETENTION_DAYS = 0
# current_case_id の列（VARCHAR2(200 CHAR)）に収める。
_CASE_ID_MAX_CHARS = 200
# lease_owner の列（VARCHAR2(128)）に収める。
_WORKER_ID_HOST_MAX_CHARS = 80

EVALUATION_JOB_CANCELLED_MESSAGE = "利用者の操作で品質評価を取り消しました。"
EVALUATION_JOB_STALE_MESSAGE = (
    "品質評価を実行していたサービスが応答しなくなったため、評価を中断しました。"
    "もう一度実行してください。"
)
EVALUATION_JOB_SHUTDOWN_MESSAGE = (
    "サービスの停止・再起動で品質評価を中断しました。もう一度実行してください。"
)
EVALUATION_JOB_LIMIT_MESSAGE = (
    "実行中の品質評価が上限の {limit} 件に達しています。"
    "実行中の評価が終わってから、もう一度実行してください。"
)
EVALUATION_JOB_NOT_FOUND_MESSAGE = "品質評価の job が見つかりません。"
EVALUATION_JOB_CANCEL_FORBIDDEN_MESSAGE = (
    "この品質評価は実行した利用者とシステム管理者だけが取り消せます。"
)
EVALUATION_JOB_ALREADY_FINISHED_MESSAGE = "この品質評価は既に終わっているため、取り消せません。"


def evaluation_answer_runs(cases: Iterable[EvaluationCase]) -> int:
    """評価で回答を作る回数。ケースごとに最初の質問と確認の質問への返答（#1284）を 1 回ずつ。"""
    return sum(1 + len(case.turns) for case in cases)


def evaluation_job_time_limit_seconds(settings: Settings, *, answer_runs: int) -> int:
    """評価 job の全体の時間の上限（秒。#1430）。

    回答の回数 × 1 回の回答の上限（`rag_answer_timeout_seconds`）にし、設定の
    `rag_evaluation_job_timeout_seconds` を最小値、`RAG_EVALUATION_JOB_TIMEOUT_MAX_SECONDS` を
    最大値にする。どの回答も上限まで掛かっても、各回答はそれぞれの上限で打ち切られて結果に残り、
    job の上限が先に残りのケースを打ち切らない。
    """
    proportional = math.ceil(max(answer_runs, 0) * settings.rag_answer_timeout_seconds)
    return min(
        RAG_EVALUATION_JOB_TIMEOUT_MAX_SECONDS,
        max(settings.rag_evaluation_job_timeout_seconds, proportional),
    )


def evaluation_job_failed_message(error: BaseException) -> str:
    """評価が例外で止まったときの文言。例外の本文（query などを含みうる）は出さない。

    1 文目は利用者の言葉で何が起きたかと対処にし、例外のクラス名は技術的な詳細として末尾の
    「エラー種別: …」に分ける（画面は「詳細」に畳む。UX 契約 messaging.md §10.3）。
    """
    if isinstance(error, BoundedCallAborted):
        # 権限・認証・モデルの設定の誤り・割り当ての使い切り（#2004）。直す所の案内を出し、
        # 例外の本文（「詳細」）は出さない。
        guidance = str(error).split(" 詳細: ", 1)[0]
        return f"品質評価を中断しました。{guidance} エラー種別: {error.kind.value}"
    return (
        "品質評価の実行中に予期しないエラーが発生したため、評価を中断しました。"
        "サーバーのログを確認して、もう一度実行してください。"
        f" エラー種別: {type(error).__name__}"
    )


def evaluation_job_save_failed_message(error: BaseException) -> str:
    """評価は終わったが結果を保存できなかったときの文言（heartbeat の途絶と分ける。#4103）。"""
    fields = oracle_error_log_fields(error)
    error_kind = fields["full_code"] or fields["error_type"]
    return (
        "品質評価は最後まで実行しましたが、結果をデータベースに保存できませんでした。"
        "サーバーのログを確認して、もう一度実行してください。"
        f" エラー種別: {error_kind}"
    )


class EvaluationJobNotFoundError(LookupError):
    """job が無いか、投入した利用者ではない。"""

    safe_for_user = True


class EvaluationJobStateError(RuntimeError):
    """終わった job を取り消そうとした。"""

    safe_for_user = True


class EvaluationJobLimitError(RuntimeError):
    """実行中の job の数が上限に達している。"""

    safe_for_user = True


class EvaluationJobForbiddenError(PermissionError):
    """見える job だが、実行した本人でも system_admin でもないので取り消せない。"""

    safe_for_user = True


@dataclass(frozen=True)
class EvaluationJobOutcome:
    """評価の結果（`EvaluationMetrics` の JSON）と artifact の id。

    artifact を保存できなかったときは id が None。
    """

    result: Mapping[str, Any]
    evaluation_run_id: str | None = None


EvaluationJobExecutor = Callable[[EvaluationProgressCallback], Awaitable[EvaluationJobOutcome]]


@dataclass(frozen=True)
class EvaluationJobCaseRow:
    """保存した 1 ケースの結果（#4208。回答の診断は外してある）。"""

    pass_index: int
    case_index: int
    case_id: str
    search_answer_profile_id: str | None
    result: Mapping[str, Any]


@dataclass
class EvaluationJobRecord:
    """保存する job の状態（query の本文は持たない）。"""

    job_id: str
    kind: EvaluationJobKind
    status: EvaluationJobStatus
    total_cases: int
    time_limit_seconds: int
    created_at: datetime
    tenant_id_hash: str | None = None
    user_id_hash: str | None = None
    completed_cases: int = 0
    current_case_id: str | None = None
    current_case_started_at: datetime | None = None
    lease_owner: str | None = None
    heartbeat_at: datetime | None = None
    error_message: str | None = None
    result: dict[str, Any] | None = field(default=None, repr=False)
    evaluation_run_id: str | None = None
    started_at: datetime | None = None
    finished_at: datetime | None = None
    # アップロードした Excel（#4212）。
    source_workbook_id: str | None = None
    # 使った検索・回答プロファイル（主・比べる）と実行した利用者の UUID（#4811）。古い行は None。
    search_answer_profile_id: str | None = None
    compare_search_answer_profile_id: str | None = None
    user_uuid: str | None = None
    # 回答の方法（#5340。chat / search）。記録の無い古い行は None（未記録）。
    answer_mode: EvaluationAnswerMode | None = None
    # 一覧の行だけが持つ全体の判定（結果の本体は読まない。#4811）。
    passed: bool | None = None
    compare_passed: bool | None = None
    # 終わった job を読むときだけ入れる、保存したケースの結果（#4208）。
    case_rows: list[EvaluationJobCaseRow] = field(default_factory=list, repr=False)


@dataclass(frozen=True)
class EvaluationJobViewer:
    """job を見る利用者（#4811。request の文脈から作る）。

    `allowed_search_answer_profile_ids` は今使える検索・回答プロファイル（None は制限なし）。
    `all_users_visible` は system_admin（`can_view_all_users_data`）。
    """

    tenant_id_hash: str | None
    user_id_hash: str | None
    all_users_visible: bool = False
    allowed_search_answer_profile_ids: frozenset[str] | None = None

    def owns(self, record: EvaluationJobRecord) -> bool:
        """実行した本人か（tenant と user の hash の一致）。"""
        return (
            record.tenant_id_hash == self.tenant_id_hash
            and record.user_id_hash == self.user_id_hash
        )

    def can_view(self, record: EvaluationJobRecord) -> bool:
        """job を見られるか（SQL の `evaluation_job_visibility_sql` と同じ規則）。"""
        if record.tenant_id_hash != self.tenant_id_hash:
            return False
        if record.search_answer_profile_id is None:
            return self.all_users_visible or self.owns(record)
        allowed = self.allowed_search_answer_profile_ids
        if allowed is None:
            return True
        compare = record.compare_search_answer_profile_id
        return record.search_answer_profile_id in allowed and (
            compare is None or compare in allowed
        )

    def can_cancel(self, record: EvaluationJobRecord) -> bool:
        """取り消せるか（見える job のうち、実行した本人と system_admin）。"""
        return self.can_view(record) and (self.all_users_visible or self.owns(record))


def current_evaluation_job_viewer() -> EvaluationJobViewer:
    """今の request の利用者を、job を見る利用者にする。"""
    context = current_audit_request_context()
    return EvaluationJobViewer(
        tenant_id_hash=context.tenant_id_hash,
        user_id_hash=context.user_id_hash,
        all_users_visible=context.all_users_visible,
        allowed_search_answer_profile_ids=context.allowed_search_answer_profile_ids,
    )


class EvaluationJobStore(Protocol):
    """job の状態の保存先（Oracle / memory）。"""

    async def create(self, record: EvaluationJobRecord) -> None: ...

    async def get(
        self, job_id: str, *, viewer: EvaluationJobViewer
    ) -> EvaluationJobRecord | None: ...

    async def list_visible(
        self,
        *,
        viewer: EvaluationJobViewer,
        offset: int,
        limit: int,
        sort: ListSort | None = None,
    ) -> tuple[list[EvaluationJobRecord], int]: ...

    async def update_progress(
        self,
        job_id: str,
        *,
        lease_owner: str,
        completed_cases: int,
        current_case_id: str | None,
    ) -> bool: ...

    async def heartbeat(self, job_id: str, *, lease_owner: str) -> bool: ...

    async def finish(
        self,
        job_id: str,
        *,
        lease_owner: str,
        status: EvaluationJobStatus,
        result: Mapping[str, Any] | None,
        error_message: str | None,
        evaluation_run_id: str | None,
    ) -> bool: ...

    async def save_case_result(
        self,
        job_id: str,
        *,
        lease_owner: str,
        pass_index: int,
        case_index: int,
        case_id: str,
        search_answer_profile_id: str | None,
        result: Mapping[str, Any],
    ) -> bool: ...

    async def list_case_results(self, job_id: str) -> list[EvaluationJobCaseRow]: ...

    async def cancel(self, job_id: str, *, error_message: str) -> bool: ...

    async def fail_stale(
        self, *, stale_seconds: float, error_message: str, lease_owner: str | None = None
    ) -> int: ...

    async def count_running(self) -> int: ...

    async def purge(self, *, retention_days: int) -> int: ...


def _utc_now() -> datetime:
    return datetime.now(UTC)


class MemoryEvaluationJobStore:
    """Oracle の接続設定が無い開発環境・テストの保存先（プロセスの中だけ）。"""

    def __init__(self, clock: Callable[[], datetime] = _utc_now) -> None:
        self._clock = clock
        self._jobs: dict[str, EvaluationJobRecord] = {}
        self._case_rows: dict[str, list[EvaluationJobCaseRow]] = {}

    async def create(self, record: EvaluationJobRecord) -> None:
        now = self._clock()
        self._jobs[record.job_id] = replace(
            record, status="RUNNING", created_at=now, started_at=now, heartbeat_at=now
        )

    async def get(self, job_id: str, *, viewer: EvaluationJobViewer) -> EvaluationJobRecord | None:
        record = self._jobs.get(job_id)
        if record is None or not viewer.can_view(record):
            return None
        return replace(record)

    async def list_visible(
        self,
        *,
        viewer: EvaluationJobViewer,
        offset: int,
        limit: int,
        sort: ListSort | None = None,
    ) -> tuple[list[EvaluationJobRecord], int]:
        visible = sort_rows(
            sorted(
                (record for record in self._jobs.values() if viewer.can_view(record)),
                key=lambda record: (record.created_at, record.job_id),
                reverse=True,
            ),
            sort,
            {
                "created_at": lambda record: record.created_at,
                "profile": lambda record: record.search_answer_profile_id,
                "status": lambda record: record.status,
                "case_count": evaluation_job_case_count,
                "passed": lambda record: evaluation_job_summary(record, viewer).passed,
            },
        )
        return [replace(record) for record in visible[offset : offset + limit]], len(visible)

    def _leased(self, job_id: str, lease_owner: str) -> EvaluationJobRecord | None:
        record = self._jobs.get(job_id)
        if record is None or record.status != "RUNNING" or record.lease_owner != lease_owner:
            return None
        return record

    async def update_progress(
        self,
        job_id: str,
        *,
        lease_owner: str,
        completed_cases: int,
        current_case_id: str | None,
    ) -> bool:
        record = self._leased(job_id, lease_owner)
        if record is None:
            return False
        now = self._clock()
        record.completed_cases = completed_cases
        record.current_case_id = current_case_id
        record.current_case_started_at = now if current_case_id is not None else None
        record.heartbeat_at = now
        return True

    async def heartbeat(self, job_id: str, *, lease_owner: str) -> bool:
        record = self._leased(job_id, lease_owner)
        if record is None:
            return False
        record.heartbeat_at = self._clock()
        return True

    def _close(
        self, record: EvaluationJobRecord, status: EvaluationJobStatus, message: str | None
    ) -> None:
        record.status = status
        record.error_message = message
        record.current_case_id = None
        record.current_case_started_at = None
        record.lease_owner = None
        record.finished_at = self._clock()
        if status != "SUCCEEDED":
            # 進捗は次のケースを始めるときに書くので、保存した結果より少ないことがある（#7372）。
            record.completed_cases = max(
                record.completed_cases, len(self._case_rows.get(record.job_id, []))
            )

    async def finish(
        self,
        job_id: str,
        *,
        lease_owner: str,
        status: EvaluationJobStatus,
        result: Mapping[str, Any] | None,
        error_message: str | None,
        evaluation_run_id: str | None,
    ) -> bool:
        record = self._leased(job_id, lease_owner)
        if record is None:
            return False
        self._close(record, status, error_message)
        record.result = dict(result) if result is not None else None
        record.evaluation_run_id = evaluation_run_id
        if status == "SUCCEEDED":
            record.completed_cases = record.total_cases
        return True

    async def save_case_result(
        self,
        job_id: str,
        *,
        lease_owner: str,
        pass_index: int,
        case_index: int,
        case_id: str,
        search_answer_profile_id: str | None,
        result: Mapping[str, Any],
    ) -> bool:
        if self._leased(job_id, lease_owner) is None:
            return False
        self._case_rows.setdefault(job_id, []).append(
            EvaluationJobCaseRow(
                pass_index=pass_index,
                case_index=case_index,
                case_id=case_id,
                search_answer_profile_id=search_answer_profile_id,
                result=dict(result),
            )
        )
        return True

    async def list_case_results(self, job_id: str) -> list[EvaluationJobCaseRow]:
        return sorted(
            self._case_rows.get(job_id, []), key=lambda row: (row.pass_index, row.case_index)
        )

    async def cancel(self, job_id: str, *, error_message: str) -> bool:
        record = self._jobs.get(job_id)
        if record is None or record.status != "RUNNING":
            return False
        self._close(record, "CANCELLED", error_message)
        return True

    async def fail_stale(
        self, *, stale_seconds: float, error_message: str, lease_owner: str | None = None
    ) -> int:
        threshold = self._clock() - timedelta(seconds=stale_seconds)
        count = 0
        for record in self._jobs.values():
            if record.status != "RUNNING":
                continue
            if lease_owner is not None:
                stale = record.lease_owner == lease_owner
            else:
                stale = record.heartbeat_at is None or record.heartbeat_at < threshold
            if stale:
                self._close(record, "FAILED", error_message)
                count += 1
        return count

    async def count_running(self) -> int:
        return sum(1 for record in self._jobs.values() if record.status == "RUNNING")

    async def purge(self, *, retention_days: int) -> int:
        if retention_days <= 0:
            return 0
        threshold = self._clock() - timedelta(days=retention_days)
        expired = [
            job_id
            for job_id, record in self._jobs.items()
            if record.status != "RUNNING" and record.created_at < threshold
        ]
        for job_id in expired:
            del self._jobs[job_id]
            self._case_rows.pop(job_id, None)
        return len(expired)


class OracleEvaluationJobStore:
    """`rag_evaluation_jobs` に保存する（heartbeat・stale の判定は DB の時計）。"""

    def __init__(self, client: OracleClient | None = None) -> None:
        self._client = client or OracleClient()

    async def create(self, record: EvaluationJobRecord) -> None:
        await self._client.create_evaluation_job(
            {
                "job_id": record.job_id,
                "kind": record.kind,
                "tenant_id_hash": record.tenant_id_hash,
                "user_id_hash": record.user_id_hash,
                "total_cases": record.total_cases,
                "lease_owner": record.lease_owner,
                "time_limit_seconds": record.time_limit_seconds,
                "source_workbook_id": record.source_workbook_id,
                "search_answer_profile_id": record.search_answer_profile_id,
                "compare_search_answer_profile_id": record.compare_search_answer_profile_id,
                "user_uuid": record.user_uuid,
                "answer_mode": record.answer_mode,
            }
        )

    async def get(self, job_id: str, *, viewer: EvaluationJobViewer) -> EvaluationJobRecord | None:
        row = await self._client.get_evaluation_job(job_id, viewer=viewer)
        if row is None:
            return None
        return _record_from_row(row)

    async def list_visible(
        self,
        *,
        viewer: EvaluationJobViewer,
        offset: int,
        limit: int,
        sort: ListSort | None = None,
    ) -> tuple[list[EvaluationJobRecord], int]:
        rows, total = await self._client.list_evaluation_jobs(
            viewer=viewer, offset=offset, limit=limit, sort=sort
        )
        return [_record_from_row(row) for row in rows], total

    async def update_progress(
        self,
        job_id: str,
        *,
        lease_owner: str,
        completed_cases: int,
        current_case_id: str | None,
    ) -> bool:
        return await self._client.update_evaluation_job_progress(
            job_id,
            lease_owner=lease_owner,
            completed_cases=completed_cases,
            current_case_id=current_case_id,
        )

    async def heartbeat(self, job_id: str, *, lease_owner: str) -> bool:
        return await self._client.heartbeat_evaluation_job(job_id, lease_owner=lease_owner)

    async def finish(
        self,
        job_id: str,
        *,
        lease_owner: str,
        status: EvaluationJobStatus,
        result: Mapping[str, Any] | None,
        error_message: str | None,
        evaluation_run_id: str | None,
    ) -> bool:
        return await self._client.finish_evaluation_job(
            job_id,
            lease_owner=lease_owner,
            status=status,
            result=result,
            error_message=error_message,
            evaluation_run_id=evaluation_run_id,
        )

    async def save_case_result(
        self,
        job_id: str,
        *,
        lease_owner: str,
        pass_index: int,
        case_index: int,
        case_id: str,
        search_answer_profile_id: str | None,
        result: Mapping[str, Any],
    ) -> bool:
        return await self._client.save_evaluation_job_case_result(
            job_id,
            lease_owner=lease_owner,
            pass_index=pass_index,
            case_index=case_index,
            case_id=case_id,
            search_answer_profile_id=search_answer_profile_id,
            result=result,
        )

    async def list_case_results(self, job_id: str) -> list[EvaluationJobCaseRow]:
        rows = await self._client.list_evaluation_job_case_results(job_id)
        return [
            EvaluationJobCaseRow(
                pass_index=int(str(row["pass_index"])),
                case_index=int(str(row["case_index"])),
                case_id=str(row["case_id"]),
                search_answer_profile_id=_optional_str(row.get("search_answer_profile_id")),
                result=cast(Mapping[str, Any], row["result_json"]),
            )
            for row in rows
        ]

    async def cancel(self, job_id: str, *, error_message: str) -> bool:
        return await self._client.cancel_evaluation_job(job_id, error_message=error_message)

    async def fail_stale(
        self, *, stale_seconds: float, error_message: str, lease_owner: str | None = None
    ) -> int:
        return await self._client.fail_stale_evaluation_jobs(
            stale_seconds=stale_seconds, error_message=error_message, lease_owner=lease_owner
        )

    async def count_running(self) -> int:
        return await self._client.count_running_evaluation_jobs()

    async def purge(self, *, retention_days: int) -> int:
        return await self._client.purge_evaluation_jobs(retention_days=retention_days)


def _optional_str(value: object) -> str | None:
    return str(value) if value is not None and value != "" else None


def _optional_datetime(value: object) -> datetime | None:
    if not isinstance(value, datetime):
        return None
    return value if value.tzinfo is not None else value.replace(tzinfo=UTC)


_STATUSES: dict[str, EvaluationJobStatus] = {
    "RUNNING": "RUNNING",
    "SUCCEEDED": "SUCCEEDED",
    "FAILED": "FAILED",
    "CANCELLED": "CANCELLED",
}


def _answer_mode(value: object) -> EvaluationAnswerMode | None:
    """表の回答の方法（#5340）。記録の無い行・知らない値は None（未記録）。"""
    for mode in EVALUATION_ANSWER_MODES:
        if value == mode:
            return mode
    return None


def _record_from_row(row: Mapping[str, object]) -> EvaluationJobRecord:
    """表の行を job にする。一覧の行は結果の本体を読まず、全体の判定（`passed`）だけを持つ。"""
    result = row.get("result_json")
    passed = row.get("passed")
    compare_passed = row.get("compare_passed")
    return EvaluationJobRecord(
        job_id=str(row["job_id"]),
        kind="run",
        status=_STATUSES.get(str(row.get("status") or ""), "FAILED"),
        total_cases=int(str(row.get("total_cases") or 0)),
        completed_cases=int(str(row.get("completed_cases") or 0)),
        time_limit_seconds=int(str(row.get("time_limit_seconds") or 0)),
        created_at=_optional_datetime(row.get("created_at")) or _utc_now(),
        tenant_id_hash=_optional_str(row.get("tenant_id_hash")),
        user_id_hash=_optional_str(row.get("user_id_hash")),
        current_case_id=_optional_str(row.get("current_case_id")),
        current_case_started_at=_optional_datetime(row.get("current_case_started_at")),
        heartbeat_at=_optional_datetime(row.get("heartbeat_at")),
        error_message=_optional_str(row.get("error_message")),
        result=dict(result) if isinstance(result, Mapping) else None,
        evaluation_run_id=_optional_str(row.get("evaluation_run_id")),
        source_workbook_id=_optional_str(row.get("source_workbook_id")),
        search_answer_profile_id=_optional_str(row.get("search_answer_profile_id")),
        compare_search_answer_profile_id=_optional_str(row.get("compare_search_answer_profile_id")),
        user_uuid=_optional_str(row.get("user_uuid")),
        answer_mode=_answer_mode(row.get("answer_mode")),
        passed=None if passed is None else passed in (True, 1, "true"),
        compare_passed=None if compare_passed is None else compare_passed in (True, 1, "true"),
        started_at=_optional_datetime(row.get("started_at")),
        finished_at=_optional_datetime(row.get("finished_at")),
    )


# 比べる検索・回答プロファイルの pass（`rag_evaluation_job_case_results.pass_index`）。
EVALUATION_COMPARE_PASS_INDEX = 1


def _partial_summary(rows: Iterable[EvaluationJobCaseRow]) -> EvaluationMetrics:
    return summarize_case_results(
        [EvaluationCaseResult.model_validate(row.result) for row in rows]
    ).model_copy(update={"passed": None, "answer_diagnostics_omitted": True})


def partial_evaluation_result(rows: Iterable[EvaluationJobCaseRow]) -> EvaluationMetrics | None:
    """保存したケースの結果から、途中までの結果を組み立てる（#4208）。

    閾値は渡さない（途中までの結果を合格・不合格にしない）。実行条件（`run_manifest`）も無いので、
    比べる pass の対応のある比較は比較不能になる。主条件の行が 1 つも無ければ None。
    """
    saved = list(rows)
    base_rows = [row for row in saved if row.pass_index != EVALUATION_COMPARE_PASS_INDEX]
    if not base_rows:
        return None
    metrics = _partial_summary(base_rows)
    compare_rows = [row for row in saved if row.pass_index == EVALUATION_COMPARE_PASS_INDEX]
    if not compare_rows:
        return metrics
    compared = _partial_summary(compare_rows)
    return metrics.model_copy(
        update={
            "comparison": EvaluationComparison(
                search_answer_profile_id=compare_rows[0].search_answer_profile_id or "",
                metrics=compared,
                paired=compare_paired(metrics, compared),
            )
        }
    )


def evaluation_job_response(
    record: EvaluationJobRecord, viewer: EvaluationJobViewer | None = None
) -> EvaluationJob:
    """API の応答に変換する。結果は成功のときだけ、途中までの結果は失敗・取り消しのときだけ返す。

    `owned` / `can_cancel` は見る利用者から決める（#4811。viewer が無ければ実行した本人とみなす）。
    名前（プロファイル・実行した利用者）は API の層が足す。
    """
    run_result: EvaluationMetrics | None = None
    if record.status == "SUCCEEDED" and record.result is not None:
        run_result = EvaluationMetrics.model_validate(record.result)
    partial_result: EvaluationMetrics | None = None
    if record.status in ("FAILED", "CANCELLED"):
        partial_result = partial_evaluation_result(record.case_rows)
    return EvaluationJob(
        job_id=record.job_id,
        kind=record.kind,
        status=record.status,
        total_cases=record.total_cases,
        completed_cases=record.completed_cases,
        current_case_id=record.current_case_id,
        current_case_started_at=record.current_case_started_at,
        time_limit_seconds=record.time_limit_seconds,
        error_message=record.error_message,
        created_at=record.created_at,
        started_at=record.started_at,
        finished_at=record.finished_at,
        heartbeat_at=record.heartbeat_at,
        run_result=run_result,
        partial_result=partial_result,
        source_workbook_id=record.source_workbook_id,
        search_answer_profile_id=record.search_answer_profile_id,
        compare_search_answer_profile_id=record.compare_search_answer_profile_id,
        answer_mode=record.answer_mode,
        actor_user_uuid=record.user_uuid,
        owned=viewer.owns(record) if viewer is not None else True,
        can_cancel=viewer.can_cancel(record) if viewer is not None else True,
    )


def evaluation_job_case_count(record: EvaluationJobRecord) -> int:
    """評価したケースの数（比べるプロファイルがあれば同じケースを 2 回流すので半分。#2402）。"""
    passes = 2 if record.compare_search_answer_profile_id else 1
    return record.total_cases // passes


def evaluation_job_summary(
    record: EvaluationJobRecord, viewer: EvaluationJobViewer
) -> EvaluationJobSummary:
    """一覧の行（#4811。結果の本体は持たない）。全体の判定は成功した job だけ。"""
    passed = record.passed
    if passed is None and record.result is not None:
        value = record.result.get("passed")
        passed = value if isinstance(value, bool) else None
    # 比べた条件の判定は主条件の判定と分けて返す（技術エラー・閾値の不合格を一覧で見せる。#5074）。
    compare_passed = record.compare_passed
    if compare_passed is None and record.result is not None:
        comparison = record.result.get("comparison")
        metrics = comparison.get("metrics") if isinstance(comparison, Mapping) else None
        value = metrics.get("passed") if isinstance(metrics, Mapping) else None
        compare_passed = value if isinstance(value, bool) else None
    return EvaluationJobSummary(
        job_id=record.job_id,
        status=record.status,
        case_count=evaluation_job_case_count(record),
        total_cases=record.total_cases,
        completed_cases=record.completed_cases,
        created_at=record.created_at,
        finished_at=record.finished_at,
        passed=passed if record.status == "SUCCEEDED" else None,
        compare_passed=(
            compare_passed
            if record.status == "SUCCEEDED" and record.compare_search_answer_profile_id
            else None
        ),
        search_answer_profile_id=record.search_answer_profile_id,
        compare_search_answer_profile_id=record.compare_search_answer_profile_id,
        answer_mode=record.answer_mode,
        actor_user_uuid=record.user_uuid,
        owned=viewer.owns(record),
        can_cancel=viewer.can_cancel(record),
    )


def new_evaluation_worker_id() -> str:
    """lease_owner に使う、backend のプロセスごとに一意な識別子（host:pid:乱数）。"""
    host = (socket.gethostname() or "backend")[:_WORKER_ID_HOST_MAX_CHARS]
    return f"{host}:{os.getpid()}:{uuid.uuid4().hex[:12]}"


def _truncate(value: str | None, limit: int) -> str | None:
    if value is None:
        return None
    return value if len(value) <= limit else value[:limit]


class EvaluationJobService:
    """品質評価の job の投入・状態の取得・取り消し・実行（プロセスの中の task）。"""

    def __init__(
        self,
        store: EvaluationJobStore | None = None,
        *,
        heartbeat_seconds: float = EVALUATION_JOB_HEARTBEAT_SECONDS,
        stale_seconds: float = EVALUATION_JOB_STALE_SECONDS,
        max_running: int = EVALUATION_JOB_MAX_RUNNING,
        worker_id: str | None = None,
        finish_retry_seconds: Iterable[float] = EVALUATION_JOB_FINISH_RETRY_SECONDS,
    ) -> None:
        self._store = store
        self._memory_store: MemoryEvaluationJobStore | None = None
        self._heartbeat_seconds = heartbeat_seconds
        self._stale_seconds = stale_seconds
        self._max_running = max_running
        self._finish_retry_seconds = tuple(finish_retry_seconds)
        self._fixed_worker_id = worker_id
        self._worker_id: str | None = None
        self._worker_pid: int | None = None
        self._tasks: dict[str, asyncio.Task[None]] = {}

    @property
    def worker_id(self) -> str:
        """このプロセスの lease_owner。

        fork（Gunicorn の preload など）した後は、プロセスごとに作り直す。
        """
        if self._fixed_worker_id is not None:
            return self._fixed_worker_id
        if self._worker_id is None or self._worker_pid != os.getpid():
            self._worker_id = new_evaluation_worker_id()
            self._worker_pid = os.getpid()
        return self._worker_id

    def _resolve_store(self) -> EvaluationJobStore:
        if self._store is not None:
            return self._store
        client = OracleClient()
        if client.is_connection_configured():
            return OracleEvaluationJobStore(client)
        if self._memory_store is None:
            self._memory_store = MemoryEvaluationJobStore()
        return self._memory_store

    @staticmethod
    def _owner() -> tuple[str | None, str | None, str | None]:
        context = current_audit_request_context()
        return context.tenant_id_hash, context.user_id_hash, context.user_uuid

    async def submit(
        self,
        *,
        kind: EvaluationJobKind,
        total_cases: int,
        time_limit_seconds: int,
        executor: EvaluationJobExecutor,
        job_id: str | None = None,
        source_workbook_id: str | None = None,
        search_answer_profile_id: str | None = None,
        compare_search_answer_profile_id: str | None = None,
        answer_mode: EvaluationAnswerMode | None = None,
    ) -> EvaluationJob:
        """job を作り、このプロセスの task で実行を始める。

        task は呼び出し元（request）の文脈（利用者・対象範囲）を引き継ぐ。``job_id`` は、job の
        結果を別の表に書く呼び出し（ケースごとの結果の保存）が先に決めた ID。使った検索・回答
        プロファイルと実行した利用者の UUID を記録する（見え方の判定に使う。#4811）。
        """
        store = self._resolve_store()
        await store.fail_stale(
            stale_seconds=self._stale_seconds, error_message=EVALUATION_JOB_STALE_MESSAGE
        )
        if EVALUATION_JOB_RETENTION_DAYS > 0:
            with contextlib.suppress(Exception):
                # 保持期間を過ぎた job の削除は補助。失敗しても投入は止めない。
                await store.purge(retention_days=EVALUATION_JOB_RETENTION_DAYS)
        if await store.count_running() >= self._max_running:
            raise EvaluationJobLimitError(
                EVALUATION_JOB_LIMIT_MESSAGE.format(limit=self._max_running)
            )
        tenant_id_hash, user_id_hash, user_uuid = self._owner()
        record = EvaluationJobRecord(
            job_id=job_id or uuid.uuid4().hex,
            kind=kind,
            status="RUNNING",
            total_cases=total_cases,
            time_limit_seconds=time_limit_seconds,
            created_at=_utc_now(),
            tenant_id_hash=tenant_id_hash,
            user_id_hash=user_id_hash,
            lease_owner=self.worker_id,
            source_workbook_id=source_workbook_id,
            search_answer_profile_id=search_answer_profile_id,
            compare_search_answer_profile_id=compare_search_answer_profile_id,
            user_uuid=user_uuid,
            answer_mode=answer_mode,
        )
        await store.create(record)
        logger.info(
            "evaluation_job_submitted",
            extra={"job_id": record.job_id, "kind": kind, "total_cases": total_cases},
        )
        task = asyncio.create_task(
            self._run(record.job_id, store, executor), name=f"rag-evaluation-{record.job_id[:8]}"
        )
        self._tasks[record.job_id] = task
        return await self.get(record.job_id)

    async def get(self, job_id: str) -> EvaluationJob:
        """見える job を返す（#4811）。heartbeat が途絶えた job は失敗にしてから返す。"""
        viewer = current_evaluation_job_viewer()
        record = await self._visible_record(job_id, viewer)
        return evaluation_job_response(record, viewer)

    async def get_with_owner(
        self, job_id: str
    ) -> tuple[EvaluationJob, tuple[str | None, str | None]]:
        """見える job と、その job を実行した利用者（tenant と user の hash）を返す。

        結果の Excel で、実行した利用者がアップロードした元の Excel を読むのに使う（#4811）。
        """
        viewer = current_evaluation_job_viewer()
        record = await self._visible_record(job_id, viewer)
        return evaluation_job_response(record, viewer), (record.tenant_id_hash, record.user_id_hash)

    async def list_jobs(
        self, *, offset: int, limit: int, sort: ListSort | None = None
    ) -> tuple[list[EvaluationJobSummary], int]:
        """見える job を新しい順（`sort` があればその順）に返す（#4811。結果の本体は読まない）。"""
        store = self._resolve_store()
        await store.fail_stale(
            stale_seconds=self._stale_seconds, error_message=EVALUATION_JOB_STALE_MESSAGE
        )
        viewer = current_evaluation_job_viewer()
        records, total = await store.list_visible(
            viewer=viewer, offset=offset, limit=limit, sort=sort
        )
        return [evaluation_job_summary(record, viewer) for record in records], total

    async def _visible_record(
        self, job_id: str, viewer: EvaluationJobViewer
    ) -> EvaluationJobRecord:
        store = self._resolve_store()
        record = await store.get(job_id, viewer=viewer)
        if record is None:
            raise EvaluationJobNotFoundError(EVALUATION_JOB_NOT_FOUND_MESSAGE)
        # 別のプロセスが実行している job は、そのプロセスが止まっていれば失敗にする。
        if (
            record.status == "RUNNING"
            and job_id not in self._tasks
            and await store.fail_stale(
                stale_seconds=self._stale_seconds, error_message=EVALUATION_JOB_STALE_MESSAGE
            )
        ):
            record = await store.get(job_id, viewer=viewer) or record
        return await self._with_case_rows(store, record)

    async def cancel(self, job_id: str) -> EvaluationJob:
        """実行中の job を取り消す。取り消し済みならそのまま返す。

        見えない job は 404、見えるが実行した本人でも system_admin でもなければ 403（#4811）。
        """
        store = self._resolve_store()
        viewer = current_evaluation_job_viewer()
        record = await store.get(job_id, viewer=viewer)
        if record is None:
            raise EvaluationJobNotFoundError(EVALUATION_JOB_NOT_FOUND_MESSAGE)
        if not viewer.can_cancel(record):
            raise EvaluationJobForbiddenError(EVALUATION_JOB_CANCEL_FORBIDDEN_MESSAGE)
        cancelled = await store.cancel(job_id, error_message=EVALUATION_JOB_CANCELLED_MESSAGE)
        record = await store.get(job_id, viewer=viewer) or record
        if not cancelled and record.status != "CANCELLED":
            raise EvaluationJobStateError(EVALUATION_JOB_ALREADY_FINISHED_MESSAGE)
        task = self._tasks.get(job_id)
        if cancelled and task is not None:
            # 同じプロセスで実行中なら、すぐに止める（別のプロセスは heartbeat で止まる）。
            task.cancel()
        if cancelled:
            logger.info("evaluation_job_cancelled", extra={"job_id": job_id})
        return evaluation_job_response(await self._with_case_rows(store, record), viewer)

    @staticmethod
    async def _with_case_rows(
        store: EvaluationJobStore, record: EvaluationJobRecord
    ) -> EvaluationJobRecord:
        """失敗・取り消しの job に、保存したケースの結果を足す。読めなくても job の状態は返す。

        呼び出し元が job を見られることを確かめてから呼ぶ。
        """
        if record.status not in ("FAILED", "CANCELLED"):
            return record
        try:
            rows = await store.list_case_results(record.job_id)
        except Exception as exc:  # noqa: BLE001 - 途中までの結果は補助。状態は返す
            logger.warning(
                "evaluation_job_case_results_read_failed",
                extra={"job_id": record.job_id, **oracle_error_log_fields(exc)},
            )
            return record
        return replace(record, case_rows=rows)

    async def save_case_result(
        self,
        job_id: str,
        *,
        pass_index: int,
        case_index: int,
        search_answer_profile_id: str | None,
        result: EvaluationCaseResult,
    ) -> None:
        """終わった 1 ケースの結果を保存する（#4208）。失敗しても評価は止めない（ログだけ）。

        回答の診断は外す（#4107）。自分の lease の RUNNING の job にだけ書く。
        """
        payload = case_result_for_storage(result.model_dump(mode="json"))
        try:
            await self._resolve_store().save_case_result(
                job_id,
                lease_owner=self.worker_id,
                pass_index=pass_index,
                case_index=case_index,
                case_id=_truncate(result.case_id, _CASE_ID_MAX_CHARS) or "",
                search_answer_profile_id=search_answer_profile_id,
                result=payload,
            )
        except Exception as exc:  # noqa: BLE001 - 最後の結果には入るので、評価は続ける
            logger.warning(
                "evaluation_job_case_result_save_failed",
                extra={
                    "job_id": job_id,
                    "pass_index": pass_index,
                    "case_index": case_index,
                    **oracle_error_log_fields(exc),
                },
            )

    async def shutdown(self) -> None:
        """backend の停止で、このプロセスの実行中の job を打ち切り、失敗にする。"""
        tasks = list(self._tasks.values())
        for task in tasks:
            task.cancel()
        if tasks:
            await asyncio.gather(*tasks, return_exceptions=True)
            with contextlib.suppress(Exception):
                await self._resolve_store().fail_stale(
                    stale_seconds=0.0,
                    error_message=EVALUATION_JOB_SHUTDOWN_MESSAGE,
                    lease_owner=self.worker_id,
                )

    async def wait_for(self, job_id: str) -> None:
        """テスト用: このプロセスの job の task が終わるまで待つ。"""
        task = self._tasks.get(job_id)
        if task is not None:
            with contextlib.suppress(asyncio.CancelledError):
                await task

    async def _run(
        self,
        job_id: str,
        store: EvaluationJobStore,
        executor: EvaluationJobExecutor,
    ) -> None:
        run_task = asyncio.current_task()
        heartbeat_task = asyncio.create_task(self._heartbeat_loop(job_id, store, run_task))

        async def progress(
            *,
            completed_cases: int,
            current_case_id: str | None,
        ) -> None:
            try:
                updated = await store.update_progress(
                    job_id,
                    lease_owner=self.worker_id,
                    completed_cases=completed_cases,
                    current_case_id=_truncate(current_case_id, _CASE_ID_MAX_CHARS),
                )
            except Exception as exc:  # noqa: BLE001 - 進捗の保存は補助。評価は続ける。
                logger.warning(
                    "evaluation_job_progress_failed",
                    extra={"job_id": job_id, "error_type": type(exc).__name__},
                )
                return
            if not updated:
                # 取り消し・中断で RUNNING でなくなった。評価を止める。
                raise asyncio.CancelledError

        try:
            outcome = await executor(progress)
        except asyncio.CancelledError:
            # 取り消し（行は CANCELLED 済み）か backend の停止（`shutdown` が失敗にする）。
            logger.info("evaluation_job_stopped", extra={"job_id": job_id})
        except Exception as exc:  # noqa: BLE001 - job の失敗として記録する
            logger.warning(
                "evaluation_job_failed",
                extra={"job_id": job_id, "error_type": type(exc).__name__},
                exc_info=True,
            )
            await self._finish(
                store,
                job_id,
                status="FAILED",
                result=None,
                error_message=evaluation_job_failed_message(exc),
                evaluation_run_id=None,
            )
        else:
            await self._finish(
                store,
                job_id,
                status="SUCCEEDED",
                result=outcome.result,
                error_message=None,
                evaluation_run_id=outcome.evaluation_run_id,
            )
        finally:
            heartbeat_task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await heartbeat_task
            self._tasks.pop(job_id, None)

    async def _finish(
        self,
        store: EvaluationJobStore,
        job_id: str,
        *,
        status: EvaluationJobStatus,
        result: Mapping[str, Any] | None,
        error_message: str | None,
        evaluation_run_id: str | None,
    ) -> None:
        """job を閉じる。書き終わるまで heartbeat は動いている（`_run` の finally で止める）。

        結果は回答の診断を外して書く（#4107）。失敗したら、間隔を置いて書き直す（DB の一時的な
        障害の間も待つ）。
        """
        payload = without_answer_diagnostics(result) if result is not None else None
        last_error: Exception | None = None
        for attempt, delay in enumerate((0.0, *self._finish_retry_seconds), start=1):
            if delay > 0:
                await asyncio.sleep(delay)
            try:
                written = await store.finish(
                    job_id,
                    lease_owner=self.worker_id,
                    status=status,
                    result=payload,
                    error_message=error_message,
                    evaluation_run_id=evaluation_run_id,
                )
            except Exception as exc:  # noqa: BLE001 - 書き直して、それでも駄目なら理由を残す
                last_error = exc
                logger.warning(
                    "evaluation_job_finish_failed",
                    extra={"job_id": job_id, "attempt": attempt, **oracle_error_log_fields(exc)},
                )
                continue
            logger.info(
                "evaluation_job_finished",
                extra={"job_id": job_id, "status": status, "written": written},
            )
            return
        if status == "SUCCEEDED" and last_error is not None:
            await self._record_save_failure(store, job_id, last_error, evaluation_run_id)
        else:
            logger.error("evaluation_job_finish_abandoned", extra={"job_id": job_id})

    async def _record_save_failure(
        self,
        store: EvaluationJobStore,
        job_id: str,
        error: Exception,
        evaluation_run_id: str | None,
    ) -> None:
        """結果を書けなかった理由を job に残す。これも書けなければ（DB の障害）ログだけが残る。"""
        logger.error(
            "evaluation_job_result_not_saved",
            extra={"job_id": job_id, **oracle_error_log_fields(error)},
        )
        try:
            await store.finish(
                job_id,
                lease_owner=self.worker_id,
                status="FAILED",
                result=None,
                error_message=evaluation_job_save_failed_message(error),
                evaluation_run_id=evaluation_run_id,
            )
        except Exception as exc:  # noqa: BLE001 - 行は RUNNING のまま、heartbeat の途絶で失敗になる
            logger.error(
                "evaluation_job_finish_abandoned",
                extra={"job_id": job_id, **oracle_error_log_fields(exc)},
            )

    async def _heartbeat_loop(
        self,
        job_id: str,
        store: EvaluationJobStore,
        run_task: asyncio.Task[Any] | None,
    ) -> None:
        while True:
            await asyncio.sleep(self._heartbeat_seconds)
            try:
                alive = await store.heartbeat(job_id, lease_owner=self.worker_id)
            except Exception as exc:  # noqa: BLE001 - 一時的な DB の失敗では止めない
                logger.warning(
                    "evaluation_job_heartbeat_failed",
                    extra={"job_id": job_id, "error_type": type(exc).__name__},
                )
                continue
            if not alive:
                # 取り消された（別のプロセスへの取り消しを含む）か、中断として失敗にされた。
                if run_task is not None:
                    run_task.cancel()
                return


_SERVICE = EvaluationJobService()


def get_evaluation_job_service() -> EvaluationJobService:
    """このプロセスの品質評価の job の service を返す。"""
    return _SERVICE


def set_evaluation_job_service(service: EvaluationJobService | None) -> EvaluationJobService:
    """テスト用に service を差し替える（None なら新しい service にする）。"""
    global _SERVICE
    _SERVICE = service or EvaluationJobService()
    return _SERVICE
