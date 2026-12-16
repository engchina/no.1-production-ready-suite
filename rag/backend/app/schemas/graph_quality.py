"""確認できない数はゼロと区別する。"""

from typing import Literal

from pydantic import BaseModel

from app.schemas.common import Page
from app.schemas.graph_governance import ItemKey
from app.schemas.graph_search import GraphEvidence

Category = Literal[
    "nodes",
    "edges",
    "duplicates",
    "unclassified_nodes",
    "unclassified_edges",
    "missing_evidence",
    "isolated",
    "pending",
]
Unavailable = Literal["NO_PUBLICATION", "LIMIT", "UNVERIFIABLE"]


class Metric(BaseModel):
    category: Category
    count: int | None
    reason: Unavailable | None


class QualityItem(BaseModel):
    directed: bool = True
    item_id: ItemKey
    kind: Literal["node", "edge"]
    label: str
    type_name: str | None
    evidence_count: int


class QualityPage(Page[QualityItem]):
    build_id: str | None
    metrics: list[Metric]
    category: Category


class SourcePage(Page[GraphEvidence]):
    build_id: str
