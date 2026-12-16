"""KB の現在の公開版と、再構築の判断に使う差分。"""

import json
from hashlib import sha256
from typing import Literal

from pr_backend_core.timezones import UtcDatetime
from pydantic import BaseModel

from app.schemas.graph_jobs import GraphBuild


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
    publication: Literal["manual", "automatic"]
    document_count: int
    ready_count: int
    change_reasons: list[Reason]
    added_count: int | None = None
    removed_count: int | None = None
    changed_count: int | None = None
    active_build: GraphBuild | None = None


def member_digests(rows: list[dict[str, object]]) -> dict[str, str]:
    """所属文書単位で比較する。原文や文書名、識別子自体は保存しない。"""
    members: dict[str, list[tuple[str, str, str]]] = {}
    for row in rows:
        key = sha256(str(row["member_id"]).encode()).hexdigest()
        members.setdefault(key, []).append(
            (str(row["source_id"]), str(row["chunk_set_id"] or ""), str(row["fingerprint"] or ""))
        )
    return {
        key: sha256(versions[0][0].encode()).hexdigest()
        + ":"
        + sha256(json.dumps(sorted(versions)).encode()).hexdigest()
        for key, versions in members.items()
    }
