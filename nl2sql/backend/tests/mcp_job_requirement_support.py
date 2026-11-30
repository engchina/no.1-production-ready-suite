"""MCP のテストの fake のジョブで、worker と同じく SQL の生成前の確認を行う（#6030）。"""

from __future__ import annotations

from app.features.nl2sql.job_requirement import RequirementDecision, confirm_in_job
from app.features.nl2sql.models import JobCreateRequest


def run_job_requirement(
    request: JobCreateRequest,
    *,
    actor_user_uuid: str = "",
    actor_is_system_admin: bool = False,
    profile_assumes: bool = False,
) -> RequirementDecision | None:
    """確認の要るジョブなら worker と同じく確認する（確認の無いジョブは None）。"""

    if request.requirement_step is None:
        return None
    return confirm_in_job(
        request,
        actor_user_uuid=actor_user_uuid,
        actor_is_system_admin=actor_is_system_admin,
        profile_assumes=profile_assumes,
        apply_answer=True,
    )
