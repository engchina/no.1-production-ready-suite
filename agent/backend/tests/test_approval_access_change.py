"""承認待ちの間に行った権限の変更を既存セッションにも適用する。"""

import pytest
import test_admin_operates_others as ownership
from security_support import client, login

from app.features.agent.runtime import ApprovalStatus, runtime_repository
from app.security.permissions import RUNS_OPERATE, RUNS_VIEW
from app.security.service import get_security_service

people = ownership.people


@pytest.mark.parametrize("approved", [True, False])
def test_revoked_approver_cannot_decide(people: ownership.People, approved: bool) -> None:
    """integration: component"""
    owner = login(people.alice_login)
    admin = login(people.admin_login)
    run = ownership._waiting_approval(people, people.alice)
    [approval] = run.approvals
    path = f"/api/approvals/{approval.id}"
    assert client.get(path, headers=owner).status_code == 200
    user = get_security_service().store.get_user(people.alice)
    assert user is not None
    [role] = user.role_ids
    change = client.put(
        f"/api/security/roles/{role}/access",
        headers=admin,
        json={
            "version": 1,
            "permissions": [RUNS_VIEW, RUNS_OPERATE],
            "agent_ids": [people.agent_id],
        },
    )
    assert change.status_code == 200
    denied = client.post(f"{path}/decision", json={"approved": approved}, headers=owner)
    assert denied.status_code == 403
    [pending] = runtime_repository.get_run(run.id).approvals
    assert pending.status == ApprovalStatus.PENDING
    allowed = client.post(f"{path}/decision", json={"approved": approved}, headers=admin)
    assert allowed.status_code == 200
    [stored] = runtime_repository.get_run(run.id).approvals
    assert stored.decided_by == people.admin_login
    assert stored.status == (ApprovalStatus.APPROVED if approved else ApprovalStatus.REJECTED)
