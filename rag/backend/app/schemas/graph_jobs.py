"""KB 全体を対象にした Graph 構築の確認と公開前の状態（D-6494）。"""

import json
from hashlib import sha256
from typing import Literal

from pr_backend_core.timezones import UtcDatetime
from pydantic import BaseModel, ConfigDict, Field

RELATION_MAPPING_LIMIT = 24

BuildState = Literal[
    "QUEUED", "RUNNING", "CANCELLING", "REVIEW", "PUBLISHED", "FAILED", "CANCELLED", "STALE"
]
Blocked = Literal[
    "NO_CONFIG", "EMPTY", "INCOMPLETE", "BUSY", "WORKER_UNAVAILABLE", "RESOURCE_LIMIT"
]


class GraphBuildUsage(BaseModel):
    """受付時に記録した入力規模と使用予定のモデル。請求済みの金額やトークン数ではない。"""

    document_count: int | None = None
    input_characters: int | None = None
    accepted_unknown_cost: bool | None = None
    extraction_model: str | None = None
    embedding_model: str | None = None


class GraphBuild(BaseModel):
    build_id: str
    state: BuildState
    config_revision: int
    attempt: int
    actor_uuid: str = Field(exclude=True)
    actor_display_name: str | None = None
    created_at: UtcDatetime
    started_at: UtcDatetime | None
    finished_at: UtcDatetime | None
    error_code: str | None
    actual_amount: float | None
    currency: str | None
    usage: GraphBuildUsage | None = None
    relation_mapping_calls: Literal[0, 1] | None = None
    relation_mapping_status: Literal[
        "NOT_REQUESTED", "NO_CANDIDATES", "PROPOSED", "NO_MATCH", "FAILED", "REDACTED"
    ] = "NOT_REQUESTED"
    relation_mapping_proposed: int | None = None


class FullBuild(BaseModel):
    """対象を絞る要求は受け付けない。"""

    model_config = ConfigDict(extra="forbid")


class BuildConfirmation(FullBuild):
    policy_digest: str | None = Field(default=None, pattern=r"^[a-f0-9]{64}$")
    accept_relation_mapping: bool = Field(default=False, strict=True)
    accept_unknown_cost: bool = Field(default=False, strict=True)
    request_key: str = Field(min_length=1, max_length=128, pattern=r"^[A-Za-z0-9._:-]+$")
    manifest_digest: str = Field(pattern=r"^[a-f0-9]{64}$")
    config_revision: int = Field(strict=True, gt=0, lt=10**18)
    generation: int = Field(strict=True, ge=0, lt=10**18)


class GraphEstimate(BaseModel):
    document_count: int
    ready_count: int
    blocked_document_ids: list[str]
    config_revision: int
    manifest_digest: str
    generation: int
    policy_digest: str | None = None
    relation_mapping_max_candidates: int = Field(default=0, ge=0, le=RELATION_MAPPING_LIMIT)
    relation_mapping_max_calls: Literal[0, 1] = 0
    extraction_model: str | None = None
    embedding_model: str | None = None
    input_characters: int | None = None
    estimated_amount: None = None
    blocking_reason: Blocked | None

    can_start: bool


def estimate(
    kb_id: str,
    rows: list[dict[str, object]],
    *,
    revision: int,
    generation: int,
    busy: bool,
    available: bool,
) -> GraphEstimate:
    """所属・正本・有効な解析結果をすべて固定する。複数レシピの取得順には依存しない。"""
    sources: dict[str, list[tuple[str, str, str]]] = {}
    for row in rows:
        if not row.get("member_id") or not row.get("source_id"):
            # 権限のない文書がある場合、部分的な件数・識別子も返さない。
            raise KeyError
        versions = sources.setdefault(str(row["member_id"]), [])
        if row.get("chunk_set_id"):
            versions.append(
                (str(row["source_id"]), str(row["chunk_set_id"]), str(row["fingerprint"] or ""))
            )
    blocked = sorted(key for key, versions in sources.items() if not versions)
    manifest = [(key, sorted(versions)) for key, versions in sorted(sources.items())]
    digest = sha256(json.dumps([kb_id, manifest], separators=(",", ":")).encode()).hexdigest()
    reason: Blocked | None = None
    if busy:
        reason = "BUSY"
    elif not revision:
        reason = "NO_CONFIG"
    elif not sources:
        reason = "EMPTY"
    elif blocked:
        reason = "INCOMPLETE"
    elif not available:
        reason = "WORKER_UNAVAILABLE"
    return GraphEstimate(
        document_count=len(sources),
        ready_count=len(sources) - len(blocked),
        blocked_document_ids=blocked,
        config_revision=revision,
        manifest_digest=digest,
        generation=generation,
        blocking_reason=reason,
        can_start=reason is None,
    )
