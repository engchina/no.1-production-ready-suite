"""認可済み Graph の検索・近傍・経路で共用する入出力。"""

from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, StringConstraints

from app.rag.graph_build_config import ColorRole

# `graph` は公式の関数での検索（D-7164）。
ExecutedStrategy = Literal["graph", "traversal", "browse"]

_Key = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=128)]
Operation = Literal["search", "neighbors", "paths"]


class GraphSearchRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    cursor: str | None = Field(
        default=None, min_length=1, max_length=1024, pattern=r"^[A-Za-z0-9._-]+$"
    )
    profile_id: _Key | None = None
    kb_ids: list[_Key] | None = None
    mode: Literal["question", "browse"] = "question"
    question: str = Field(default="", max_length=4096)
    max_hops: int = Field(default=2, ge=0, le=4, strict=True)
    limit: int = Field(default=30, ge=1, le=100, strict=True)
    direction: Literal["both", "out", "in"] = "both"
    # 既定の検索条件で発行済みのページ署名を変えない。
    prefer_new_evidence: bool = Field(
        default=False, strict=True, exclude_if=lambda value: not value
    )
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
    directed: bool = True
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


GraphStop = Literal["seeds", "time", "visits", "fanout", "nodes", "edges", "evidence", "paths"]


class SourceLabel(BaseModel):
    model_config = ConfigDict(frozen=True)
    file_name: str | None
    chunk_index: int | None = Field(ge=0)


class GraphSearchResult(BaseModel):
    # 画面の応答に変換するまでは署名・履歴・ツールに含めない。
    _source_labels: dict[str, SourceLabel] = {}
    # 公開応答、ページ署名、エクスポートには含めない。実行履歴専用の集計。
    _seed_count: int | None = None
    _stops: set[GraphStop] = set()
    _embedding_calls: int = 0
    _timed_out: bool = False
    fingerprints: dict[str, str] = Field(default_factory=dict)
    elapsed_ms: int = 0
    nodes: list[GraphNode] = Field(default_factory=list)
    edges: list[GraphEdge] = Field(default_factory=list)
    paths: list[GraphPath] = Field(default_factory=list)
    evidence: list[GraphEvidence] = Field(default_factory=list)
    # 質問で見つけた原文の ID（近い順）。どのエンティティにも結び付かない原文も含む。
    sources: list[str] = Field(default_factory=list)
    partial: bool = False
    truncated: bool = False
    next_cursor: str | None = None
    previous_cursor: str | None = None
    page: int = 1
    strategy: ExecutedStrategy


class GraphDisplayResult(GraphSearchResult):
    source_labels: dict[str, SourceLabel] = Field(default_factory=dict)
