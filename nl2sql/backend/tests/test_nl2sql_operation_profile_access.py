"""改善・運用系 NL2SQL API の profile アクセス境界の回帰テスト。"""

from __future__ import annotations

from datetime import UTC, datetime
from types import SimpleNamespace
from typing import cast

import pytest
from fastapi import HTTPException, Request
from pr_backend_core.api import OffsetParams

from app.features.nl2sql import ontology_router
from app.features.nl2sql import profile_sync as profile_sync_module
from app.features.nl2sql import router as nl2sql_router
from app.features.nl2sql.models import (
    AdminFeedbackReviewRequest,
    AssetCleanupRequest,
    FeedbackEntriesDeleteRequest,
    FeedbackRating,
    FeedbackRequest,
    HistoryItem,
    ProfileSyncJobData,
    ProfileSyncJobStatus,
)
from app.features.nl2sql.quality_evaluation_models import (
    QualityEvaluationJobPage,
    QualityEvaluationJobSummary,
    QualityEvaluationResultPage,
    QualityEvaluationStatus,
)
from app.features.nl2sql.quality_evaluation_service import QualityEvaluationJobNotFoundError
from app.features.nl2sql.service import Nl2SqlService
from app.features.nl2sql.store import MemoryNl2SqlStore
from app.security.domain import Principal
from app.security.permissions import FEEDBACK_MANAGE_PERMISSION


def _principal(
    allowed_profile_ids: set[str],
    *,
    permissions: set[str] | None = None,
) -> Principal:
    return Principal(
        user_uuid="user-1",
        login_user_id="user1",
        display_name="利用者1",
        status="ACTIVE",
        force_password_change=False,
        role_codes=["GENERAL"],
        permissions=set(permissions or ()),
        data_entitlements=[],
        allowed_profile_ids=allowed_profile_ids,
        session_id="session-1",
        csrf_token_hash="hash",
        password_change_allowed=True,
    )


def _request(
    allowed_profile_ids: set[str],
    *,
    permissions: set[str] | None = None,
) -> Request:
    return cast(
        Request,
        SimpleNamespace(
            state=SimpleNamespace(
                principal=_principal(allowed_profile_ids, permissions=permissions)
            )
        ),
    )


def _quality_job(job_id: str, profile_id: str) -> QualityEvaluationJobSummary:
    now = datetime(2026, 9, 3, tzinfo=UTC).isoformat()
    return QualityEvaluationJobSummary(
        job_id=job_id,
        profile_id=profile_id,
        profile_name=f"{profile_id} profile",
        repeat_count=1,
        case_count=1,
        total_attempts=1,
        completed_attempts=0,
        success_count=0,
        error_count=0,
        status=QualityEvaluationStatus.PENDING,
        created_at=now,
        started_at=None,
        finished_at=None,
        updated_at=now,
    )


class _QualityEvaluationService:
    def __init__(self) -> None:
        self.jobs = {
            "job-a": _quality_job("job-a", "profile-a"),
            "job-b": _quality_job("job-b", "profile-b"),
        }
        self.job_actors = {"job-a": "user-1", "job-b": "user-1"}
        self.cancelled: list[str] = []
        self.deleted: list[str] = []
        self.woken: list[str] = []

    def peek_job(self, job_id: str) -> QualityEvaluationJobSummary:
        job = self.jobs.get(job_id)
        if job is None:
            raise QualityEvaluationJobNotFoundError("指定された品質評価が見つかりません。")
        return job

    def peek_job_record(self, job_id: str) -> SimpleNamespace:
        job = self.peek_job(job_id)
        return SimpleNamespace(
            job_id=job.job_id,
            profile_id=job.profile_id,
            actor_user_uuid=self.job_actors.get(job_id, ""),
        )

    def get_job(self, job_id: str) -> QualityEvaluationJobSummary:
        self.woken.append(job_id)
        return self.peek_job(job_id)

    def list_jobs(
        self,
        *,
        offset: int = 0,
        limit: int,
        allowed_profile_ids: set[str] | None = None,
        sort: object | None = None,
    ) -> QualityEvaluationJobPage:
        items = list(self.jobs.values())
        if allowed_profile_ids is not None:
            items = [item for item in items if item.profile_id in allowed_profile_ids]
        self.woken.extend(item.job_id for item in items)
        return QualityEvaluationJobPage(
            items=items, total=len(items), limit=limit, offset=offset, has_next=False
        )

    def list_results(
        self, *, job_id: str, offset: int = 0, limit: int
    ) -> QualityEvaluationResultPage:
        del job_id
        return QualityEvaluationResultPage(
            items=[], total=0, limit=limit, offset=offset, has_next=False
        )

    def results_workbook(self, job_id: str) -> tuple[str, bytes]:
        return f"{job_id}.xlsx", b"workbook"

    def cancel_job(self, job_id: str) -> QualityEvaluationJobSummary:
        self.cancelled.append(job_id)
        return self.peek_job(job_id)

    def delete_job(self, job_id: str) -> QualityEvaluationJobSummary:
        self.deleted.append(job_id)
        return self.peek_job(job_id)


