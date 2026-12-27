"""KB の現在の公開版と、再構築の判断に使う差分。"""

import json
from hashlib import sha256
from typing import Literal

from pr_backend_core.timezones import UtcDatetime
from pydantic import BaseModel, Field

from app.schemas.graph_jobs import DiffBlocked, GraphBuild


class PublishedGraph(BaseModel):
    build_id: str
    generation: int
    config_revision: int
    published_at: UtcDatetime
    document_count: int | None = None
    node_count: int | None = None
    edge_count: int | None = None


Reason = Literal["MEMBERSHIP", "CONTENT", "CONFIG", "MANIFEST"]


class GraphOverview(BaseModel):
    published: PublishedGraph | None = None
    document_count: int
    ready_count: int
    change_reasons: list[Reason]
    added_count: int | None = None
    removed_count: int | None = None
    changed_count: int | None = None
    # 差分を反映できない理由。無ければ反映できる。
    diff_blocked: DiffBlocked | None = "NOT_BUILT"
    # 前の反映で、一部の内容を取り込めなかったファイルの名前。
    failed_files: list[str] = Field(default_factory=list)
    # 途中で終わった反映がある。変更が無くても、もう一度反映すると続きから進む。
    diff_unfinished: bool = False
    active_build: GraphBuild | None = None


def member_key(member_id: object) -> str:
    return sha256(str(member_id).encode()).hexdigest()


def member_digests(rows: list[dict[str, object]]) -> dict[str, str]:
    """所属文書単位で比較する。原文や文書名、識別子自体は保存しない。"""
    members: dict[str, list[tuple[str, str, str]]] = {}
    for row in rows:
        members.setdefault(member_key(row["member_id"]), []).append(
            (str(row["source_id"]), str(row["chunk_set_id"] or ""), str(row["fingerprint"] or ""))
        )
    return {
        key: sha256(versions[0][0].encode()).hexdigest()
        + ":"
        + sha256(json.dumps(sorted(versions)).encode()).hexdigest()
        for key, versions in members.items()
    }
