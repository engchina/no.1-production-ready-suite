"""「AI 活用」の下の機能のデータの見え方（#1889・#1954・#3244）。

system_admin は全員のデータを見て、運用の操作（停止・削除）ができる。内容を足す操作
（回答の評価・業務プロファイルの確定など）は作った本人だけで、system_admin でも他の利用者の
データには 403（#3244。#1928 を置き換え）。それ以外の利用者は自分のデータだけを扱い、他人の
データの詳細・操作は 404（存在を漏らさない）。DB 管理チャットの会話は
`test_nl2sql_db_admin_chat_history.py` が確かめる。
"""

from __future__ import annotations

from collections.abc import Callable
from types import SimpleNamespace
from typing import Any, cast

import pytest
from fastapi import HTTPException, Request
from pr_backend_core.api import OffsetParams
from pr_system_settings.auth.domain import SYSTEM_ADMIN_ROLE_CODE, UserIdentity
from pr_system_settings.auth.visibility import (
    OTHERS_CONTENT_FORBIDDEN_MESSAGE,
    OTHERS_CONTENT_FORBIDDEN_STATUS,
)
from test_nl2sql_job_runtime import _PROFILE_ID, _request
from test_sql_job import JobFixture
from test_sql_job import jobs as jobs

from app.features.nl2sql import ontology_router, router
from app.features.nl2sql.models import (
    FeedbackRating,
    FeedbackRequest,
    HistoryItem,
    JobOrigin,
    Nl2SqlEngine,
)
from app.features.nl2sql.service import Nl2SqlService
from app.security.domain import Principal
from app.security.permissions import (
    FEEDBACK_MANAGE_PERMISSION,
    QUERY_GENERATE_PERMISSION,
    SQL_EXECUTE_PERMISSION,
)


def _principal(user_uuid: str, *, admin: bool = False, permissions: set[str] | None = None) -> Any:
    return Principal(
        user_uuid=user_uuid,
        login_user_id=user_uuid,
        display_name=f"{user_uuid} さん",
        status="ACTIVE",
        force_password_change=False,
        role_codes=[SYSTEM_ADMIN_ROLE_CODE] if admin else ["ANALYST"],
        permissions={QUERY_GENERATE_PERMISSION, SQL_EXECUTE_PERMISSION, *(permissions or set())},
        data_entitlements=[],
        allowed_profile_ids={_PROFILE_ID},
        session_id=f"session-{user_uuid}",
        csrf_token_hash="csrf",  # nosec B106 - テスト用
    )


def _http(principal: Any) -> Request:
    return cast(Request, SimpleNamespace(state=SimpleNamespace(principal=principal)))


class _Names:
    """共通の表示名（`gone` は削除済みの利用者で、表示名を引けない）。"""

    def display_identities(self, user_uuids: list[str]) -> dict[str, UserIdentity]:
        return {
            uuid: UserIdentity(user_uuid=uuid, login_user_id=uuid, display_name=f"{uuid} さん")
            for uuid in user_uuids
            if uuid != "gone"
        }


ADMIN = _principal("admin", admin=True)
ALICE = _principal("alice")
# 製品の管理権限（フィードバック管理）を持っても、「AI 活用」では全員を見ない。
BOB = _principal("bob", permissions={FEEDBACK_MANAGE_PERMISSION})
PAGE = OffsetParams(limit=10, offset=0)


@pytest.fixture
def own_jobs(jobs: JobFixture, monkeypatch: pytest.MonkeyPatch) -> dict[str, str]:
    """alice と bob が 1 回ずつ実行した、SQL 生成のジョブ。"""
    service = jobs[0]
    monkeypatch.setattr(router, "nl2sql_service", service)
    monkeypatch.setattr(router, "get_security_service", lambda: _Names())
    ids: dict[str, str] = {}
    for owner in ("alice", "bob"):
        created = service.start_job(_request(), actor_user_uuid=owner, actor_is_system_admin=False)
        assert service.run_next_nl2sql_job(worker_id="visibility", job_id=created.job_id)
        ids[owner] = created.job_id
    return ids