class _ProfileSyncService:
    def __init__(self) -> None:
        self.retried: list[str] = []
        self.jobs = {
            "sync-b": ProfileSyncJobData(
                job_id="sync-b",
                profile_id="profile-b",
                status=ProfileSyncJobStatus.FAILED,
            )
        }

    def peek(self, job_id: str) -> ProfileSyncJobData | None:
        return self.jobs.get(job_id)

    def get(self, job_id: str) -> ProfileSyncJobData | None:
        raise AssertionError("認可前に状態回復を実行してはいけません")

    def retry(self, job_id: str) -> ProfileSyncJobData:
        self.retried.append(job_id)
        return self.jobs[job_id]


def _history_item(history_id: str, profile_id: str) -> HistoryItem:
    return HistoryItem(
        id=history_id,
        question=f"{profile_id} の質問",
        generated_sql="SELECT 1 FROM DUAL",
        created_at=datetime(2026, 9, 3, tzinfo=UTC).isoformat(),
        feedback_rating=FeedbackRating.GOOD,
        profile_id=profile_id,
        profile_name=f"{profile_id} profile",
        admin_feedback_rating=FeedbackRating.GOOD,
        admin_feedback_content="承認済み",
    )


def test_quality_evaluation_routes_enforce_profile_access(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    service = _QualityEvaluationService()
    monkeypatch.setattr(nl2sql_router, "quality_evaluation_service", service)
    request = _request({"profile-a"})

    listed = nl2sql_router.list_quality_evaluations(
        request, OffsetParams(limit=20, offset=0), sort=None
    )
    assert [item.profile_id for item in listed.data.items] == ["profile-a"]  # type: ignore[union-attr]
    assert listed.data.total == 1  # type: ignore[union-attr]

    for call in (
        lambda: nl2sql_router.get_quality_evaluation("job-b", request),
        lambda: nl2sql_router.quality_evaluation_results(
            "job-b", request, OffsetParams(limit=25, offset=0), sort=None
        ),
        lambda: nl2sql_router.quality_evaluation_results_xlsx("job-b", request),
        lambda: nl2sql_router.cancel_quality_evaluation("job-b", request),
        lambda: nl2sql_router.delete_quality_evaluation("job-b", request),
    ):
        with pytest.raises(HTTPException) as exc_info:
            call()
        assert exc_info.value.status_code == 403

    assert service.cancelled == []
    assert service.deleted == []
    assert service.woken == ["job-a"]


def test_quality_evaluation_cancel_delete_enforce_actor_owner(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    service = _QualityEvaluationService()
    service.job_actors["job-a"] = "other-user"
    monkeypatch.setattr(nl2sql_router, "quality_evaluation_service", service)
    request = _request({"profile-a"})

    with pytest.raises(HTTPException) as cancel_exc:
        nl2sql_router.cancel_quality_evaluation("job-a", request)
    with pytest.raises(HTTPException) as delete_exc:
        nl2sql_router.delete_quality_evaluation("job-a", request)

    assert cancel_exc.value.status_code == 403
    assert delete_exc.value.status_code == 403
    assert service.cancelled == []
    assert service.deleted == []
    assert service.woken == []


def test_feedback_routes_enforce_profile_access(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    service = Nl2SqlService(store=MemoryNl2SqlStore())
    with service._lock:  # noqa: SLF001
        service._history = [  # noqa: SLF001
            _history_item("history-a", "profile-a"),
            _history_item("history-b", "profile-b"),
        ]
    monkeypatch.setattr(nl2sql_router, "nl2sql_service", service)
    request = _request({"profile-a"})

    feedback = nl2sql_router.list_feedback(request, OffsetParams(limit=20, offset=0), sort=None)
    assert [item.profile_id for item in feedback.data.items] == ["profile-a"]  # type: ignore[union-attr]

    entries = nl2sql_router.feedback_entries(request)
    assert [item.profile_id for item in entries.data.items] == ["profile-a"]  # type: ignore[union-attr]

    for call in (
        lambda: nl2sql_router.admin_review_feedback(
            AdminFeedbackReviewRequest(
                history_id="history-b",
                rating=FeedbackRating.GOOD,
                feedback_content="承認",
            ),
            request,
            if_match='"any"',
        ),
        lambda: nl2sql_router.delete_feedback_entries(
            FeedbackEntriesDeleteRequest(history_ids=["history-b"]),
            request,
        ),
    ):
        with pytest.raises(HTTPException) as exc_info:
            call()
        assert exc_info.value.status_code == 403

    assert service.list_feedback_entries().total == 2


def test_feedback_write_routes_enforce_profile_access_for_scoped_manager(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    service = Nl2SqlService(store=MemoryNl2SqlStore())
    with service._lock:  # noqa: SLF001
        service._history = [  # noqa: SLF001
            _history_item("history-a", "profile-a"),
            _history_item("history-b", "profile-b"),
        ]
    monkeypatch.setattr(nl2sql_router, "nl2sql_service", service)
    request = _request(
        {"profile-a"},
        permissions={FEEDBACK_MANAGE_PERMISSION},
    )

    # SQL 生成の画面の評価（「AI 活用」）は、フィードバック管理の権限でも本人の履歴だけ
    # （他人・持ち主の無い履歴は 404。#1889）。フィードバック管理（改善・運用）の解除は
    # 管理の権限と業務プロファイルの範囲。
    with pytest.raises(HTTPException) as save_exc:
        nl2sql_router.feedback(
            FeedbackRequest(
                history_id="history-a",
                rating=FeedbackRating.BAD,
                comment="他人の履歴",
            ),
            request,
        )
    with pytest.raises(HTTPException) as clear_exc:
        nl2sql_router.clear_feedback("history-b", request)

    assert save_exc.value.status_code == 404
    assert clear_exc.value.status_code == 403
    outside_history = service._history_by_id("history-b")  # noqa: SLF001
    assert outside_history is not None
    assert outside_history.feedback_rating is FeedbackRating.GOOD
    cleared = nl2sql_router.clear_feedback("history-a", request)
    assert cleared.data is not None
    assert cleared.data.history_id == "history-a"


def test_select_ai_refresh_and_cleanup_require_default_profile_access(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    service = SimpleNamespace(
        refresh_select_ai_profile=lambda _profile_id=None: pytest.fail(
            "refresh should be blocked before service call"
        ),
        cleanup_select_ai_assets=lambda **_kwargs: pytest.fail(
            "cleanup should be blocked before service call"
        ),
    )
    monkeypatch.setattr(nl2sql_router, "nl2sql_service", service)
    request = _request({"profile-a"})

    for call in (
        lambda: nl2sql_router.refresh_select_ai_profile(request),
        lambda: nl2sql_router.cleanup_select_ai_assets(AssetCleanupRequest(), request),
    ):
        with pytest.raises(HTTPException) as exc_info:
            call()
        assert exc_info.value.status_code == 403


def test_oracle_sync_job_routes_enforce_profile_access(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    service = _ProfileSyncService()
    monkeypatch.setattr(profile_sync_module, "profile_sync_service", service)
    request = _request({"profile-a"})

    with pytest.raises(HTTPException) as get_exc:
        nl2sql_router.get_profile_oracle_sync_job("sync-b", request)
    with pytest.raises(HTTPException) as retry_exc:
        nl2sql_router.retry_profile_oracle_sync_job("sync-b", request)

    assert get_exc.value.status_code == 403
    assert retry_exc.value.status_code == 403
    assert service.retried == []


def test_publish_job_lookup_checks_profile_and_hides_legacy_jobs(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """公開の照会は Markdown の公開版の業務プロファイルで権限を確かめ、旧方式の job は 404。"""

    from app.settings import get_settings

    monkeypatch.setattr(get_settings(), "auth_mode", "authenticated")
    artifacts = {
        "snapshot-b": {
            "artifact_id": "snapshot-b",
            "artifact_type": "ontology_markdown_snapshot",
            "profile_id": "profile-b",
            "content": "{}",
        }
    }
    monkeypatch.setattr(
        ontology_router,
        "ontology_runtime",
        SimpleNamespace(store=SimpleNamespace(get_artifact=artifacts.get)),
    )
    with pytest.raises(HTTPException) as error:
        ontology_router.get_ontology_publish_job("snapshot-b", _request({"profile-a"}))
    assert error.value.status_code == 403
    with pytest.raises(HTTPException) as error:
        ontology_router.get_ontology_publish_job("publish-other", _request({"profile-a"}))
    assert error.value.status_code == 404
