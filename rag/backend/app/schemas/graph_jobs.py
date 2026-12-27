"""KB 全体を対象にした Graph 構築の確認と公開前の状態（D-6494）。"""

import json
from hashlib import sha256
from typing import Literal

from pr_backend_core.timezones import UtcDatetime
from pydantic import BaseModel, ConfigDict, Field

BuildState = Literal[
    "QUEUED",
    "RUNNING",
    "CANCELLING",
    # 抽出の後から公開までの内部の状態。同じトランザクションで公開か失敗に変わる。
    "REVIEW",
    "PUBLISHED",
    "FAILED",
    "CANCELLED",
    "STALE",
    # 表には無い値。利用者が Graph を削除した公開済みの構築を、履歴でこう読む。
    "DELETED",
]
Blocked = Literal[
    "NO_CONFIG",
    "EMPTY",
    "INCOMPLETE",
    "BUSY",
    "WORKER_UNAVAILABLE",
    "DOCUMENT_LIMIT",
    "CONCURRENCY_LIMIT",
]
# 構築に足りないもの。設定画面の「Graph の構築」と同じ値を使う（#7223）。
MissingRequirement = Literal[
    "DATABASE_UNAVAILABLE",
    "MISSING_PROPERTY_GRAPH_PRIVILEGE",
    "MISSING_DML_MAINTENANCE_PRIVILEGE",
    "MISSING_CREDENTIAL",
    "MISSING_MODEL",
]


# 構築の種類。全文書を抽出し直すか、変わった原文だけを反映するか（D-7325）。
BuildKind = Literal["full", "diff"]
# 差分を反映できない理由。
DiffBlocked = Literal[
    "NOT_BUILT",
    # 差分の反映に対応する前に構築した Graph。
    "REBUILD_ONCE",
    "SETTINGS_CHANGED",
    "MODEL_CHANGED",
    "NO_CHANGE",
]


class GraphDiff(BaseModel):
    """差分として反映したファイルの数。"""

    added: int
    removed: int
    changed: int


class GraphBuildUsage(BaseModel):
    """受付時に記録した入力規模と使用予定のモデル。請求済みの金額やトークン数ではない。"""

    document_count: int | None = None
    input_characters: int | None = None
    extraction_model: str | None = None
    embedding_model: str | None = None


class GraphBuild(BaseModel):
    build_id: str
    state: BuildState
    kind: BuildKind = "full"
    # 全体の構築、反映を始める前、今の閲覧範囲で確認できないときは None。
    diff: GraphDiff | None = None
    config_revision: int
    attempt: int
    actor_uuid: str = Field(exclude=True)
    actor_display_name: str | None = None
    created_at: UtcDatetime
    started_at: UtcDatetime | None
    finished_at: UtcDatetime | None
    error_code: str | None
    usage: GraphBuildUsage | None = None


class GraphDeletion(BaseModel):
    """remaining は、まだ消せていない Oracle の Graph の数。定期の回収が続けて消す。"""

    remaining: int


class FullBuild(BaseModel):
    """対象を絞る要求は受け付けない。"""

    model_config = ConfigDict(extra="forbid")


class BuildConfirmation(FullBuild):
    kind: BuildKind = "full"
    policy_digest: str | None = Field(default=None, pattern=r"^[a-f0-9]{64}$")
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
    extraction_model: str | None = None
    embedding_model: str | None = None
    input_characters: int = 0
    max_documents: int | None = None
    blocking_reason: Blocked | None
    # WORKER_UNAVAILABLE のときの内訳。
    missing: list[MissingRequirement] = Field(default_factory=list)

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