def _assert_others_content_forbidden(call: Callable[[], object]) -> None:
    with pytest.raises(HTTPException) as denied:
        call()
    assert denied.value.status_code == OTHERS_CONTENT_FORBIDDEN_STATUS == 403
    assert denied.value.detail == OTHERS_CONTENT_FORBIDDEN_MESSAGE


def test_system_admin_cancels_but_cannot_rate_other_users_job(
    jobs: JobFixture,
    own_jobs: dict[str, str],
) -> None:
    """停止は system_admin もできる。回答の評価は実行した本人だけ（#3244）。"""
    service = jobs[0]
    # 本人が送って処理中のジョブは、system_admin も見て止められる。
    created = router.create_job(_request(), _http(ALICE)).data
    assert created is not None
    pending = created.job_id
    assert router.get_job_trace(pending, _http(ADMIN)).data is not None
    hidden: tuple[Callable[[], object], ...] = (
        lambda: router.get_job(pending, _http(BOB)),
        lambda: router.cancel_job(pending, _http(BOB)),
    )
    for call in hidden:
        with pytest.raises(HTTPException) as denied:
            call()
        assert denied.value.status_code == 404
    cancelled = router.cancel_job(pending, _http(ADMIN)).data
    assert cancelled is not None and cancelled.job_id == pending
    assert router.cancel_job(pending, _http(ALICE)).data is not None

    # 本人の実行の評価は本人だけ。system_admin は 403 で、評価を書かない。
    alice_job = router.get_job(own_jobs["alice"], _http(ALICE)).data
    assert alice_job is not None and alice_job.result is not None
    history_id = alice_job.result.history_id
    good = FeedbackRequest(history_id=history_id, rating=FeedbackRating.GOOD)
    _assert_others_content_forbidden(lambda: router.feedback(good, _http(ADMIN)))
    stored = service._history_by_id(history_id)  # noqa: SLF001
    assert stored is not None and stored.feedback_rating is None
    saved = router.feedback(good, _http(ALICE)).data
    assert saved is not None and saved.saved
    stored = service._history_by_id(history_id)  # noqa: SLF001
    assert stored is not None
    assert stored.feedback_rating == FeedbackRating.GOOD
    assert stored.feedback_actor_user_uuid == "alice"
    assert stored.actor_user_uuid == "alice"


def _history_page(principal: Any, executor: str = "all") -> Any:
    page = router.history(_http(principal), PAGE, executor=executor).data  # type: ignore[arg-type]
    assert page is not None
    return page


def _result_history_id(service: Nl2SqlService, job_id: str) -> str:
    job = service.get_job(job_id, actor_user_uuid="admin", actor_can_manage=True)
    assert job is not None and job.result is not None and job.result.history_id
    return job.result.history_id


def test_history_shows_own_runs_and_every_run_to_system_admin(
    jobs: JobFixture,
    own_jobs: dict[str, str],
) -> None:
    """実行履歴の行は実行した人だけに見え、system_admin には全員の行が見える（#1954）。"""
    service = jobs[0]
    created = router.create_job(_request(), _http(ADMIN)).data
    assert created is not None
    assert service.run_next_nl2sql_job(worker_id="visibility", job_id=created.job_id)
    admin_id = _result_history_id(service, created.job_id)

    alice = _history_page(ALICE)
    assert (alice.total, alice.unfiltered_total) == (1, 1)
    [own] = alice.items
    assert own.id == _result_history_id(service, own_jobs["alice"])
    assert (own.executed_by_me, own.executor_display_name) == (True, "alice さん")
    # 管理者向けのログイン ID・利用者の列は一般の利用者に返さない。
    assert own.actor_login_user_id == own.actor_display_name == ""
    assert _history_page(ALICE, "others").total == 0
    # フィードバックの管理の権限があっても、自分の行だけ。
    bob = _history_page(BOB)
    assert [item.id for item in bob.items] == [_result_history_id(service, own_jobs["bob"])]

    admin = _history_page(ADMIN)
    assert admin.total == 3
    by_id = {item.id: item for item in admin.items}
    assert by_id[admin_id].executed_by_me is True
    assert by_id[admin_id].actor_display_name == "admin さん"
    # 「実行者」の絞り込み。件数（total）も同じ条件で、「全 M 件」は見られる範囲。
    assert [item.id for item in _history_page(ADMIN, "mine").items] == [admin_id]
    others = _history_page(ADMIN, "others")
    assert {item.executor_display_name for item in others.items} == {"alice さん", "bob さん"}
    assert (others.total, others.unfiltered_total) == (2, 3)


