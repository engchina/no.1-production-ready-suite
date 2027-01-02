"""実行の詳細（RAG 検索・Wiki 検索・Graph 検索の 1 回の実行。#1890）の API スキーマ。"""

from __future__ import annotations

from typing import Literal

from pr_backend_core.observability.failure_diagnosis import FailureDiagnosis
from pr_backend_core.observability.model_usage import RunModelUsage, UsageMeasurement
from pr_backend_core.timezones import UtcDatetime
from pydantic import BaseModel, Field

from app.schemas.common import JsonValue
from app.schemas.graph_search import ExecutedStrategy, GraphStop
from app.schemas.knowledge_base import KnowledgeBaseRef
from app.schemas.search import RetrievedChunk, StorageFailure

RunSurface = Literal["search", "wiki", "graph"]
RunStatus = Literal["success", "blocked", "error"]


class RunFeedback(BaseModel):
    """実行への利用者フィードバック（送った利用者・対象ごとの最新の票）。"""

    feedback_id: str
    target_type: Literal["answer", "citation"]
    rating: Literal["helpful", "not_helpful"]
    reason: str | None = None
    document_id: str | None = None
    created_at: UtcDatetime


class RunSearchConditions(BaseModel):
    """RAG 検索の実行の条件（件数・画面の絞り込み。#3309）。

    実行の詳細の「RAG 検索で開く」が画面に戻す。
    """

    top_k: int | None = None
    # 文書の分類・基準日・抽出項目の値（`filters` のキー → 値。画面が送れる条件だけ）。
    filters: dict[str, str] = Field(default_factory=dict)
    # 「拡張あり」で実行したか（#7456）。
    expanded: bool = False
    # 利用者が選んだ回答のモデル（#7469）。
    model_id: str | None = None


class RunWikiSearch(BaseModel):
    """Wiki 検索の実行の範囲と件数（#6128）。"""

    # 検索した KB の範囲（実行のときの名前）。
    knowledge_bases: list[KnowledgeBaseRef] = Field(default_factory=list)
    # 該当した原文の数（記録した原文は上位の一部だけ）。
    total: int | None = None
    # 検索を絞ったファイルの数（0 は絞っていない。#7187 より前の記録も 0）。
    files: int = 0
    # 検索を絞った文書の分類（#7271）。
    filters: dict[str, str] = Field(default_factory=dict)


# やめた検索方法（#7171・#7174）の記録も読めるように、以前の値を残す。
_RetiredStrategy = Literal["sql", "pgq", "vector", "hybrid", "keyword", "select_ai"]
_RetiredFallback = Literal[
    "disabled",
    "scope",
    "unavailable",
    "timeout",
    "budget",
    "generation",
    "plan",
    "start",
    "start_invalid",
    "start_mismatch",
    "changed",
    "embedding",
    "vector_read",
    "incompatible",
]


class RunGraphSearch(BaseModel):
    """検索の集計だけを残す。原文、名前、構築 ID は記録しない。"""

    mode: Literal["question", "entity"]
    strategy: ExecutedStrategy | _RetiredStrategy
    requested_strategy: ExecutedStrategy | _RetiredStrategy | None = None
    fallback_reason: _RetiredFallback | None = None
    nodes: int
    edges: int
    evidence: int
    paths: int
    max_hops: int
    truncated: bool
    partial: bool
    # 公開中の Graph が無い KB を含んだ（#7672 より前の記録は `partial` に含む）。
    unbuilt: bool = False
    # 検索を絞ったファイルの数（0 は絞っていない。#7187 より前の記録も 0）。
    files: int = 0
    # 検索を絞った文書の分類（#7271）。
    filters: dict[str, str] = Field(default_factory=dict)


class GraphDiagnostics(BaseModel):
    """先頭ページの集計。呼び出し回数にモデル提供元の課金額や処理結果は含めない。"""

    seeds: int | None
    duplicate_refs: int
    stops: list[GraphStop]
    generation_calls: int | None
    embedding_calls: int | None


class RunDetail(BaseModel):
    """実行の詳細（質問の全文・回答・根拠・回答の診断・処理の段・フィードバック）。"""

    run_id: str
    surface: RunSurface
    search_answer_profile_id: str | None = None
    # 検索・回答プロファイルの名前（削除・読めないときは None。画面は ID を出さない）。
    search_answer_profile_name: str | None = None
    # 安全チェックの後の質問。安全チェックで止めた質問は保存しないので None。
    question: str | None = None
    # 回答を作った実行か（RAG 検索の既定は回答を作らない。#649）。
    answer_generated: bool
    status: RunStatus
    # 回答の対応（answered / conditional / insufficient_evidence など。#1235）。
    answer_outcome: str | None = None
    # 回答の確からしさ（回答の確信度と人手確認の要否）。回答を作らない実行は None。
    confidence: str | None = None
    needs_human_review: bool | None = None
    citation_count: int = 0
    elapsed_ms: float | None = None
    error_stage: str | None = None
    model_id: str | None = None
    models: list[str] = Field(default_factory=list)
    created_at: UtcDatetime
    # 見ている利用者自身が実行したか（#1954）。
    executed_by_me: bool = False
    # 実行した利用者（実行者）の表示名。見る人を問わず返す（#1954）。引けない利用者（削除済み
    # など）は空文字（画面は「（削除済みのユーザー）」と出す）。
    executor_display_name: str = ""
    # モデルの利用量の合計（入力 + 出力の token。#3419・#3466）と計測の状態（complete / partial）。
    # 利用量の記録の無い実行（この機能より前・trace の始まる前に失敗）はどちらも None（画面は
    # 「未計測」。0 にしない）。LLM を呼ばなかった実行は 0 と complete。
    total_tokens: int | None = None
    usage_measurement: UsageMeasurement | None = None
    error_type: str | None = None
    # 失敗のエラーコード（ORA-03146 など。例外の本文は持たない。#2342）。
    error_code: str | None = None
    failure_diagnosis: FailureDiagnosis | None = None
    # 回答を作ったが保存できなかった記録（回答の記録。#2342）。
    storage_failures: list[StorageFailure] = Field(default_factory=list)
    answer: str | None = None
    # 回答の記録が保持期間で消えた・読めないとき False（回答を作った実行だけ意味がある）。
    answer_available: bool = False
    # 回答に付けた注意書き（回答の記録から読む。#2405）。
    answer_notice: str | None = None
    citations: list[RetrievedChunk] = Field(default_factory=list)
    # 保存した根拠のうち、見る人が今の権限で見られない根拠の数（抜粋・文書は返さない。#3252）。
    withheld_evidence_count: int = 0
    answer_diagnostics: dict[str, JsonValue] | None = None
    feedback: list[RunFeedback] = Field(default_factory=list)
    # RAG 検索の実行の条件（#3309）。この機能より前の記録は None。
    search_conditions: RunSearchConditions | None = None
    # 本人の個人用の資料も検索した実行か（#7274）。
    personal_documents: bool = False
    graph_search: RunGraphSearch | None = None
    graph_proof_available: bool = False
    graph_diagnostics: GraphDiagnostics | None = None
    # Wiki 検索の実行の範囲と件数（#6128）。ほかの実行は None。
    wiki_search: RunWikiSearch | None = None
    # モデルの呼び出しの回数と利用量（#3419）。この機能より前の記録・trace の始まる前に失敗した
    # 実行は None（画面は「未計測」）。LLM を呼ばなかった実行は requests=0 の実測。
    usage: RunModelUsage | None = None
