"""認可済み Graph の検索・近傍・経路で共用する入出力。"""

from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, StringConstraints

from app.rag.graph_build_config import ColorRole

_Key = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=128)]
Operation = Literal["search", "neighbors", "paths"]


class GraphSearchRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    cursor: str | None = Field(
        default=None, min_length=1, max_length=1024, pattern=r"^[A-Za-z0-9._-]+$"
    )
    profile_id: _Key | None = None
    alias_document_id: _Key | None = None
    kb_ids: list[_Key] | None = None
    mode: Literal["question", "entity", "browse"] = "question"
    question: str = Field(default="", max_length=4096)
    strategy: Literal["auto", "keyword", "sql", "pgq", "vector", "hybrid", "select_ai"] = "auto"
    max_hops: int = Field(default=2, ge=0, le=4, strict=True)
    limit: int = Field(default=30, ge=1, le=100, strict=True)
    direction: Literal["both", "out", "in"] = "both"
    node_id: _Key | None = None
    source_id: _Key | None = None
    target_id: _Key | None = None


class _Item(BaseModel):
    id: str
    kb_id: str
    kb_name: str
    build_id: str
    type_id: str | None
    type_name: str | None
    evidence_ids: list[str]


class GraphNode(_Item):
    label: str
    color_role: ColorRole
    ranks: dict[str, int]


class GraphEdge(_Item):
    vector_rank: int | None = None
    manual: bool = False
    directed: bool = True
    same_identity: bool = False
    peer_kb_id: str | None = None
    peer_build_id: str | None = None
    source: str
    target: str


class GraphPath(BaseModel):
    nodes: list[str]
    edges: list[str]


class GraphEvidence(BaseModel):
    id: str
    kb_id: str
    build_id: str
    document_id: str
    chunk_set_id: str
    chunk_id: str
    element_ids: list[str]
    text: str


class GraphSearchResult(BaseModel):
    _timed_out: bool = False
    fingerprints: dict[str, str] = Field(default_factory=dict)
    elapsed_ms: int = 0
    nodes: list[GraphNode] = Field(default_factory=list)
    edges: list[GraphEdge] = Field(default_factory=list)
    paths: list[GraphPath] = Field(default_factory=list)
    evidence: list[GraphEvidence] = Field(default_factory=list)
    partial: bool = False
    truncated: bool = False
    next_cursor: str | None = None
    previous_cursor: str | None = None
    page: int = 1
    strategy: Literal[
        "keyword", "traversal", "browse", "sql", "pgq", "vector", "hybrid", "select_ai"
    ]
    fallback_reason: (
        Literal[
            "disabled",
            "scope",
            "unavailable",
            "budget",
            "generation",
            "plan",
            "start",
            "changed",
            "embedding",
            "vector_read",
            "incompatible",
        ]
        | None
    ) = None