def test_job_origin_is_kept_in_the_snapshot_and_the_history_row(
    jobs: JobFixture,
    own_jobs: dict[str, str],
) -> None:
    """MCP の入口が決めたきっかけは、ジョブの snapshot（worker）を通って実行履歴の行に残る。

    #1986。画面のジョブ（きっかけを渡さない）は空のまま。
    """
    service = jobs[0]
    origin = JobOrigin(run_source="evaluation", agent_run_id="run-eval-1")
    created = service.start_job(
        _request(), actor_user_uuid="admin", actor_is_system_admin=True, origin=origin
    )
    stored_job = service._jobs[created.job_id]  # noqa: SLF001
    snapshot = service._job_to_snapshot(stored_job)  # noqa: SLF001
    assert service._job_from_snapshot(snapshot).origin == origin  # noqa: SLF001
    # #1986 より前のジョブ（項目の無い snapshot）と知らない値は画面の実行とみなす。
    legacy = {key: value for key, value in snapshot.items() if not key.startswith("origin_")}
    assert service._job_from_snapshot(legacy).origin == JobOrigin()  # noqa: SLF001
    assert JobOrigin.from_snapshot({"origin_run_source": "admin"}) == JobOrigin()

    assert service.run_next_nl2sql_job(worker_id="origin", job_id=created.job_id)
    history_id = _result_history_id(service, created.job_id)
    row = service._history_by_id(history_id)  # noqa: SLF001
    assert row is not None
    assert (row.run_source, row.agent_run_id, row.api_key_name) == ("evaluation", "run-eval-1", "")
    screen = router.create_job(_request(), _http(ADMIN)).data
    assert screen is not None
    assert service.run_next_nl2sql_job(worker_id="origin", job_id=screen.job_id)
    screen_row = service._history_by_id(_result_history_id(service, screen.job_id))  # noqa: SLF001
    assert screen_row is not None
    assert screen_row.run_source == ""


def test_history_rejects_unknown_executor_filter(own_jobs: dict[str, str]) -> None:
    with pytest.raises(HTTPException) as invalid:
        _history_page(ALICE, "everyone")
    assert invalid.value.status_code == 422


KEY_A = "key-alice"
KEY_ADMIN = "key-admin"


class _NamesAndKeys(_Names):
    """表示名と、見ている利用者が見られる API キーの名前（system_admin は全員、ほかは自分の分）。"""

    KEYS = {KEY_A: ("alice", "合成のキー A"), KEY_ADMIN: ("admin", "合成のキー 管理")}

    def api_key_names(self, actor: Any, key_ids: list[str]) -> dict[str, str]:
        return {
            key_id: name
            for key_id, (owner, name) in self.KEYS.items()
            if key_id in key_ids and (actor.is_system_admin or owner == actor.user_uuid)
        }


def _cancelled(index: int, **record: str) -> HistoryItem:
    return HistoryItem(
        id=f"cancelled-{index}",
        question="合成の質問",
        engine=Nl2SqlEngine.SELECT_AI,
        generated_sql="",
        created_at=f"2026-10-26T00:00:0{index}+00:00",
        profile_id=_PROFILE_ID,
        actor_user_uuid="alice",
        run_status="cancelled",
        **record,
    )


