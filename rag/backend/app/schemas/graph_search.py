"""認可済み Graph の検索・近傍・経路で共用する入出力。"""

from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, StringConstraints

from app.rag.graph_build_config import ColorRole
from app.schemas.file_scope import FileCount
from app.schemas.search import CategoryFilters

# `graph` は公式の関数での検索（D-7164）。
ExecutedStrategy = Literal["graph", "traversal", "browse"]

_Key = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=128)]
Operation = Literal["search", "neighbors", "paths"]


class GraphSearchRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    profile_id: _Key | None = None
    kb_ids: list[_Key] | None = None
    mode: Literal["question", "browse"] = "question"
    question: str = Field(default="", max_length=4096)
    max_hops: int = Field(default=2, ge=0, le=4, strict=True)
    # 画面は最初は省き（件数はサーバーの設定）、続きは応答の `next_limit` を渡す（D-7176）。
    limit: int = Field(default=30, ge=1, le=5000, strict=True)
    direction: Literal["both", "out", "in"] = "both"
    node_id: _Key | None = None
    source_id: _Key | None = None
    target_id: _Key | None = None
    # 検索をこのファイルに絞る（#7187）。無ければ全部。隣と経路では使わない。
    document_ids: list[_Key] = Field(default_factory=list)
    # 検索を文書の分類で絞る（RAG 検索と同じ形。#7271）。隣と経路では使わない。
    filters: CategoryFilters = Field(default_factory=dict)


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


class GraphNameRequest(BaseModel):
    """公開中の Graph のエンティティを名前で探す。質問の検索と違い、モデルを呼ばない。"""

    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    name: str = Field(min_length=1, max_length=400)
    limit: int | None = Field(default=None, ge=1, le=5000, strict=True)


class GraphSearchResult(BaseModel):
    # 画面の応答に変換するまでは署名・履歴・ツールに含めない。
    _source_labels: dict[str, SourceLabel] = {}
    _unbuilt: list[str] = []
    # 公開応答には含めない。実行履歴専用の集計。
    _seed_count: int | None = None
    _stops: set[GraphStop] = set()
    _embedding_calls: int = 0
    # 件数で切る前の数。全体の表示はエンティティ、近傍は起点を除く隣。経路では数えない。
    _total: int | None = None
    _next_limit: int | None = None
    # 絞り込みの候補（選んでいないファイルも含む）。
    _files: list[FileCount] = []
    nodes: list[GraphNode] = Field(default_factory=list)
    edges: list[GraphEdge] = Field(default_factory=list)
    paths: list[GraphPath] = Field(default_factory=list)
    evidence: list[GraphEvidence] = Field(default_factory=list)
    # 質問で見つけた原文の ID（近い順）。どのエンティティにも結び付かない原文も含む。
    sources: list[str] = Field(default_factory=list)
    partial: bool = False
    truncated: bool = False
    strategy: ExecutedStrategy


class GraphDisplayResult(GraphSearchResult):
    source_labels: dict[str, SourceLabel] = Field(default_factory=dict)
    # 検索の範囲のうち、公開中の Graph が無い KB。失敗（`partial`）とは分けて知らせる（#7672）。
    unbuilt_kb_ids: list[str] = Field(default_factory=list)
    total: int | None = None
    # 続きを出すときに渡す `limit`。無ければ、全部を出したか上限に達している。
    next_limit: int | None = None
    max_nodes: int
    files: list[FileCount] = Field(default_factory=list)
    # 名前で探したときに当たったエンティティ。ほかは直接つながる相手。
    hits: list[str] = Field(default_factory=list)