def test_history_cancellation_shows_who_and_the_key_visible_to_the_viewer(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """停止の行の「取消」（#3348）: 取り消した人と入口、見ている人が見られるキーの名前だけ。

    記録の値（取り消した人の UUID・キーの ID・Agent の Run の ID）は応答に出さない。
    """
    monkeypatch.setattr(router, "get_security_service", lambda: _NamesAndKeys())
    rows = [
        _cancelled(
            1, cancelled_by_user_uuid="alice", cancel_via="mcp", cancel_api_key_id="key-alice"
        ),
        _cancelled(
            2, cancelled_by_user_uuid="admin", cancel_via="mcp", cancel_api_key_id="key-admin"
        ),
        _cancelled(
            3, cancelled_by_user_uuid="alice", cancel_via="mcp", cancel_agent_run_id="run-1"
        ),
        _cancelled(4, cancelled_by_user_uuid="gone"),
        HistoryItem(
            id="done",
            question="合成の質問",
            engine=Nl2SqlEngine.SELECT_AI,
            generated_sql="SELECT 1 FROM DUAL",
            created_at="2026-10-26T00:00:00+00:00",
            actor_user_uuid="alice",
        ),
    ]

    def view(principal: Any) -> dict[str, Any]:
        items = router._with_history_people(  # noqa: SLF001 - 応答の補完の契約
            rows,
            viewer_user_uuid=principal.user_uuid,
            is_system_admin=principal.is_system_admin,
            principal=principal,
        )
        for item in items:
            assert (
                item.cancelled_by_user_uuid,
                item.cancel_via,
                item.cancel_api_key_id,
                item.cancel_agent_run_id,
            ) == ("", "", "", "")
        return {
            item.id: item.cancellation.model_dump() if item.cancellation else None for item in items
        }

    def cancel(via: str, name: str, by_me: bool, key: str = "") -> dict[str, Any]:
        return {
            "via": via,
            "actor_recorded": True,
            "actor_display_name": name,
            "by_me": by_me,
            "api_key_name": key,
        }

    assert view(ALICE) == {
        "cancelled-1": cancel("mcp", "alice さん", True, "合成のキー A"),
        # system_admin のキーは持ち主には見えない（「MCP」だけ）。
        "cancelled-2": cancel("mcp", "admin さん", False),
        "cancelled-3": cancel("agent_run", "alice さん", True),
        # 削除済みの利用者（表示名を引けない）は、記録はあるが名前が空。
        "cancelled-4": cancel("screen", "", False),
        "done": None,
    }
    admin = view(ADMIN)
    assert admin["cancelled-1"] == cancel("mcp", "alice さん", False, "合成のキー A")
    assert admin["cancelled-2"] == cancel("mcp", "admin さん", True, "合成のキー 管理")


def test_system_admin_cannot_confirm_other_users_profile_recommendation(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """業務プロファイルの推薦の確定（回答前の確認の入口）も、内容を足す操作なので作った本人だけ（#6206）。"""
    confirmed: list[str] = []
    monkeypatch.setattr(
        ontology_router.ontology_runtime, "profile_recommendation_owner", lambda _id: "owner"
    )
    monkeypatch.setattr(
        ontology_router.ontology_runtime,
        "confirm_profile_recommendation",
        lambda recommendation_id, _request: confirmed.append(recommendation_id),
    )
    body = ontology_router.ProfileRecommendationConfirmationRequest(
        selected_profile_id=_PROFILE_ID,
        selected_revision_id="revision-1",
    )

    def confirm(principal: Any) -> object:
        return ontology_router.confirm_ontology_profile_recommendation(
            "recommendation-1", body, _http(principal)
        )

    # system_admin には見えるが、足せない（403）。ほかの利用者には存在を漏らさない（404）。
    _assert_others_content_forbidden(lambda: confirm(_principal("admin", admin=True)))
    with pytest.raises(HTTPException) as hidden:
        confirm(_principal("other"))
    assert hidden.value.status_code == 404
    assert confirmed == []
