"""rag_poc の根拠付き回答フローを backend の検索・rerank・LLM で実行する。

rag_poc の ``answer_question_result``(親子文脈 / 生成)を
そのまま使い、``AnswerDependencies`` の I/O だけを差し替える。

- 検索: backend の Oracle hybrid 検索(検索・回答プロファイルの KB フィルタ付き)。

  複数の検索文は原質問主軸の重み付き RRF で融合し、同じ親の兄弟 chunk と
  親本文(``parent_text``)で親子を復元する。
  質問の語から検索条件・候補の除外・加点は推定しない。利用者の明示した範囲と認可を保つ。
  1 ページ目の本文と先頭Chunkは、正式生成の根拠の選択後に同じ版と範囲で読む。
- rerank: backend の Cohere rerank。
- LLM: openai SDK(OCI_ENTERPRISE_AI_*)。rag_engine 内部の Responses API 経路を使う。
回答フローは同期関数のため回答の専用の worker thread で動かし、非同期 I/O はイベントループへ戻して
実行する。回答の打ち切り・取り消しは期限として thread に伝え、LLM の呼び出しと I/O を止める(#1422)。
"""

from __future__ import annotations

import asyncio
import concurrent.futures
import hashlib
import json
import logging
import math
import re
import tempfile
import time
from collections.abc import (
    Awaitable,
    Callable,
    Collection,
    Iterable,
    Iterator,
    Mapping,
    Sequence,
)
from contextlib import AbstractContextManager, ExitStack, contextmanager, nullcontext
from dataclasses import dataclass, field, replace
from datetime import date
from pathlib import Path
from typing import TYPE_CHECKING, Any, Literal, TypeVar, cast

from pr_backend_core.oci_genai_regions import genai_endpoint
from pr_backend_core.output_budget import configured_online_output_tokens
from pr_backend_core.timezones import configured_timezone_name
from rag_engine.generation.answer_models import ANSWER_USES, with_question_suffix
from rag_engine.generation.document_inputs import FIRST_CHUNK
from rag_engine.resources.context_expansion_trace import context_read_receipt
from rag_engine.resources.deadline import Deadline, check_deadline, current_deadline
from rag_engine.resources.runtime import saved_prompt_overrides
from rag_engine.resources.tracing import CallObservation, observe_call
from rag_engine.retrieval.attachment_evidence import ATTACHMENT_EVIDENCE_KEY
from rag_engine.retrieval.evidence_selection import ARTICLE_UNIT_KEY
from rag_engine.retrieval.expansion_merge import EXPANSION_EVIDENCE_REASON
from rag_engine.retrieval.search_stages import (
    CONTEXT_SIBLINGS_STAGE,
    DERIVED_SOURCE_STAGE,
    ENTITY_EXPANSION_STAGE,
    IMAGE_EVIDENCE_STAGE,
    OUTLINE_SELECTION_STAGE,
    REFERENCE_EXPANSION_STAGE,
)
from rag_parser_core.non_source_text import NON_SOURCE_RANGES_KEY, PARENT_NON_SOURCE_RANGES_KEY
from rag_parser_core.vision_text import (
    UnprojectedVisionSourceError,
    is_unprojected_vision_source,
)

from app.clients.oci_genai import OciGenAiClient
from app.clients.oracle import NativeScopeReuse, OracleClient, bind_text_query_keywords
from app.clients.oracle_read_stats import (
    current_db_call_stats,
    db_call_label,
    read_lobs_as_values,
)
from app.config import (
    Settings,
    enterprise_ai_connection_for_model,
    enterprise_ai_default_model_id,
    enterprise_ai_image_input_tokens,
    enterprise_ai_judge_model_id,
    enterprise_ai_max_input_tokens,
    enterprise_ai_model_catalog,
    enterprise_ai_output_token_budget,
    enterprise_ai_reasoning_effort_to_send,
    enterprise_ai_vision_model_id,
    settings_today,
)
from app.rag.answer_metrics import score_answer_evaluation
from app.rag.answer_prompts import prompt_overrides
from app.rag.answer_provenance import answer_prompt_version
from app.rag.answer_threads import run_answer_in_thread
from app.rag.candidate_cap import (
    candidate_fetch_limit,
    cap_candidates_per_document,
    summarize_candidate_caps,
)
from app.rag.chat_attachments import is_attachment_chunk
from app.rag.chunking_small_to_big import engine_search_text
from app.rag.context_page_scope import CONTEXT_PAGE_SCOPE, contained, positive
from app.rag.cross_references import (
    REFERENCE_FROM_KEY,
    REFERENCE_LABEL_KEY,
    REFERENCE_RANK_KEY,
    REFERENCE_RESOLUTION_VERSION,
    REFERENCE_RESOLUTION_VERSION_KEY,
    REFERENCE_SCORE_KEY,
    REFERENCE_TARGETS_KEY,
    ReferenceTarget,
    SectionIndex,
    citing_document_title,
    document_name_references,
    document_reference_rank,
    expand_abbreviation_specs,
    extract_references,
    is_file_name_reference,
    may_have_article_alias,
    reference_targets,
    resolve_reference_specs,
    same_document_title,
    section_path_within,
    split_section_path,
    title_key,
)
from app.rag.degraded_steps import DegradedSteps
from app.rag.derived_evidence import (
    derived_kind,
    derived_source_chunks,
    is_derived_chunk,
    keeps_own_evidence,
    original_chunks,
)
from app.rag.document_crop import DocumentSourceNotFoundError, crop_png, load_parsed_source
from app.rag.element_locator import chunk_element_ids
from app.rag.entity_expansion import (
    ENTITY_EXPANSION_KEY,
    ENTITY_EXPANSION_ROLE,
    ENTITY_SEED_ANCHORS,
    EntityExpansionStore,
    expansion_metadata,
    plan_entity_expansion,
)
from app.rag.graph_answer import GraphAnswer, GraphHandoff, graph_answer
from app.rag.loop_calls import submit_to_loop
from app.rag.reference_sections import OUTLINE_SELECTION_KEY, SKIP_SECTION_OVER_LIMIT
from app.rag.step_details import step_details_payload
from app.rag.stored_answer import stored_evaluation_input
from app.rag.support_guide_evidence import guide_evidence_conditions, guide_evidence_plans
from app.schemas.search import (
    MAX_PAGE_RANGES,
    PAGE_RANGES_FILTER_KEY,
    PageRange,
    RetrievedChunk,
    SearchMode,
    SearchRequest,
    format_page_ranges,
    parse_page_ranges,
)

T = TypeVar("T")

if TYPE_CHECKING:
    from app.rag.reference_graph import Walk
    from app.rag.wiki_explorer import WikiHandoff

logger = logging.getLogger(__name__)

ANSWER_ENGINE = "grounded"
ENGINE_SOURCE_RUN_ID = "0" * 16
# 回答フロー 1 件の I/O 待ちの上限(秒)。LLM/検索の個別 timeout は各 client が持つ。
_IO_TIMEOUT_SECONDS = 600.0
# 回答の thread が event loop の I/O を待つ間に、回答の期限・取り消しを確かめる間隔(秒。#1422)。
_IO_DEADLINE_POLL_SECONDS = 0.5
# 回答フローの工程の通知(進捗)1 件を待つ上限(秒)。通知は補助なので、超えたら待たずに続ける。
_STEP_NOTIFY_TIMEOUT_SECONDS = 5.0
# 交差参照(#1280): 参照先を辿る起点にする検索候補の数(RRF の上位から)。この起点の参照先は
# 上限まで必ず辿る。
_REFERENCE_SOURCE_ANCHORS = 5
# 交差参照(#1549): 上の起点の外でも、回答の文脈に入りうる統合の上位(回答の検索の ``top_k``。
# この数が上限)の候補が参照を持つなら、残りの上限まで辿る。検索文は LLM が毎回作るため、参照を
# 持つ chunk の統合の順位は回ごとに 2 位にも 8 位にもなり、上位 5 件だけでは辿るかどうかが揺れる。
_REFERENCE_EXTENDED_ANCHORS = 20
# 検索の基準日の条件の名前(文書の有効期間をこの日で判定する。YYYY-MM-DD)。
AS_OF_FILTER_KEY = "as_of"
# 交差参照: 他の文書への参照で、文書名・タイトルが合う文書を探す行の上限(文書とタイトルの組)。
_REFERENCE_DOCUMENT_CANDIDATES = 20
# 診断に出す交差参照の件数の上限。
_REFERENCE_DIAGNOSTICS_LIMIT = 10
# 検索拡張の秒の累計の鍵(回答の診断の項目の名前と同じ。#5518)。
ENTITY_EXPANSION_DIAGNOSTICS = "entity_expansion"
OUTLINE_SELECTION_DIAGNOSTICS = "outline_selection"
REFERENCE_EXPANSION_DIAGNOSTICS = "reference_expansion"
# 交差参照の起点の由来(受領記録の ``origin`` / ``anchor_origin``。#5315)。検索の候補か、回答の文脈
# (章節の拡張・親の読取。由来の名前は rag_engine が渡す)か。
REFERENCE_ORIGIN_SEARCH = "search"
REFERENCE_ORIGIN_CONTEXT = "context"
REFERENCE_ANCHOR_SEARCH_CANDIDATE = "search_candidate"
# 診断に出す交差参照の起点の記録の、検索の回数の上限(要求ごとの再検索)。
_REFERENCE_DIAGNOSTICS_SEARCHES = 4
# 検索拡張の工程の記録の「最終採用」(#5162)。
_EXPANSION_ADOPTION_NOTE = "rerank にかけず、rerank と起点の選択の後に最後の根拠へ合わせます。"
# 検索拡張・補いの検索で最後の根拠の並びに足した根拠の引用の印(#5162・#5173)。MCP は
# evidence_limit に数えない。
EVIDENCE_EXPANSION_KEY = "evidence_expansion"

# 回答の記録の工程(execution_steps)に残す、工程の中の SQL の計測値(#1490。DbCallStats.snapshot)。
_STEP_DB_METRIC_KEYS = frozenset(
    {
        "db_execute_count",
        "db_row_count",
        "db_lob_read_count",
        "db_round_trip_count",
        "db_seconds",
    }
)

# 回答フローの工程の通知: (工程名, "started" / "success" / "error", 経過秒)。
# 4 つ目は終わった工程の記録（詳細・LLM の回数・結果の説明。開始は空。#2373）。
type StepCallback = Callable[[str, str, float, Mapping[str, Any]], Awaitable[None]]
# 回答フローの各工程を進捗(SSE の stage)へ出すときの名前の接頭辞。後ろに工程名
# (「質問の理解」「文書検索（1回目）」など、利用者向けの日本語)を付け、
# 画面と時間切れの文言はその工程名を出す(#593)。
ANSWER_STEP_STAGE_PREFIX = "answer_step:"


def answer_step_stage(name: str) -> str:
    """回答フローの工程名を、進捗の工程の名前にする。"""
    return f"{ANSWER_STEP_STAGE_PREFIX}{name}"


@dataclass(frozen=True)
class AnswerOutcome:
    """回答の本文・引用・診断(非機密)。"""

    answer: str
    citations: list[RetrievedChunk]
    diagnostics: dict[str, Any]
    context_text: str
    # 標準回答による LLM 評価(evaluate_answer_payload)の入力。回答記録に保存する。
    evaluation_input: dict[str, Any] | None = None


# evaluate_answer_payload が読む回答 payload のキー(answer_result_payload の部分集合)。
EVALUATION_INPUT_KEYS = (
    "question",
    "answer_text",
    "reasoning_summary",
    "insufficient_reason",
    "cited_evidence",
    "external_data_required",
    "external_data_items",
    "evidence_items",
    "provided_evidence_scope",
)


# Wiki の経路の原文の印(#4941・#5044・#5500・#5831)。rag_engine へ渡す候補と引用に写す。
_WIKI_MARK_KEYS = ("wiki_source", "wiki_origin", "wiki_rank", "source_identities", "wiki_relations")


@dataclass
class _SearchState:
    """検索で見つけた backend chunk を chunk_id で保持し、引用へ戻すために使う。

    work_dir は rag_engine の output_dir。根拠画像を ``<work_dir>/<run>/crops/`` へ切り出す。
    """

    original_retrieval_query: str = ""
    graph_checked: bool = False
    graph_answer: GraphAnswer | None = None
    chunks: dict[str, RetrievedChunk] = field(default_factory=dict)
    context_reads: dict[str, list[RetrievedChunk]] = field(default_factory=dict)
    retrieval_stages: list[dict[str, Any]] = field(default_factory=list)
    # 検索の経路(chunk_id → 当たった経路。rag_engine の検索の実装と同じ形の ``vector:qN`` /
    # ``keyword:oracle_text:qN`` / ``citation`` / 質問理解の profile の経路。#3443)。根拠の記録
    # (``adb_hybrid.retrieval_channels``)と、文書の検索の工程の詳細(候補の経路)に出す。
    retrieval_channels: dict[str, set[str]] = field(default_factory=dict)
    work_dir: Path | None = None
    sources: dict[str, bytes | None] = field(default_factory=dict)
    # 根拠の画像を切り出した chunk の metadata(engine_metadata_json。画像の無い chunk は None)。
    # 同じ回答の検索で同じ chunk が何度も当たるので、切り出しと metadata の書き換えは chunk ごとに
    # 1 回にする(#2805)。
    materialized_images: dict[str, str | None] = field(default_factory=dict)
    # 質問の文書名・ページを足した検索条件(#546)。同じ回答の中で同じなので、最初の検索で
    # 1 回だけ決める。
    filters: dict[str, str] | None = None
    # 検索ごとの検索文の数・候補の件数(#2401。根拠 0 件の診断)。
    search_log: list[dict[str, object]] = field(default_factory=list)
    # 正式生成へ追加する文書背景の既読。版と検索範囲が同じ場合だけ再利用する。
    document_backgrounds: dict[tuple[str, str, tuple[tuple[str, str], ...]], dict[str, Any]] = (
        field(default_factory=dict)
    )
    # 交差参照(#1280)の参照先の chunk(参照先ごと。同じ参照先を読み直さない)と、
    # 足した chunk の記録(診断に出す。chunk_id → 起点・表記・参照先)。
    reference_chunks: dict[tuple[str, ...], list[RetrievedChunk]] = field(default_factory=dict)
    reference_expansions: dict[str, dict[str, object]] = field(default_factory=dict)
    # 足す参照先の chunk の原質問との rerank の点数((原質問, chunk_id) ごと。#5243)。
    reference_scores: dict[tuple[str, str], float] = field(default_factory=dict)
    # 回答の期限(回答の thread の文脈の期限。#1422)。検索は event loop で動き文脈の期限を見られない
    # ので、回答の thread で写す。参照先の読取を生成の予約で止めるのに使う(#5243)。None は期限なし。
    deadline: Deadline | None = None
    # Wiki の検索の経路(#4941)。足した原文の案内(回答前の照合に使う)と記録。
    wiki_pages: tuple[Any, ...] = ()
    wiki_trace: dict[str, Any] = field(default_factory=dict)
    # Wiki の経路の原文の印(chunk_id → ``_WIKI_MARK_KEYS`` の値)と、Wiki の経路だけが入れた
    # chunk(#5831)。Wiki の検索は通常検索と並んで進み、同じ原文を先に入れた方が ``chunks`` に
    # 残る。印を chunk と別に持ち、どちらが先でも引用に両方の経路の順位を出す。
    wiki_marks: dict[str, dict[str, Any]] = field(default_factory=dict)
    independent_only_chunks: set[str] = field(default_factory=set)
    # 検索拡張(``entity_expansion``・``outline_selection``・``reference_expansion``)の秒の累計
    # (1 回の回答の中で何度呼んでも足す)。回答の診断の各項目の ``elapsed_seconds``(#5518)。
    expansion_seconds: dict[str, float] = field(default_factory=dict)
    # 交差参照で足した chunk を起点にした章節の拡張で読む章節((document_id, chunk_set_id,
    # section_id)。所有の章節から根まで)。参照先と同じ範囲(``_reference_scope``)で読む(#3325)。
    reference_sections: set[tuple[str, str, str]] = field(default_factory=set)
    # chunk ごとの章節の対応(``_section_outline`` の結果。None は対応なし)。
    # 文脈の補完の補い方の判定と章節の拡張が同じ結果を使う(#5168)。
    chunk_outlines: dict[str, Any] = field(default_factory=dict)
    # 交差参照の起点の記録(検索ごと。#1549)。参照を持つ候補の統合の順位と、辿った・辿らなかった
    # 理由(起点の外・参照先が無い・上限)を診断に出し、回答の記録から replay で確かめる。
    reference_sources: list[dict[str, object]] = field(default_factory=list)
    # 回答の検索の統合(RRF)の順位と点(chunk_id → (順位, 点)。複数回の検索では最も上の順位。
    # #1549)。根拠の木に出す。
    fused_ranks: dict[str, tuple[int, float]] = field(default_factory=dict)
    # 検索文ごとの embedding(検索の段で作ったもの)。切った起点からの検索拡張(#5389)が使い直す。
    query_embeddings: dict[str, list[float]] = field(default_factory=dict)
    # 実体の 1 段の拡張(#1362)で足した chunk の記録(診断に出す。chunk_id → 実体・段・起点)と、
    # 同じ起点での計画(同じ起点なら SQL を読み直さない)。
    entity_expansions: dict[str, dict[str, object]] = field(default_factory=dict)
    entity_plans: dict[tuple[str, ...], list[Any]] = field(default_factory=dict)
    entity_attempts: dict[tuple[str, ...], dict[str, object]] = field(default_factory=dict)
    # 取込で参照先を解決していない chunk の参照先(#1382。chunk_id ごと)と、その解決に使う
    # 文書の見出しの列((document_id, chunk_set_id) ごと。1 回の回答で 1 回だけ読む)。
    reference_deadline_sources: set[str] = field(default_factory=set)
    reference_declarations: dict[tuple[str, str, str], list[RetrievedChunk]] = field(
        default_factory=dict
    )
    query_reference_targets: dict[str, list[ReferenceTarget]] = field(default_factory=dict)
    reference_section_indexes: dict[tuple[str, str], SectionIndex] = field(default_factory=dict)
    # 他の文書への参照の文書名に合う文書((範囲, 文書名の比較形) ごと。当たり方の順。#1400)。
    reference_documents: dict[tuple[str, str], list[tuple[str, str]]] = field(default_factory=dict)
    reference_versions: dict[tuple[str, str], list[str]] = field(default_factory=dict)
    # 他の文書への参照の文書を決められなかった理由((範囲, 参照元の文書, 文書名) ごと。#5208)。
    # 範囲に無い(未登録と範囲・権限の外を区別しない)・同名が複数・有効な版が 1 つでない。
    reference_document_outcomes: dict[tuple[str, str, str], str] = field(default_factory=dict)
    # 文書全体への参照の参照先の読み方(参照先の鍵ごと。目次から選んだ章節か、読まなかった理由か。
    # #5263・#5348)と、章節を選ぶ呼び出しの記録。
    reference_reads: dict[tuple[str, ...], Any] = field(default_factory=dict)
    reference_section_selections: list[dict[str, object]] = field(default_factory=list)
    # 目次を渡した参照先の文書((document_id, chunk_set_id)。根拠の並びで先に出てきた順)。
    # ``rag_reference_outline_selection_max_documents`` まで(1 回の回答で数える。#5817)。
    reference_outline_documents: list[tuple[str, str]] = field(default_factory=list)
    # 番号つきの参照の参照先の節の読み方(参照先の鍵ごと。節の全体か、子の節に縮めたか、上限を超えて
    # 読まなかった節。#5817)。
    reference_section_reads: dict[tuple[str, ...], dict[str, object]] = field(default_factory=dict)
    # 起点の文書の目次から章節を選んだ記録(#5324。1 回の回答で 1 回だけ選ぶ。None は
    # 未実行)と、読んで足した chunk(以後の検索は同じ chunk を返す)。
    outline_selection: dict[str, object] | None = None
    outline_selection_ids: list[str] = field(default_factory=list)
    # 参照の起点として調べた chunk、独立に読んだ参照先の数(1 回の回答の累計)と、検索の段の参照の
    # 展開の質問(検索文と embedding)。章節の拡張・親の読取で文脈に入った chunk を起点にするとき、
    # 調べ直さず、上限は検索の段と合わせて数え、文書全体への参照を同じ質問で読む(#5315)。
    reference_checked_ids: set[str] = field(default_factory=set)
    graph_sources: set[str] = field(default_factory=set)
    graph_resolved: set[tuple[str, str]] = field(default_factory=set)
    reference_read_targets: int = 0
    reference_question: tuple[str, list[float]] | None = None
    # 参照の文書名の照合の DB の行(同じ key。辿る前に候補の文書名をまとめて 1 回で読む。#2137)。
    reference_document_rows: dict[tuple[str, str], list[tuple[str, str, tuple[str, ...]]]] = field(
        default_factory=dict
    )
    # 検索文ごとの検索の結果((検索文, 全文検索の文, 方式, 検索条件, 件数) ごと。#1490・#5159)。
    # 要求ごとの再検索で同じ検索文を読み直さない(1 回の回答の中だけ)。
    search_hits: dict[
        tuple[str, str, str, tuple[tuple[str, str], ...], int], list[RetrievedChunk]
    ] = field(default_factory=dict)
    # 原生検索の準備の確認と範囲の解決(#5184)。要求ごとの補いの検索・業務ガイドの手順の検索で
    # 読み直さない(1 回の回答の中だけ。範囲の古さは検索ごとに確かめる)。
    native_scope_reuse: NativeScopeReuse = field(default_factory=NativeScopeReuse)
    # 章節の拡張(#1436)の章節の一覧((document_id, chunk_set_id) ごと。1 回の回答で 1 回だけ読む)。
    section_outlines: dict[tuple[str, str], Any] = field(default_factory=dict)
    # 利用者が明示した基準日(as_of。無ければ空)。検索の条件は 1 回の回答の初めに決めた基準日を
    # 使い(``_with_effective_as_of``。#2602)、回答のプロンプトと記録の分類の条件には明示した値
    # だけを渡す。
    requested_as_of: str = ""
    # 検索で当たった派生の chunk(章節の要約・項目抽出の値)と、置き換えた原文の
    # chunk(#2641。chunk_id → 種類・原文の chunk_id。読み直さない。診断に出す)。
    derived_hits: dict[str, dict[str, Any]] = field(default_factory=dict)
    derived_sources: dict[tuple[str, tuple[tuple[str, str], ...]], list[str]] = field(
        default_factory=dict
    )
    # 失敗して空のまま続けた補助の処理(#3259。``DegradedSteps``)。回答エンジンの前の段の失敗も
    # 同じ記録に入る(#3286)。
    degraded: DegradedSteps = field(default_factory=DegradedSteps, repr=False, compare=False)
    # 質問の embedding の失敗(#4663)。1 回の回答の中で呼び直さず、以後の検索を全文のみにする。
    query_embedding_failed: bool = False

    def record_degraded(self, kind: str, exc: BaseException) -> None:
        """補助の処理 ``kind`` が ``exc`` で失敗し、空のまま続けたことを数える(#3259)。"""
        self.degraded.record_degraded(kind, exc)

    def add_search_hit(self, hit: RetrievedChunk) -> None:
        """通常検索で当たった chunk を入れる(#5831)。

        独立の経路(Wiki・必ず根拠に渡す chunk)だけが先に入れていた chunk は、通常検索の結果
        (ベクトル・全文の順位を持つ)に置き換える。それ以外は先に入れたものを残す。
        """
        if hit.chunk_id in self.independent_only_chunks:
            self.independent_only_chunks.discard(hit.chunk_id)
            self.chunks[hit.chunk_id] = hit
        else:
            self.chunks.setdefault(hit.chunk_id, hit)

    def add_wiki_chunk(self, chunk: RetrievedChunk) -> None:
        """Wiki の経路の原文を入れる(#5831)。

        印は ``wiki_marks`` に持ち、通常検索などが先に入れた chunk は置き換えない。
        """
        self.wiki_marks[chunk.chunk_id] = {
            key: chunk.metadata[key] for key in _WIKI_MARK_KEYS if key in chunk.metadata
        }
        if chunk.chunk_id not in self.chunks:
            self.chunks[chunk.chunk_id] = chunk
            self.independent_only_chunks.add(chunk.chunk_id)

    def degraded_steps(self) -> list[dict[str, object]]:
        """失敗した補助の処理の記録(最初に失敗した順)。"""
        return self.degraded.steps()


_ZERO_EVIDENCE_SEARCH_LOG_LIMIT = 12


def _reference_scope(filters: Mapping[str, str]) -> dict[str, str]:
    """明示参照でも利用者が指定した検索範囲を外さない。

    ``filters`` は利用者が指定した条件(``request.filters``)。参照で足した chunk の章節を読むときも
    同じ範囲を使う(#3325)。利用者の権限は検索条件ではなく SQL の述語で当たる。
    """
    return {key: value for key, value in filters.items() if value.strip()}


def _section_chain(sections: Sequence[Any], owner_section_id: str) -> list[str]:
    """所有の章節から根までの章節の ID(章節の拡張が広げる列。``SectionOutline.chain`` と同じ)。"""
    nodes = {node.section_id: node for node in sections}
    chain: list[str] = []
    current = nodes.get(owner_section_id)
    while current is not None and current.section_id not in chain:
        chain.append(current.section_id)
        current = nodes.get(current.parent_section_id) if current.parent_section_id else None
    return chain


def _expansion_scope(filters: Mapping[str, str]) -> dict[str, str]:
    """実体の拡張・目次からの章節の選択の範囲: 利用者が指定した検索条件をすべて残す(#3260)。

    ``filters`` は利用者が指定した条件(画面・検索・回答プロファイル・呼び出し元の
    ``request.filters``)で、ナレッジベース・旧版の扱い・基準日に加えて文書名・ページ・分類・項目の
    条件を含む。拡張は主の検索と同じ範囲の中で広げ、利用者が指定した範囲の外から黙って根拠を足さ
    ない。利用者の権限は検索条件ではなく SQL の述語で当たる。本文が
    明記した参照を辿る交差参照も同じ明示範囲を維持する。
    """
    return {key: value for key, value in filters.items() if value.strip()}


def answer_model_reads_images(settings: Settings, model_id: str) -> bool:
    """回答のモデルが画像を読めるか(モデル設定の登録モデルの ``vision_enabled``。#3444)。

    読めるモデルで答える回だけ、根拠の chunk の画像を切り出して回答の入力に添付する。回答の途中で
    別のモデル(既定の Vision モデル)へ切り替えない。
    """
    return any(
        model.model_id == model_id and model.vision_enabled
        for model in enterprise_ai_model_catalog(settings)
    )


def _attached_image_count(result: object) -> int:
    """回答のモデルへ添付した根拠の画像の件数(#3444。添付しなかった回は 0)。"""
    if getattr(result, "image_prompt_mode", "") != "vision_attachments":
        return 0
    return sum(
        1
        for item in getattr(result, "image_evidence", ()) or ()
        if isinstance(item, Mapping) and item.get("prompt_path")
    )


def _reasoning_effort_override(value: str) -> str:
    """用途ごとの推論の量の設定を rag_engine へ渡す値にする(#1499。model は空 = 登録値のまま)。"""
    return "" if value == "model" else value


def build_engine_settings(
    settings: Settings,
    *,
    output_dir: Path,
    runtime_knowledge_path: Path | None = None,
    answer_model_id: str | None = None,
    scope: AnswerScope | None = None,
) -> Any:
    """backend Settings から rag_engine の Settings を作る(env や .env は読まない)。

    ``answer_model_id`` を渡すと、回答のモデル(とその接続)をそのモデルにする。チャットの
    モデル比較で、列ごとのモデルで答えるために使う(#593)。省略時は既定のモデル。回答の実行の
    LLM の呼び出しはすべてこのモデルで行い、根拠の画像はこのモデルが読めるときだけ添付する
    (#3444)。既定の Vision モデル(``OCI_ENTERPRISE_AI_VLM_*``)は取り込みの処理(図の説明など)
    だけが使う。

    """
    from rag_engine.config import get_settings as engine_get_settings

    from app.clients.oci_enterprise_ai import connection_endpoint, connection_model_api

    # 回答のモデルと Vision のモデルは、それぞれのモデルの接続で呼ぶ(#533)。
    answer_model = answer_model_id or enterprise_ai_default_model_id(settings)
    vision_model = enterprise_ai_vision_model_id(settings)
    answer = enterprise_ai_connection_for_model(settings, answer_model)
    vision = enterprise_ai_connection_for_model(settings, vision_model)
    environ = {
        # Endpoint URL は platform の関数で base URL にして渡す(#1440。rag_engine はそのまま使う)。
        # 呼ぶ API は接続ごと(#5546。クォータナリ接続は Messages API で、URL もその接続の値)。
        "OCI_ENTERPRISE_AI_ENDPOINT": connection_endpoint(answer),
        "OCI_ENTERPRISE_AI_API_KEY": answer.api_key,
        "OCI_ENTERPRISE_AI_PROJECT_OCID": answer.project_ocid,
        "OCI_ENTERPRISE_AI_MODEL_API": connection_model_api(answer),
        "OCI_ENTERPRISE_AI_DEFAULT_MODEL": answer_model,
        # 回答のモデルが画像を読めるか(#3444)。読めるときだけ根拠の画像を回答の入力に添付する。
        "OCI_ENTERPRISE_AI_DEFAULT_MODEL_VISION": (
            "1" if answer_model_reads_images(settings, answer_model) else "0"
        ),
        "OCI_ENTERPRISE_AI_VLM_MODEL": vision_model,
        "OCI_ENTERPRISE_AI_VLM_ENDPOINT": connection_endpoint(vision),
        "OCI_ENTERPRISE_AI_VLM_API_KEY": vision.api_key,
        "OCI_ENTERPRISE_AI_VLM_PROJECT_OCID": vision.project_ocid,
        "OCI_ENTERPRISE_AI_VLM_MODEL_API": connection_model_api(vision),
        # 推論(思考)の量はモデルごとの送る値(#1425。none は空 = 送らない)。
        "OCI_ENTERPRISE_AI_REASONING_EFFORT": enterprise_ai_reasoning_effort_to_send(
            settings, answer_model
        ),
        "OCI_ENTERPRISE_AI_VLM_REASONING_EFFORT": enterprise_ai_reasoning_effort_to_send(
            settings, vision_model
        ),
        # 回答のモデルの入力の上限(tokens。#1437)。章節の拡張の根拠の入力の上限と、抽出してから
        # 統合の 1 回分の大きさを、この値の割合で決める(値の解釈は platform の 1 か所)。
        "OCI_ENTERPRISE_AI_MAX_INPUT_TOKENS": str(
            enterprise_ai_max_input_tokens(settings, answer_model)
        ),
        # 登録容量とオンラインの要求予算を別に渡し、取り込みの固定予算を保つ。
        "RAG_ENGINE_ONLINE_MAX_OUTPUT_TOKENS": str(configured_online_output_tokens(settings)),
        "OCI_ENTERPRISE_AI_MAX_OUTPUT_TOKENS": str(
            enterprise_ai_output_token_budget(settings, answer_model)
        ),
        "OCI_ENTERPRISE_AI_VISION_MAX_OUTPUT_TOKENS": str(
            enterprise_ai_output_token_budget(settings, vision_model)
        ),
        # 画像 1 枚の入力 token(#5316)。画像を添付する呼び出しの入力の上限の判定で、
        # 画像を枚数 × この値で数える。
        "OCI_ENTERPRISE_AI_IMAGE_INPUT_TOKENS": str(
            enterprise_ai_image_input_tokens(settings, answer_model)
        ),
        "OCI_ENTERPRISE_AI_VISION_IMAGE_INPUT_TOKENS": str(
            enterprise_ai_image_input_tokens(settings, vision_model)
        ),
        # rag_engine は rerank_model と oci_compartment_id が両方あるときだけ rerank を実行する
        # (answer_records._rerank_configured)。rerank 自体は backend の Cohere client を注入して
        # 呼ぶが、この 2 値を渡さないと RAG_RERANK_ENABLED=true でも
        # 常に「未実行」になる(#275)。
        "OCI_COMPARTMENT_ID": settings.oci_compartment_id,
        "RERANK_MODEL": settings.oci_genai_rerank_model,
        "EMBEDDING_REGION": settings.oci_genai_embedding_region,
        "EMBEDDING_ENDPOINT": genai_endpoint(settings.oci_genai_embedding_region),
        "OCI_RERANK_ENDPOINT": genai_endpoint(settings.oci_genai_rerank_region),
        "RERANK_MIN_RELEVANCE_SCORE": str(settings.rag_rerank_min_relevance_score),
        "RERANK_MIN_RELEVANCE_FALLBACK_RATIO": str(
            settings.rag_rerank_min_relevance_fallback_ratio
        ),
        "RAG_HYBRID_SEARCH_BACKEND": settings.rag_hybrid_search_backend,
        # 全文検索の語の上限と式の文字数の上限(#5157)。
        "RAG_TEXT_SEARCH_MAX_TOKENS": str(settings.rag_text_search_max_tokens),
        "RAG_TEXT_SEARCH_MAX_QUERY_CHARS": str(settings.rag_text_search_max_query_chars),
        "RAG_RRF_METHOD_RATIO": json.dumps(settings.rag_rrf_method_ratio),
        "RUNTIME_TERMS_SEARCH_ENABLED": "1" if settings.rag_runtime_terms_search_enabled else "0",
        "RUNTIME_TERMS_ANSWER_ENABLED": "1" if settings.rag_runtime_terms_answer_enabled else "0",
        "RAG_ENGINE_OUTPUT_DIR": str(output_dir),
        # 「今日」(基準日の既定)の時間帯(共通の設定 PLATFORM_TIMEZONE。#3249)。
        "PLATFORM_TIMEZONE": configured_timezone_name(settings),
        "LLM_REQUEST_TIMEOUT_SECONDS": str(int(settings.oci_enterprise_ai_timeout_seconds)),
        # 全文検索の語数上限を超えた質問の要求別の補完の予算。
        "RAG_ENGINE_REQUEST_COVERAGE_MAX_CHUNKS": str(settings.rag_request_coverage_max_chunks),
        "RAG_ENGINE_REQUEST_COVERAGE_DEADLINE_SECONDS": str(
            settings.rag_request_coverage_deadline_seconds
        ),
        # 追加の検索の枠と、業務ガイドの手順ごとの検索(#2395)。
        "RAG_ENGINE_EXTRA_RETRIEVAL_MAX_QUERIES": str(settings.rag_extra_retrieval_max_queries),
        "RAG_ENGINE_GUIDE_STEP_RETRIEVAL": "1"
        if settings.rag_support_guide_enabled and settings.rag_guide_step_retrieval_enabled
        else "0",
        "RAG_ENGINE_GUIDE_STEP_MAX_QUERIES": str(settings.rag_guide_step_max_queries),
        "RAG_ENGINE_GUIDE_STEP_CHUNKS_PER_STEP": str(settings.rag_guide_step_chunks_per_step),
        "RAG_ENGINE_GUIDE_STEP_DEADLINE_SECONDS": str(settings.rag_guide_step_deadline_seconds),
        # 当たった chunk を含む章節の全体を、設定の段まで広げる(#5812。検索方法の全体設定で選ぶ)。
        "RAG_ENGINE_SECTION_EXPANSION": "1" if settings.rag_section_expansion_enabled else "0",
        "RAG_ENGINE_SECTION_EXPANSION_MAX_LEVELS": str(settings.rag_section_expansion_max_levels),
        # 生成の 1 回の見積もり(#5184)。章節の拡張が次の段を読む前に生成に残す分に使う。
        "RAG_ENGINE_ANSWER_GENERATION_ROUND_ESTIMATE_SECONDS": str(
            settings.rag_answer_generation_round_estimate_seconds
        ),
        # 回答文の生成の段の出力の上限(#5368。0 は掛けない)。
        "RAG_ENGINE_ANSWER_GENERATION_MAX_OUTPUT_TOKENS": str(
            settings.rag_answer_generation_max_output_tokens
        ),
        # 分割読取の同じ段の組を並行に読む上限(#4997。全体設定だけで決める)。
        "RAG_ENGINE_BATCH_READ_WORKERS": str(settings.rag_batch_read_workers),
        # rerank の後、1 つの文書から起点に採る chunk の上限(#2167・#5165。0 は上限なし。
        # 全体の既定は .env、検索・回答プロファイルで上書きできる)。
        "RAG_ENGINE_MAX_ANCHORS_PER_DOCUMENT": str(settings.rag_max_anchors_per_document),
        # 回答文の生成の推論の量(#1499。model は空 = モデルの登録値のまま)。
        "RAG_ENGINE_GENERATION_REASONING_EFFORT": _reasoning_effort_override(
            settings.rag_generation_reasoning_effort
        ),
        # 無音で止まった LLM の呼び出しの打ち切り(#1926・#4736)。送り直しは共通の枠で数える。
        "RAG_ENGINE_LLM_STALL_DETECTION": "1" if settings.rag_llm_stall_detection_enabled else "0",
        "RAG_ENGINE_LLM_MAX_RETRIES": str(settings.rag_llm_max_retries),
        "RAG_ENGINE_LLM_STALL_IDLE_SECONDS": str(settings.rag_llm_stall_idle_seconds),
        # 構造化出力の JSON の文字列の外の空白の連続の上限(#5077)。超えた出力は送り直す。
        "RAG_ENGINE_LLM_JSON_WHITESPACE_RUN_LIMIT": str(settings.rag_llm_json_whitespace_run_limit),
    }
    if runtime_knowledge_path is not None:
        environ["RUNTIME_KNOWLEDGE_PATH"] = str(runtime_knowledge_path)
    engine_settings = engine_get_settings(environ=environ, dotenv_path=None)
    premises = _confirmed_premise_records(settings, scope)
    return replace(
        engine_settings,
        confirmed_premises=tuple((item["question"], item["answer"]) for item in premises),
        confirmed_premise_sources=tuple(
            (item["question"], item["answer"], item["source"]) for item in premises
        ),
        known_conditions=guide_known_conditions(
            settings.rag_support_guide if settings.rag_support_guide_enabled else {}
        ),
        evidence_conditions=guide_evidence_conditions(
            settings.rag_support_guide if settings.rag_support_guide_enabled else {}
        ),
        evidence_plans=guide_evidence_plans(
            settings.rag_support_guide if settings.rag_support_guide_enabled else {}
        ),
        # 検索・回答プロファイルの追加の指示（#5848）。質問に足す文は、回答の流れが用語・同義語の
        # 照合の後に質問へ足す。回答の指示に足す文は、回答の生成の system にだけ足す。
        question_suffix=settings.rag_question_suffix,
        answer_instruction=settings.rag_answer_instruction,
    )


def guide_known_conditions(guide: Mapping[str, object] | None) -> tuple[tuple[str, str], ...]:
    """業務ガイドの照合で分かっている条件(名前と値。#1492)。

    MCP の ``conditions``・質問の文で決まった条件で、回答の確認の項目のうちこれを確かめる項目を
    rag_engine が決定的に除く(分かっている条件を聞き直さない)。
    """
    known = (guide or {}).get("known_conditions")
    if not isinstance(known, list):
        return ()
    pairs: list[tuple[str, str]] = []
    for item in known:
        if not isinstance(item, Mapping):
            continue
        label = str(item.get("label") or "").strip()
        value = str(item.get("value") or "").strip()
        if label and value:
            pairs.append((label, value))
    return tuple(pairs)


@dataclass(frozen=True)
class AnswerScope:
    """利用者が確認の質問で選んだ条件(業務ガイドの条件の確認と、履歴で確認した回答)。"""

    # 回答のプロンプトの前置きに入れる説明(質問・選んだ選択肢・前提・その他・対象範囲)。
    context: str
    # 補助の検索文に足す語。
    search_terms: tuple[str, ...] = ()
    # 実際に選んだ答え・自由入力だけ。設定された指示や仮定を利用者の事実にしない。
    confirmed_premises: tuple[tuple[str, str], ...] = ()
    confirmed_premise_sources: tuple[tuple[str, str, str], ...] = ()


def _confirmed_premise_records(
    settings: Settings, scope: AnswerScope | None
) -> list[dict[str, str]]:
    """利用者の確定した前提の出所を保持する。展示用の自由文から事実を作らない。"""
    records: dict[tuple[str, str], dict[str, str]] = {}
    if scope is not None:
        sources: dict[tuple[str, str], str] = {}
        for question, answer, source in scope.confirmed_premise_sources:
            sources.setdefault((question, answer), source)
        for question, answer in scope.confirmed_premises:
            # 既存scopeの明示的な組は、確認で実際に答えた値。質問から認識した組は出所を伴う。
            source = sources.get((question, answer), "user")
            if source in {"user", "question"} and answer.strip():
                records.setdefault(
                    (question, answer), {"question": question, "answer": answer, "source": source}
                )
    known = (settings.rag_support_guide or {}).get("known_conditions")
    if settings.rag_support_guide_enabled and isinstance(known, list):
        for item in known:
            if (
                not isinstance(item, Mapping)
                or item.get("source") not in {"user", "question"}
                or item.get("state") != "known"
            ):
                continue
            question = str(item.get("label") or "").strip()
            answer = str(item.get("value") or "").strip()
            if question and answer:
                records.setdefault(
                    (question, answer),
                    {"question": question, "answer": answer, "source": str(item["source"])},
                )
    return list(records.values())


def _confirmed_validation_premises(
    settings: Settings, scope: AnswerScope | None
) -> list[dict[str, str]]:
    """最終照合の既存の質問・回答契約へ、同じ確定前提だけを写す。"""
    return [
        {"question": item["question"], "answer": item["answer"]}
        for item in _confirmed_premise_records(settings, scope)
    ]


@dataclass(frozen=True)
class _SearchExpansions:
    """切った起点からの検索拡張(``AnswerEngine._search_expansions``。#5389)の結果。"""

    references: dict[str, list[RetrievedChunk]] = field(default_factory=dict)
    referenced: list[RetrievedChunk] = field(default_factory=list)
    outline_chunks: list[RetrievedChunk] = field(default_factory=list)
    entity_chunks: list[RetrievedChunk] = field(default_factory=list)


class AnswerEngine:
    """rag_poc 回答フローを backend の I/O で駆動する。"""

    def __init__(
        self,
        settings: Settings,
        *,
        oracle: OracleClient,
        genai: OciGenAiClient,
        runtime_knowledge_payload: Mapping[str, object] | None = None,
        answer_model_id: str | None = None,
        scope: AnswerScope | None = None,
        entity_store: EntityExpansionStore | None = None,
        attachment_chunks: Sequence[RetrievedChunk] = (),
        selected_chunks: Sequence[RetrievedChunk] = (),
        wiki_handoff: WikiHandoff | GraphHandoff | None = None,
        degraded: DegradedSteps | None = None,
        materialize_images: bool = True,
        expand: bool = True,
    ) -> None:
        # 根拠を集める流れは回答を作るか否かで変えない(#5173)。図の画像は業務 Agent の根拠の
        # 取得(MCP)と検索だけは切り出さない(#5125。図は Agent が rag_read_source で読む)。
        if not settings.rag_support_guide_enabled:
            settings = settings.model_copy(update={"rag_support_guide": {}})
        self._settings = settings
        self._oracle = oracle
        # チャットの会話の添付から選んだ根拠の候補（#2517。`app.rag.chat_attachments`）。検索の
        # 結果の先頭に足し、rerank・文脈・引用は検索の chunk と同じに扱う。
        self._wiki_handoff = wiki_handoff
        self._attachment_chunks = list(attachment_chunks)
        # 必ず根拠に渡す chunk（資料の再検索で選んだ資料に絞った検索の根拠。#6051）。検索の結果に
        # 関わらず、Wiki の選んだ原文と同じ場所で根拠に足す。
        self._selected_chunks = [_without_answer_marks(chunk) for chunk in selected_chunks]
        # 実体の表を読む SQL(#1362)。None は Oracle(``EntityStore``)。テストは同じ規則の表を渡す。
        self._entity_store = entity_store
        self._genai = genai
        self._runtime_knowledge_payload = runtime_knowledge_payload
        # 回答のモデル(チャットのモデル比較の列のモデル。#593)。None は既定のモデル。
        self._answer_model_id = answer_model_id or None
        # 回答のモデルが画像を読めるなら、根拠の chunk の画像を切り出して回答の入力に添付する
        # (#3444)。
        self._attach_images = materialize_images and answer_model_reads_images(
            settings, self._answer_model_id or enterprise_ai_default_model_id(settings)
        )
        # 質問から読み取った抽出項目の条件(#652)。手の条件の項目には足さない。
        # 利用者が確認の質問で選んだ条件と対象範囲(#717)。範囲での絞り込みは request.filters の
        # page_ranges が行い、ここでは回答の前提・検索に足す語・回答の末尾の表示に使う。
        self._scope = scope
        # 回答エンジンの前の段(会話の履歴での書き換え・抽出項目の条件・会話の添付)が失敗して
        # 縮退した記録(#3286)。回答の中の補助の処理の失敗も同じ記録に足し、回答の診断の
        # degraded_steps に出す。
        self._degraded = degraded
        # 文書全体への参照の章節を選ぶモデル(#5263)。None は回答のモデルの client を使うときに作る
        # (テストは代役を入れる)。
        self._reference_llm: Any | None = None
        # Wiki の計画のモデル(テストで差し替える。None は回答のモデル)。
        # ⑦ 根拠の拡張をするか(#5332。``RagPipeline`` の経路が expanded のとき)。しないとき
        # (RAG 検索の経路)は切った起点からの検索拡張(参照の展開・目次からの章節の選択・実体)
        # を呼ばず、rag_engine の ``_expand_evidence`` も呼ばない。⑤⑥ と ⑧ は同じ。
        # Wiki 検索で選んだ原文だけで答えるとき(#5981)は、検索・自動の Wiki 検索・検索拡張・根拠の
        # 拡張をしない(根拠は選んだ原文そのものだけ)。
        self._selected_only = wiki_handoff is not None and wiki_handoff.only
        self._expand = expand and not self._selected_only

    async def run(
        self, request: SearchRequest, *, step_callback: StepCallback | None = None
    ) -> AnswerOutcome:
        """回答する。``step_callback`` は回答フローの各工程の開始・終了を受け取る(進捗。#593)。"""
        # 回答の中の読み取りは、chunk の本文(CLOB)を行ごとに読み直さず値で受け取る(#1490)。
        with read_lobs_as_values():
            return await self._run(request, step_callback=step_callback)

    async def _run(
        self, request: SearchRequest, *, step_callback: StepCallback | None
    ) -> AnswerOutcome:
        loop = asyncio.get_running_loop()
        requested = request
        # 基準日を 1 回の回答で 1 回だけ決め、主検索と拡張の検索で同じ日を使う(#2602)。
        request = _with_effective_as_of(request, self._settings.rag_answer_as_of)
        state = _SearchState(
            requested_as_of=requested.filters.get(AS_OF_FILTER_KEY, ""),
            degraded=self._degraded if self._degraded is not None else DegradedSteps(),
        )
        overrides = saved_prompt_overrides()
        if overrides is None:
            overrides = await self._oracle.answer_prompt_overrides()
        with tempfile.TemporaryDirectory(prefix="rag-engine-answer-") as work:
            work_dir = Path(work)
            state.work_dir = work_dir
            runtime_path = None
            if self._runtime_knowledge_payload:
                runtime_path = work_dir / "runtime_knowledge.json"
                runtime_path.write_text(
                    json.dumps(self._runtime_knowledge_payload, ensure_ascii=False),
                    encoding="utf-8",
                )
            engine_settings = build_engine_settings(
                self._settings,
                output_dir=work_dir,
                runtime_knowledge_path=runtime_path,
                answer_model_id=self._answer_model_id,
                scope=self._scope,
            )
            # 回答の専用の thread で動かし、打ち切り・取り消しを thread に伝える(#1422)。
            result = await run_answer_in_thread(
                self._answer_sync,
                request,
                engine_settings,
                loop,
                state,
                overrides,
                step_callback,
            )
        if state.graph_answer:
            await state.graph_answer.recheck(self._oracle)
        if isinstance(self._wiki_handoff, GraphHandoff):
            await self._wiki_handoff.recheck(self._oracle, request.filters)
        outcome = _outcome_from_result(result, state)
        from rag_parser_core.language import current_pack

        outcome.diagnostics["answer_format"] = {
            key: value
            for key, value in current_pack().sections["answer_labels"].items()
            if isinstance(value, str)
        }
        if self._scope is not None:
            outcome.diagnostics["scope"] = {
                "context": self._scope.context,
                "page_ranges": request.filters.get("page_ranges", ""),
            }
        outcome.diagnostics["models"] = self._models_used(
            attached_images=_attached_image_count(result),
            rerank_failed=state.degraded.failed("rerank"),
            response_models=getattr(result, "llm_response_models", None),
        )
        # 回答を作ったプロンプトの版（編集した内容とコードのプロンプト。#1276）。
        outcome.diagnostics.setdefault("provenance", {})["prompt_version"] = answer_prompt_version(
            overrides, answer_instruction=self._settings.rag_answer_instruction
        )
        # 検索・回答プロファイルの追加の指示（#5848）。この回答の検索と生成に渡した値を残す
        # （記録の質問と ``rewritten_question`` は利用者の質問と履歴による補完のままで、足した文を
        # 含めない）。
        if suffix := self._settings.rag_question_suffix:
            outcome.diagnostics["question_suffix"] = suffix
            outcome.diagnostics["effective_question"] = with_question_suffix(request.query, suffix)
        if request.generate_answer and self._settings.rag_answer_instruction:
            outcome.diagnostics["answer_instruction"] = self._settings.rag_answer_instruction
        # 検索拡張の秒(#5518)。行った拡張は、足した chunk が 0 件でも秒を出す。
        seconds = state.expansion_seconds
        if state.entity_expansions or ENTITY_EXPANSION_DIAGNOSTICS in seconds:
            outcome.diagnostics["entity_expansion"] = {
                "added_count": len(state.entity_expansions),
                "max_chunks": self._settings.rag_entity_expansion_max_chunks,
                "chunks": list(state.entity_expansions.values())[:_REFERENCE_DIAGNOSTICS_LIMIT],
                "elapsed_seconds": seconds.get(ENTITY_EXPANSION_DIAGNOSTICS, 0.0),
            }
        if (
            state.reference_expansions
            or any(search.get("sources") for search in state.reference_sources)
            or REFERENCE_EXPANSION_DIAGNOSTICS in seconds
        ):
            outcome.diagnostics["reference_expansion"] = {
                "added_count": len(state.reference_expansions),
                "chunks": list(state.reference_expansions.values())[:_REFERENCE_DIAGNOSTICS_LIMIT],
                # 検索ごとの、参照を持つ候補の統合の順位と辿った結果・辿らなかった理由(#1549)。
                "searches": list(state.reference_sources),
                "elapsed_seconds": seconds.get(REFERENCE_EXPANSION_DIAGNOSTICS, 0.0),
            }
        if state.outline_selection is not None:
            # 起点の文書の目次から章節を選んだ記録(#5324。対象の文書・選んだ章節・読んだ字数・
            # 飛ばした理由)。秒は目次と章節の読取・選ぶモデルの呼び出しを含む全体(#5518)。
            outcome.diagnostics["outline_selection"] = {
                **state.outline_selection,
                "elapsed_seconds": seconds.get(OUTLINE_SELECTION_DIAGNOSTICS, 0.0),
            }
        if state.derived_hits:
            # 当たった派生の chunk と、根拠に置き換えた原文(#2641)。原文が無いものは根拠に
            # 渡していない。
            hits = list(state.derived_hits.values())
            outcome.diagnostics["derived_evidence"] = {
                "resolved_count": sum(1 for hit in hits if hit["source_chunk_ids"]),
                "unresolved_count": sum(1 for hit in hits if not hit["source_chunk_ids"]),
                "chunks": hits[:_REFERENCE_DIAGNOSTICS_LIMIT],
            }
        manual_graph = isinstance(self._wiki_handoff, GraphHandoff)
        _mark_graph_origins(
            outcome.citations,
            state.graph_answer,
            self._wiki_handoff if isinstance(self._wiki_handoff, GraphHandoff) else None,
        )
        if self._wiki_handoff and not manual_graph:
            selected_ids = {chunk.chunk_id for chunk in self._wiki_handoff.chunks}
            # 文書の先頭は背景として足したもので、検索の結果ではない(#7056)。検索の候補に入っても
            # 根拠に残らず足し直したものがあるので、候補ではなく根拠に入れた理由で決める(#7072)。
            head_ids = {
                child["chunk_id"]
                for parent in outcome.diagnostics["evidence_tree"]
                for child in parent["children"]
                if child["reason"] == FIRST_CHUNK
            }
            for citation in outcome.citations:
                citation.metadata["wiki_handoff_origin"] = (
                    "selected"
                    if citation.chunk_id in selected_ids
                    else "document_head"
                    if citation.chunk_id in head_ids
                    else "additional"
                )
        if self._selected_chunks:
            # 必ず根拠に渡した chunk の数と、その文書の数（#6051）。
            outcome.diagnostics["selected_documents"] = {
                "document_count": len({chunk.document_id for chunk in self._selected_chunks}),
                "chunk_count": len(self._selected_chunks),
            }
        if state.wiki_trace:
            outcome.diagnostics["wiki"] = state.wiki_trace
        if degraded := state.degraded_steps():
            # 失敗して空のまま続けた補助の処理(#3259)。根拠 0 件の診断にも入れる。
            outcome.diagnostics["degraded_steps"] = degraded
        if not outcome.citations and (
            zero_evidence := _zero_evidence_diagnostics(result, state, requested)
        ):
            outcome.diagnostics["zero_evidence"] = zero_evidence
        return outcome

    def _models_used(
        self,
        *,
        attached_images: int = 0,
        rerank_failed: bool = False,
        response_models: Mapping[str, int] | None = None,
    ) -> dict[str, Any]:
        """回答フローで使ったモデル(画面に出す。#649)。

        LLM(既定のテキストモデル。比較の列ではその列のモデル)は質問の理解・拡張・回答の生成の
        すべてに使う(#3444)。``attached_images`` はそのモデルへ添付した根拠の画像の件数
        (画像を読めないモデル・画像の無い根拠は 0)。
        rerank は実際に並べたときだけモデル名を出す: 無効・未設定(モデルか compartment が無い。
        rag_engine はこのとき rerank を実行しない)なら空。rerank が失敗して取得の順で続けたとき
        (``rerank_failed``)も空にし、rerank で並べたように見せない(失敗は degraded_steps の
        ``rerank`` に出る。#3286)。
        ``llm.model_id`` は要求したモデル(登録名)。provider が応答で返したモデルは
        ``llm.response_model_ids``、応答にモデルが無かった呼び出しの数は
        ``llm.unreported_response_model_calls`` に分けて残す(#5699。版の別名の解決・経路の差し替えで
        登録名と違うモデルが答えても、要求したモデルの実績に見せない)。応答が 1 つも無ければ
        両方とも出さない。
        """
        settings = self._settings
        labels = {
            model.model_id: model.display_name or model.model_id
            for model in enterprise_ai_model_catalog(settings)
        }

        def model(model_id: str) -> dict[str, str]:
            return {"model_id": model_id, "label": labels.get(model_id, model_id)}

        answer_model = self._answer_model_id or enterprise_ai_default_model_id(settings)
        llm: dict[str, Any] = model(answer_model)
        if response_models:
            llm["response_model_ids"] = sorted(name for name in response_models if name)
            llm["unreported_response_model_calls"] = int(response_models.get("", 0))
        return {
            "llm": llm,
            "attached_images": attached_images,
            "embedding": settings.oci_genai_embedding_model,
            "rerank": (
                settings.oci_genai_rerank_model
                if settings.rag_rerank_enabled
                and settings.oci_compartment_id.strip()
                and not rerank_failed
                else ""
            ),
        }

    async def retrieve(self, request: SearchRequest) -> list[RetrievedChunk]:
        """回答を作らずに根拠だけを集め、根拠の並びの順に返す(#593)。

        レシピの検索比較で、引用の候補を確かめるために使う。回答と同じ流れ
        (主の検索 → rerank → 切る → 文脈の補完。``expand`` なら検索拡張と補いの検索の合わせ込みも)
        で集め(#5173・#5332)、回答の生成の手前で止める。回答の LLM は呼ばない。件数(起点の数)は
        ``request.top_k``。
        """
        outcome = await self.run(request.model_copy(update={"generate_answer": False}))
        return list(outcome.citations)

    def _answer_sync(
        self,
        request: SearchRequest,
        engine_settings: Any,
        loop: asyncio.AbstractEventLoop,
        state: _SearchState,
        overrides: Mapping[str, str] | None = None,
        step_callback: StepCallback | None = None,
    ) -> Any:
        from rag_engine.adapters.oci import parse_multimodal_response, parse_text_response
        from rag_engine.dependencies import AnswerDependencies, bind_dependencies
        from rag_engine.generation.answering import answer_question_result
        from rag_engine.generation.execution_record import bind_step_listener, bind_step_metrics
        from rag_engine.knowledge.classification import classification_filter_from_values
        from rag_engine.retrieval.scope import RETRIEVAL_SCOPE_KNOWLEDGE_BASE

        # 検索・回答プロファイルの「質問に足す文」（#5848）。回答の流れには利用者の質問をそのまま
        # 渡し（用語・同義語の照合は利用者の質問で行い、その後に回答の流れが足す）、backend の側の
        # 検索（Wiki・検索拡張・目次からの章節の選択。``request.query`` を読む）には足した文を渡す。
        question = request.query
        request = request.model_copy(
            update={"query": with_question_suffix(question, engine_settings.question_suffix)}
        )

        def run_async(factory: Callable[[], Awaitable[T]]) -> T:
            return _run_on_loop(factory, loop)

        # 検索は event loop で動くので、回答の期限を検索の状態へ写す(参照先の読取の停止。#5243)。
        state.deadline = current_deadline()

        def checked(parse: Callable[..., Any]) -> Callable[..., Any]:
            """Wiki の原文を足した回答は、モデルを呼ぶ前に設定・所属・権限・原文の版を
            照合し直す(#4941)。"""

            def call(*args: Any, **kwargs: Any) -> Any:
                if self._wiki_handoff:
                    handoff = self._wiki_handoff
                    run_async(lambda: handoff.recheck(self._oracle, request.filters))
                if state.graph_answer:
                    graph = state.graph_answer
                    run_async(lambda: graph.recheck(self._oracle))
                if state.wiki_pages:
                    run_async(
                        lambda: self._wiki_retriever().current_sources(
                            request.search_answer_profile_id, request.filters, state.wiki_pages
                        )
                    )
                return parse(*args, **kwargs)

            return call

        # 拡張の経路で Wiki を使う場合は、回答の始めに原質問で検索を始める。
        # 通常検索・rerank・根拠の補いと並行させ、合わせ込みで待つ(#5437)。
        wiki = (
            _start_on_loop(lambda: self._wiki_sources(request, state), loop)
            if self._expand and self._settings.rag_wiki_search_enabled
            else None
        )

        selected_sources = []
        if self._wiki_handoff:
            for chunk in self._wiki_handoff.chunks:
                state.chunks.setdefault(chunk.chunk_id, chunk)
                selected_sources.append(
                    _stored_child(
                        chunk,
                        rrf_score=0.0,
                        retrieval_channels={
                            "graph" if isinstance(self._wiki_handoff, GraphHandoff) else "wiki"
                        },
                    )
                )
        for chunk in self._selected_chunks:
            if chunk.chunk_id not in state.chunks:
                state.chunks[chunk.chunk_id] = chunk
                state.independent_only_chunks.add(chunk.chunk_id)
            selected_sources.append(
                _stored_child(chunk, rrf_score=0.0, retrieval_channels={"selected_document"})
            )

        def additional_sources() -> list[Any]:
            automatic = _wait_on_loop(wiki) if wiki is not None else []
            return [*selected_sources, *automatic]

        dependencies = AnswerDependencies(
            search=lambda **kwargs: run_async(
                lambda: self._search(request, state, defer_context=True, **kwargs)
            ),
            context_chunks=lambda **kwargs: run_async(
                lambda: self._context_chunks(state, **kwargs)
            ),
            document_background=lambda *, spans, **kwargs: run_async(
                lambda: self._selected_document_backgrounds(request, state, spans)
            ),
            record_retrieval=lambda stage: state.retrieval_stages.append(dict(stage)),
            check_ready=lambda **kwargs: None,
            parse_text=checked(parse_text_response),
            parse_images=checked(parse_multimodal_response),
            # Wiki の検索の経路(#4941)。プロファイルで使用を指定したときだけ。始めた結果を待つ。
            additional_sources=additional_sources if wiki is not None or selected_sources else None,
            rerank=lambda query, documents, settings, top_n=None: run_async(
                lambda: self._rerank(query, list(documents), top_n)
            ),
            # 章節の拡張(#1436)。章節と chunk の対応(#1438)を読む。無効なら章節で広げない。
            section_outline=(
                (
                    lambda *, chunk_uid, **kwargs: run_async(
                        lambda: self._section_outline(state, chunk_uid)
                    )
                )
                if self._settings.rag_section_expansion_enabled
                else None
            ),
            section_chunks=(
                (
                    lambda *, document_id, chunk_set_id, section_id, **kwargs: run_async(
                        lambda: self._section_chunks(
                            request, state, document_id, chunk_set_id, section_id
                        )
                    )
                )
                if self._settings.rag_section_expansion_enabled
                else None
            ),
            # 章節の拡張・親の読取で文脈に入った chunk を起点にした参照先(#5315)。深さ 1 で、上限と
            # 期限は検索の段の参照の展開と同じ。参照の展開が無効なら辿らない。
            context_references=(
                (
                    lambda *, seeds, present, **kwargs: run_async(
                        lambda: self._context_reference_expansion(request, state, seeds, present)
                    )
                )
                if self._settings.rag_reference_expansion_enabled
                else None
            ),
            # 切った起点からの検索拡張(#5389)。Chat の経路だけ(#5332)。
            search_expansions=(
                (
                    lambda **kwargs: run_async(
                        lambda: self._expanded_search(request, state, **kwargs)
                    )
                )
                if self._expand
                else None
            ),
            # 語の上限を超えた質問を要求に分ける(#3667)。要求別の補完(Chat の経路だけ)が使う。
            split_question=lambda parts: run_async(lambda: self._split_question(state, parts)),
            # 長い根拠を分ける区切りに使う今の章節(#4682)。章節の拡張の設定には関係なく読む。
            current_section_paths=lambda chunk_ids: run_async(
                lambda: self._current_section_paths(state, chunk_ids)
            ),
            # 業務ガイドの手順の充足を意味の近さで決める embedding(#2649)。検索と同じ Cohere Embed。
            embedder=_LoopEmbedder(self._genai, loop),
            # rag_engine の中の補助の処理(画面の選択など)の失敗を、同じ記録に残す(#3259)。
            report_degraded=state.record_degraded,
        )

        # 工程ごとの SQL の回数・行数・時間(#1490)。計測の範囲は工程の span(pipeline)が作る。
        db_stats = current_db_call_stats()
        with (
            bind_dependencies(dependencies),
            prompt_overrides(overrides or {}),
            bind_step_listener(
                _step_notifier(step_callback, loop) if step_callback is not None else None
            ),
            bind_step_metrics(db_stats.step_snapshot if db_stats is not None else None),
            # 合わせ込みの前に終わった回答(確認の質問・根拠なし・失敗)では、Wiki の経路を止める。
            ExitStack() as cleanup,
        ):
            if wiki is not None:
                cleanup.callback(wiki.cancel)
            return answer_question_result(
                question,
                ENGINE_SOURCE_RUN_ID,
                ["docling"],
                engine_settings,
                chunk_top_k=max(1, int(request.top_k)),
                chunk_neighbor_count=self._settings.rag_neighbor_child_count,
                rerank_enabled=self._settings.rag_rerank_enabled,
                retrieval_scope=RETRIEVAL_SCOPE_KNOWLEDGE_BASE,
                # RAG 検索の画面・検索だけ・MCP の根拠の取得は回答を作らない(#649)。根拠はチャットと
                # 同じ流れで集め、回答の生成の手前で止める(#3506・#5173)。
                generate_answer=request.generate_answer,
                # 絞り込み自体は _search の hybrid_search(request.filters)が行う。
                # ここでは回答のプロンプトと実行記録に条件を載せるために渡す。
                classification_filter=classification_filter_from_values(
                    large_category=request.filters.get("large_category", ""),
                    middle_category=request.filters.get("middle_category", ""),
                    small_category=request.filters.get("small_category", ""),
                    # 明示した基準日だけ(検索の条件の補った今日の日付は回答の条件に出さない)。
                    as_of=state.requested_as_of,
                ),
                scope=(
                    (self._scope.context, self._scope.search_terms)
                    if self._scope is not None
                    else None
                ),
                guide_plan=guide_step_plan(self._settings.rag_support_guide),
                expand=self._expand,
                # rag_search の呼び出し元が検索文を言い換えたときの元の質問(#2665)。回答の要求の
                # 単位・要求ごとの根拠の確認・回答の生成と検査に使い、検索は request.query で行う。
                request_question=request.original_question,
            )

    async def _search(
        self,
        request: SearchRequest,
        state: _SearchState,
        *,
        retrieval_queries: Sequence[str],
        settings: Any = None,
        defer_context: bool = False,
        page_ranges: Sequence[Mapping[str, Any]] = (),
        text_queries: Mapping[str, str] | None = None,
        **_: object,
    ) -> Any:
        """回答の検索。``page_ranges``(業務ガイドの手順の参照の頁。#2395)は、その頁に絞って検索する。

        ``text_queries`` は検索文ごとの全文検索の文(主検索で原質問に語を足した文。#5159)。
        その検索文はベクトル検索を検索文で、全文検索をこの文で 1 回の検索として行う(原生方式は
        1 回の ``DBMS_HYBRID_VECTOR.SEARCH``、個別 SQL 方式はベクトルの SQL と CONTAINS の SQL を
        1 本ずつ)。

        頁に絞った検索は、参照の頁の外の chunk(交差参照・実体の拡張)を足さない。利用者の確認で
        検索の範囲がすでに頁に絞られていれば、その範囲と重なる頁だけを検索する(範囲を広げない)。
        """
        from rag_engine.models.storage import HybridSearchResult
        from rag_engine.retrieval.weighted_rrf import unique_queries

        queries = unique_queries(retrieval_queries)
        if not queries or self._selected_only:
            # 選んだ原文だけで答えるときは検索しない(#5981)。原文は ``additional_sources`` で足す。
            return HybridSearchResult(child_chunks=[], all_chunks=[])
        await self._ensure_search_filters(request, state)
        assert state.filters is not None
        if page_ranges and not _with_page_ranges(state.filters, page_ranges):
            return HybridSearchResult(child_chunks=[], all_chunks=[])
        # 検索経路ごとの取得件数。取得した候補はすべて rerank へ進む(#5443)。
        depth = self._settings.rag_retrieval_query_limit
        # 検索経路ごとの候補の、1 つの文書が占める数の上限(#5854。0 = 上限なし)。上限があるときは
        # 多めに取り、融合の前に経路ごとに文書ごとに数えて ``depth`` 件に切る(``candidate_cap``)。
        # 頁に絞った検索(業務ガイドの手順・派生の chunk の文書の本文の検索)は範囲が文書を選んで
        # いるので掛けない。
        per_document = (
            0 if page_ranges else self._settings.rag_retrieval_max_candidates_per_document
        )
        fetch_limit = candidate_fetch_limit(depth, per_document)
        from rag_engine.retrieval.weighted_rrf import query_key

        query_sources = getattr(settings, "retrieval_query_sources", {}) or {}
        if not state.original_retrieval_query:
            state.original_retrieval_query = next(
                (q for q, labels in query_sources.items() if "原質問" in labels), queries[0]
            )
        original_query = state.original_retrieval_query
        # embedding はベクトル検索の文(検索文)だけに作る。全文検索の文は embedding にしない(#5159)。
        embedded = await self._query_embeddings(state, queries)
        embeddings: dict[str, list[float]] = {}
        full_texts = {query_key(query): text for query, text in (text_queries or {}).items()}
        # 検索文ごとの全文検索の文(指定が無ければ検索文そのもの)。
        texts = {query: full_texts.get(query_key(query), query) for query in queries}

        # どの検索文も vector と全文(hybrid)で検索する。embedding に失敗したら全文だけで検索する。
        modes: tuple[SearchMode, ...]
        if embedded is None:
            modes = (SearchMode.KEYWORD,)
        else:
            embeddings = dict(zip(queries, embedded, strict=True))
            state.query_embeddings.update(embeddings)
            modes = (
                (SearchMode.HYBRID,)
                if self._settings.rag_hybrid_search_backend == "oracle_hybrid_index"
                else (SearchMode.VECTOR, SearchMode.KEYWORD)
            )
        k = float(self._settings.rag_rrf_k)
        from rag_engine.retrieval.weighted_rrf import (
            RankedList,
            RrfWeights,
            fuse_rankings,
            fusion_details,
            source_weights,
        )

        weights = RrfWeights(*self._settings.rag_rrf_method_ratio)
        budgets = source_weights([original_query, *queries], weights)
        query_sources = getattr(settings, "retrieval_query_sources", {}) or {}
        # (検索文, 検索に渡す文, embedding, 方式)。ベクトルだけの検索は検索文、全文を含む検索は
        # 全文検索の文を渡す。
        searches: list[tuple[str, str, list[float], SearchMode]] = [
            (
                query,
                query if mode == SearchMode.VECTOR else texts[query],
                embeddings.get(query, []),
                mode,
            )
            for query in queries
            for mode in modes
        ]
        fused: dict[str, float] = {}
        rankings: list[list[str]] = []
        keywords_by_query = {
            query_key(query): terms
            for query, terms in (getattr(settings, "retrieval_query_keywords", {}) or {}).items()
        }
        with bind_text_query_keywords(
            {
                text: keywords_by_query[query_key(text)]
                for text in dict.fromkeys(texts.values())
                if query_key(text) in keywords_by_query
            }
        ):
            all_hits = await self._query_hits(
                state,
                searches,
                candidate_limit=fetch_limit,
                filters=(_with_page_ranges(state.filters, page_ranges) or {})
                if page_ranges
                else dict(state.filters),
            )
        candidate_caps: dict[str, Any] | None = None
        if fetch_limit != depth:
            capped = [
                cap_candidates_per_document(hits, max_per_document=per_document, limit=depth)
                for hits in all_hits
            ]
            all_hits = [hits for hits, _record in capped]
            candidate_caps = summarize_candidate_caps(
                max_per_document=per_document,
                query_limit=depth,
                fetch_limit=fetch_limit,
                lists=[
                    (queries.index(query), mode.value, record)
                    for (query, _text, _embedding, mode), (_hits, record) in zip(
                        searches, capped, strict=True
                    )
                ],
                capped_hits=all_hits,
            )
        raw_lists = []
        for (query, searched_text, _embedding, mode), hits in zip(searches, all_hits, strict=True):
            index = queries.index(query)
            if getattr(hits, "status", "") == "not_executed":
                continue
            if getattr(hits, "status", "") == "failed":
                state.record_degraded(
                    "retrieval",
                    getattr(hits, "failure", None)
                    or RuntimeError(getattr(hits, "error", "検索に失敗")),
                )
            rankings.append([hit.chunk_id for hit in hits])
            raw_lists.append(
                RankedList(
                    query,
                    mode.value
                    if mode == SearchMode.HYBRID
                    else "vector"
                    if mode == SearchMode.VECTOR
                    else "keyword",
                    tuple(hit.chunk_id for hit in hits),
                    native_scores=tuple(
                        float(str(hit.metadata["native_rrf_contribution"])) for hit in hits
                    )
                    if mode == SearchMode.HYBRID
                    and all("native_rrf_contribution" in h.metadata for h in hits)
                    else (),
                    ranks=tuple(
                        int(str(hit.metadata.get(f"{mode.value}_rank", rank)))
                        for rank, hit in enumerate(hits, 1)
                    )
                    if mode != SearchMode.HYBRID
                    else (),
                    status=getattr(hits, "status", "completed"),
                    error=getattr(hits, "error", ""),
                    sources=tuple(
                        query_sources.get(
                            searched_text,
                            query_sources.get(
                                query,
                                ("原質問",)
                                if query_key(query) == query_key(original_query)
                                else ("追加検索文",),
                            ),
                        )
                    ),
                    text=searched_text if searched_text != query else "",
                    vector_retrieval=dict(getattr(hits, "vector_retrieval", None) or {}),
                )
            )
            for hit in hits:
                state.add_search_hit(hit)
                state.retrieval_channels.setdefault(hit.chunk_id, set()).update(
                    _hit_channels(hit, index)
                )
        with observe_call("stage", "検索結果の統合（RRF）") as observation:
            fusion = fuse_rankings(raw_lists, budgets, weights, k=k)
            fused = dict(fusion.scores)
            for chunk_id, score in fused.items():
                chunk = state.chunks[chunk_id]
                state.chunks[chunk_id] = chunk.model_copy(
                    update={"metadata": {**chunk.metadata, "rrf_score": score, "rrf_k": k}}
                )
            details = fusion_details(fusion, weights, budgets, k)
            execution = fusion.execution(budgets)
            if execution in {"native_only", "additional_to_native"}:
                observation.display(params={"name": "追加の検索結果統合"})
            if execution == "native_only":
                observation.display(params={"status": "skipped"})
            observation.request(
                {
                    **(
                        {
                            "文書ごとの候補の上限": {
                                key: candidate_caps[key]
                                for key in (
                                    "max_per_document",
                                    "fetch_limit",
                                    "excluded_count",
                                    "excluded_by_document",
                                    "added_count",
                                    "added_by_document",
                                )
                            }
                        }
                        if candidate_caps
                        else {}
                    ),
                    "source_weights": budgets,
                    "channel_weights": {"vector": weights.vector, "keyword": weights.keyword},
                    "rank_constant": k,
                    "lists": fusion.diagnostics(weights, budgets, k)["lists"],
                }
            )
            observation.display(details=details)
            response = fusion.diagnostics(weights, budgets, k)
            if state.query_embedding_failed:
                response = {**response, "回答内の縮退記録（累計）": state.degraded_steps()}
            observation.response(response)
            if raw_lists and all(r.status == "failed" for r in raw_lists):
                observation.display(params={"status": "failed"})
                # 最初の失敗を原因に結ぶ。呼び出し側が DB の失敗を原因ごとに返す（#5233）。
                cause = next(
                    (
                        failure
                        for hits in all_hits
                        if isinstance(failure := getattr(hits, "failure", None), BaseException)
                    ),
                    None,
                )
                raise RuntimeError("すべての検索一覧の取得に失敗しました。") from cause
        # プロファイル付きの主検索だけで原文を合流させる。明示参照と Wiki は別に扱う。
        if (
            not state.graph_checked
            and self._expand
            and self._settings.rag_graph_search_enabled
            and request.search_answer_profile_id
            and not page_ranges
        ):
            state.graph_checked = True
            remaining = state.deadline.remaining() if state.deadline is not None else None
            timeout = (
                remaining - _reference_generation_reserve_seconds(self._settings)
                if remaining is not None
                else None
            )
            try:
                if timeout is not None and timeout <= 0:
                    raise TimeoutError
                async with asyncio.timeout(timeout):
                    state.graph_answer = await graph_answer(
                        self._oracle, request, depth=depth, per_document=per_document
                    )
            except Exception as exc:
                state.record_degraded("graph", exc)
            if state.graph_answer:
                for rank, hit in enumerate(state.graph_answer.chunks, 1):
                    state.add_search_hit(hit)
                    state.retrieval_channels.setdefault(hit.chunk_id, set()).add("graph")
                    fused[hit.chunk_id] = fused.get(hit.chunk_id, 0.0) + 1 / (k + rank)
                    chunk = state.chunks[hit.chunk_id]
                    state.chunks[hit.chunk_id] = chunk.model_copy(
                        update={
                            "metadata": {
                                **chunk.metadata,
                                "rrf_score": fused[hit.chunk_id],
                                "rrf_k": k,
                            }
                        }
                    )
        if len(state.search_log) < _ZERO_EVIDENCE_SEARCH_LOG_LIMIT:
            state.search_log.append(
                {
                    "queries": len(queries),
                    "candidates": len(fused),
                }
            )
        ordered = sorted(fused, key=lambda chunk_id: -fused[chunk_id])
        unique: list[str] = []
        source_keys: dict[tuple[Any, ...], str] = {}
        duplicates: list[dict[str, str]] = []
        for chunk_id in ordered:
            chunk = state.chunks[chunk_id]
            refs = tuple(
                sorted(
                    {
                        str(ref.get("record_id") or "")
                        for ref in _json_list(chunk.metadata.get("source_record_refs_json"))
                        if ref.get("record_id")
                    }
                )
            )
            artifact = str(chunk.metadata.get("chunk_set_id") or "")
            key = (
                chunk.document_id,
                artifact,
                str(chunk.metadata.get("recipe_id") or ""),
                refs,
                chunk.text,
            )
            if refs and artifact and key in source_keys:
                duplicates.append(
                    {
                        "id": chunk_id,
                        "retained_id": source_keys[key],
                        "reason": "duplicate_original",
                    }
                )
                continue
            if refs and artifact:
                source_keys[key] = chunk_id
            unique.append(chunk_id)
        ordered = unique
        # 取得した候補は重複を除いてすべて rerank へ進める(件数は検索経路ごとの取得件数。#5443)。
        ranked = ordered
        # 当たった派生の chunk(要約・項目抽出の値)は検索の手がかり。回答の根拠には、その chunk が
        # 指す原文の chunk を同じ位置に置く(原文が読めなければ根拠に渡さない。#2641)。
        context_scope = (
            (_with_page_ranges(state.filters, page_ranges) or {}) if page_ranges else state.filters
        ).get(PAGE_RANGES_FILTER_KEY, "")
        anchors = await self._original_anchors(
            state,
            [state.chunks[chunk_id] for chunk_id in ranked],
            fused,
            filters=(_with_page_ranges(state.filters, page_ranges) or {})
            if page_ranges
            else dict(state.filters),
        )
        anchors = [
            chunk
            for chunk in anchors
            if contained(chunk.document_id, chunk.metadata, context_scope)
        ]
        ranked = [chunk.chunk_id for chunk in anchors]
        for rank, chunk_id in enumerate(ranked, start=1):
            known = state.fused_ranks.get(chunk_id)
            if known is None or rank < known[0]:
                state.fused_ranks[chunk_id] = (rank, fused[chunk_id])
        siblings: list[RetrievedChunk] = []
        if not defer_context:
            with _search_stage(CONTEXT_SIBLINGS_STAGE, active=bool(anchors)) as observation:
                if observation is not None:
                    observation.request(
                        {
                            "前後それぞれの最大 Chunk 数": self._settings.rag_neighbor_child_count,
                            "起点根拠数": len(anchors),
                            "起点根拠 ID": [item.chunk_id for item in anchors],
                            "ページ範囲": context_scope,
                        }
                    )
                siblings = original_chunks(
                    await self._oracle.context_group_siblings(
                        [
                            anchor
                            for anchor in anchors
                            # 文書全体の要約は文書の中の位置を持たないので、前後を読まない(#4793)。
                            if not is_derived_chunk(anchor)
                        ],
                        max_chunks_per_group=max(1, self._settings.rag_context_group_max_chunks),
                        neighbor_child_count=self._settings.rag_neighbor_child_count,
                    )
                )
                if observation is not None:
                    observation.response(
                        {
                            "読取 Chunk 数": len({item.chunk_id for item in siblings}),
                            "読取 ID": sorted({item.chunk_id for item in siblings}),
                            "範囲外で除外した ID": sorted(
                                {
                                    item.chunk_id
                                    for item in siblings
                                    if not contained(item.document_id, item.metadata, context_scope)
                                }
                            ),
                            "最終採用": (
                                "この経路は読み取り段階です。回答文脈への最終採用は未記録です。"
                            ),
                        }
                    )
        siblings = [
            chunk
            for chunk in siblings
            if contained(chunk.document_id, chunk.metadata, context_scope)
        ]
        for sibling in siblings:
            state.chunks.setdefault(sibling.chunk_id, sibling)
        # 検索拡張(参照の展開・目次からの章節の選択・実体・文書構造)はここでは行わず、rerank と
        # 起点の切りの後に rag_engine が切った起点で呼ぶ(#5389。``_expanded_search``)。
        if self._attach_images and not defer_context:
            await self._materialize_images([*anchors, *siblings], state)
            anchors = [state.chunks[chunk.chunk_id] for chunk in anchors]
            siblings = [state.chunks.get(chunk.chunk_id, chunk) for chunk in siblings]
        _require_projected_vision_chunks([*anchors, *siblings, *self._attachment_chunks])
        children = []
        for chunk in anchors:
            child = _stored_child(
                chunk,
                rrf_score=fused.get(chunk.chunk_id, 0.0),
                retrieval_channels=state.retrieval_channels.get(chunk.chunk_id),
            )
            child.metadata["retrieval_admission_stage"] = "fusion"
            children.append(child)
        all_children = {chunk.chunk_uid: chunk for chunk in children}
        for sibling in siblings:
            all_children.setdefault(
                sibling.chunk_id,
                _stored_child(
                    sibling,
                    rrf_score=0.0,
                    retrieval_channels=state.retrieval_channels.get(sibling.chunk_id),
                ),
            )
        if self._attachment_chunks:
            # 会話の添付の根拠の候補（#2517）を先頭に足す（何度検索しても同じ chunk を 1 回だけ）。
            base_score = max(fused.values(), default=1.0)
            attached = []
            for chunk in self._attachment_chunks:
                state.chunks.setdefault(chunk.chunk_id, chunk)
                if chunk.chunk_id in all_children:
                    continue
                stored = _stored_child(chunk, rrf_score=base_score * max(chunk.score, 0.1))
                stored.metadata["retrieval_admission_stage"] = "attachment"
                all_children[stored.chunk_uid] = stored
                attached.append(stored)
            children = [*attached, *children]
        children = [_with_context_scope(child, context_scope) for child in children]
        all_children = {
            uid: _with_context_scope(child, context_scope) for uid, child in all_children.items()
        }
        parents = [] if defer_context else _stored_parents(list(all_children.values()), state)
        state.retrieval_stages.append(
            {
                "stage": "candidate_fusion",
                "rrf": fusion.diagnostics(weights, budgets, k),
                "query_count": len(queries),
                "query_limit": depth,
                # 文書ごとの候補の上限で外した・代わりに入った候補(#5854)。上限が無いときは無い。
                **({"candidates_per_document": candidate_caps} if candidate_caps else {}),
                "fused_count": len(fused),
                "fused_ids": ordered,
                "duplicates": duplicates,
                "query_results": [
                    {"query_index": index, "count": len(hits)}
                    for index, hits in enumerate(all_hits)
                ],
                "selected_ids": [child.chunk_uid for child in children],
                "context_deferred": defer_context,
            }
        )
        return HybridSearchResult(
            child_chunks=children,
            all_chunks=[*all_children.values(), *parents],
        )

    async def _expanded_search(
        self,
        request: SearchRequest,
        state: _SearchState,
        *,
        anchors: Sequence[str],
        retrieval_queries: Sequence[str],
        page_ranges: Sequence[Mapping[str, Any]] = (),
        **_: object,
    ) -> list[Any]:
        """⑦ 切った起点からの検索拡張(Chat の経路だけ。#5389)。

        rag_engine が検索ごとに rerank・下限・文書ごとの上限・``top_k`` の切りの後に、切った起点の
        ID(``anchors``。rerank の後の順)と、その検索の条件で呼ぶ。会話の添付は起点にしない。集めた
        chunk は rerank にかけず、最後の根拠の並びへ合わせる(#5162)。頁に絞った検索は ``_search`` と
        同じく参照・目次・実体を辿らない。
        """
        from rag_engine.retrieval.weighted_rrf import unique_queries

        attached = {chunk.chunk_id for chunk in self._attachment_chunks}
        seeds = [
            state.chunks[chunk_id]
            for chunk_id in anchors
            if chunk_id in state.chunks and chunk_id not in attached
        ]
        queries = unique_queries(retrieval_queries)
        if not queries or state.filters is None:
            return []
        context_scope = (
            (_with_page_ranges(state.filters, page_ranges) or {}) if page_ranges else state.filters
        ).get(PAGE_RANGES_FILTER_KEY, "")
        found = await self._search_expansions(
            request,
            state,
            seeds,
            fused={chunk_id: score for chunk_id, (_, score) in state.fused_ranks.items()},
            queries=queries,
            embeddings={
                q: state.query_embeddings[q] for q in queries if q in state.query_embeddings
            },
            page_ranges=page_ranges,
            context_scope=context_scope,
            expand_references=not page_ranges and not context_scope,
        )
        expansions: dict[str, Any] = {}
        for stage, chunks in (
            ("reference", found.referenced),
            ("outline_selection", found.outline_chunks),
            ("entity", found.entity_chunks),
        ):
            for chunk in chunks:
                if chunk.chunk_id in expansions:
                    continue
                stored = _stored_child(
                    state.chunks.get(chunk.chunk_id, chunk),
                    rrf_score=0.0,
                    retrieval_channels=state.retrieval_channels.get(chunk.chunk_id),
                )
                stored.metadata["retrieval_admission_stage"] = stage
                expansions[chunk.chunk_id] = _with_context_scope(stored, context_scope)
        _require_projected_vision_chunks(list(expansions.values()))
        state.retrieval_stages.append(
            {
                "stage": "search_expansion",
                "anchor_ids": [chunk.chunk_id for chunk in seeds],
                "expansion_ids": list(expansions),
            }
        )
        return list(expansions.values())

    async def _search_expansions(
        self,
        request: SearchRequest,
        state: _SearchState,
        anchors: list[RetrievedChunk],
        *,
        fused: Mapping[str, float],
        queries: Sequence[str],
        embeddings: Mapping[str, list[float]],
        page_ranges: Sequence[Mapping[str, Any]],
        context_scope: str,
        expand_references: bool,
    ) -> _SearchExpansions:
        """⑦ 切った起点からの検索拡張の本体(``_expanded_search`` が呼ぶ。#5389)。

        切った起点(``anchors``。rerank の後の順)を起点に、参照の展開(#1280。文書全体への参照は
        目次からの章節の選択 #5263)・起点の文書の目次からの章節の選択(#5324)・実体(#1362)の
        chunk を集める。集めた chunk は rerank にかけず、最後の根拠の並びへ
        合わせる(#5162)。頁に絞った検索(``page_ranges``・``context_scope``)は
        ``expand_references=False`` で辿らない。
        """
        # 起点が本文で参照する節の chunk(#1280)。rerank の候補には入れず、最後の根拠の並びへ
        # 合わせる(#5162)。参照先が候補・前後の文脈にあっても候補の位置は動かさず、並びに残れば
        # そのまま印を付け、残らなければ拡張の根拠として足す。上位の起点は足さない。
        # 起点は上位 5 件と、その外で回答の文脈に入りうる上位(top_k)の参照を持つ起点(#1549)。
        source_ids = {chunk.chunk_id for chunk in anchors[:_REFERENCE_SOURCE_ANCHORS]}
        references: dict[str, list[RetrievedChunk]] = {}
        if expand_references and self._settings.rag_reference_expansion_enabled:
            with _search_stage(REFERENCE_EXPANSION_STAGE) as observation:
                receipt: dict[str, object] | None = (
                    {}
                    if observation is not None and getattr(observation, "capture_enabled", True)
                    else None
                )
                if observation is not None:
                    observation.request(
                        lambda: {
                            "質問": request.query,
                            "範囲": _reference_scope(request.filters),
                            "起点候補": _trace_chunks(anchors),
                            "既存の起点 ID": sorted(source_ids),
                            "起点検査範囲の上限": max(
                                _REFERENCE_SOURCE_ANCHORS,
                                min(int(request.top_k), _REFERENCE_EXTENDED_ANCHORS),
                            ),
                            "上位の起点数": _REFERENCE_SOURCE_ANCHORS,
                            "参照先の独立読取上限": (
                                self._settings.rag_reference_expansion_max_targets
                            ),
                            "番号つきの参照の節の大きさの上限(字)": (self._outline_limit_chars()),
                            "目次を渡す参照先の文書の数": (
                                self._settings.rag_reference_outline_selection_max_documents
                            ),
                            "文書全体への参照の読み方": (
                                "目次から回答のモデルが選んだ章節だけを読みます。選べないときは"
                                "読みません。"
                                if self._settings.rag_reference_outline_selection_enabled
                                else "読みません(目次から章節を選ぶ設定が無効)。"
                            ),
                            "補充 Chunk の選び方": (
                                "読めた参照先の Chunk は個数の上限で選ばずにすべて足し、"
                                "原質問との rerank の点数の順に並べます。"
                            ),
                            "読取を止める期限の残り(秒)": (
                                _reference_generation_reserve_seconds(self._settings)
                            ),
                            "参照の深さ": 2 if self._settings.rag_graph_search_enabled else 1,
                            "検索文による文書参照の検索": queries[0]
                            if queries[0] in embeddings
                            else None,
                            "起点の融合スコア": fused,
                        }
                    )
                with (
                    db_call_label("reference"),
                    _timed(state.expansion_seconds, REFERENCE_EXPANSION_DIAGNOSTICS),
                ):
                    graph_rows: list[RetrievedChunk] = []
                    if (
                        self._settings.rag_graph_search_enabled
                        and anchors
                        and not is_derived_chunk(anchors[0])
                    ):
                        try:
                            graph_rows = await self._graph_expansion(request, state, anchors[0])
                        except Exception as exc:  # noqa: BLE001 - 通常の参照の読取は継続する。
                            state.record_degraded("reference_graph", exc)
                    references = await self._reference_expansion(
                        request,
                        state,
                        anchors,
                        existing=source_ids | state.graph_sources,
                        target_budget=max(
                            0,
                            self._settings.rag_reference_expansion_max_targets
                            - state.reference_read_targets,
                        )
                        if self._settings.rag_graph_search_enabled
                        else None,
                        question=(queries[0], embeddings[queries[0]])
                        if queries[0] in embeddings
                        else None,
                        scores=fused,
                        receipt=receipt,
                    )
                    if graph_rows:
                        references.setdefault(anchors[0].chunk_id, [])[:0] = graph_rows
                if observation is not None:
                    observation.response(
                        lambda: {
                            "起点と返した Chunk": {
                                key: _trace_chunks(rows) for key, rows in references.items()
                            },
                            "返した固有 Chunk 数": len(
                                {item.chunk_id for rows in references.values() for item in rows}
                            ),
                            "今回の探索判断": receipt,
                            "選択方法": (
                                "読めた参照先の Chunk をすべて足し、原質問との rerank の点数の順に"
                                "並べます。回答の生成はこの順で根拠の文字の予算とモデルの入力の予算に"
                                "入れ、入らない分は分割読取へ渡します。"
                            ),
                            "回答内の縮退記録（累計）": state.degraded_steps(),
                            "最終採用": _EXPANSION_ADOPTION_NOTE,
                        }
                    )
        anchors = [state.chunks.get(chunk.chunk_id, chunk) for chunk in anchors]
        referenced = [chunk for chunks in references.values() for chunk in chunks]
        # 起点の文書の目次から回答のモデルが選んだ章節の chunk(#5324。既定は無効)。参照先と
        # 同じく rerank の候補に入れず、最後の根拠の並びへ合わせる(context の枠に数えない)。
        # 無効なら段も出さない。
        outline_chunks: list[RetrievedChunk] = []
        if expand_references and self._settings.rag_outline_selection_enabled:
            with _search_stage(OUTLINE_SELECTION_STAGE) as observation:
                reused = state.outline_selection is not None
                if observation is not None:
                    observation.request(
                        lambda: {
                            "質問": request.query,
                            "範囲": _expansion_scope(request.filters),
                            "起点候補": _trace_chunks(anchors),
                            "対象の文書の数の上限": (
                                self._settings.rag_outline_selection_max_documents
                            ),
                            "目次の字数と章節の大きさの上限": self._outline_limit_chars(),
                            "同じ回答の選択の再利用": reused,
                        }
                    )
                with (
                    db_call_label("outline"),
                    _timed(state.expansion_seconds, OUTLINE_SELECTION_DIAGNOSTICS),
                ):
                    outline_chunks = await self._outline_selection(request, state, anchors)
                if observation is not None:
                    observation.response(
                        lambda: {
                            "返した候補": _trace_chunks(outline_chunks),
                            "返した固有 Chunk 数": len({item.chunk_id for item in outline_chunks}),
                            "今回の判断": state.outline_selection,
                            "回答内の縮退記録（累計）": state.degraded_steps(),
                            "最終採用": _EXPANSION_ADOPTION_NOTE,
                        }
                    )
        # 質問と起点の実体から、実体の表との join で関連する chunk を 1 段だけ足す(#1362)。
        entity_chunks: list[RetrievedChunk] = []
        with _search_stage(ENTITY_EXPANSION_STAGE) as observation:
            skip_reason = (
                "configuration_disabled"
                if not self._settings.rag_entity_expansion_enabled
                else "page_scope"
                if not expand_references
                else ""
            )
            if skip_reason:
                _expansion_stage_outcome(observation, reason=skip_reason)
            else:
                attempt_key = _expansion_attempt_key(request, anchors[:ENTITY_SEED_ANCHORS])
                reused = attempt_key in state.entity_plans
                if observation is not None:
                    observation.request(
                        lambda: {
                            "質問": request.query,
                            "範囲": _expansion_scope(request.filters),
                            "起点": _trace_chunks(anchors[:ENTITY_SEED_ANCHORS]),
                            "最大追加 Chunk 数": self._settings.rag_entity_expansion_max_chunks,
                        }
                    )
                with (
                    db_call_label("entity"),
                    _timed(state.expansion_seconds, ENTITY_EXPANSION_DIAGNOSTICS),
                ):
                    entity_chunks = await self._entity_expansion(request, state, anchors)
                _expansion_stage_outcome(
                    observation,
                    chunks=entity_chunks,
                    reused=reused,
                    failed=state.entity_attempts.get(attempt_key, {}).get("status") == "error",
                )
                if observation is not None:
                    observation.response(
                        lambda: {
                            "返した候補": _trace_chunks(entity_chunks),
                            "返した固有 Chunk 数": len({item.chunk_id for item in entity_chunks}),
                            "回答内の縮退記録（累計）": state.degraded_steps(),
                            "最終採用": _EXPANSION_ADOPTION_NOTE,
                        }
                    )
        return _SearchExpansions(
            references=references,
            referenced=referenced,
            outline_chunks=outline_chunks,
            entity_chunks=entity_chunks,
        )

    async def _context_chunks(
        self,
        state: _SearchState,
        *,
        anchors: Sequence[Any],
        settings: Any = None,
        section_anchor_ids: Sequence[str] = (),
    ) -> list[Any]:
        """精排後の起点だけから、同じ有効成果物の親/近傍を読む。再構築は回答内の既読を使う。

        ``section_anchor_ids`` は章節で文脈を補う起点(#5168)。前後の chunk を読まない
        (親子分割の親は読む)。
        """
        sectioned = set(section_anchor_ids)
        result: list[Any] = []
        # 検索ごとの範囲を起点から引き継ぐ。同じ chunk でも異なる範囲の既読を混ぜない。
        scopes: dict[str, list[Any]] = {}
        default_scope = (getattr(state, "filters", None) or {}).get(PAGE_RANGES_FILTER_KEY, "")
        for anchor in anchors:
            scope = str(anchor.metadata.get(CONTEXT_PAGE_SCOPE, default_scope))
            scopes.setdefault(scope, []).append(anchor)
        receipt = context_read_receipt()
        for scope, scoped_anchors in scopes.items():
            selected = [
                state.chunks[item.chunk_uid]
                for item in scoped_anchors
                if item.chunk_uid in state.chunks
            ]
            rejected = [
                item.chunk_id
                for item in selected
                if not contained(item.document_id, item.metadata, scope)
            ]
            if receipt is not None and rejected:
                receipt.reads.append(
                    {
                        "state": "scope_filtered",
                        "anchor_scope_excluded_ids": rejected,
                        "read_ids": [],
                        "page_scope": scope,
                    }
                )
            selected = [
                item for item in selected if contained(item.document_id, item.metadata, scope)
            ]

            def cache_key(item: RetrievedChunk, page_scope: str = scope) -> str:
                return json.dumps([item.chunk_id, page_scope], ensure_ascii=False)

            # 章節で補う起点(親子分割でないもの)は前後を読まない(補い方は起点ごとに 1 つ。#5168)。
            readable = [
                item
                for item in selected
                if item.chunk_id not in sectioned
                or item.metadata.get("chunk_strategy") == "small_to_big"
            ]
            pending = [item for item in readable if cache_key(item) not in state.context_reads]
            if pending:
                with _search_stage(CONTEXT_SIBLINGS_STAGE, active=receipt is None) as observation:
                    read_anchors = [
                        item
                        for item in pending
                        # 文書全体の要約は文書の中の位置を持たないので、前後を読まない(#4793)。
                        if not is_derived_chunk(item)
                    ]
                    if observation is not None:
                        observation.request(
                            lambda pending=pending, read_anchors=read_anchors, scope=scope: {
                                "起点根拠 ID": [item.chunk_id for item in pending],
                                "読取関数へ渡した起点 ID": [item.chunk_id for item in read_anchors],
                                "前後それぞれの最大 Chunk 数": (
                                    self._settings.rag_neighbor_child_count
                                ),
                                "グループあたりの上限": max(
                                    1, self._settings.rag_context_group_max_chunks
                                ),
                                "ページ範囲": scope,
                            }
                        )
                    try:
                        siblings = original_chunks(
                            await self._oracle.context_group_siblings(
                                read_anchors,
                                max_chunks_per_group=max(
                                    1, self._settings.rag_context_group_max_chunks
                                ),
                                neighbor_child_count=self._settings.rag_neighbor_child_count,
                            )
                        )
                    except BaseException as exc:
                        error_type = type(exc).__name__
                        if observation is not None:
                            observation.response(
                                lambda error_type=error_type: {
                                    "返却なし": True,
                                    "例外の型": error_type,
                                }
                            )
                        raise
                    read_siblings = siblings
                    siblings = [
                        item
                        for item in siblings
                        if contained(item.document_id, item.metadata, scope)
                    ]
                    if observation is not None:
                        observation.response(
                            lambda read_siblings=read_siblings, siblings=siblings, scope=scope: {
                                "読取 Chunk": _trace_chunks(read_siblings),
                                "範囲内の返却 Chunk": _trace_chunks(siblings),
                                "範囲外で除外した ID": [
                                    item.chunk_id
                                    for item in read_siblings
                                    if not contained(item.document_id, item.metadata, scope)
                                ],
                            }
                        )
                if receipt is not None:
                    receipt.reads.append(
                        {
                            "anchor_ids": [item.chunk_id for item in pending],
                            "neighbor_child_count": self._settings.rag_neighbor_child_count,
                            "page_scope": scope,
                            "state": "read",
                            "read_ids": [item.chunk_id for item in read_siblings],
                            "scope_excluded_ids": [
                                item.chunk_id
                                for item in read_siblings
                                if not contained(item.document_id, item.metadata, scope)
                            ],
                            "relations": [
                                {
                                    "anchor_id": item.metadata.get("context_anchor_chunk_id"),
                                    "chunk_id": item.chunk_id,
                                    "distance": item.metadata.get("context_group_distance"),
                                    "purpose": item.metadata.get("context_group_purpose"),
                                }
                                for item in siblings
                            ],
                        }
                    )
                for item in pending:
                    state.context_reads[cache_key(item)] = [
                        sibling
                        for sibling in siblings
                        if sibling.document_id == item.document_id
                        and sibling.metadata.get("chunk_set_id")
                        == item.metadata.get("chunk_set_id")
                        and sibling.metadata.get("recipe_id") == item.metadata.get("recipe_id")
                    ]
                for item in siblings:
                    state.chunks.setdefault(item.chunk_id, item)
            if receipt is not None:
                cached = [item for item in readable if item not in pending]
                if cached:
                    receipt.reads.append(
                        {
                            "anchor_ids": [item.chunk_id for item in cached],
                            "page_scope": scope,
                            "state": "reused",
                            "read_ids": [],
                            "reused_ids": sorted(
                                {
                                    child.chunk_id
                                    for item in cached
                                    for child in state.context_reads.get(cache_key(item), ())
                                }
                            ),
                        }
                    )
            chunks = {item.chunk_id: item for item in selected}
            for anchor in readable:
                chunks.update(
                    (item.chunk_id, item) for item in state.context_reads.get(cache_key(anchor), ())
                )
            originals = list(chunks.values())
            if self._attach_images:
                await self._materialize_images(originals, state)
            children = [
                _with_context_scope(
                    _stored_child(
                        state.chunks.get(item.chunk_id, item),
                        rrf_score=0.0,
                        retrieval_channels=state.retrieval_channels.get(item.chunk_id),
                    ),
                    scope,
                )
                for item in originals
            ]
            result.extend([*children, *_stored_parents(children, state)])
        return result

    async def _original_anchors(
        self,
        state: _SearchState,
        anchors: Sequence[RetrievedChunk],
        fused: dict[str, float],
        *,
        filters: Mapping[str, str],
    ) -> list[RetrievedChunk]:
        """検索の候補の派生の chunk を、その chunk が指す原文の chunk に置き換える(#2641)。

        派生の chunk(章節の要約・項目抽出の値)は検索の手がかりで、引用できる原文
        ではない。原文の chunk を派生の chunk の位置(統合の点)に置き、派生の chunk は根拠に
        渡さない。原文が読めなければ何も置かない(根拠不足として扱い、要約の文を確かめた記載に
        しない)。候補にすでにある原文は、上の位置を保つ。
        """
        if not any(is_derived_chunk(chunk) for chunk in anchors):
            return list(anchors)
        # 派生の chunk の原文を読む工程(処理の経過の段。#3464)。
        with _search_stage(DERIVED_SOURCE_STAGE) as observation:
            if observation is not None:
                observation.request(
                    lambda: {
                        "範囲": dict(filters),
                        "検索候補": _trace_chunks(anchors),
                        "融合スコア": dict(fused),
                    }
                )
            # SQL の種類ごとの回数・時間の label(#5184)。
            with db_call_label("original_anchor"):
                result = await self._resolve_original_anchors(
                    state, anchors, fused, filters=filters
                )
            if observation is not None:
                observation.response(
                    lambda: {
                        "置換後の候補": _trace_chunks(result),
                        "派生候補と原文の対応": [
                            state.derived_hits[chunk.chunk_id]
                            for chunk in anchors
                            if chunk.chunk_id in state.derived_hits
                        ],
                        "置換後の融合スコア": dict(fused),
                    }
                )
            return result

    async def _resolve_original_anchors(
        self,
        state: _SearchState,
        anchors: Sequence[RetrievedChunk],
        fused: dict[str, float],
        *,
        filters: Mapping[str, str],
    ) -> list[RetrievedChunk]:
        """``_original_anchors`` の本体(派生の chunk を原文の chunk に置き換える)。"""
        resolved: dict[str, RetrievedChunk] = {}
        for chunk in anchors:
            # 文書全体の要約は、置き換える原文を決められないので、要約のまま根拠に渡す(#4793)。
            if not is_derived_chunk(chunk) or keeps_own_evidence(chunk):
                resolved.setdefault(chunk.chunk_id, chunk)
                continue
            key = (chunk.chunk_id, tuple(sorted(filters.items())))
            source_ids = state.derived_sources.get(key)
            if source_ids is None:
                sources = await derived_source_chunks(self._oracle, chunk, filters=filters)
                for source in sources:
                    state.chunks.setdefault(source.chunk_id, source)
                source_ids = [source.chunk_id for source in sources]
                state.derived_sources[key] = source_ids
                state.derived_hits[chunk.chunk_id] = {
                    "chunk_id": chunk.chunk_id,
                    "document_id": chunk.document_id,
                    "kind": derived_kind(chunk.metadata),
                    "source_chunk_ids": source_ids,
                }
            score = fused.pop(chunk.chunk_id, 0.0)
            channels = state.retrieval_channels.get(chunk.chunk_id, set())
            for source_id in source_ids:
                if (original := state.chunks.get(source_id)) is None:
                    continue
                fused[source_id] = max(fused.get(source_id, 0.0), score)
                # 派生の chunk の位置に置いた原文は、派生の chunk が当たった経路を引き継ぐ(#3443)。
                state.retrieval_channels.setdefault(source_id, set()).update(channels)
                resolved.setdefault(source_id, original)
        return list(resolved.values())

    async def _ensure_search_filters(self, request: SearchRequest, state: _SearchState) -> None:
        """1 回の回答の検索条件(利用者が指定した条件)を、最初の検索の前に決める。

        決めた条件は ``state.filters`` に入れる(先読みと ``_search`` で同じ条件を使う。#1499)。
        """
        if state.filters is not None:
            return
        state.filters = dict(request.filters)

    async def _query_embeddings(
        self, state: _SearchState, texts: list[str]
    ) -> list[list[float]] | None:
        """検索文の embedding。失敗したら記録して ``None`` を返し、同じ回答の中では呼び直さない。"""
        if state.query_embedding_failed:
            return None
        try:
            return await self._genai.embed(texts, input_type="SEARCH_QUERY")
        except Exception as exc:  # noqa: BLE001 - 全文のみの検索へ縮退する(#4663)。
            logger.warning("rag_query_embedding_failed", exc_info=True)
            state.record_degraded("query_embedding", exc)
            state.query_embedding_failed = True
            return None

    async def _query_hits(
        self,
        state: _SearchState,
        searches: Sequence[tuple[str, str, list[float], SearchMode]],
        *,
        candidate_limit: int,
        filters: dict[str, str],
    ) -> list[list[RetrievedChunk]]:
        """検索文ごとの検索の結果を、``searches`` の順に返す(#1490)。

        ``searches`` は (検索文, 検索に渡す文, embedding, 方式)。検索に渡す文は全文検索に使い、
        embedding は検索文のもの(#5159)。まだ読んでいない検索は 1 回の SQL でまとめて読む
        (``OracleClient.search_many``。結果は検索文ごとの ``hybrid_search`` と同じ。#1498)。
        同じ回答の中で同じ検索文・渡す文・方式・条件・件数を読んだことがあれば、その結果を使う
        (要求ごとの再検索)。原生検索の準備の確認と範囲の解決も同じ回答の中で使い回す(#5184)。
        """
        filter_key = tuple(sorted(filters.items()))
        keys = [
            (query, text, mode.value, filter_key, candidate_limit)
            for query, text, _, mode in searches
        ]
        missing: dict[
            tuple[str, str, str, tuple[tuple[str, str], ...], int],
            tuple[str, list[float], SearchMode],
        ] = {}
        for key, (_query, text, embedding, mode) in zip(keys, searches, strict=True):
            if key not in state.search_hits:
                missing.setdefault(key, (text, embedding, mode))
        if missing:
            search_many = getattr(self._oracle, "search_many", None)
            if search_many is not None:
                found = await search_many(
                    list(missing.values()),
                    candidate_limit,
                    filters=dict(filters),
                    reuse=state.native_scope_reuse,
                )
            else:
                # ``hybrid_search`` だけを持つ Oracle(テストの代役など)は 1 本ずつ読む。
                found = [
                    await self._oracle.hybrid_search(
                        query, embedding, candidate_limit, mode=mode, filters=dict(filters)
                    )
                    for query, embedding, mode in missing.values()
                ]
            state.search_hits.update(zip(missing, found, strict=True))
        results = [state.search_hits[key] for key in keys]
        for key, hits in zip(keys, results, strict=True):
            if getattr(hits, "status", "") == "failed":
                state.search_hits.pop(key, None)
        return results

    async def _entity_expansion(
        self,
        request: SearchRequest,
        state: _SearchState,
        anchors: Sequence[RetrievedChunk],
    ) -> list[RetrievedChunk]:
        """質問と起点(rerank と切りの後。#5389)の実体から、関連する chunk を 1 段だけ足す(#1362)。

        実体は文書レシピで実体の抽出を選んだ文書にだけある。足す chunk は主の検索と同じ範囲
        (利用者が指定した条件と権限。``_expansion_scope``)の中だけで、合計
        ``rag_entity_expansion_max_chunks`` 件まで。
        起点は足さない(すでに根拠にある)。読めないとき(実体の表が無い古い
        schema など)は足さずに回答を続ける。LLM は呼ばない。
        """
        if not self._settings.rag_entity_expansion_enabled:
            # 検索方法の全体設定で選ぶ(既定 OFF)。評価では rag_overrides で比較できる。
            return []
        scope = _expansion_scope(request.filters)
        seeds = list(anchors[:ENTITY_SEED_ANCHORS])
        key = _expansion_attempt_key(request, seeds)
        plan = state.entity_plans.get(key)
        if plan is None:
            state.entity_attempts[key] = {"status": "completed"}
            try:
                plan = await plan_entity_expansion(
                    self._entity_store_or_default(),
                    scope,
                    question=request.query,
                    seed_chunks=seeds,
                    exclude_chunk_ids={chunk.chunk_id for chunk in seeds},
                    max_chunks=self._settings.rag_entity_expansion_max_chunks,
                )
            except Exception as exc:  # noqa: BLE001 - 実体の拡張は補助。足さずに回答を続ける。
                logger.warning("entity expansion failed", exc_info=True)
                state.record_degraded("entity_expansion", exc)
                state.entity_attempts[key] = {"status": "error", "error_type": type(exc).__name__}
                plan = []
            state.entity_plans[key] = plan
        added: list[RetrievedChunk] = []
        for item in plan:
            if is_derived_chunk(item.chunk):
                # 派生の chunk(要約・項目の値)は原文ではないので足さない(#2641)。
                continue
            marked = expansion_metadata(
                state.chunks.get(item.chunk.chunk_id, item.chunk), item.info
            )
            state.chunks[item.chunk.chunk_id] = marked
            state.entity_expansions.setdefault(
                item.chunk.chunk_id,
                {
                    "chunk_id": item.chunk.chunk_id,
                    "document_id": item.chunk.document_id,
                    **item.info,
                },
            )
            added.append(marked)
        return added

    def _entity_store_or_default(self) -> EntityExpansionStore:
        if self._entity_store is None:
            from app.clients.entity_store import EntityStore

            self._entity_store = EntityStore(self._oracle)
        return self._entity_store

    async def walk_explicit_references(
        self,
        scope: dict[str, str],
        state: _SearchState,
        root: RetrievedChunk,
        *,
        published_ids: frozenset[str] | None = None,
        direct_only: bool = False,
    ) -> Walk:
        """呼出元で認可した起点から読む。返却前の版・範囲の再確認は呼出元で行う。"""
        from app.rag.reference_graph import bind_declarations, walk_references

        reserve = _reference_generation_reserve_seconds(self._settings)
        # 再確認に失敗した候補が通常の参照のキャッシュに残らないようにする。
        candidate = _SearchState(deadline=state.deadline)

        async def links(source: RetrievedChunk) -> list[ReferenceTarget]:
            targets = await self._anchor_reference_targets(scope, candidate, source)
            version = str(source.metadata.get("chunk_set_id") or "")
            if not version or not any(t.kind != "document" for t in targets):
                return targets
            rows = await self._reference_declarations(scope, candidate, source)
            return bind_declarations(source, targets, rows)

        async def read(source: RetrievedChunk, target: ReferenceTarget) -> list[RetrievedChunk]:
            if not source.metadata.get("chunk_set_id"):
                return []
            return await self._reference_target_chunks(scope, candidate, source, target)

        return await walk_references(
            root,
            links,
            read,
            lambda: _reference_deadline_short(state, reserve),
            max(
                0, self._settings.rag_reference_expansion_max_targets - state.reference_read_targets
            ),
            self._outline_limit_chars(),
            published_ids=published_ids,
            direct_only=direct_only,
        )

    async def _graph_expansion(
        self,
        request: SearchRequest,
        state: _SearchState,
        root: RetrievedChunk,
    ) -> list[RetrievedChunk]:
        """最上位の原文だけを起点にする。全経路で同じ読取上限を共有する。"""
        scope = _reference_scope(request.filters)
        result = await self.walk_explicit_references(scope, state, root)
        state.reference_read_targets += result.reads
        state.retrieval_stages.append(
            {
                "stage": "reference_graph",
                "reads": result.reads,
                "added": len(result.rows),
                "duplicates": result.duplicates,
                "unresolved": len(result.unresolved),
                "stopped": result.stopped,
            }
        )
        if not result.reads and not result.stopped:
            return []
        if not await self._oracle.graph_sources_current(scope, [root, *result.rows]):
            state.retrieval_stages.append({"stage": "reference_graph", "status": "source_changed"})
            return []
        state.graph_sources.update([root.chunk_id, *(row.chunk_id for row in result.rows)])
        state.graph_resolved.update((e["source"], e["label"]) for e in result.edges)
        state.reference_checked_ids.update(state.graph_sources)
        path = {"edges": result.edges, "unresolved": result.unresolved, "stopped": result.stopped}
        state.chunks[root.chunk_id] = root.model_copy(
            update={"metadata": {**root.metadata, "reference_graph": path}}
        )
        added = []
        for row, edge in zip(result.rows, result.edges, strict=True):
            current = state.chunks.get(row.chunk_id, row)
            marked = current.model_copy(
                update={
                    "metadata": {
                        **current.metadata,
                        REFERENCE_FROM_KEY: root.chunk_id,
                        "reference_from_chunk_ids": [root.chunk_id],
                        REFERENCE_LABEL_KEY: edge["label"],
                    }
                }
            )
            state.chunks[row.chunk_id] = marked
            added.append(marked)
        return added

    async def _reference_expansion(
        self,
        request: SearchRequest,
        state: _SearchState,
        anchors: Sequence[RetrievedChunk],
        *,
        existing: set[str],
        question: tuple[str, list[float]] | None = None,
        scores: Mapping[str, float] | None = None,
        receipt: dict[str, object] | None = None,
        target_budget: int | None = None,
        origins: Mapping[str, str] | None = None,
    ) -> dict[str, list[RetrievedChunk]]:
        """発見、対象の読取、関連度の順の選択を分ける。参照の補充は既存起点から一段だけ。

        ``origins`` は回答の文脈から起点を渡すとき(#5315)の起点ごとの由来。省略は検索の候補。
        ``target_budget`` は独立に読む参照先の数の上限(省略は
        ``rag_reference_expansion_max_targets``)。

        起点範囲内を先に走査する。読めた参照先の chunk は個数の上限で選ばずにすべて足し(#5243)、
        原質問との rerank の点数の高い順に並べて点数を印に残す(回答の生成はこの順で根拠の文字の
        予算・モデルの入力の予算に入れ、入らない分を分割読取へ渡す)。読取は回答の期限の残りが
        生成の予約(章節の拡張と同じ)より少なくなったら止める。共有対象は一度読み、未読・失敗は
        理由を受領記録に残す。
        """
        if not self._settings.rag_reference_expansion_enabled:
            return {}
        from app.rag.reference_selection import (
            ReferenceGroup,
            relevance_order,
            select_reference_chunks,
        )

        if target_budget is None:
            target_budget = self._settings.rag_reference_expansion_max_targets
        reserve = _reference_generation_reserve_seconds(self._settings)
        if origins is None and question is not None and state.reference_question is None:
            state.reference_question = question
        scope = _reference_scope(request.filters)
        limit = max(_REFERENCE_SOURCE_ANCHORS, min(int(request.top_k), _REFERENCE_EXTENDED_ANCHORS))
        sources: list[dict[str, object]] = []
        all_sources: list[dict[str, object]] = []
        record: dict[str, object] = {
            "origin": REFERENCE_ORIGIN_SEARCH if origins is None else REFERENCE_ORIGIN_CONTEXT,
            "candidates": len(anchors),
            "top_sources": _REFERENCE_SOURCE_ANCHORS,
            "source_limit": limit,
            "checked_sources": min(len(anchors), limit),
            "outside_sources": max(0, len(anchors) - limit),
            "target_limit": target_budget,
            # 番号つきの参照の参照先の節 1 つの大きさの上限(回答のモデルの入力の上限の 1/2。#5817)。
            "section_limit_chars": self._outline_limit_chars(),
            # 目次を渡す参照先の文書の数(#5817)。
            "outline_max_documents": self._settings.rag_reference_outline_selection_max_documents,
            "deadline_reserve_seconds": reserve,
            "added_count": 0,
            "sources": sources,
        }
        if origins is not None or len(state.reference_sources) < _REFERENCE_DIAGNOSTICS_SEARCHES:
            state.reference_sources.append(record)
        state.reference_checked_ids.update(anchor.chunk_id for anchor in anchors[:limit])
        # 起点ごとに対象の鍵を保存する。ラベルの表記違いを同じ対象としてまとめる。
        plans: list[tuple[RetrievedChunk, int, dict[str, object], list[tuple[str, ...]]]] = []
        targets: dict[tuple[str, ...], tuple[RetrievedChunk, ReferenceTarget]] = {}
        target_sources: dict[tuple[str, ...], list[str]] = {}
        discovered = 0
        resolution_errors = 0
        await self._prefetch_reference_documents(scope, state, anchors[:limit])
        for position, anchor in enumerate(anchors, start=1):
            if position > limit:
                stored = reference_targets(anchor.metadata)
                if stored and len(sources) < _REFERENCE_DIAGNOSTICS_LIMIT:
                    sources.append(
                        _reference_source_entry(anchor, position, scores, stored, "outside_sources")
                    )
                continue
            try:
                found = await self._anchor_reference_targets(scope, state, anchor)
                if anchor.chunk_id in state.graph_sources:
                    # 項を特定できない文書も、通常の一段の節の読取は残す。
                    found = [
                        item
                        for item in found
                        if item.kind == "document"
                        or (anchor.chunk_id, item.label) not in state.graph_resolved
                    ]
            except Exception as exc:  # noqa: BLE001 - この起点の未解決を記録して続ける。
                state.record_degraded("reference_resolve", exc)
                resolution_errors += 1
                failed: dict[str, object] = {
                    "chunk_id": anchor.chunk_id,
                    "fused_rank": position,
                    "outcome": "resolve_error",
                    "dependency_status": "unsatisfied",
                    "dependency_reasons": ["resolve_error"],
                }
                all_sources.append(failed)
                if len(sources) < _REFERENCE_DIAGNOSTICS_LIMIT:
                    sources.append(failed)
                continue
            entry = _reference_source_entry(anchor, position, scores, found, "none")
            if origins is not None:
                entry["anchor_origin"] = origins.get(anchor.chunk_id, "")
            all_sources.append(entry)
            if not found and anchor.chunk_id not in state.reference_deadline_sources:
                entry["outcome"] = "no_references"
                continue
            if len(sources) < _REFERENCE_DIAGNOSTICS_LIMIT:
                sources.append(entry)
            keys = []
            for target in found:
                discovered += 1
                key = _reference_target_cache_key(scope, anchor, target, request, question)
                if key not in keys:
                    keys.append(key)
                targets.setdefault(key, (anchor, target))
                target_sources.setdefault(key, []).append(anchor.chunk_id)
            plans.append((anchor, position, entry, keys))

        # 対象の確認と原文の読取。範囲と版は既存の読取関数で適用する。空の結果だけでは権限・範囲・
        # 未登録のどれが原因か断定しない。期限の残りが生成の予約より少なければ、新しい読取をしない
        # (既読の cache は使う)。
        # 文書全体への参照は、読む前に目次から章節を選ぶ(参照先が複数でも 1 回の呼び出し。#5263)。
        await self._plan_document_reads(
            scope,
            state,
            targets,
            request=request,
            question=question,
            target_budget=target_budget,
            reserve=reserve,
        )
        loaded: dict[tuple[str, ...], list[RetrievedChunk]] = {}
        statuses: dict[tuple[str, ...], str] = {}
        target_receipts: dict[tuple[str, ...], dict[str, object]] = {}
        read_count = cache_count = 0
        for key, (anchor, target) in targets.items():
            cached = key in state.reference_chunks
            if target.kind == "document" and (request is None or question is None):
                statuses[key] = "missing_search_input"
                chunks: list[RetrievedChunk] = []
            elif target.document_title is None and target.section_path is None:
                statuses[key] = "unresolved_section"
                chunks = []
            elif not cached and read_count >= target_budget:
                statuses[key] = "target_limit"
                chunks = []
            elif not cached and _reference_deadline_short(state, reserve):
                statuses[key] = "deadline"
                chunks = []
            else:
                if cached:
                    cache_count += 1
                else:
                    read_count += 1
                try:
                    chunks = await self._reference_target_chunks(
                        scope, state, anchor, target, request=request, question=question
                    )
                    loaded[key] = chunks
                    plan = state.reference_reads.get(key)
                    section_read = state.reference_section_reads.get(key)
                    statuses[key] = (
                        "available"
                        if chunks
                        # 文書全体への参照で読まなかった理由(目次から選べない・設定が無効。#5348)。
                        else plan.skip_reason
                        if plan is not None and plan.skip_reason
                        # 番号つきの参照の節が、子の節に縮めても入力の上限の 1/2 を超えた(#5817)。
                        else SKIP_SECTION_OVER_LIMIT
                        if section_read is not None and section_read.get("chunk_count")
                        else _reference_document_outcome(scope, state, anchor, target)
                    )
                except Exception as exc:  # noqa: BLE001 - この参照の未充足を記録して続ける。
                    state.record_degraded("reference_load", exc)
                    chunks = []
                    statuses[key] = "read_error"
            if receipt is not None:
                target_receipts[key] = {
                    "target": target.to_dict(),
                    "source_ids": list(dict.fromkeys(target_sources[key])),
                    "status": statuses[key],
                    "cache_reused": cached,
                    "read_chunk_ids": [chunk.chunk_id for chunk in chunks],
                    **(
                        {"document_read": state.reference_reads[key].receipt()}
                        if key in state.reference_reads
                        else {}
                    ),
                    **(
                        {"section_read": state.reference_section_reads[key]}
                        if key in state.reference_section_reads
                        else {}
                    ),
                }

        state.reference_read_targets += read_count
        # 範囲に無いファイル名の形の参照(#5208)は、検索範囲の文書を指していないので理由に数えない
        # (本文のファイル名らしい語で、同じ起点のほかの参照の補充を止めない)。受領記録には残す。
        ignored = {
            key
            for key, status in statuses.items()
            if status == "document_not_found"
            and is_file_name_reference(targets[key][1].document_title or "")
        }
        groups: list[ReferenceGroup] = []
        dependencies: dict[str, dict[str, tuple[RetrievedChunk, ReferenceTarget, tuple[str, ...]]]]
        dependencies = {}
        for anchor, position, entry, keys in plans:
            rows: dict[str, tuple[RetrievedChunk, ReferenceTarget, tuple[str, ...]]] = {}
            reasons = ["deadline"] if anchor.chunk_id in state.reference_deadline_sources else []
            for key in keys:
                if key in ignored:
                    continue
                if statuses[key] != "available":
                    reasons.append(statuses[key])
                    continue
                _, target = targets[key]
                for chunk in loaded[key]:
                    rows.setdefault(chunk.chunk_id, (chunk, target, key))
            entry["target_outcomes"] = [statuses[key] for key in keys]
            entry["dependency_reasons"] = list(dict.fromkeys(reasons))
            entry["dependency_chunk_ids"] = list(rows)
            dependencies[anchor.chunk_id] = rows
            groups.append(
                ReferenceGroup(
                    anchor.chunk_id, position, tuple(rows), unavailable=bool(reasons) and not rows
                )
            )
        selection = select_reference_chunks(groups, existing=existing)
        by_id = {anchor.chunk_id: (anchor, position, entry) for anchor, position, entry, _ in plans}
        owners: dict[str, str] = {}
        for source_id in selection.sources:
            for chunk_id in dependencies[source_id]:
                owners.setdefault(chunk_id, source_id)
        fresh = [dependencies[owners[chunk_id]][chunk_id][0] for chunk_id in selection.chunk_ids]
        relevance, ranking = await self._reference_relevance(request, state, fresh, reserve)
        order = relevance_order(selection.chunk_ids, relevance)
        added: dict[str, list[RetrievedChunk]] = {}
        emitted: set[str] = set()
        target_ranks: dict[tuple[str, ...], int] = {}
        added_receipts: list[dict[str, object]] = []
        for relevance_rank, chunk_id in enumerate(order, start=1):
            source_id = owners[chunk_id]
            chunk, target, key = dependencies[source_id][chunk_id]
            _, position, _ = by_id[source_id]
            emitted.add(chunk_id)
            target_ranks[key] = target_ranks.get(key, 0) + 1
            score = relevance.get(chunk_id)
            marked = state.chunks.get(chunk_id, chunk)
            metadata = {
                **marked.metadata,
                REFERENCE_FROM_KEY: source_id,
                "reference_from_chunk_ids": [
                    candidate
                    for candidate in selection.sources
                    if chunk_id in dependencies[candidate]
                ],
                REFERENCE_LABEL_KEY: target.label,
                **({REFERENCE_RANK_KEY: target_ranks[key]} if target.kind == "document" else {}),
            }
            metadata.pop(REFERENCE_SCORE_KEY, None)
            if score is not None:
                metadata[REFERENCE_SCORE_KEY] = score
            marked = marked.model_copy(update={"metadata": metadata})
            state.chunks[chunk_id] = marked
            added.setdefault(source_id, []).append(marked)
            detail: dict[str, object] = {
                "chunk_id": chunk_id,
                "document_id": chunk.document_id,
                "from_chunk_id": source_id,
                "from_fused_rank": position,
                "label": target.label,
                "kind": target.kind,
                "document_title": target.document_title,
                "section_path": str(chunk.metadata.get("section_path") or ""),
                "resolved_at": "query" if source_id in state.query_reference_targets else "ingest",
                "anchor_origin": (
                    REFERENCE_ANCHOR_SEARCH_CANDIDATE
                    if origins is None
                    else origins.get(source_id, "")
                ),
                "relevance_rank": relevance_rank,
                **({"relevance_score": round(score, 6)} if score is not None else {}),
            }
            state.reference_expansions.setdefault(chunk_id, detail)
            added_receipts.append(detail)
        protected = existing | set(selection.sources)
        for chunk_id in protected:
            source_ids = [
                source
                for source in selection.sources
                if source != chunk_id and chunk_id in dependencies[source]
            ]
            if not source_ids or chunk_id not in state.chunks:
                continue
            current = state.chunks[chunk_id]
            kept: dict[str, Any] = dict(current.metadata)
            kept.pop(REFERENCE_FROM_KEY, None)
            kept["reference_from_chunk_ids"] = source_ids
            state.chunks[chunk_id] = current.model_copy(update={"metadata": kept})
        for source_id, outcome in selection.outcomes.items():
            _, _, entry = by_id[source_id]
            entry["outcome"] = (
                "added" if source_id in added else "none" if outcome == "selected" else outcome
            )
            if outcome == "selected":
                # 一部の参照先を読めなくても、読めた参照先は足す(すべてか無しかにしない。#5243)。
                entry["dependency_status"] = (
                    "partial" if entry.get("dependency_reasons") else "satisfied"
                )
            else:
                entry["dependency_status"] = (
                    "not_expanded" if outcome == "referenced" else "unsatisfied"
                )
            entry["selected_dependency_chunk_ids"] = [
                chunk_id
                for chunk_id in dependencies[source_id]
                if chunk_id in emitted or chunk_id in protected
            ]
        for key, item in target_receipts.items():
            item["added_chunk_ids"] = [
                chunk_id for chunk_id in order if dependencies[owners[chunk_id]][chunk_id][2] == key
            ]
        record.update(
            {
                "discovered_targets": discovered,
                "unique_targets": len(targets),
                "duplicate_targets": discovered - len(targets),
                "checked_targets": len(loaded),
                "read_targets": read_count,
                "reused_targets": cache_count,
                "unread_targets": sum(
                    status
                    in {"target_limit", "deadline", "missing_search_input", "unresolved_section"}
                    for status in statuses.values()
                ),
                "failed_targets": sum(status == "read_error" for status in statuses.values()),
                "resolution_errors": resolution_errors,
                "read_chunk_count": len(
                    {chunk.chunk_id for chunks in loaded.values() for chunk in chunks}
                ),
                "added_count": len(emitted),
                # 文書全体への参照の読み方(目次から選んだ章節 / 読まなかった理由。#5263・#5348)。
                "document_reads": [
                    {
                        "label": targets[key][1].label,
                        **state.reference_reads[key].receipt(),
                    }
                    for key in targets
                    if key in state.reference_reads
                ][:_REFERENCE_DIAGNOSTICS_LIMIT],
                # 番号つきの参照の参照先の節の読み方(節の全体 / 子の節に縮めた / 上限を超えて
                # 読まなかった節。#5817)。
                "section_reads": [
                    {
                        "label": targets[key][1].label,
                        **state.reference_section_reads[key],
                    }
                    for key in targets
                    if key in state.reference_section_reads
                ][:_REFERENCE_DIAGNOSTICS_LIMIT],
                "section_selections": state.reference_section_selections[
                    -_REFERENCE_DIAGNOSTICS_SEARCHES:
                ],
                # 足した chunk の並べ方(rerank / rerank_disabled / rerank_failed / deadline /
                # none)と、関連度の順の上位(回答の生成はこの順で予算に入れる)。
                "ranking": ranking,
                "added_chunks": added_receipts[:_REFERENCE_DIAGNOSTICS_LIMIT],
                "unsatisfied_sources": sum(
                    entry.get("dependency_status") == "unsatisfied" for entry in all_sources
                ),
                "partial_sources": sum(
                    entry.get("dependency_status") == "partial" for entry in all_sources
                ),
                "stop_reasons": list(
                    dict.fromkeys(
                        [
                            *(
                                "target_read_limit"
                                for status in statuses.values()
                                if status == "target_limit"
                            ),
                            *(
                                "deadline"
                                for status in [*statuses.values(), ranking]
                                if status == "deadline"
                            ),
                            *(
                                "deadline"
                                for anchor, *_ in plans
                                if anchor.chunk_id in state.reference_deadline_sources
                            ),
                            *("resolution_error" for _ in range(resolution_errors)),
                            *(
                                status
                                for key, status in statuses.items()
                                if key not in ignored
                                and status
                                in {
                                    "read_error",
                                    "no_available_content",
                                    "missing_search_input",
                                    "unresolved_section",
                                    "document_not_found",
                                    "document_ambiguous",
                                    "document_version_unconfirmed",
                                }
                            ),
                        ]
                    )
                )
                or ["declared_source_range_complete"],
            }
        )
        if receipt is not None:
            receipt.update(
                {
                    **record,
                    "sources": all_sources,
                    "targets": list(target_receipts.values()),
                    "added_chunks": added_receipts,
                }
            )
        return added

    async def _reference_relevance(
        self,
        request: SearchRequest,
        state: _SearchState,
        chunks: Sequence[RetrievedChunk],
        reserve: float,
    ) -> tuple[dict[str, float], str]:
        """足す参照先の chunk の、原質問との rerank の点数(chunk_id ごと)と並べ方(#5243)。

        検索と同じ OCI Generative AI の rerank を 1 回だけ呼ぶ(参照先ごとに呼ばない)。点数は
        1 回の回答の中で cache する。rerank が無効・失敗・期限の残りが予約より少ないときは点数を
        付けず、読んだ順のまま足す(足す chunk は減らさない)。
        """
        if not chunks:
            return {}, "none"
        if not self._settings.rag_rerank_enabled:
            return {}, "rerank_disabled"
        cache = state.reference_scores
        pending = [chunk for chunk in chunks if (request.query, chunk.chunk_id) not in cache]
        if pending and _reference_deadline_short(state, reserve):
            return {
                chunk.chunk_id: cache[(request.query, chunk.chunk_id)]
                for chunk in chunks
                if (request.query, chunk.chunk_id) in cache
            }, "deadline"
        if pending:
            try:
                ranked = await self._genai.rerank(
                    request.query,
                    [_reference_rerank_document(chunk) for chunk in pending],
                    len(pending),
                )
            except Exception as exc:  # noqa: BLE001 - 並べ替えは補助。読んだ順のまま足す。
                logger.warning("reference rerank failed", exc_info=True)
                state.record_degraded("reference_rerank", exc)
                return {
                    chunk.chunk_id: cache[(request.query, chunk.chunk_id)]
                    for chunk in chunks
                    if (request.query, chunk.chunk_id) in cache
                }, "rerank_failed"
            for index, score in ranked:
                if 0 <= index < len(pending) and score is not None and math.isfinite(score):
                    cache[(request.query, pending[index].chunk_id)] = float(score)
        return {
            chunk.chunk_id: cache[(request.query, chunk.chunk_id)]
            for chunk in chunks
            if (request.query, chunk.chunk_id) in cache
        }, "rerank"

    async def _context_reference_expansion(
        self,
        request: SearchRequest,
        state: _SearchState,
        seeds: Mapping[str, str],
        present: Collection[str],
    ) -> list[Any]:
        """章節の拡張・親の読取で回答の文脈に入った chunk を起点に、参照先を読む(#5315)。

        ``seeds`` は起点にする chunk の ID と由来(文脈の順)、``present`` は回答の文脈にある chunk の
        ID(参照先として足さない)。検索の段の参照の展開(``_reference_expansion``)と同じ規則で、
        深さは 1: 検索の段で起点として調べた chunk・参照先として足した chunk・参照先の文書の
        chunk は起点にしない。独立に読む参照先の数は検索の段と合わせて
        ``rag_reference_expansion_max_targets`` まで、読取は回答の期限の残りが生成の予約より
        少なければ止める。検索の段で参照を辿らなかった回答(無効・頁に絞った検索・呼び出し元の
        範囲)では辿らない。起点の記録の ``fused_rank`` は文脈の中の順。返すのは足した参照先の
        chunk(child と親)。
        """
        if not self._settings.rag_reference_expansion_enabled or not state.reference_checked_ids:
            return []
        referenced_documents = {
            str(detail.get("document_id") or "") for detail in state.reference_expansions.values()
        }
        anchors = [
            state.chunks[chunk_id]
            for chunk_id in seeds
            if chunk_id in state.chunks
            and chunk_id not in state.reference_checked_ids
            and chunk_id not in state.reference_expansions
            and state.chunks[chunk_id].document_id not in referenced_documents
            and not is_derived_chunk(state.chunks[chunk_id])
        ]
        if not anchors:
            return []
        with (
            db_call_label("reference"),
            _timed(state.expansion_seconds, REFERENCE_EXPANSION_DIAGNOSTICS),
        ):
            references = await self._reference_expansion(
                request,
                state,
                anchors,
                existing={*present, *seeds},
                question=state.reference_question,
                target_budget=max(
                    0,
                    self._settings.rag_reference_expansion_max_targets
                    - state.reference_read_targets,
                ),
                origins=seeds,
            )
        chunks = list(
            {chunk.chunk_id: chunk for rows in references.values() for chunk in rows}.values()
        )
        if not chunks:
            return []
        if self._attach_images:
            await self._materialize_images(chunks, state)
        children = []
        for chunk in chunks:
            child = _stored_child(
                state.chunks.get(chunk.chunk_id, chunk),
                rrf_score=0.0,
                retrieval_channels=state.retrieval_channels.get(chunk.chunk_id),
            )
            child.metadata["retrieval_admission_stage"] = "reference"
            children.append(child)
        return [*children, *_stored_parents(children, state)]

    async def _prefetch_reference_documents(
        self, scope: dict[str, str], state: _SearchState, anchors: Sequence[RetrievedChunk]
    ) -> None:
        """起点の候補が参照する他の文書の文書名を、まとめて 1 回で照合しておく(#2137)。

        文書名の照合は範囲の chunk を全件読むため、文書名ごとに読むと参照の多い検索で遅くなる
        (文書名 10 件で 10 回)。取込で解決した参照先(と本文の文書名だけの参照)の文書名を先に
        集め、``retrieval_reference_documents_many`` の 1 回の読み取りで照合して
        ``state.reference_document_rows`` に置く。取込で解決していない候補の参照先(#1382)は
        辿るときに 1 つずつ照合する。読めなければ辿るときに 1 つずつ照合する(回答は続ける)。
        """
        scope_key = json.dumps(scope, ensure_ascii=False, sort_keys=True)
        keys: list[str] = []
        for anchor in anchors:
            if REFERENCE_TARGETS_KEY not in anchor.metadata:
                continue
            stored = reference_targets(anchor.metadata)
            for target in [*stored, *_document_name_targets(anchor, stored)]:
                key = title_key(target.document_title or "")
                cache_key = (scope_key, key)
                if (
                    len(key) >= 2
                    and key not in keys
                    and cache_key not in state.reference_documents
                    and cache_key not in state.reference_document_rows
                ):
                    keys.append(key)
        if not keys:
            return
        try:
            found = await self._oracle.retrieval_reference_documents_many(
                scope, titles=keys, limit=_REFERENCE_DOCUMENT_CANDIDATES
            )
        except Exception as exc:  # noqa: BLE001 - 参照先は補助。辿るときに 1 つずつ照合する。
            logger.warning("reference document prefetch failed", exc_info=True)
            state.record_degraded("reference_prefetch", exc)
            return
        for key in keys:
            state.reference_document_rows[(scope_key, key)] = found.get(key, [])

    async def _reference_declarations(
        self, scope: dict[str, str], state: _SearchState, anchor: RetrievedChunk
    ) -> list[RetrievedChunk]:
        version = str(anchor.metadata.get("chunk_set_id") or "")
        if not version:
            return []
        key = (json.dumps(scope, sort_keys=True), anchor.document_id, version)
        if key not in state.reference_declarations:
            if _reference_deadline_short(
                state, _reference_generation_reserve_seconds(self._settings)
            ):
                state.reference_deadline_sources.add(anchor.chunk_id)
                return []
            state.reference_declarations[key] = await self._oracle.retrieval_alias_declarations(
                scope, document_id=anchor.document_id, chunk_set_id=version
            )
        return state.reference_declarations[key]

    async def _bind_declared_targets(
        self,
        scope: dict[str, str],
        state: _SearchState,
        anchor: RetrievedChunk,
        targets: list[ReferenceTarget],
    ) -> list[ReferenceTarget]:
        if not any(t.declared_alias for t in targets):
            return targets
        from app.rag.reference_graph import bind_marked

        rows = await self._reference_declarations(scope, state, anchor)
        return bind_marked(anchor, targets, rows)

    async def _anchor_reference_targets(
        self, scope: dict[str, str], state: _SearchState, anchor: RetrievedChunk
    ) -> list[ReferenceTarget]:
        """候補の chunk の参照先。取込で解決した参照先が無ければ本文から抜き出して解決する(#1382)。

        取込は参照の表記のある chunk に ``reference_targets_json`` を残す(参照が自分の節だけでも
        空の列)。印の無い chunk(抽出を広げる前に取り込んだ chunk)は、本文に参照の表記が
        あるときだけ、その文書の同じ版(chunk_set)の見出しの列を検索と同じ範囲(KB・権限・
        有効な chunk_set)で 1 回読み、取込と同じ規則で決める(略称の展開も取込と同じ関数。#5311)。
        印のある chunk でも、本文の文書名だけの参照(#1400)が印に無ければ足す(#1400 より前の取込)。
        """
        metadata = anchor.metadata
        if REFERENCE_TARGETS_KEY in metadata and (
            metadata.get(REFERENCE_RESOLUTION_VERSION_KEY) == REFERENCE_RESOLUTION_VERSION
            or (
                metadata.get(REFERENCE_RESOLUTION_VERSION_KEY) == "unique-v3"
                and not may_have_article_alias(anchor.text)
            )
        ):
            stored = await self._bind_declared_targets(
                scope, state, anchor, reference_targets(metadata)
            )
            extra = _document_name_targets(anchor, stored)
            if extra:
                # 本文から足した参照がある起点(診断の resolved_at は query)。
                state.query_reference_targets[anchor.chunk_id] = [*stored, *extra]
            return [*stored, *extra]
        if anchor.chunk_id in state.query_reference_targets:
            return state.query_reference_targets[anchor.chunk_id]
        specs = [] if is_derived_chunk(anchor) else extract_references(anchor.text)
        # 古い版では番号が自分の節に当たると、取込で参照自体が消えていることがある。
        if any(spec.kind == "article" for spec in specs) and may_have_article_alias(anchor.text):
            from app.rag.reference_graph import MAX_DECLARATIONS, visible_declarations

            rows = await self._reference_declarations(scope, state, anchor)
            aliases = visible_declarations(anchor, rows)
            # 章節・ページなどの条件は同じ版の中で宣言行だけを隠し得る。
            partial = (
                len(rows) > MAX_DECLARATIONS
                or _reference_deadline_short(
                    state, _reference_generation_reserve_seconds(self._settings)
                )
                or not metadata.get("chunk_set_id")
                or not scope.keys().isdisjoint(
                    {
                        "chunk_set_id",
                        "section_path",
                        "section_title",
                        "source_acl",
                        "content_kind",
                        "content_kinds",
                        "document_version",
                        "page_number_min",
                        "page_number_max",
                        PAGE_RANGES_FILTER_KEY,
                    }
                )
            )
            if aliases or partial:
                specs = extract_references(anchor.text, aliases=frozenset(aliases), partial=partial)
        elif not specs and not is_derived_chunk(anchor):
            # 旧記録の解決先は信用せず、元の参照表記から現在の同版・同範囲で再検証する。
            specs = [target.spec for target in reference_targets(metadata)]
        targets: list[ReferenceTarget] = []
        if specs:
            file_name = anchor.file_name or ""
            # 略称の参照は、同じ文書かを決める前に取込と同じ規則で本体の文書名にする(#5311)。
            specs = expand_abbreviation_specs(specs, citing_document_title([anchor], file_name))
            chunk_set_id = str(metadata.get("chunk_set_id") or "")
            key = (anchor.document_id, chunk_set_id)
            same_document = any(
                not spec.declared_alias
                and (not spec.document_title or same_document_title(spec.document_title, file_name))
                for spec in specs
            )
            index = state.reference_section_indexes.get(key) if same_document else None
            if (
                same_document
                and index is None
                and _reference_deadline_short(
                    state, _reference_generation_reserve_seconds(self._settings)
                )
            ):
                state.reference_deadline_sources.add(anchor.chunk_id)
            elif same_document and index is None:
                filters = {**scope, "document_id": anchor.document_id}
                if chunk_set_id:
                    filters["chunk_set_id"] = chunk_set_id
                sections = await self._oracle.retrieval_section_paths(filters)
                index = SectionIndex(path for _name, path, _count in sections)
                state.reference_section_indexes[key] = index
            targets = resolve_reference_specs(
                specs,
                # 他の文書への参照だけなら、この文書の見出しは読まない(参照先は検索範囲から探す)。
                index if index is not None else SectionIndex(()),
                citing_path=split_section_path(metadata.get("section_path")),
                document_title=file_name,
            )
        targets = await self._bind_declared_targets(scope, state, anchor, targets)
        state.query_reference_targets[anchor.chunk_id] = targets
        return targets

    async def _reference_target_chunks(
        self,
        scope: dict[str, str],
        state: _SearchState,
        anchor: RetrievedChunk,
        target: ReferenceTarget,
        *,
        request: SearchRequest | None = None,
        question: tuple[str, list[float]] | None = None,
    ) -> list[RetrievedChunk]:
        """参照先の節の chunk(読み順)。同じ文書は参照元と同じ版(chunk_set)から読む。

        番号つきの参照は番号で定位した節を、節の大きさで読む(#5817。``_fit_reference_section``。
        回答のモデルの入力の上限の 1/2 以下なら全体、超えれば子の節に縮める)。文書全体への参照
        (文書名だけ。#1400)は、目次から選んだ章節だけ(#5263・#5348)。
        """
        key = _reference_target_cache_key(scope, anchor, target, request, question)
        if target.document_title is None:
            if target.section_path is None:
                return []
            chunk_set_id = str(anchor.metadata.get("chunk_set_id") or "")
            if key not in state.reference_chunks:
                rows = await self._oracle.retrieval_reference_chunks(
                    scope,
                    document_id=anchor.document_id,
                    section_path=target.section_path,
                    chunk_set_id=chunk_set_id or None,
                    limit=None,
                )
                # 参照先の節の要約・項目の値(派生の chunk)は原文ではないので足さない(#2641)。
                state.reference_chunks[key] = self._fit_reference_section(
                    state,
                    key,
                    target.section_path,
                    [
                        row
                        for row in original_chunks(rows)
                        if section_path_within(
                            row.metadata.get("section_path"), target.section_path
                        )
                    ],
                )
            return state.reference_chunks[key]
        if target.kind == "document":
            if request is None or question is None:
                return []
            if key not in state.reference_chunks:
                state.reference_chunks[key] = await self._document_reference_chunks(
                    scope, state, anchor, target, key=key
                )
            return state.reference_chunks[key]
        if key not in state.reference_chunks:
            state.reference_chunks[key] = await self._other_document_reference_chunks(
                scope, state, anchor, target, key=key
            )
        return state.reference_chunks[key]

    def _fit_reference_section(
        self,
        state: _SearchState,
        key: tuple[str, ...],
        section_path: str,
        rows: Sequence[RetrievedChunk],
    ) -> list[RetrievedChunk]:
        """番号つきの参照の参照先の節(``rows`` は節とその下の節の原文の chunk。読み順)を、
        節の大きさで読む(#5817)。

        節の文字数(1 文字 = 1 token)が回答のモデルの入力の上限の 1/2(``_outline_limit_chars``。
        目次から選んだ章節と同じ値)以下なら節の全体を読み、超えれば子の節に縮める(子も超えれば
        さらに下へ。``fit_reference_section``)。子の節を持たずに超える節は読まず、読み方を
        ``state.reference_section_reads`` に残す(回答の診断の ``section_reads``)。1 回の生成に
        入らない分は分割読取が読む。
        """
        from app.rag.reference_sections import fit_reference_section

        limit = self._outline_limit_chars()
        result = fit_reference_section(
            split_section_path(section_path),
            [(split_section_path(row.metadata.get("section_path")), len(row.text)) for row in rows],
            limit,
        )
        kept = [rows[index] for index in result.indexes]
        state.reference_section_reads[key] = {
            "section_path": section_path,
            "limit_chars": limit,
            "chars": result.chars,
            "chunk_count": len(rows),
            "read_chunk_count": len(kept),
            "read_chars": sum(len(row.text) for row in kept),
            "shrunk_sections": result.fitted.shrunk[:_REFERENCE_DIAGNOSTICS_LIMIT],
            "unread_sections": result.fitted.unread[:_REFERENCE_DIAGNOSTICS_LIMIT],
        }
        return kept

    async def _other_document_reference_chunks(
        self,
        scope: dict[str, str],
        state: _SearchState,
        anchor: RetrievedChunk,
        target: ReferenceTarget,
        *,
        key: tuple[str, ...],
    ) -> list[RetrievedChunk]:
        """他の文書への参照を検索範囲の文書から解決し、参照先の節の chunk を返す(#1280)。

        文書名・タイトルが合う文書(``_reference_documents``)のうち、当たり方の確かなもの、名前の
        短いものを選ぶ。節は、その文書の見出しの列から取込時と同じ規則で決める。版は 1 つの
        chunk_set にそろえる。
        """
        document_id = await self._referenced_document_id(scope, state, anchor, target)
        if document_id is None:
            return []
        sections = await self._oracle.retrieval_section_paths({**scope, "document_id": document_id})
        section_path = SectionIndex(path for _name, path, _count in sections).resolve(target.spec)
        if section_path is None:
            return []
        rows = await self._oracle.retrieval_reference_chunks(
            scope, document_id=document_id, section_path=section_path, limit=None
        )
        rows = [
            row
            for row in original_chunks(rows)
            if section_path_within(row.metadata.get("section_path"), section_path)
        ]
        if not rows:
            return []
        from app.rag.reference_resolution import ReferenceDocument, resolve_scoped_reference

        versions = {str(row.metadata.get("chunk_set_id") or "") for row in rows}
        candidates = tuple(
            ReferenceDocument(
                document_id,
                version or None,
                target.document_title or "",
                tuple(path for _name, path, _count in sections),
            )
            for version in versions
        )
        source = ReferenceDocument(
            anchor.document_id,
            str(anchor.metadata.get("chunk_set_id") or "") or None,
            anchor.file_name or "",
            (),
        )
        resolved = resolve_scoped_reference(
            target.spec,
            source=source,
            citing_path=str(anchor.metadata.get("section_path") or ""),
            documents=candidates,
        )
        if resolved.target is None:
            return []
        # 参照先の節は、決めた版の中で節の大きさで読む(#5817)。
        return self._fit_reference_section(
            state,
            key,
            section_path,
            [
                row
                for row in rows
                if row.metadata.get("chunk_set_id") == resolved.target.chunk_set_id
            ],
        )

    async def _referenced_document_id(
        self,
        scope: dict[str, str],
        state: _SearchState,
        anchor: RetrievedChunk,
        target: ReferenceTarget,
    ) -> str | None:
        """範囲内で唯一に特定できる文書だけを返す。並び順で曖昧さを隠さない。"""
        documents = await self._reference_documents(scope, state, target.document_title or "")
        identifiers = {
            document_id
            for document_id, _name in documents
            if document_id != anchor.document_id
            and (not scope.get("document_id") or document_id == scope["document_id"])
        }
        scope_key = json.dumps(scope, ensure_ascii=False, sort_keys=True)
        outcome_key = (scope_key, anchor.document_id, target.document_title or "")
        if len(identifiers) != 1:
            state.reference_document_outcomes[outcome_key] = (
                "document_ambiguous" if identifiers else "document_not_found"
            )
            return None
        document_id = next(iter(identifiers))
        key = (scope_key, document_id)
        if key not in state.reference_versions:
            state.reference_versions[key] = await self._oracle.retrieval_reference_versions(
                scope, document_id
            )
        versions = state.reference_versions[key]
        if len(versions) == 1 and versions[0]:
            return document_id
        state.reference_document_outcomes[outcome_key] = "document_version_unconfirmed"
        return None

    async def _reference_documents(
        self, scope: dict[str, str], state: _SearchState, title: str
    ) -> list[tuple[str, str]]:
        """参照の文書名に合う、検索範囲の文書の (id, 文書名)。確かな当たり方、名前の短い順(#1400)。

        文書名(ファイル名)と文書のタイトル(番号の無い先頭の見出し)、それらの別名(年度・版・
        括弧書きを外した形)と照合する(``document_reference_rank``。NFKC。拡張子つきのファイル名の形は
        ファイル名の完全一致だけ。#5208)。範囲は検索と同じ
        (KB・利用者の権限・有効な chunk_set・旧版は既定で除く)。1 回の回答の中では cache する。
        """
        key = title_key(title)
        scope_key = json.dumps(scope, ensure_ascii=False, sort_keys=True)
        cache_key = (scope_key, key)
        # ファイル名の形の参照は照合の規則が違うので、同じ比較形の文書名と結果を分ける(#5208)。
        documents_key = (scope_key, f"file:{title}") if is_file_name_reference(title) else cache_key
        if documents_key in state.reference_documents:
            return state.reference_documents[documents_key]
        documents: list[tuple[str, str]] = []
        if len(key) >= 2:
            rows = state.reference_document_rows.get(cache_key)
            if rows is None:
                rows = await self._oracle.retrieval_reference_documents(
                    scope, title=key, limit=_REFERENCE_DOCUMENT_CANDIDATES
                )
            ranked = sorted(
                (match, len(file_name), document_id, file_name)
                for document_id, file_name, headings in rows
                if (match := document_reference_rank(title, file_name, headings)) is not None
            )
            # 一致の強さで絞るが、同順位を名前の長さ・文書順で一つに決めない。
            documents = [
                (document_id, file_name)
                for match, _length, document_id, file_name in ranked
                if match == ranked[0][0]
            ]
        state.reference_documents[documents_key] = documents
        return documents

    async def _document_reference_chunks(
        self,
        scope: dict[str, str],
        state: _SearchState,
        anchor: RetrievedChunk,
        target: ReferenceTarget,
        *,
        key: tuple[str, ...],
    ) -> list[RetrievedChunk]:
        """文書名だけの参照(#1400)の参照先の文書の、目次から選んだ章節の chunk(#5263)。

        参照先の文書は検索範囲の中から文書名・タイトルで決める(参照元の文書は除く)。読む前に
        ``_plan_document_reads`` が目次から選んだ章節だけを章節の中の順に読む(``read_section``。
        範囲は検索と同じ。版は 1 つの chunk_set にそろえる)。選んだ章節が無い・読めない・目次から
        選ぶ設定が無効のときは何も読まず、理由を計画に残す(#5348。文書の中の検索はしない)。
        原質問との rerank は、足す参照先の chunk をまとめて ``_reference_relevance`` で 1 回だけ
        行う(#5243)。
        """
        from app.rag.reference_sections import (
            READ_MODE_SECTIONS,
            SKIP_NOT_PLANNED,
            SKIP_OUTLINE_SELECTION_DISABLED,
            SKIP_SECTIONS_EMPTY,
            DocumentReadPlan,
        )

        document_id = await self._referenced_document_id(scope, state, anchor, target)
        if document_id is None:
            return []
        version = state.reference_versions[
            (json.dumps(scope, ensure_ascii=False, sort_keys=True), document_id)
        ][0]
        plan = state.reference_reads.get(key)
        if plan is None:
            plan = DocumentReadPlan(document_id, version, target.document_title or "")
            plan.skip(
                SKIP_NOT_PLANNED
                if self._settings.rag_reference_outline_selection_enabled
                else SKIP_OUTLINE_SELECTION_DISABLED
            )
            state.reference_reads[key] = plan
        if not plan.selected:
            return []
        rows = await self._read_reference_sections(scope, state, plan)
        if not rows:
            plan.skip(SKIP_SECTIONS_EMPTY)
            return []
        plan.mode = READ_MODE_SECTIONS
        plan.read_chunk_count = len(rows)
        return rows

    async def _read_reference_sections(
        self, scope: dict[str, str], state: _SearchState, plan: Any
    ) -> list[RetrievedChunk]:
        """目次から選んだ章節を、章節の中の順に読む(``rag_read_section`` と同じ読取。#5263)。

        範囲は参照先を読む範囲(``_reference_scope``)。選んだ章節(入力の上限の 1/2 に縮めた後。
        #5816)はそれぞれ全体を読み、章節の数・chunk の数では切らない(1 回の生成に入らない分は
        分割読取が読む)。章節が重なる chunk は 1 回だけ。読めない章節は記録して次の章節へ進む。
        """
        from app.rag.section_map_service import read_section

        rows: list[RetrievedChunk] = []
        seen: set[str] = set()
        for section_id in plan.selected:
            try:
                text = await read_section(
                    plan.document_id,
                    section_id,
                    chunk_set_id=plan.chunk_set_id,
                    filters=scope,
                    oracle=self._oracle,
                )
            except Exception as exc:  # noqa: BLE001 - この章節を読まずに続ける。
                state.record_degraded("reference_section_read", exc)
                continue
            for chunk in original_chunks(row.chunk for row in text.chunks):
                if chunk.chunk_id not in seen:
                    seen.add(chunk.chunk_id)
                    rows.append(chunk)
        return rows

    async def _plan_document_reads(
        self,
        scope: dict[str, str],
        state: _SearchState,
        targets: Mapping[tuple[str, ...], tuple[RetrievedChunk, ReferenceTarget]],
        *,
        request: SearchRequest | None,
        question: tuple[str, list[float]] | None,
        target_budget: int,
        reserve: float,
    ) -> None:
        """文書全体への参照の参照先の読み方を、読む前にまとめて決める(#5263)。

        参照先の文書の章節の目次(``rag_outline`` の compact と同じ目録)を作り、回答のモデルに
        1 回だけ渡して(参照先が複数でもまとめる)、質問に要る章節を選ばせる。目次が無い・読めない、
        選択が失敗した・何も選ばない、返った ID がすべて目次に無い参照先は読まない
        (理由を ``state.reference_reads`` の計画に残す。#5348)。回答の期限の残りが生成の予約より
        少なければ計画しない(読取も同じ判定で止まる。#5252)。
        目次を渡す参照先の文書は ``rag_reference_outline_selection_max_documents`` まで(#5817)。
        ``targets`` は根拠の並び(rerank の後の起点の順)なので、先に出てくる参照先の文書から採り、
        超えた文書の参照先は目次を渡さず ``outline_document_limit`` を計画に残す(1 回の回答の中で
        数える。交差参照の安全の上限 ``target_budget`` は別)。
        """
        from app.rag.reference_sections import (
            DOCUMENT_NO_OUTLINE,
            DOCUMENT_OUTLINE_ERROR,
            SKIP_OUTLINE_DOCUMENT_LIMIT,
            DocumentReadPlan,
        )
        from app.rag.section_chunk_map import ROOT_SECTION_ID
        from app.rag.section_map_service import section_outline

        if (
            not self._settings.rag_reference_outline_selection_enabled
            or request is None
            or question is None
        ):
            return
        pending = [
            (key, anchor, target)
            for key, (anchor, target) in targets.items()
            if target.kind == "document"
            and target.document_title is not None
            and key not in state.reference_chunks
            and key not in state.reference_reads
        ][: max(0, target_budget)]
        if not pending or _reference_deadline_short(state, reserve):
            return
        scope_key = json.dumps(scope, ensure_ascii=False, sort_keys=True)
        selectable: list[tuple[tuple[str, ...], Any, Any]] = []
        for key, anchor, target in pending:
            document_id = await self._referenced_document_id(scope, state, anchor, target)
            if document_id is None:
                continue
            version = state.reference_versions[(scope_key, document_id)][0]
            plan = DocumentReadPlan(document_id, version, target.document_title or "")
            state.reference_reads[key] = plan
            outlined = state.reference_outline_documents
            if (document_id, version) not in outlined:
                if len(outlined) >= self._settings.rag_reference_outline_selection_max_documents:
                    plan.skip(SKIP_OUTLINE_DOCUMENT_LIMIT)
                    continue
                outlined.append((document_id, version))
            try:
                outline = await section_outline(
                    document_id, chunk_set_id=version, oracle=self._oracle
                )
            except Exception as exc:  # noqa: BLE001 - この参照先は読まない。
                state.record_degraded("reference_outline", exc)
                plan.skip(DOCUMENT_OUTLINE_ERROR)
                continue
            nodes = [
                node
                for node in (outline.sections if outline is not None else [])
                if node.section_id != ROOT_SECTION_ID and node.chunk_count > 0
            ]
            if outline is None or not nodes:
                plan.skip(DOCUMENT_NO_OUTLINE)
                continue
            plan.document_name = outline.chunk_set.file_name or plan.document_name
            plan.set_outline(nodes)
            selectable.append((key, plan, outline))
        if selectable:
            await self._select_reference_sections(request, state, selectable, reserve)

    async def _select_reference_sections(
        self,
        request: SearchRequest,
        state: _SearchState,
        selectable: Sequence[tuple[tuple[str, ...], Any, Any]],
        reserve: float,
    ) -> None:
        """回答のモデルに目次を渡して読む章節を選ばせ、目次にある ID だけを計画に入れる(#5263)。

        目次の字数と選んだ章節の読み方は、起点の文書の目次の選択と同じ(#5816。``_outline_limit_chars``)。
        """
        from app.rag.reference_sections import (
            REFERENCE_SECTION_PROMPT,
            SKIP_NO_SELECTION,
            SKIP_SECTIONS_OVER_LIMIT,
            SKIP_SELECTION_ERROR,
            SKIP_UNKNOWN_IDS,
            fit_selected_sections,
            without_descendants,
        )

        plans = [plan for _key, plan, _outline in selectable]
        limit = self._outline_limit_chars()
        lines, omitted = await self._outline_catalog(
            [(plan, outline) for _key, plan, outline in selectable], limit
        )
        call: dict[str, object] = {}
        state.reference_section_selections.append(call)
        result = await self._choose_sections(
            request,
            state,
            plans,
            lines,
            omitted,
            call=call,
            prompt=REFERENCE_SECTION_PROMPT,
            schema_name="reference_sections",
            reserve=reserve,
        )
        if isinstance(result, BaseException):
            state.record_degraded("reference_section_select", result)
            for plan in plans:
                plan.skip(SKIP_SELECTION_ERROR)
            return
        for index, plan in enumerate(plans):
            chosen = result.selected.get(index, [])
            fitted = fit_selected_sections(
                plan.outline_sections, without_descendants(plan.outline_sections, chosen), limit
            )
            plan.shrunk, plan.unread = fitted.shrunk, fitted.unread
            if fitted.section_ids:
                plan.selected = fitted.section_ids
            elif chosen:
                plan.skip(SKIP_SECTIONS_OVER_LIMIT)
            elif result.returned and not result.selected:
                plan.skip(SKIP_UNKNOWN_IDS)
            else:
                plan.skip(SKIP_NO_SELECTION)

    def _wiki_retriever(self) -> Any:
        from app.rag.wiki_retrieval import WikiRetriever

        return WikiRetriever(self._settings, self._oracle, self._genai)

    async def _wiki_sources(self, request: SearchRequest, state: _SearchState) -> list[Any]:
        """Wiki の検索の経路の原文(#4941)。

        失敗・時間切れは記録して空で続ける(通常検索は止めない)。
        """
        deadline = state.deadline
        left = deadline.remaining() if deadline is not None else None
        timeout = (
            None if left is None else left - _reference_generation_reserve_seconds(self._settings)
        )
        # Wiki の検索の全体の秒と段ごとの秒(#5518)。段の秒は段の span と同じ範囲で
        # 検索の経路が書く(失敗・時間切れでも、それまでの段)。
        started = time.monotonic()
        stage_seconds: dict[str, float] = {}

        def timing() -> dict[str, Any]:
            return {
                "elapsed_seconds": round(time.monotonic() - started, 3),
                "stage_seconds": dict(stage_seconds),
            }

        try:
            if timeout is not None and timeout <= 0:
                raise TimeoutError("回答の期限の残りが生成の予約より少ない")
            result = await self._wiki_retriever().search(
                request.query,
                profile_id=request.search_answer_profile_id,
                filters=request.filters,
                timeout=timeout,
                stage_seconds=stage_seconds,
                # 起点数は通常検索と同じ定義（要求の top_k。#5831）。
                top_k=max(1, int(request.top_k)),
            )
        except Exception as exc:  # noqa: BLE001 - 独立の経路の失敗で通常検索を止めない。
            from app.rag.wiki_retrieval import failure_reason

            state.record_degraded("wiki", exc)
            state.wiki_trace = {
                "status": "degraded",
                "failure_code": type(exc).__name__,
                # 型名だけでは分からない失敗の区別（空の応答・schema の不一致・時間切れ。#5528）。
                "failure_reason": failure_reason(exc),
                **timing(),
            }
            return []
        state.wiki_pages = result.pages
        # Wiki を使わないプロファイルでは検索していないので秒を出さない。
        state.wiki_trace = (
            result.trace
            if result.trace.get("status") == "profile_disabled"
            else {**result.trace, **timing()}
        )
        for chunk in result.chunks:
            state.add_wiki_chunk(chunk)
        return [
            _stored_child(chunk, rrf_score=0.0, retrieval_channels={"wiki"})
            for chunk in result.chunks
        ]

    async def _choose_sections(
        self,
        request: SearchRequest,
        state: _SearchState,
        plans: Sequence[Any],
        lines: Sequence[Sequence[str]],
        omitted: Sequence[int],
        *,
        call: dict[str, object],
        prompt: str,
        schema_name: str,
        reserve: float,
    ) -> Any:
        """目次を回答のモデルに 1 回だけ渡して章節を選ばせ、目次にある ID だけを返す(#5263・#5324)。

        ``lines`` は計画ごとの目録の行(先頭から ``plan.sections`` に対応)。呼び出しの記録を
        ``call`` に書く。回答の期限の残りから ``reserve`` を生成に残し、足りない・失敗した・出力が
        契約に合わないときはその例外を返す(呼び出し元が縮退を記録して退避する)。
        """
        from pr_backend_core.observability.model_purpose import async_call_with_model_purpose

        from app.clients.oci_enterprise_ai import OciEnterpriseAiClient
        from app.rag.reference_sections import ReferenceSectionChoice, build_catalog, resolve_choice

        catalog = build_catalog(plans, lines, omitted)
        answer_model = self._answer_model_id or enterprise_ai_default_model_id(self._settings)
        call.update(
            {
                "model_id": answer_model,
                "documents": len(plans),
                "catalog_sections": len(catalog.ids),
                "catalog_omitted_sections": catalog.omitted_sections,
                "catalog_chars": len(catalog.text),
                "prompt_chars": len(prompt) + len(request.query) + len(catalog.text),
            }
        )
        deadline = state.deadline
        left = deadline.remaining() if deadline is not None else None
        timeout = None if left is None else max(0.0, left - reserve)
        started = time.monotonic()
        try:
            if timeout is not None and timeout <= 0:
                raise TimeoutError("回答の期限の残りが生成の予約より少ない")
            llm = self._reference_llm or OciEnterpriseAiClient(
                settings=self._settings, model_id=answer_model
            )
            text = await asyncio.wait_for(
                async_call_with_model_purpose(
                    "section.select",
                    llm.generate,
                    request.query,
                    catalog.text,
                    system_prompt=prompt,
                    response_schema=ReferenceSectionChoice.model_json_schema(),
                    response_schema_name=schema_name,
                ),
                timeout,
            )
            choice = ReferenceSectionChoice.model_validate_json(text)
        except Exception as exc:  # noqa: BLE001 - 選べなければ呼び出し元が退避する。
            call.update(
                outcome="error",
                error_type=type(exc).__name__,
                elapsed_seconds=round(time.monotonic() - started, 3),
            )
            return exc
        result = resolve_choice(choice, catalog)
        call.update(
            outcome="selected" if result.selected else "none",
            elapsed_seconds=round(time.monotonic() - started, 3),
            returned_ids=result.returned[:50],
            discarded_ids=result.discarded[:50],
        )
        return result

    async def _split_question(self, state: _SearchState, parts: Sequence[str]) -> list[list[int]]:
        """質問の断片を回答のモデルに 1 回だけ渡し、要求ごとの断片の番号を返す(#3667)。

        期限の扱いは章節の選択(``_choose_sections``)と同じ。失敗は例外のまま返し、呼び出し元の
        rag_engine が縮退を記録して元の質問のまま続ける。
        """
        from pr_backend_core.observability.model_purpose import async_call_with_model_purpose

        from app.clients.oci_enterprise_ai import OciEnterpriseAiClient
        from app.rag.question_requests import (
            QUESTION_REQUESTS_PROMPT,
            QuestionRequests,
            numbered_parts,
        )

        left = state.deadline.remaining() if state.deadline is not None else None
        reserve = _reference_generation_reserve_seconds(self._settings)
        if left is not None and left <= reserve:
            raise TimeoutError("回答の期限の残りが生成の予約より少ない")
        llm = self._reference_llm or OciEnterpriseAiClient(
            settings=self._settings,
            model_id=self._answer_model_id or enterprise_ai_default_model_id(self._settings),
        )
        text = await asyncio.wait_for(
            async_call_with_model_purpose(
                "query.split",
                llm.generate,
                numbered_parts(parts),
                "",
                system_prompt=QUESTION_REQUESTS_PROMPT,
                response_schema=QuestionRequests.model_json_schema(),
                response_schema_name="question_requests",
            ),
            None if left is None else left - reserve,
        )
        return [row.parts for row in QuestionRequests.model_validate_json(text).requests]

    def _outline_limit_chars(self) -> int:
        """目次の字数と選んだ章節 1 つの大きさの上限(#5816)。

        回答のモデルの入力の上限(tokens。共通のモデル設定の登録値)の 1/2 を、1 文字 = 1 token と
        数えた字数。2 つの目次の選択(起点の文書・参照先の文書)で同じ値を使う。
        """
        answer_model = self._answer_model_id or enterprise_ai_default_model_id(self._settings)
        return max(1, enterprise_ai_max_input_tokens(self._settings, answer_model) // 2)

    async def _outline_catalog(
        self, outlines: Sequence[tuple[Any, Any]], limit: int
    ) -> tuple[list[list[str]], list[int]]:
        """計画ごとの目次の行を、合計 ``limit`` 字までにして作る(#5816。2 つの目次の選択で共有)。

        ``outlines`` は (計画, 章節の一覧)。目次の全体の行(``rag_outline`` の compact と同じ目録)を
        作り、入らなければ深い階層の章節から載せない(``fit_catalog``)。
        """
        from app.rag.reference_sections import fit_catalog
        from app.rag.section_catalog import compact_section_lines

        full: list[list[str]] = []
        for plan, outline in outlines:
            rows, _skipped = await compact_section_lines(
                self._oracle,
                outline,
                plan.sections,
                self._settings.rag_outline_lead_chars,
                max_chars=2**31 - 1,
            )
            full.append(rows)
        return fit_catalog([plan for plan, _outline in outlines], full, limit)

    async def _outline_selection(
        self, request: SearchRequest, state: _SearchState, anchors: Sequence[RetrievedChunk]
    ) -> list[RetrievedChunk]:
        """起点の文書の目次から回答のモデルが選んだ章節の chunk(#5324。章節の中の順)。

        切った起点(``anchors``。rerank の後の順。#5389)の文書を版ごとに順位の順で
        ``rag_outline_selection_max_documents`` 件まで採り、章節の木を持つ文書の目次
        (``rag_outline`` の compact と同じ目録)を回答のモデルに 1 回だけ渡して章節を選ばせる
        (文書全体への参照の #5263 と同じ部品)。目次の字数と選んだ章節の読み方は参照先と同じ
        (#5816): 目次は回答のモデルの入力の上限の 1/2 の字数まで、選んだ章節は文字数が 1/2 以下なら
        全体を読み、超えれば子の章節に縮める(超える葉の章節は読まない)。読む章節の数・合計の字数では
        止めず、1 回の生成に入らない分は分割読取が読む。目次にある ID の章節をモデルが返した順に
        ``read_section`` で読む。範囲は実体の拡張と同じ(``_expansion_scope``)。1 回の回答で 1 回だけ
        選び、以後の検索は同じ chunk を返す。

        回答の期限の残りが選択と読取の予約(生成の 1 回の見積もりの 2 回分と確定の分)より少なければ
        選ばない。読取の途中で期限の残りが生成の予約より少なくなれば、残りの章節を読まない。選べない・
        何も選ばない・読めないときは何も足さない(今の経路で回答する)。記録は
        ``state.outline_selection``(回答の診断の ``outline_selection``)に残す。
        """
        from app.rag.reference_sections import (
            DOCUMENT_NO_OUTLINE,
            DOCUMENT_OUTLINE_ERROR,
            OUTLINE_SECTION_PROMPT,
            OUTLINE_SELECTION_KEY,
            READ_MODE_SECTIONS,
            READ_STOP_DEADLINE,
            SKIP_DEADLINE,
            SKIP_NO_CANDIDATES,
            SKIP_NO_OUTLINE,
            SKIP_NO_SELECTION,
            SKIP_SECTIONS_EMPTY,
            SKIP_SECTIONS_OVER_LIMIT,
            SKIP_SELECTION_ERROR,
            SKIP_UNKNOWN_IDS,
            DocumentReadPlan,
            fit_selected_sections,
            without_descendants,
        )
        from app.rag.section_chunk_map import ROOT_SECTION_ID
        from app.rag.section_map_service import READ_SECTION_BATCH, read_section, section_outline

        if state.outline_selection is not None:
            return [state.chunks[chunk_id] for chunk_id in state.outline_selection_ids]
        settings = self._settings
        generation_reserve = _reference_generation_reserve_seconds(settings)
        reserve = generation_reserve + float(settings.rag_answer_generation_round_estimate_seconds)
        limit = self._outline_limit_chars()
        record: dict[str, object] = {
            "max_documents": settings.rag_outline_selection_max_documents,
            # 目次の字数と選んだ章節 1 つの大きさの上限(回答のモデルの入力の上限の 1/2。#5816)。
            "limit_chars": limit,
            "deadline_reserve_seconds": reserve,
            "skip_reason": None,
            "documents": [],
            "selection": None,
            "read_chars": 0,
            "read_stop_reason": None,
            "shrunk_sections": [],
            "unread_sections": [],
            "added_count": 0,
        }
        state.outline_selection = record
        if _reference_deadline_short(state, reserve):
            record["skip_reason"] = SKIP_DEADLINE
            return []
        candidates: list[tuple[str, str]] = []
        for chunk in anchors:
            chunk_set_id = str(chunk.metadata.get("chunk_set_id") or "")
            key = (chunk.document_id, chunk_set_id)
            if (
                not chunk_set_id
                or is_derived_chunk(chunk)
                or is_attachment_chunk(chunk.metadata)
                or key in candidates
            ):
                continue
            candidates.append(key)
            if len(candidates) >= settings.rag_outline_selection_max_documents:
                break
        if not candidates:
            record["skip_reason"] = SKIP_NO_CANDIDATES
            return []
        plans: list[Any] = []
        outlines: list[Any] = []
        for document_id, chunk_set_id in candidates:
            plan = DocumentReadPlan(document_id, chunk_set_id, "")
            plans.append(plan)
            key = (document_id, chunk_set_id)
            try:
                if key not in state.section_outlines:
                    state.section_outlines[key] = await section_outline(
                        document_id, chunk_set_id=chunk_set_id, oracle=self._oracle
                    )
                outline = state.section_outlines[key]
            except Exception as exc:  # noqa: BLE001 - この文書は目次を使わない。
                state.record_degraded("outline_load", exc)
                plan.skip(DOCUMENT_OUTLINE_ERROR)
                continue
            nodes = [
                node
                for node in (outline.sections if outline is not None else [])
                if node.section_id != ROOT_SECTION_ID and node.chunk_count > 0
            ]
            if outline is None or not nodes:
                plan.skip(DOCUMENT_NO_OUTLINE)
                continue
            plan.document_name = outline.chunk_set.file_name or ""
            plan.set_outline(nodes)
            outlines.append((plan, outline))
        documents = cast(list[dict[str, object]], record["documents"])
        if not outlines:
            documents.extend(plan.receipt() for plan in plans)
            record["skip_reason"] = SKIP_NO_OUTLINE
            return []
        selectable = [plan for plan, _outline in outlines]
        lines, omitted = await self._outline_catalog(outlines, limit)
        call: dict[str, object] = {}
        record["selection"] = call
        result = await self._choose_sections(
            request,
            state,
            selectable,
            lines,
            omitted,
            call=call,
            prompt=OUTLINE_SECTION_PROMPT,
            schema_name="outline_sections",
            reserve=generation_reserve,
        )
        if isinstance(result, BaseException):
            state.record_degraded("outline_section_select", result)
        if isinstance(result, BaseException) or not result.selected:
            record["skip_reason"] = (
                SKIP_SELECTION_ERROR
                if isinstance(result, BaseException)
                else SKIP_UNKNOWN_IDS
                if result.returned
                else SKIP_NO_SELECTION
            )
            documents.extend(plan.receipt() for plan in plans)
            return []
        # 親の章節を選べば子の章節も読むので、選んだ章節の下の章節を除き、モデルが返した順に
        # 入力の上限の 1/2 へ縮める(#5816)。
        kept_sections = {
            index: set(without_descendants(plan.outline_sections, result.selected.get(index, [])))
            for index, plan in enumerate(selectable)
        }
        order: list[tuple[int, str]] = []
        shrunk = cast(list[dict[str, object]], record["shrunk_sections"])
        unread = cast(list[dict[str, object]], record["unread_sections"])
        for index, section_id in result.ordered:
            if section_id not in kept_sections[index]:
                continue
            plan = selectable[index]
            fitted = fit_selected_sections(plan.outline_sections, [section_id], limit)
            plan.shrunk.extend(fitted.shrunk)
            plan.unread.extend(fitted.unread)
            shrunk.extend({"document_id": plan.document_id, **item} for item in fitted.shrunk)
            unread.extend({"document_id": plan.document_id, **item} for item in fitted.unread)
            for fitted_id in fitted.section_ids:
                if fitted_id not in plan.selected:
                    plan.selected.append(fitted_id)
                    order.append((index, fitted_id))
        scope = _expansion_scope(request.filters)
        added: list[RetrievedChunk] = []
        seen: set[str] = set()
        titles = {
            (index, node.section_id): node.title
            for index, plan in enumerate(selectable)
            for node in plan.outline_sections
        }
        for index, section_id in order:
            plan = selectable[index]
            if _reference_deadline_short(state, generation_reserve):
                record["read_stop_reason"] = record["read_stop_reason"] or READ_STOP_DEADLINE
                unread.append(
                    {
                        "document_id": plan.document_id,
                        "section_id": section_id,
                        "reason": READ_STOP_DEADLINE,
                    }
                )
                continue
            mark = {
                "document_id": plan.document_id,
                "section_id": section_id,
                "title": titles.get((index, section_id), ""),
            }
            start = 0
            while True:
                try:
                    text = await read_section(
                        plan.document_id,
                        section_id,
                        chunk_set_id=plan.chunk_set_id,
                        from_order=start,
                        limit=READ_SECTION_BATCH,
                        filters=scope,
                        oracle=self._oracle,
                    )
                except Exception as exc:  # noqa: BLE001 - この章節を読まずに続ける。
                    state.record_degraded("outline_section_read", exc)
                    break
                for row in text.chunks:
                    chunk = row.chunk
                    if chunk.chunk_id in seen or is_derived_chunk(chunk):
                        continue
                    seen.add(chunk.chunk_id)
                    plan.read_chunk_count += 1
                    plan.read_chars += len(chunk.text)
                    current = state.chunks.get(chunk.chunk_id, chunk)
                    marked = current.model_copy(
                        update={"metadata": {**current.metadata, OUTLINE_SELECTION_KEY: mark}}
                    )
                    state.chunks[chunk.chunk_id] = marked
                    added.append(marked)
                if text.complete or not text.chunks:
                    break
                start = text.chunks[-1].chunk_order + 1
        for plan in selectable:
            if plan.read_chunk_count:
                plan.mode = READ_MODE_SECTIONS
        documents.extend(plan.receipt() for plan in plans)
        record["read_chars"] = sum(plan.read_chars for plan in selectable)
        record["added_count"] = len(added)
        if not added:
            record["skip_reason"] = SKIP_SECTIONS_EMPTY if order else SKIP_SECTIONS_OVER_LIMIT
        state.outline_selection_ids = [chunk.chunk_id for chunk in added]
        return added

    async def _section_outline(self, state: _SearchState, chunk_id: str) -> Any:
        """当たった chunk の文書の章節の一覧と所有の章節(#1436)。対応が無い・読めなければ None。

        対応がまだ無い文書(この機能の前に取り込んだ文書)は、第 1 段階(#1438)と同じく
        その場で作り直す。
        """
        if chunk_id not in state.chunk_outlines:
            state.chunk_outlines[chunk_id] = await self._load_section_outline(state, chunk_id)
        return state.chunk_outlines[chunk_id]

    async def _load_section_outline(self, state: _SearchState, chunk_id: str) -> Any:
        from rag_engine.generation.section_expansion import SectionInfo, SectionOutline

        from app.rag.section_map_service import chunk_section, section_outline

        chunk = state.chunks.get(chunk_id)
        if chunk is None:
            return None
        try:
            found = await chunk_section(chunk.document_id, chunk_id, oracle=self._oracle)
            if found is None:
                return None
            chunk_set_id, owner_section_id = found
            key = (chunk.document_id, chunk_set_id)
            if key not in state.section_outlines:
                state.section_outlines[key] = await section_outline(
                    chunk.document_id, chunk_set_id=chunk_set_id, oracle=self._oracle
                )
            outline = state.section_outlines[key]
        except Exception as exc:  # noqa: BLE001 - 章節の拡張は補助。広げずに回答を続ける。
            logger.warning("section outline load failed", exc_info=True)
            state.record_degraded("section_outline", exc)
            return None
        if outline is None:
            return None
        if chunk_id in state.reference_expansions:
            # 交差参照で足した chunk の章節(所有の章節から根まで)は、参照先と同じ範囲で読む(#3325)。
            state.reference_sections.update(
                (chunk.document_id, chunk_set_id, section_id)
                for section_id in _section_chain(outline.sections, owner_section_id)
            )
        return SectionOutline(
            document_id=chunk.document_id,
            chunk_set_id=chunk_set_id,
            owner_section_id=owner_section_id,
            sections=tuple(
                SectionInfo(
                    section_id=node.section_id,
                    title=node.title,
                    level=node.level,
                    parent_section_id=node.parent_section_id,
                    page_start=node.page_start,
                    page_end=node.page_end,
                    chunk_count=node.chunk_count,
                    chars=node.chars,
                )
                for node in outline.sections
            ),
            file_name=_source_file_name(chunk),
        )

    async def _current_section_paths(
        self, state: _SearchState, chunk_ids: Sequence[str]
    ) -> dict[str, tuple[str, ...]]:
        """根拠の子の chunk の今の章節(#4682)。読めなければ空(取込の章節で区切って回答を続ける)。"""
        from app.rag.section_map_service import evidence_section_paths

        try:
            return await evidence_section_paths(chunk_ids, oracle=self._oracle)
        except Exception as exc:  # noqa: BLE001 - 区切りの補助。取込の章節で続ける。
            logger.warning("evidence section paths load failed", exc_info=True)
            state.record_degraded("evidence_section_paths", exc)
            return {}

    async def _section_chunks(
        self,
        request: SearchRequest,
        state: _SearchState,
        document_id: str,
        chunk_set_id: str,
        section_id: str,
    ) -> list[Any]:
        """章節の chunk(章節の中の順の child と、その親)を回答の検索と同じ条件で読む(#1436)。

        交差参照で足した chunk を起点にした章節(``state.reference_sections``)は、参照先を読んだ
        範囲(``_reference_scope``。ナレッジベース・旧版の扱い・基準日と利用者の権限)で読む。呼び出し
        元の文書・文書名・ページなどの絞り込みの外の参照先でも、参照で足した文書の章節を読めなくしない
        (#3325)。それ以外の章節は回答の検索と同じ条件のまま。
        読んだ chunk は引用へ戻せるよう ``state.chunks`` に入れ、1 ページ目の本文・根拠画像は
        検索の候補と同じく付ける。読めなければ空(広げずに回答を続ける)。
        """
        from rag_engine.generation.section_expansion import SectionRead

        from app.rag.section_map_service import read_section

        try:
            text = await read_section(
                document_id,
                section_id,
                chunk_set_id=chunk_set_id,
                filters=(
                    _reference_scope(request.filters)
                    if (document_id, chunk_set_id, section_id) in state.reference_sections
                    else dict(state.filters if state.filters is not None else request.filters)
                ),
                oracle=self._oracle,
            )
        except Exception as exc:  # noqa: BLE001 - 章節の拡張は補助。この章節を足さずに続ける。
            logger.warning("section chunks load failed", exc_info=True)
            state.record_degraded("section_chunks", exc)
            return SectionRead(complete=False, reason="read_error")
        # #2590 より前に作った章節の対応には派生の chunk が残りうるので、原文だけを足す(#2641)。
        chunks = [
            state.chunks.setdefault(chunk.chunk_id, chunk)
            for chunk in original_chunks(row.chunk for row in text.chunks)
        ]
        if not chunks:
            # chunk を持たない章節（見出しだけ）は読むものが無いので、全量を読めた扱い（#4138）。
            # chunk があるのに見えない・原文が無い章節だけを未読にする。
            if text.complete and text.section.chunk_count == 0:
                return SectionRead(complete=True)
            return SectionRead(complete=False, reason="partial_read")
        if self._attach_images:
            await self._materialize_images(chunks, state)
            chunks = [state.chunks[chunk.chunk_id] for chunk in chunks]
        children = [
            _stored_child(
                chunk,
                rrf_score=0.0,
            )
            for chunk in chunks
        ]
        return SectionRead(
            [*children, *_stored_parents(children, state)],
            complete=text.complete and len(text.chunks) >= text.section.chunk_count,
        )

    async def _selected_document_backgrounds(
        self, request: SearchRequest, state: _SearchState, spans: Sequence[Mapping[str, Any]]
    ) -> list[Mapping[str, Any]]:
        from app.rag.document_background import selected_document_backgrounds

        rows = await selected_document_backgrounds(
            self._oracle,
            state,
            _effective_search_filters(request, state),
            spans,
            include_first_page=not self._selected_only,
        )
        return [
            {
                **row,
                "first_chunk": _stored_child(row["first_chunk"], rrf_score=0.0)
                if row["first_chunk"] is not None
                else None,
            }
            for row in rows
        ]

    async def _materialize_images(
        self, chunks: Sequence[RetrievedChunk], state: _SearchState
    ) -> None:
        """切出しの全経路を同じ実測と入出力へつなぐ。媒体実体・作業pathは記録しない。"""
        active = any(
            _has_image_evidence(chunk) or state.materialized_images.get(chunk.chunk_id) is not None
            for chunk in chunks
        )
        with _search_stage(IMAGE_EVIDENCE_STAGE, active=active) as observation:
            capture = observation is not None and getattr(observation, "capture_enabled", True)
            if observation is not None:
                observation.request(
                    lambda: {
                        "chunks": [_image_materialization_input(chunk, state) for chunk in chunks]
                    }
                )
            receipts: list[dict[str, Any]] = []
            error_type: str | None = None
            try:
                for chunk in chunks:
                    if capture:
                        receipt: dict[str, Any] = {}
                        receipts.append(receipt)
                        await self._materialize_image_evidence(chunk, state, receipt=receipt)
                    else:
                        await self._materialize_image_evidence(chunk, state)
            except BaseException as exc:
                error_type = type(exc).__name__
                raise
            finally:
                if observation is not None:
                    observation.response(
                        lambda: {
                            "status": "error" if error_type else "completed",
                            "error_type": error_type,
                            "chunks": receipts,
                            "cropped_count": sum(
                                image.get("status") == "cropped"
                                for row in receipts
                                for image in row.get("images", ())
                            ),
                            "file_reused_count": sum(
                                image.get("status") == "file_reused"
                                for row in receipts
                                for image in row.get("images", ())
                            ),
                            "cache_reused_count": sum(
                                row.get("status") == "cache_reused" for row in receipts
                            ),
                        }
                    )

    async def _materialize_image_evidence(
        self, chunk: RetrievedChunk, state: _SearchState, *, receipt: dict[str, Any] | None = None
    ) -> None:
        """根拠 chunk の image_evidence を作業ディレクトリへ切り出し、crop_path を差し替える。

        rag_poc の answer_images は ``output_dir / source_run_id / crop_path`` を読むため、
        文書ごとの run ディレクトリへ PNG を書き、metadata(engine_metadata_json)を書き換える。
        切り出せない画像は添付しない(回答は続ける)。同じ chunk は 1 回だけ切り出し、2 回目からは
        その結果の metadata を当てる(#2805)。
        """
        if receipt is not None:
            receipt.update(chunk_id=chunk.chunk_id, metadata_applied=False)
        chunk_set_id = chunk.metadata.get("chunk_set_id")
        if not isinstance(chunk_set_id, str) or not chunk_set_id.strip():
            if receipt is not None:
                images = _engine_metadata(chunk).get("image_evidence")
                receipt.update(
                    status="source_unavailable",
                    images=[
                        {"index": index, "status": "source_unavailable"}
                        for index, image in enumerate(images if isinstance(images, list) else [])
                        if isinstance(image, dict)
                    ],
                )
            return
        if chunk.chunk_id in state.materialized_images:
            cached = state.materialized_images[chunk.chunk_id]
            if cached is not None:
                state.chunks[chunk.chunk_id] = chunk.model_copy(
                    update={"metadata": {**chunk.metadata, "engine_metadata_json": cached}}
                )
            if receipt is not None:
                receipt.update(status="cache_reused", metadata_applied=cached is not None)
            return
        raw = chunk.metadata.get("engine_metadata_json")
        if isinstance(raw, str) and "image_evidence" not in raw:
            # 画像の根拠の無い chunk は metadata を読まない(本文の JSON を解かない)。
            state.materialized_images[chunk.chunk_id] = None
            if receipt is not None:
                receipt.update(status="no_images")
            return
        metadata = _engine_metadata(chunk)
        images = metadata.get("image_evidence")
        width = chunk.metadata.get("page_width")
        height = chunk.metadata.get("page_height")
        if not isinstance(images, list) or not images or state.work_dir is None:
            state.materialized_images[chunk.chunk_id] = None
            if receipt is not None:
                receipt.update(
                    status="work_directory_unavailable"
                    if isinstance(images, list) and images
                    else "no_images"
                )
            return
        if not isinstance(width, int | float) or not isinstance(height, int | float):
            state.materialized_images[chunk.chunk_id] = None
            if receipt is not None:
                receipt.update(status="page_dimensions_unavailable")
            return
        run_id = _document_run_id(chunk.document_id)
        crop_dir = state.work_dir / run_id / "crops"
        for index, image in enumerate(images):
            image_receipt: dict[str, Any] | None = None
            if receipt is not None:
                image_receipt = {"index": index, "status": "invalid_reference"}
                receipt.setdefault("images", []).append(image_receipt)
            if not isinstance(image, dict):
                continue
            bbox = image.get("bbox")
            page = _int(image.get("page"))
            image_id = str(image.get("image_id") or image.get("record_id") or "").strip()
            if image_receipt is not None:
                image_receipt.update(image_id=image_id, page=page)
            if not image_id or page < 1 or not isinstance(bbox, list) or len(bbox) != 4:
                continue
            source_key = hashlib.sha256(chunk_set_id.encode()).hexdigest()
            name = f"{source_key}-{_safe_name(image_id)}.png"
            target = crop_dir / name
            if not target.is_file():
                source = await self._parsed_source(chunk, state)
                if source is None:
                    if receipt is not None:
                        receipt.update(status="source_unavailable")
                    if image_receipt is not None:
                        image_receipt.update(status="source_unavailable")
                    return
                try:
                    png = await asyncio.to_thread(
                        crop_png,
                        source,
                        page,
                        (float(bbox[0]), float(bbox[1]), float(bbox[2]), float(bbox[3])),
                        (float(width), float(height)),
                    )
                except ValueError:
                    if image_receipt is not None:
                        image_receipt.update(status="crop_unavailable", error_type="ValueError")
                    continue
                crop_dir.mkdir(parents=True, exist_ok=True)
                target.write_bytes(png)
                if image_receipt is not None:
                    image_receipt.update(status="cropped")
            elif image_receipt is not None:
                image_receipt.update(status="file_reused")
            image["source_run_id"] = run_id
            image["crop_path"] = f"crops/{name}"
        encoded = json.dumps(metadata, ensure_ascii=False, default=str)
        state.materialized_images[chunk.chunk_id] = encoded
        state.chunks[chunk.chunk_id] = chunk.model_copy(
            update={"metadata": {**chunk.metadata, "engine_metadata_json": encoded}}
        )
        if receipt is not None:
            receipt.update(status="completed", metadata_applied=True)

    async def _parsed_source(self, chunk: RetrievedChunk, state: _SearchState) -> bytes | None:
        """根拠の版が解析したファイル（同じ文書でもレシピごとに違う）。"""
        recipe_id = chunk.metadata.get("recipe_id")
        chunk_set_id = chunk.metadata.get("chunk_set_id")
        if not isinstance(chunk_set_id, str) or not chunk_set_id.strip():
            # 座標の版が未記録なら、現在のレシピや文書の原本で代用しない。
            return None
        key = f"{chunk.document_id}:{chunk_set_id}"
        if key not in state.sources:
            try:
                state.sources[key] = await load_parsed_source(
                    self._oracle,
                    chunk.document_id,
                    recipe_id if isinstance(recipe_id, str) else None,
                    chunk_set_id=chunk_set_id if isinstance(chunk_set_id, str) else None,
                )
            except (DocumentSourceNotFoundError, ValueError):
                state.sources[key] = None
        return state.sources[key]

    async def _rerank(self, query: str, documents: list[str], top_n: int | None) -> list[Any]:
        from rag_engine.models.llm import RerankTextRank

        if not documents:
            return []
        ranked = await self._genai.rerank(query, documents, top_n or len(documents))
        return [RerankTextRank(index=index, relevance_score=score) for index, score in ranked]


@dataclass(frozen=True)
class _LoopEmbedder:
    """回答の thread から event loop の OCI Generative AI の embedding を呼ぶ Embedder(#2649)。

    ``rag_engine.ports.Embedder`` を満たす。業務ガイドの手順の充足で、根拠を共有する手順の
    どれを item が説明したかを語で決められないときに使う。
    """

    genai: OciGenAiClient
    loop: asyncio.AbstractEventLoop

    def embed(self, texts: Sequence[str], *, query: bool = False) -> list[list[float]]:
        input_type: Literal["SEARCH_QUERY", "SEARCH_DOCUMENT"] = (
            "SEARCH_QUERY" if query else "SEARCH_DOCUMENT"
        )
        return _run_on_loop(lambda: self.genai.embed(list(texts), input_type=input_type), self.loop)


def _step_notifier(
    step_callback: StepCallback, loop: asyncio.AbstractEventLoop
) -> Callable[[str, str, float, Mapping[str, Any]], None]:
    """回答の thread の工程の開始・終了を、event loop の ``step_callback`` へ伝える listener。"""

    def notify_step(name: str, outcome: str, elapsed: float, record: Mapping[str, Any]) -> None:
        # 待つ側が抜けた(時間切れ・取り消し)後に thread が終える工程は通知しない。次の回答
        # (評価の次のケース)の進捗に混ざり、止まった loop には届かない(#5764)。
        deadline = current_deadline()
        if deadline is not None and deadline.cancelled:
            return
        # 工程の順序を保つため、イベントループで通知し終わるのを待つ(短い上限付き)。
        submit_to_loop(lambda: step_callback(name, outcome, elapsed, record), loop).result(
            _STEP_NOTIFY_TIMEOUT_SECONDS
        )

    return notify_step


def _run_on_loop[R](factory: Callable[[], Awaitable[R]], loop: asyncio.AbstractEventLoop) -> R:
    """回答の thread から、非同期 I/O を event loop で実行して待つ。

    回答の期限(#1422)を過ぎた・取り消された後は I/O を始めず、待っている途中なら loop の task を
    取り消して ``DeadlineExceeded`` にする(打ち切った回答の検索・rerank を続けない)。期限が無くても
    待つ上限は ``_IO_TIMEOUT_SECONDS``。
    """
    return _wait_on_loop(_start_on_loop(factory, loop))


def _start_on_loop[R](
    factory: Callable[[], Awaitable[R]], loop: asyncio.AbstractEventLoop
) -> concurrent.futures.Future[R]:
    """回答の thread から非同期 I/O を event loop で始め、待たずに返す(待つのは別の関数)。"""
    check_deadline()
    return submit_to_loop(factory, loop)


def _wait_on_loop[R](future: concurrent.futures.Future[R]) -> R:
    """``_start_on_loop`` で始めた I/O を、期限と待つ上限を見ながら待つ。"""
    started = time.monotonic()
    while True:
        waited = time.monotonic() - started
        if waited >= _IO_TIMEOUT_SECONDS:
            future.cancel()
            raise TimeoutError("回答フローの I/O が上限の時間内に終わりませんでした。")
        try:
            return future.result(min(_IO_DEADLINE_POLL_SECONDS, _IO_TIMEOUT_SECONDS - waited))
        except concurrent.futures.TimeoutError:
            if future.done():
                # I/O 自体が TimeoutError で失敗した(待ちの上限ではない)。
                raise
            deadline = current_deadline()
            if deadline is not None and deadline.expired:
                future.cancel()
                deadline.check()


def _json_list(value: object) -> list[Any]:
    if isinstance(value, str) and value.strip():
        try:
            decoded = json.loads(value)
        except ValueError:
            return []
        return decoded if isinstance(decoded, list) else []
    return list(value) if isinstance(value, list) else []


def _trace_chunks(chunks: Sequence[RetrievedChunk]) -> list[dict[str, object]]:
    """工程の実際の順序と本文・版・参照を、媒体実体やローカルの保存先なしで記録する。"""
    return [
        {
            "chunk_id": chunk.chunk_id,
            "document_id": chunk.document_id,
            "file_name": chunk.file_name,
            "text": chunk.text,
            "score": chunk.score,
            "rerank_score": chunk.rerank_score,
            "source": {
                key: chunk.metadata[key]
                for key in (
                    "chunk_set_id",
                    "recipe_id",
                    "page_start",
                    "page_end",
                    "section_path",
                    "source_record_refs_json",
                    REFERENCE_TARGETS_KEY,
                )
                if key in chunk.metadata
            },
        }
        for chunk in chunks
    ]


def _reference_target_cache_key(
    scope: Mapping[str, str],
    anchor: RetrievedChunk,
    target: ReferenceTarget,
    request: SearchRequest | None,
    question: tuple[str, list[float]] | None,
) -> tuple[str, ...]:
    """対象の解決に影響する範囲・版・参照元・検索文をすべて鍵に含める。"""
    scope_key = json.dumps(scope, ensure_ascii=False, sort_keys=True)
    if target.document_title is None:
        return (
            "same",
            scope_key,
            anchor.document_id,
            str(anchor.metadata.get("chunk_set_id") or ""),
            target.section_path or "",
        )
    return (
        "document-name" if target.kind == "document" else "document",
        scope_key,
        anchor.document_id,
        str(anchor.metadata.get("chunk_set_id") or ""),
        title_key(target.document_title),
        target.kind,
        target.key,
        request.query if request is not None and target.kind == "document" else "",
        question[0] if question is not None and target.kind == "document" else "",
    )


def _expansion_attempt_key(
    request: SearchRequest, seeds: Sequence[RetrievedChunk]
) -> tuple[str, ...]:
    return (
        request.query,
        json.dumps(_expansion_scope(request.filters), ensure_ascii=False, sort_keys=True),
        *(chunk.chunk_id for chunk in seeds),
    )


def _expansion_stage_outcome(
    observation: CallObservation | None,
    *,
    reason: str = "",
    chunks: Sequence[RetrievedChunk] = (),
    reused: bool = False,
    failed: bool = False,
) -> None:
    if observation is None:
        return
    status = "skipped" if reason else "failed" if failed else "completed"
    reason_code = reason or (
        "selection_failed" if failed else "candidates_found" if chunks else "no_match"
    )
    message = {
        "configuration_disabled": "設定がオフのため実行しません。",
        "page_scope": "指定されたページ範囲を広げないため実行しません。",
        "caller_scope": "呼び出し元が関連根拠の補充を省略しています。",
        "selection_failed": "取得に失敗したため、既存の候補を保持して続けます。",
        "no_match": "該当する候補はありません。",
    }.get(reason_code, f"候補 {len(chunks)} 件を取得しました。")
    if reused:
        message = f"既存の検索結果を再利用しました。{message}"
    observation.display(
        params={
            "status": status,
            "execution_kind": "decision" if reason else "processing",
            "enabled": reason != "configuration_disabled",
            **({"condition_met": not bool(reason)} if reason != "configuration_disabled" else {}),
            "reason_code": reason_code,
            "result_count": len(chunks),
            "reused": reused,
        },
        details={"fields": [{"label": "結果", "value": message}]},
    )
    if reason:
        observation.response({"status": status, "reason_code": reason_code, "result_count": 0})


@contextmanager
def _timed(seconds: dict[str, float], key: str) -> Iterator[None]:
    """囲んだ範囲の秒を ``seconds[key]`` に足す(回答の診断の ``elapsed_seconds``。#5518)。

    span を保存しない評価でも、回答の記録から検索拡張の時間を見るため。失敗で抜けても足す。
    """
    started = time.monotonic()
    try:
        yield
    finally:
        seconds[key] = round(seconds.get(key, 0.0) + time.monotonic() - started, 3)


def _search_stage(
    name: str, *, active: bool = True
) -> AbstractContextManager[CallObservation | None]:
    """文書の検索の中の工程の段(``observe_call("stage", name)``。#3464)。

    DB の検索の段(``OracleClient`` のベクトル検索・全文検索)と同じ仕組みで、回答の工程の span
    (「文書の検索」)の子の段になる。行うことの無い工程(``active`` が偽)は段を出さない。
    """
    return observe_call("stage", name) if active else nullcontext()


def _has_image_evidence(chunk: RetrievedChunk) -> bool:
    """図の無い本文 JSON は観測のために解析しない。"""
    raw = chunk.metadata.get("engine_metadata_json")
    return isinstance(raw, str) and "image_evidence" in raw


def _image_materialization_input(chunk: RetrievedChunk, state: _SearchState) -> dict[str, Any]:
    """切出しに使う位置と版だけを記録し、媒体・保存pathは複製しない。"""
    images = _engine_metadata(chunk).get("image_evidence") if _has_image_evidence(chunk) else None
    return {
        "chunk_id": chunk.chunk_id,
        "document_id": chunk.document_id,
        "chunk_set_id": chunk.metadata.get("chunk_set_id"),
        "recipe_id": chunk.metadata.get("recipe_id"),
        "page_width": chunk.metadata.get("page_width"),
        "page_height": chunk.metadata.get("page_height"),
        "work_directory_available": state.work_dir is not None,
        "cache_present": chunk.chunk_id in state.materialized_images,
        "images": [
            {
                "index": index,
                **{
                    key: image[key]
                    for key in ("image_id", "record_id", "page", "bbox")
                    if key in image
                },
            }
            if isinstance(image, dict)
            else {"index": index, "invalid_reference": True}
            for index, image in enumerate(images if isinstance(images, list) else ())
        ],
    }


def _hit_channels(hit: RetrievedChunk, query_index: int) -> set[str]:
    """検索文 1 本の当たりの経路(rag_engine の検索の実装と同じ形。#3443)。

    ``vector_rank`` / ``keyword_rank``(``OracleClient`` の検索の結果の
    metadata)から決める。順位の無い結果は ``retrieval_mode`` から決める。
    """
    metadata = hit.metadata
    mode = str(metadata.get("retrieval_mode") or "")
    query = f"q{query_index + 1}"
    channels: set[str] = set()
    if "native_rrf_contribution" in metadata or "native_wrrf_score" in metadata:
        if float(str(metadata.get("vector_rank") or 0)) > 0:
            channels.add(f"vector:{query}")
        if float(str(metadata.get("keyword_rank") or 0)) > 0:
            channels.add(f"keyword:oracle_text:{query}")
        return channels
    if "vector_rank" in metadata or mode in {"vector", "hybrid"}:
        channels.add(f"vector:{query}")
    if "keyword_rank" in metadata or mode in {"keyword", "hybrid"}:
        channels.add(f"keyword:oracle_text:{query}")
    return channels


def _engine_metadata(chunk: RetrievedChunk) -> dict[str, Any]:
    answer_projection: dict[str, Any] = {}
    if "answer_text_projection_json" in chunk.metadata:
        try:
            answer_projection["answer_text_projection"] = json.loads(
                str(chunk.metadata["answer_text_projection_json"])
            )
        except (TypeError, ValueError) as exc:
            raise ValueError("回答本文の投影が壊れています。再分割してください。") from exc
    raw = chunk.metadata.get("engine_metadata_json")
    if isinstance(raw, str) and raw.strip():
        try:
            decoded = json.loads(raw)
        except ValueError:
            decoded = None
        if isinstance(decoded, dict):
            return {
                **decoded,
                **answer_projection,
                **{
                    key: chunk.metadata[key]
                    for key in (
                        "context_header",
                        "context_header_enabled",
                        "html_region_role",
                        "table_caption",
                    )
                    if key in chunk.metadata
                },
            }
    # 親子階層以外の分割方式の chunk も最小の v4 metadata で扱う。
    section = str(chunk.metadata.get("section_path") or "")
    return {
        **answer_projection,
        "schema_version": 4,
        "active": True,
        "atomic": False,
        "content_hash": str(chunk.metadata.get("text_sha256") or ""),
        "classification": {},
        "source_categories": ["Text"],
        "section_path": [part for part in section.split(" > ") if part],
        "section_path_sources": [],
        **{
            key: chunk.metadata[key]
            for key in (
                "context_header",
                "context_header_enabled",
                "html_region_role",
                "table_caption",
            )
            if key in chunk.metadata
        },
    }


def _document_run_id(document_id: str) -> str:
    return hashlib.sha256(document_id.encode("utf-8")).hexdigest()[:16]


def _safe_name(value: str) -> str:
    return re.sub(r"[^A-Za-z0-9_.-]", "_", value)[:120]


def _reference_rerank_document(chunk: RetrievedChunk) -> str:
    """文書名だけの参照の参照先を rerank にかける本文(見出しの列を先に置く。#1400)。

    rag_engine の rerank(``_rerank_document``)と同じく見出しを先頭に置く。検索用の本文
    (``engine_search_text``)は先頭に文書名・ページの見出しが付き、同じ文書の chunk の関連度の差が
    小さくなる(dev の評価の KB で、定期保守計画の 4 つの章がどれも 0.85〜0.88 だった)。
    """
    path = str(chunk.metadata.get("section_path") or "").strip()
    return f"見出し: {path}\n\n{chunk.text}" if path else chunk.text


def _reference_document_outcome(
    scope: Mapping[str, str], state: _SearchState, anchor: RetrievedChunk, target: ReferenceTarget
) -> str:
    """参照先を読んで何も無かったときの理由(他の文書を決められなかった理由。#5208)。"""
    if target.document_title:
        key = (
            json.dumps(dict(scope), ensure_ascii=False, sort_keys=True),
            anchor.document_id,
            target.document_title,
        )
        if outcome := state.reference_document_outcomes.get(key):
            return outcome
    return "no_available_content"


def _document_name_targets(
    anchor: RetrievedChunk, stored: Sequence[ReferenceTarget]
) -> list[ReferenceTarget]:
    """取込で残した参照先に無い、本文の文書名だけの参照(#1400)。

    #1400 より前に取り込んだ chunk の印(``reference_targets_json``)には文書名だけの参照が無いので、
    回答のときに本文から足す(再処理しなくても辿れる)。派生の chunk(要約・項目の値。#2641)は
    辿らない。
    """
    if is_derived_chunk(anchor):
        return []
    known = {
        title_key(target.document_title or "") for target in stored if target.kind == "document"
    }
    targets: list[ReferenceTarget] = []
    for spec in document_name_references(anchor.text):
        key = title_key(spec.document_title or "")
        if key in known or same_document_title(spec.document_title or "", anchor.file_name or ""):
            continue
        known.add(key)
        targets.append(ReferenceTarget(spec.label, spec.kind, spec.key, spec.document_title))
    return targets


def _today() -> date:
    """今日の日付(基準日の既定。共通の設定の時間帯。#3255。テストで差し替える)。"""
    return settings_today()


def _with_effective_as_of(request: SearchRequest, as_of: str = "") -> SearchRequest:
    """検索の基準日(as_of)を決めた要求(#2602)。

    基準日の無い要求は今日にする(``OracleClient`` の有効期間の判定の既定と同じ日)。主検索・先読み・
    交差参照・実体の拡張・章節の読み取りはこの要求の条件を使うので、回答の途中で
    日付が変わっても、すべての検索が同じ日で有効期間を判定する。明示した基準日は変えない。
    ``as_of`` は入口の最初に決めた日（``Settings.rag_answer_as_of``。#5099）。
    """
    if (request.filters.get(AS_OF_FILTER_KEY) or "").strip():
        return request
    return request.model_copy(
        update={"filters": {**request.filters, AS_OF_FILTER_KEY: as_of or _today().isoformat()}}
    )


def _effective_search_filters(request: SearchRequest, state: _SearchState) -> dict[str, str]:
    """章節と文書背景を読む条件。検索と同じ実際の条件。

    質問から読み取った項目の条件(#652)と質問の文書名・ページ(#546)を足した ``state.filters``
    (条件で 0 件だったときは外した条件)。最初の検索の前で決まっていなければ要求の ``filters``。
    """
    return dict(state.filters if state.filters is not None else request.filters)


def _finite_float(value: object) -> float | None:
    """有限の数値なら float、それ以外(None・bool・NaN・文字列など)は None。"""
    if isinstance(value, bool) or not isinstance(value, int | float):
        return None
    number = float(value)
    return number if math.isfinite(number) else None


def _int(value: object, default: int = 0) -> int:
    try:
        return int(value)  # type: ignore[call-overload,no-any-return]
    except (TypeError, ValueError):
        return default


def _group_id(chunk: RetrievedChunk) -> str:
    return str(chunk.metadata.get("chunk_group_id") or chunk.chunk_id)


def _reference_generation_reserve_seconds(settings: Settings) -> float:
    """参照先の読取を止める、回答の期限の残りの秒数(#5243)。

    章節の拡張(``SectionExpansionLimits.generation_reserve_seconds``)と同じく、生成の 1 回の
    見積もりと回答の確定の分の和を生成に残す。
    """
    from rag_engine.resources.deadline import ANSWER_FINALIZE_RESERVE_SECONDS

    return float(settings.rag_answer_generation_round_estimate_seconds) + (
        ANSWER_FINALIZE_RESERVE_SECONDS
    )


def _reference_deadline_short(state: _SearchState, reserve: float) -> bool:
    """回答の期限の残りが生成の予約より少ないか(期限の無い文脈は False)。"""
    deadline = state.deadline
    if deadline is None:
        return False
    left = deadline.remaining()
    return left is not None and left < reserve


def _reference_source_entry(
    anchor: RetrievedChunk,
    position: int,
    scores: Mapping[str, float] | None,
    targets: Sequence[ReferenceTarget],
    outcome: str,
) -> dict[str, object]:
    """交差参照の起点の記録(診断。#1549)。統合の順位・点と、参照の表記・種類・結果。

    ``outcome`` は added(足した)/ none(参照先が見つからない・すでに上位にある)/ referenced
    (他の起点の参照先として足した)/ budget(上限)/ target_limit(上位 5 件の外で試す参照先の
    上限)/ outside_sources(起点の外)。
    """
    score = (scores or {}).get(anchor.chunk_id)
    return {
        "chunk_id": anchor.chunk_id,
        "file_name": anchor.file_name or "",
        "fused_rank": position,
        **({"rrf_score": round(score, 6)} if score is not None else {}),
        "targets": [{"label": target.label, "kind": target.kind} for target in targets],
        "outcome": outcome,
    }


def _unprojected_vision_chunk(chunk: RetrievedChunk, metadata: Mapping[str, Any]) -> bool:
    """回答本文を分離していない旧い画像説明の chunk か(#4550)。

    由来は保存済みの engine の metadata と、検索の行の ``figure_text_source`` のどちらでも見る
    (片方の欠落・別の値で旧い由来を消さない)。
    """
    if is_unprojected_vision_source(metadata, ()):
        return True
    source = chunk.metadata.get("figure_text_source")
    return source is not None and is_unprojected_vision_source(
        {**metadata, "figure_text_source": source}, ()
    )


def _document_display_name(chunk: RetrievedChunk) -> str:
    return chunk.file_name or chunk.document_id


def _require_projected_vision_chunks(chunks: Iterable[RetrievedChunk]) -> None:
    """候補に旧い画像説明の chunk があれば、対象の文書をまとめて示して止める(#4550)。

    旧い chunk を候補から黙って外す・本文を推測で作り直すことはしない。利用者が再解析・再分割
    すべき文書を 1 度で分かるように、最初の 1 件で止めずに候補全体を調べる。
    """
    names = [
        _document_display_name(chunk)
        for chunk in chunks
        if _unprojected_vision_chunk(chunk, _engine_metadata(chunk))
    ]
    if names:
        raise UnprojectedVisionSourceError(names)


def _without_answer_marks(chunk: RetrievedChunk) -> RetrievedChunk:
    """別の回答の結果(``_outcome_from_result``)が根拠の chunk に足した印を外した chunk(#6051)。

    必ず根拠に渡す chunk は、選んだ資料に絞った検索の結果の根拠。その検索の中での役割・順位を、
    本体の回答の根拠に持ち込まない。関連度の点数(同じ質問で測った値)は残す。
    """
    marks = {
        "evidence_role",
        "evidence_model_used",
        "evidence_answer_use",
        "evidence_retrieval_rank",
        "rerank_rank",
        EVIDENCE_PARENT_USED_KEY,
        EVIDENCE_EXPANSION_KEY,
    }
    return chunk.model_copy(
        update={"metadata": {k: v for k, v in chunk.metadata.items() if k not in marks}}
    )


def _stored_child(
    chunk: RetrievedChunk,
    *,
    rrf_score: float,
    retrieval_channels: Collection[str] | None = None,
) -> Any:
    """backend の chunk を rag_engine の子 chunk にする。

    先頭頁本文は最終選択後の専用入力にするため、候補metadataから外す。
    ``retrieval_channels`` は検索で当たった経路(``_hit_channels``)。rag_engine の検索の実装と同じ
    ``adb_hybrid.retrieval_channels`` に書く(根拠の記録と、文書の検索の工程の候補の経路。#3443)。
    ``adb_hybrid`` には経路だけを書き、並べ替え・文脈の選択に効く値(``rrf_score`` など)は書かない。
    """
    from rag_engine.models.storage import StoredChunk

    metadata = _engine_metadata(chunk)
    if _unprojected_vision_chunk(chunk, metadata):
        raise UnprojectedVisionSourceError((_document_display_name(chunk),))
    if isinstance(document := metadata.get("document"), dict) and "first_page_context" in document:
        metadata["document"] = {
            key: value for key, value in document.items() if key != "first_page_context"
        }
    metadata["rrf_score"] = rrf_score
    if retrieval_channels:
        metadata["adb_hybrid"] = {"retrieval_channels": sorted(retrieval_channels)}
    metadata["document_id"] = chunk.document_id
    # Wiki の経路の原文の印と、目録の文書の版の属性(#4941・#5044)、辿りで見た原文の間の関係
    # (#5500)。原文の本文・座標は変えない。
    for key in _WIKI_MARK_KEYS:
        if key in chunk.metadata:
            metadata[key] = chunk.metadata[key]
    if (wiki_score := chunk.metadata.get("wiki_rerank_score")) is not None:
        # Wiki の経路が原文で測った関連度(#5831)。順位は、通常検索の候補と合わせるときに
        # rag_engine が点数で 1 つの順にして決める。
        metadata["rerank"] = {
            "relevance_score": wiki_score,
            "question_relevance_score": wiki_score,
            "question_score_explicit": True,
            "filtered": False,
        }
    # 現在の設定でなく、命中した成果物の方式・版を文脈組み立てへ渡す。
    for key in ("chunk_strategy", "recipe_id", "chunk_set_id"):
        metadata[key] = chunk.metadata.get(key, "")
    if isinstance(non_source := chunk.metadata.get(NON_SOURCE_RANGES_KEY), str):
        # 解析器が本文に付けた原文に無い範囲(#5305)。rag_engine は引用単位から外す。
        metadata[NON_SOURCE_RANGES_KEY] = non_source
    if keeps_own_evidence(chunk):
        # 文書全体の要約(#4793)。rag_engine は出典情報で、原文の抜粋ではなく要約であることを示す。
        metadata["content_kind"] = chunk.metadata.get("content_kind")
        # 要約はページを持たない。回答の本文の出典を「p.1」にせず、要約と分かる表示にする。
        from rag_parser_core.language import current_pack

        metadata["location_label"] = current_pack().text(
            "answer_labels", "document_summary_location"
        )
    if location := _sheet_location(chunk.metadata):
        # 表計算の根拠の場所(#1221)。回答の本文の出典を「シート・セル範囲」にする(#1224)。
        metadata["sheet_location"] = location
    # 保存済みの任意の文字列を出典の別表記として渡さない。
    metadata.pop("xml_tree_position", None)
    if xml_tree_location := _xml_tree_location_labels(chunk.metadata):
        if (
            xml_tree_location[0] == xml_tree_location[1]
            and chunk.metadata.get("source_parser") == "xml_tree_json"
            and chunk.metadata.get("xml_tree_unit_kind") == "paragraph"
        ):
            metadata["xml_tree_position"] = {
                key: chunk.metadata.get(key)
                for key in (
                    "xml_tree_parent_num",
                    "xml_tree_paragraph_num",
                    "xml_tree_label_aliases",
                )
            }
        # XML ツリー JSON の段落の根拠(#2024)。回答の本文の出典を引用ラベルにする(ページの
        # 無い原本なので「p.1」にしない)。親(単位)の場所は単位のラベル。
        metadata["location_label"], metadata["parent_location_label"] = xml_tree_location
        # 条で構成された文書の条の根拠(#3526)。回答はこの根拠を出典にして説明する。
        metadata[ARTICLE_UNIT_KEY] = True
    if (
        "location_label" not in metadata
        and "sheet_location" not in metadata
        and not _has_page(chunk.metadata)
    ):
        # 頁の無い原本(テキスト・Markdown など)の根拠(#5450)。「p.1」にせず、最下位の見出しと
        # 原本の行の範囲にする(分からなければ空で、出典は文書名だけ)。
        metadata["location_label"] = _line_location_label(chunk.metadata)
    if chunk.metadata.get("document_superseded") is True:
        # 新しい版に置き換えた文書(旧版)の chunk(#1248)。rag_engine は旧版の説明を今の手順として
        # 公開しない(#1492)。
        metadata["document_superseded"] = True
    if element_ids := chunk_element_ids(chunk.metadata):
        # 解析の要素の ID。複数レシピ融合で元の文書の範囲が同じ根拠を 1 つにまとめる(#1331)。
        metadata["element_ids"] = element_ids
    # 検索拡張で足した chunk の印(#5162)。rag_engine は rerank にかけず、最後の根拠の並びへ合わせる
    # とき(rag_engine.retrieval.expansion_merge)に足した理由として残す。
    if isinstance(expansion := chunk.metadata.get(ENTITY_EXPANSION_KEY), dict):
        # 実体の 1 段の拡張で足した chunk(#1362)。
        metadata["entity_expansion"] = dict(expansion)
    if isinstance(outline := chunk.metadata.get(OUTLINE_SELECTION_KEY), dict):
        # 起点の文書の目次から回答のモデルが選んだ章節の chunk(#5324)。
        metadata[OUTLINE_SELECTION_KEY] = dict(outline)
    if source := str(chunk.metadata.get(REFERENCE_FROM_KEY) or ""):
        # 交差参照で足した参照先(#1280・#1400)。
        rank = chunk.metadata.get(REFERENCE_RANK_KEY)
        source_ids = chunk.metadata.get("reference_from_chunk_ids")
        metadata["reference_expansion"] = {
            "from_chunk_uid": source,
            **(
                {"from_chunk_uids": source_ids}
                if isinstance(source_ids, list) and len(source_ids) > 1
                else {}
            ),
            "label": str(chunk.metadata.get(REFERENCE_LABEL_KEY) or ""),
            **({"rank": rank} if isinstance(rank, int) else {}),
        }
        score = chunk.metadata.get(REFERENCE_SCORE_KEY)
        if (
            isinstance(score, (int, float))
            and not isinstance(score, bool)
            and math.isfinite(score)
            and not isinstance(metadata.get("rerank"), dict)
        ):
            # 参照先の原質問との rerank の点数(#5243)。回答の生成は原文をこの点数の順で根拠の
            # 文字の予算・モデルの入力の予算に入れ、入らない分を分割読取へ渡す
            # (``question_rerank_score``)。並べ替えの点数(``relevance_score``)は書かない
            # (rerank の候補の並べ替え・下限は通さない)。
            metadata["rerank"] = {
                "question_relevance_score": float(score),
                "question_score_explicit": True,
            }
    if is_attachment_chunk(chunk.metadata):
        # 会話の添付から選んだ箇所(#2517)。rag_engine は関連度の下限で外さず、文書ごとの
        # 上限で数えない(#3100)。backend の印(`chat_attachment_id`)は engine の metadata に
        # 入らないので、engine の印に写す(#3126)。
        metadata[ATTACHMENT_EVIDENCE_KEY] = True
    chunk_set_id = str(chunk.metadata.get("chunk_set_id") or "")
    artifact_id = chunk_set_id or str(chunk.metadata.get("recipe_id") or "")
    parent_uid = ":".join(
        part for part in (chunk.document_id, artifact_id, _group_id(chunk)) if part
    )
    page_start = _int(chunk.metadata.get("page_start") or chunk.metadata.get("page_number"), 1)
    return StoredChunk(
        chunk_uid=chunk.chunk_id,
        chunk_id=chunk.chunk_id,
        chunk_level="child",
        chunk_seq=_int(chunk.metadata.get("engine_chunk_seq") or chunk.metadata.get("chunk_index")),
        parent_chunk_uid=parent_uid,
        parent_chunk_id=parent_uid,
        child_chunk_ids=(),
        text=chunk.text,
        retrieval_text=engine_search_text(chunk.metadata) or chunk.text,
        source_run_id=ENGINE_SOURCE_RUN_ID,
        source_file_name=_source_file_name(chunk),
        source_engine_id="docling",
        source_engine_label="Docling",
        page_start=page_start,
        page_end=_int(chunk.metadata.get("page_end"), page_start),
        source_seq_ranges=tuple(_json_list(chunk.metadata.get("source_seq_ranges_json"))),
        source_record_refs=tuple(_json_list(chunk.metadata.get("source_record_refs_json"))),
        metadata=metadata,
    )


# 新しい版に置き換えた文書(旧版)の出典の文書名に付ける印(#1248)。
SUPERSEDED_FILE_NAME_SUFFIX = "（旧版）"


def _source_file_name(chunk: RetrievedChunk) -> str:
    """回答の出典に出す文書名。旧版の文書は「(旧版)」を付け、今の版と区別できるようにする。"""
    file_name = chunk.file_name or ""
    if file_name and chunk.metadata.get("document_superseded") is True:
        return f"{file_name}{SUPERSEDED_FILE_NAME_SUFFIX}"
    return file_name


_CELL_RANGE = re.compile(r"^([A-Z]+)(\d+):([A-Z]+)(\d+)$")


def _has_page(metadata: Mapping[str, object]) -> bool:
    """解析が頁を記録した chunk か(PDF・PowerPoint・画像など)。"""
    return bool(metadata.get("page_start") or metadata.get("page_number"))


def _line_location_label(metadata: Mapping[str, object], *, prefix: str = "") -> str:
    """頁の無い根拠の場所(最下位の見出しと原本の行の範囲。#5450)。``prefix`` は親の値の接頭辞。"""
    from rag_engine.generation.answer_labels import answer_labels

    title = metadata.get(f"{prefix}section_title")
    start = metadata.get(f"{prefix}source_line_start")
    end = metadata.get(f"{prefix}source_line_end")
    return answer_labels().lines(
        title.strip() if isinstance(title, str) else "",
        start if type(start) is int else None,
        end if type(end) is int else None,
    )


def _xml_tree_location_labels(metadata: Mapping[str, object]) -> tuple[str, str] | None:
    """XML ツリー JSON の段落の chunk の場所(子の引用ラベル, 親(単位)のラベル)(#2024)。

    算用数字の形にする。親は単位のラベル(単位の無い段落は子と同じ)。この解析でなければ None。
    """
    label = metadata.get("xml_tree_label_arabic")
    if not isinstance(label, str) or not label.strip():
        return None
    unit = metadata.get("xml_tree_parent_label_arabic")
    title = metadata.get("xml_tree_document_title")
    parent = label
    if isinstance(unit, str) and unit.strip():
        parent = unit.strip()
        if isinstance(title, str) and title and parent.startswith(f"{title} "):
            parent = parent[len(title) + 1 :]
    return label.strip(), parent


def _sheet_location(metadata: Mapping[str, object]) -> dict[str, object] | None:
    """Excel の行の記録の chunk の場所(#1221 の sheet_name・row_start・row_end・cell_range)。"""
    sheet = metadata.get("sheet_name")
    if not isinstance(sheet, str) or not sheet.strip():
        return None
    location: dict[str, object] = {"sheet_name": sheet.strip()}
    for key in ("row_start", "row_end"):
        value = metadata.get(key)
        if isinstance(value, int) and not isinstance(value, bool):
            location[key] = value
    cell_range = metadata.get("cell_range")
    if isinstance(cell_range, str) and _CELL_RANGE.match(cell_range.strip()):
        location["cell_range"] = cell_range.strip()
    return location


def _column_number(letters: str) -> int:
    number = 0
    for char in letters:
        number = number * 26 + (ord(char) - 64)
    return number


def _merged_sheet_location(locations: list[object]) -> dict[str, object] | None:
    """親の chunk の場所(子の場所が同じシートなら、行と列の範囲をまとめる。#1224)。"""
    items = [item for item in locations if isinstance(item, dict)]
    sheets = {item.get("sheet_name") for item in items}
    if not items or len(sheets) != 1:
        return None
    ranges = [
        match.groups()
        for item in items
        if isinstance(item.get("cell_range"), str)
        and (match := _CELL_RANGE.match(str(item["cell_range"])))
    ]
    location: dict[str, object] = {"sheet_name": next(iter(sheets))}
    if ranges:
        first_column = min((r[0] for r in ranges), key=_column_number)
        last_column = max((r[2] for r in ranges), key=_column_number)
        row_start = min(int(r[1]) for r in ranges)
        row_end = max(int(r[3]) for r in ranges)
        location.update(
            row_start=row_start,
            row_end=row_end,
            cell_range=f"{first_column}{row_start}:{last_column}{row_end}",
        )
    return location


def _parent_sheet_location(metadata: Mapping[str, object]) -> dict[str, object] | None:
    """行の記録の子が持つ、親(表の一部)の場所(#1349)。無ければ None。"""
    sheet = metadata.get("sheet_name")
    cell_range = metadata.get("parent_cell_range")
    row_start = metadata.get("parent_row_start")
    row_end = metadata.get("parent_row_end")
    if (
        not isinstance(sheet, str)
        or not sheet.strip()
        or not isinstance(cell_range, str)
        or not _CELL_RANGE.match(cell_range.strip())
        or not isinstance(row_start, int)
        or not isinstance(row_end, int)
    ):
        return None
    return {
        "sheet_name": sheet.strip(),
        "row_start": row_start,
        "row_end": row_end,
        "cell_range": cell_range.strip(),
    }


def _with_context_scope(child: Any, scope: str) -> Any:
    if not scope or child.metadata.get(CONTEXT_PAGE_SCOPE) == scope:
        return child
    metadata = dict(child.metadata)
    metadata[CONTEXT_PAGE_SCOPE] = scope
    document = metadata.get("document")
    if isinstance(document, dict):
        metadata["document"] = {
            key: value for key, value in document.items() if key != "first_page_context"
        }
    suffix = hashlib.sha256(scope.encode()).hexdigest()[:16]
    return replace(
        child,
        metadata=metadata,
        parent_chunk_uid=f"{child.parent_chunk_uid}:scope:{suffix}",
        parent_chunk_id=f"{child.parent_chunk_id}:scope:{suffix}",
    )


def _stored_parents(children: list[Any], state: _SearchState) -> list[Any]:
    """子の metadata に保持した親本文から親 chunk を復元する。"""
    from rag_engine.models.storage import StoredChunk

    by_parent: dict[str, list[Any]] = {}
    for child in children:
        if child.metadata.get("chunk_strategy") == "small_to_big":
            by_parent.setdefault(child.parent_chunk_uid, []).append(child)
    parents = []
    for parent_uid, members in by_parent.items():
        members.sort(key=lambda child: child.chunk_seq)
        source = state.chunks.get(members[0].chunk_uid)
        parent_text = str((source.metadata if source else {}).get("parent_text") or "")
        if not parent_text.strip():
            continue
        source_metadata = source.metadata if source else {}
        scope = str(
            members[0].metadata.get(
                CONTEXT_PAGE_SCOPE,
                (getattr(state, "filters", None) or {}).get(PAGE_RANGES_FILTER_KEY, ""),
            )
        )
        if scope and not contained(
            str(members[0].metadata.get("document_id", "")), source_metadata, scope, parent=True
        ):
            state.retrieval_stages.append(
                {
                    "stage": "context_page_scope",
                    "id": parent_uid,
                    "reason": "parent_range_unproven_or_outside_scope",
                }
            )
            continue
        text = parent_text
        metadata = dict(members[0].metadata)
        proof_values = [
            state.chunks[child.chunk_uid].metadata.get("parent_answer_text_projection_json")
            for child in members
            if child.chunk_uid in state.chunks
        ]
        if any(proof is not None for proof in proof_values):
            if not proof_values or any(proof != proof_values[0] for proof in proof_values):
                raise ValueError("親の回答本文の投影が一致しません。再分割してください。")
            try:
                metadata["answer_text_projection"] = json.loads(str(proof_values[0]))
            except (TypeError, ValueError) as exc:
                raise ValueError("親の回答本文の投影が壊れています。再分割してください。") from exc
        elif "answer_text_projection" in metadata:
            raise ValueError("親の回答本文の投影が未記録です。再分割してください。")
        _merge_member_metadata(metadata, members)
        _restore_parent_native_ranges(text, metadata, members, state)
        # 子の原文に無い範囲(子の本文の座標)を、分割が記録した親の本文の座標の範囲に替える(#5305)。
        metadata.pop(NON_SOURCE_RANGES_KEY, None)
        if isinstance(
            parent_non_source := source_metadata.get(PARENT_NON_SOURCE_RANGES_KEY), str
        ) and all(
            state.chunks[child.chunk_uid].metadata.get(PARENT_NON_SOURCE_RANGES_KEY)
            == parent_non_source
            for child in members
            if child.chunk_uid in state.chunks
        ):
            metadata[NON_SOURCE_RANGES_KEY] = parent_non_source
        metadata.pop("rrf_score", None)
        if element_ids := list(
            dict.fromkeys(
                element_id for child in members for element_id in chunk_element_ids(child.metadata)
            )
        ):
            # 親の範囲は今回見つかった子の要素の和(#1331)。
            metadata["element_ids"] = element_ids
        if parent_text and isinstance(parent_label := metadata.get("parent_location_label"), str):
            # XML ツリー JSON の親(単位)の場所(#2024)。
            metadata["location_label"] = parent_label
        if (
            parent_text
            and "parent_location_label" not in metadata
            and "sheet_location" not in metadata
            and not _has_page(source_metadata)
        ):
            # 頁の無い原本の親の場所は、親(子の全体)の行の範囲(#5450)。
            metadata["location_label"] = _line_location_label(source_metadata, prefix="parent_")
        if location := (
            _parent_sheet_location(source.metadata if source else {}) if parent_text else None
        ) or _merged_sheet_location([child.metadata.get("sheet_location") for child in members]):
            # 親の本文が表の一部(行の記録の親子。#1349)なら、その本文の範囲を親の場所にする。
            metadata["sheet_location"] = location
        parents.append(
            StoredChunk(
                chunk_uid=parent_uid,
                chunk_id=parent_uid,
                chunk_level="parent",
                chunk_seq=members[0].chunk_seq,
                parent_chunk_uid="",
                parent_chunk_id="",
                child_chunk_ids=tuple(child.chunk_id for child in members),
                text=text,
                retrieval_text=text,
                source_run_id=ENGINE_SOURCE_RUN_ID,
                source_file_name=members[0].source_file_name,
                source_engine_id="docling",
                source_engine_label="Docling",
                page_start=positive(source_metadata.get("parent_page_start"))
                or min(child.page_start for child in members),
                page_end=positive(source_metadata.get("parent_page_end"))
                or max(child.page_end for child in members),
                source_seq_ranges=tuple(
                    item for child in members for item in child.source_seq_ranges
                ),
                source_record_refs=tuple(
                    item for child in members for item in child.source_record_refs
                ),
                metadata=metadata,
            )
        )
    return parents


def _restore_parent_native_ranges(
    parent_text: str, metadata: dict[str, Any], members: Sequence[Any], state: _SearchState
) -> None:
    """子の原文座標を、同じ版の親に一意に置ける場合だけ親の座標へ移す。"""
    layout = metadata.get("layout")
    if not isinstance(layout, dict) or "native_text_ranges" not in layout:
        return
    layout = dict(layout)
    layout.pop("native_text_ranges", None)
    metadata["layout"] = layout
    sources = [state.chunks.get(child.chunk_uid) for child in members]
    parent_conflict = any(
        source is not None and source.metadata.get("parent_text") != parent_text
        for source in sources
    )
    first_source = sources[0]
    translated: list[dict[str, Any]] = []
    for child, source in zip(members, sources, strict=True):
        child_layout = child.metadata.get("layout")
        if not isinstance(child_layout, dict) or "native_text_ranges" not in child_layout:
            continue
        ranges = child_layout["native_text_ranges"]
        reason = ""
        offset = -1
        if parent_conflict:
            reason = "parent_text_conflict"
        elif source is None or first_source is None:
            reason = "source_missing"
        elif (
            source.document_id != first_source.document_id
            or any(
                source.metadata.get(key, "") != first_source.metadata.get(key, "")
                for key in ("chunk_set_id", "recipe_id")
            )
            or source.text != child.text
            or source.document_id != child.metadata.get("document_id")
            or any(
                source.metadata.get(key, "") != child.metadata.get(key, "")
                for key in ("chunk_set_id", "recipe_id")
            )
        ):
            reason = "source_version_mismatch"
        else:
            offset = parent_text.find(child.text) if child.text else -1
            if offset < 0:
                reason = "child_text_missing"
            elif parent_text.find(child.text, offset + 1) >= 0:
                reason = "child_text_ambiguous"
        valid: list[dict[str, Any]] = []
        invalid = not isinstance(ranges, list)
        if not reason and isinstance(ranges, list):
            for entry in ranges:
                if not isinstance(entry, dict):
                    invalid = True
                    continue
                start, end = entry.get("start"), entry.get("end")
                if (
                    type(start) is not int
                    or type(end) is not int
                    or not 0 <= start < end <= len(child.text)
                ):
                    invalid = True
                    continue
                value = {**entry, "start": offset + start, "end": offset + end}
                if value not in translated:
                    translated.append(value)
                valid.append(value)
        state.retrieval_stages.append(
            {
                "stage": "parent_native_range_coordinates",
                "source_id": child.chunk_uid,
                "status": "unknown" if reason or invalid else "verified",
                "reason": reason or ("invalid_child_range" if invalid else "unique_child_offset"),
                "translated_range_count": len(valid),
            }
        )
    if translated:
        layout["native_text_ranges"] = translated


# 子ごとに持つ一覧の metadata。親は今回の子の全員の値を合わせる(先頭の子だけにしない。#3478)。
_MEMBER_LIST_METADATA_KEYS = ("image_evidence", "table_context", "source_categories")


def _merge_member_metadata(metadata: dict[str, Any], members: Sequence[Any]) -> None:
    """親の metadata の子ごとの一覧(画像・表・注釈の文脈・要素の種類)を、子の全員から合わせる。

    親の本文は子の全員を含むので、図の子が親の先頭でなくても、その図を親の根拠として扱う(回答に
    添付する画像は親の ``image_evidence`` から選ぶ)。並びは子の関連度(``rrf_score`` の高い順、同じ
    なら文書の順)で、関連する子の画像を先に置く。同じ画像・表・文脈は 1 回だけ。図の中の文字(OCR)の
    entry は読むときに持ち主の図にまとめる(``fold_picture_ocr_entries``)ので、そのまま残す。
    """
    if len(members) < 2:
        return
    ranked = sorted(
        members, key=lambda child: -(_finite_float(child.metadata.get("rrf_score")) or 0.0)
    )
    for key in _MEMBER_LIST_METADATA_KEYS:
        merged = _merged_metadata_lists(child.metadata.get(key) for child in ranked)
        if merged:
            metadata[key] = merged
    layouts = [child.metadata.get("layout") for child in ranked]
    layouts = [layout for layout in layouts if isinstance(layout, dict)]
    if not layouts:
        return
    layout: dict[str, Any] = {}
    for key in dict.fromkeys(key for item in layouts for key in item):
        values = [item[key] for item in layouts if key in item]
        if all(isinstance(value, list) for value in values):
            layout[key] = _merged_metadata_lists(values)
        elif all(isinstance(value, dict) for value in values):
            layout[key] = {k: v for value in reversed(values) for k, v in value.items()}
        else:
            layout[key] = values[0]
    metadata["layout"] = layout


def _merged_metadata_lists(groups: Iterable[Any]) -> list[Any]:
    merged: list[Any] = []
    seen: set[str] = set()
    for group in groups:
        if not isinstance(group, list):
            continue
        for item in group:
            key = _metadata_item_key(item)
            if key in seen:
                continue
            seen.add(key)
            merged.append(item)
    return merged


def _metadata_item_key(item: Any) -> str:
    """一覧の要素の同一性。画像・表は種類と ID、ID の無いものは内容。"""
    if isinstance(item, dict):
        item_id = str(item.get("image_id") or item.get("table_id") or item.get("record_id") or "")
        if item_id.strip():
            return f"{item.get('raw_type') or ''}:{item_id.strip().lower()}"
    return json.dumps(item, ensure_ascii=False, sort_keys=True, default=str)


def _answer_use(child: Mapping[str, Any]) -> str | None:
    """回答エンジンの evidence item の使われ方（``answer_use``）。決まった値だけを返す（#2040）。"""
    value = str(child.get("answer_use") or "")
    return value if value in ANSWER_USES else None


def _step_db_labels(value: object) -> dict[str, dict[str, int | float]]:
    """工程の記録の ``db_by_label``(label → 回数・秒)を、数値だけの形にそろえる(#5184)。"""
    if not isinstance(value, Mapping):
        return {}
    labels: dict[str, dict[str, int | float]] = {}
    for name, totals in value.items():
        if not isinstance(name, str) or not isinstance(totals, Mapping):
            continue
        count, seconds = totals.get("count"), totals.get("seconds")
        if (
            isinstance(count, int)
            and not isinstance(count, bool)
            and count > 0
            and isinstance(seconds, int | float)
            and not isinstance(seconds, bool)
        ):
            labels[name] = {"count": count, "seconds": seconds}
    return labels


def _outcome_from_result(result: Any, state: _SearchState) -> AnswerOutcome:
    """rag_poc の AnswerQuestionResult を backend の回答・引用・診断へ写す。"""
    tree: list[dict[str, Any]] = []
    # (並びの順位, chunk_id, 根拠の子, 検索で当たった子の関連度の順位（無ければ 0）)。
    ordered: list[tuple[int, str, dict[str, Any], int]] = []
    # rerank の結果(chunk_id → (順位, 関連度))。rag_engine は rerank した候補の record に
    # ``metadata["rerank"]`` を載せ、根拠の child に ``rerank_rank`` / ``rerank_score`` として出す。
    # 引用へ写さないと、rerank を実行しても画面は「Rerank 未実行」になる(#662)。
    reranked: dict[str, tuple[int | None, float]] = {}
    for position, parent in enumerate(result.evidence_items or ()):
        children = []
        for child in parent.get("children") or []:
            chunk_id = str(child.get("chunk_id") or child.get("id") or "")
            used = bool(child.get("is_model_used"))
            rerank_score = _finite_float(child.get("rerank_score"))
            if rerank_score is not None and chunk_id not in reranked:
                position_rank = _int(child.get("rerank_rank"))
                reranked[chunk_id] = (position_rank if position_rank > 0 else None, rerank_score)
            fused = state.fused_ranks.get(chunk_id)
            children.append(
                {
                    "chunk_id": chunk_id,
                    "role": str(child.get("retrieval_role") or ""),
                    "reason": str(child.get("context_reason") or ""),
                    "is_model_used": used,
                    # 子そのものは引用していないが、回答が親（まとまり）を参照した（#2710）。
                    "parent_used": not used and child.get("parent_model_used") is True,
                    # 回答での使われ方（confirmed=確かめた説明 / reference=参考。#2040）。
                    "answer_use": _answer_use(child) if used else None,
                    "page": child.get("page_start"),
                    # 回答の検索の統合(RRF。rerank の前)の順位と点(#1549)。検索の候補に無い
                    # chunk(前後の文脈・参照先として読んだもの)には無い。
                    **(
                        {"fused_rank": fused[0], "rrf_score": round(fused[1], 6)}
                        if fused is not None
                        else {}
                    ),
                }
            )
            rank = _int(child.get("model_usage_rank"), 10_000) if used else 10_000 + position
            # 当たった子（retrieved_anchor）の関連度の順位は rerank の後の順（#1348）。
            ordered.append((rank, chunk_id, children[-1], _int(child.get("retrieval_rank"))))
        tree.append(
            {
                "parent_id": str(parent.get("chunk_id") or parent.get("id") or ""),
                "source": str(parent.get("source") or ""),
                "page": parent.get("page_start"),
                "reason": str(parent.get("context_reason") or ""),
                "children": children,
            }
        )
    citations: list[RetrievedChunk] = []
    seen: set[str] = set()
    # 引用（AI に渡した箇所）にした根拠の子。同じ chunk が 2 つのまとまりにあれば、引用に使った方。
    cited_children: set[int] = set()
    for _, chunk_id, evidence, retrieval_rank in sorted(ordered, key=lambda item: item[0]):
        chunk = state.chunks.get(chunk_id)
        if chunk is None or chunk_id in seen:
            continue
        seen.add(chunk_id)
        cited_children.add(id(evidence))
        metadata: dict[str, Any] = {
            **chunk.metadata,
            # Wiki の経路の印(#5831)。通常検索が先に入れた chunk にも、Wiki の順位・由来を出す。
            **state.wiki_marks.get(chunk_id, {}),
            "evidence_role": evidence["role"],
            "evidence_model_used": evidence["is_model_used"],
        }
        if evidence.get("answer_use"):
            # 回答に使った箇所の使われ方（画面の件数・バッジと MCP の answer_use。#2040）。
            metadata["evidence_answer_use"] = evidence["answer_use"]
        if evidence.get("parent_used"):
            # 回答が親（まとまり）だけを参照した子（#2710）。「回答で引用」とは分けて数える。
            metadata[EVIDENCE_PARENT_USED_KEY] = True
        if ENTITY_EXPANSION_KEY in chunk.metadata and evidence["role"] in {
            "retrieved_anchor",
            "",
        }:
            # 実体の 1 段の拡張で足した chunk は、検索で当たった chunk と分ける(#1362)。
            metadata["evidence_role"] = ENTITY_EXPANSION_ROLE
        if evidence["reason"] == EXPANSION_EVIDENCE_REASON and evidence["role"] in {
            "retrieved_anchor",
            "",
        }:
            # 検索拡張・補いの検索で最後の根拠の並びに足した根拠(#5162・#5173)。MCP の
            # evidence_limit に数えない。
            metadata[EVIDENCE_EXPANSION_KEY] = True
        if retrieval_rank > 0:
            # MCP の evidence_limit を超えたとき、当たった子を関連度の順に残す（並びは変えない。
            # #1348・#5173）。
            metadata["evidence_retrieval_rank"] = retrieval_rank
        update: dict[str, Any] = {"metadata": metadata}
        if chunk_id in reranked:
            rerank_rank, rerank_score = reranked[chunk_id]
            update["rerank_score"] = rerank_score
            if rerank_rank is not None:
                metadata["rerank_rank"] = rerank_rank
        citations.append(chunk.model_copy(update=update))
    # 根拠の木（画面の「まとまりごと」の表示）は、引用にした箇所だけを 1 回ずつ持つ。
    # 重複した chunk と引用に入らない chunk（本文を読めなかったもの）を残すと、まとまりの
    # 件数の合計が「AI に渡した N 件」とずれる（#2097）。箇所の無くなったまとまりは落とす。
    tree = [
        {**parent, "children": kept}
        for parent in tree
        if (kept := [child for child in parent["children"] if id(child) in cited_children])
    ]
    from app.rag.saved_evidence import visible_reference_paths

    citations = visible_reference_paths(citations)
    citations = _with_citation_lines(
        citations,
        result.evidence_items or (),
        (result.generation_trace or {}).get("citation_lines"),
    )
    steps = [
        {
            "name": str(step.get("name") or ""),
            "status": str(step.get("status") or ""),
            # 保存する工程にも、実行時に確定した判断と結果だけを残す。
            **{
                key: value
                for key, value in step.items()
                if (
                    key in {"reason_code", "execution_kind"}
                    and isinstance(value, str)
                    or key == "result_count"
                    and isinstance(value, int)
                    and not isinstance(value, bool)
                    or key == "reused"
                    and isinstance(value, bool)
                )
            },
            "elapsed_seconds": step.get("elapsed_seconds"),
            "llm_calls": step.get("llm_calls"),
            # API への実際の送信の回数（送り直しで呼び出しの回数より多いときだけ。#2966）。
            **(
                {"llm_sends": step["llm_sends"]}
                if isinstance(step.get("llm_sends"), int)
                and not isinstance(step.get("llm_sends"), bool)
                else {}
            ),
            # 入れ子の深さ（0 が最上位。画面の処理の経過の字下げ。#2096）。
            "depth": step.get("depth") if isinstance(step.get("depth"), int) else 0,
            # 工程の中で実行した SQL の回数・行数・LOB の読み取りの回数・時間(#1490)。
            **{
                key: value
                for key, value in step.items()
                if key in _STEP_DB_METRIC_KEYS and isinstance(value, int | float)
            },
            # SQL の種類(label)ごとの回数・秒(#5184)。SQL の本文・bind は持たない。
            **(
                {"db_by_label": labels}
                if (labels := _step_db_labels(step.get("db_by_label")))
                else {}
            ),
            # LLM の token の数（入力・出力・推論）と呼び出しの秒の和(#1516)。
            **(
                {"llm_usage": dict(step["llm_usage"])}
                if isinstance(step.get("llm_usage"), Mapping)
                else {}
            ),
            # この工程だけの詳細（見出しと値・行。段を開いて見る。#2294 / #2341）。
            # 共有の形にそろえ、上限で切る。
            **(
                {"details": details}
                if (details := step_details_payload(step.get("details")))
                else {}
            ),
        }
        for step in result.execution_steps or ()
        if isinstance(step, Mapping)
    ]
    trace = result.generation_trace or {}
    # 除く一覧に無いキーはそのまま写す（写し漏れで診断が黙って欠けない。#4735）。
    diagnostics = {
        **{
            key: value
            for key, value in trace.items()
            if key not in _TRACE_KEYS_EXCLUDED_FROM_DIAGNOSTICS
        },
        "retrieval_stages": list(state.retrieval_stages),
        "answer_flow": result.answer_flow,
        "confidence": result.confidence,
        "needs_human_review": result.needs_human_review,
        "insufficient_reason": result.insufficient_reason,
        # 回答の構造（AnswerEnvelope。#1235）。outcome は回答の対応（answered / conditional / …）。
        "outcome": (result.envelope or {}).get("outcome"),
        "envelope": dict(result.envelope or {}),
        "reasoning_summary": result.reasoning_summary,
        # rag_poc の回答 viewer が出していた外部データの確認と問い合わせ型(#651)。
        "external_data_required": result.external_data_required,
        "external_data_items": list(result.external_data_items or ()),
        "question_type": list(result.question_type or ()),
        "generated_queries": list(result.generated_queries),
        "text_search_tokens": list(result.text_search_tokens),
        # 業務ガイドの手順ごとの検索(#2395)。業務ガイドの記録(diagnostics.guide)に移す。
        **(
            {"guide_step_retrieval": dict(guide_steps)}
            if isinstance(guide_steps := trace.get("guide_steps"), Mapping)
            else {}
        ),
        # 当たった chunk の章節から親の章節へ広げた記録(#1436。段・読んだ章節・止めた理由・
        # 読めなかった章節)。評価器の判定の全文(grades)は除く。
        "section_expansion": _section_expansion_diagnostics(trace),
        # 原文と生応答は回答の保存・権限確認に従う。計測やモデル入力へ再注入しない。
        "generation_citation_traces": [
            dict(row["generation_citation_trace"])
            for row in trace.get("rounds", ())
            if isinstance(row, Mapping)
            and isinstance(row.get("generation_citation_trace"), Mapping)
        ],
        "execution_steps": steps,
        "evidence_tree": tree,
    }
    context_text = "\n\n".join(chunk.text for chunk in citations)
    answer = result.answer_text or result.answer
    return AnswerOutcome(
        answer=answer,
        citations=citations,
        diagnostics=diagnostics,
        context_text=context_text,
        evaluation_input=_evaluation_input(result),
    )


_GUIDE_STEP_COVERAGE_FIELDS = ("step_id", "status", "required")
_GUIDE_STEP_EMBEDDING_FIELDS = ("calls", "texts", "elapsed_ms", "failed")


def guide_step_plan(guide: Mapping[str, Any] | None) -> Any:
    """回答に使う業務ガイドの手順(#2395。手順ごとの検索の材料)。答えるときだけ。無ければ None。"""
    from rag_engine.retrieval.guide_steps import GuidePlan

    guide = guide or {}
    if guide.get("decision") not in {"answer", "branch"} or not guide.get("step_plan"):
        return None
    steps = guide.get("step_plan")
    notices = guide.get("notices")
    return GuidePlan.from_payload(
        str(guide.get("guide_id") or ""),
        int(cast(Any, guide.get("revision") or 0)),
        steps if isinstance(steps, list) else [],
        title=str(guide.get("title") or ""),
        notices=notices if isinstance(notices, Mapping) else None,
    )


def _with_page_ranges(
    filters: Mapping[str, str], page_ranges: Sequence[Mapping[str, Any]]
) -> dict[str, str] | None:
    """検索の絞り込みに頁の範囲(#2395)を足した写し。重なる範囲が無ければ None(検索しない)。

    絞り込みにすでに頁の範囲(利用者の確認の範囲)があれば、両方に重なる頁だけにする。
    """
    wanted = [PageRange.model_validate(dict(item)) for item in page_ranges]
    current = filters.get(PAGE_RANGES_FILTER_KEY)
    if current:
        wanted = [
            overlap
            for item in wanted
            for scope in parse_page_ranges(current)
            if (overlap := _page_overlap(item, scope)) is not None
        ][:MAX_PAGE_RANGES]
    if not wanted:
        return None
    return {**filters, PAGE_RANGES_FILTER_KEY: format_page_ranges(wanted[:MAX_PAGE_RANGES])}


def _page_overlap(left: PageRange, right: PageRange) -> PageRange | None:
    if left.document_id != right.document_id:
        return None
    if left.sheet_name is not None or right.sheet_name is not None:
        return _sheet_overlap(left, right)
    starts = [value for value in (left.page_start, right.page_start) if value is not None]
    ends = [value for value in (left.page_end, right.page_end) if value is not None]
    start = max(starts) if starts else None
    end = min(ends) if ends else None
    if start is not None and end is not None and start > end:
        return None
    return PageRange(document_id=left.document_id, page_start=start, page_end=end)


def _whole_document(item: PageRange) -> bool:
    return item.sheet_name is None and item.page_start is None and item.page_end is None


def _sheet_overlap(left: PageRange, right: PageRange) -> PageRange | None:
    """シートの行の範囲(#2663)の重なり。文書の全体とはそのまま、頁の範囲・別のシートとは重ならない。"""
    if _whole_document(left) or _whole_document(right):
        return right if _whole_document(left) else left
    if left.sheet_name != right.sheet_name:
        return None
    starts = [value for value in (left.row_start, right.row_start) if value is not None]
    ends = [value for value in (left.row_end, right.row_end) if value is not None]
    start = max(starts) if starts else None
    end = min(ends) if ends else None
    if start is not None and end is not None and start > end:
        return None
    return PageRange(
        document_id=left.document_id, sheet_name=left.sheet_name, row_start=start, row_end=end
    )


def _zero_evidence_diagnostics(
    result: Any, state: _SearchState, request: SearchRequest
) -> dict[str, Any]:
    """根拠 0 件で回答を作らずに終えたときの、0 件になった段と検索の記録(#2401)。

    段は rag_engine が決める(検索の候補が無い・根拠の組み立て)。検索の条件は値を出さず、項目の
    名前だけを残す(値は質問・文書の内容を含みうる)。
    """
    from rag_engine.generation.zero_evidence import ZERO_EVIDENCE_STAGE_LABELS

    trace = getattr(result, "generation_trace", None)
    engine = trace.get("zero_evidence") if isinstance(trace, Mapping) else None
    if not isinstance(engine, Mapping):
        return {}
    stage = str(engine.get("stage") or "")
    return {
        **dict(engine),
        "stage": stage,
        "label": ZERO_EVIDENCE_STAGE_LABELS.get(stage, str(engine.get("label") or "")),
        # 利用者が指定した検索条件の項目(範囲。外さない)。
        "request_filter_keys": sorted(
            key for key, value in request.filters.items() if value.strip()
        ),
        "searches": list(state.search_log),
        # 失敗して空のまま続けた補助の処理(#3259)。0 件が「当たらなかった」のか
        # 「読めなかった」のかを分ける(処理の種類・回数・例外の型の名前だけ)。
        "degraded_steps": state.degraded_steps(),
    }


# 回答の生成の記録（generation_trace）のうち、応答・Chat・実行の記録へ写さない項目（#4735）。
# ここに書いた項目だけを除き、ほかのキーは足されたらそのまま diagnostics_json に残る。
# 本文・プロンプトの写しや大きいデータ、内部の検索式はここに足す。
_TRACE_KEYS_EXCLUDED_FROM_DIAGNOSTICS = frozenset(
    {
        # 生成の回の全記録（草稿・生の応答）。引用の記録だけ generation_citation_traces に写す。
        "rounds",
        # 生成に渡した根拠の本文（span の本文・prompt の入力ブロック）。
        "selected_evidence",
        "provided_evidence_scope",
        # 本文の出典行の写し（引用の chunk の metadata に番号として写す）。
        "citation_lines",
        # 当てはめの文（回答の本文の写し）と内部の番号を含む不採用の理由。
        "applications",
        # 質問の全文と解析の内部の値（プロンプトの入力）。
        "task_contract",
        # 全文検索の内部の検索式（oracle_text_query）。
        "query_overflow",
        # 文書ごとの読み取りの内部の状況（文書の数だけ増える）。
        "document_background",
        # 読めなかった章節の一覧（section_expansion の unread と重なり、章節の数だけ増える）。
        "unread_sections",
        # 別の名前で写す項目（guide_step_retrieval・zero_evidence の呼び出し側の組み立て）。
        "guide_steps",
        "zero_evidence",
    }
)


def _section_expansion_diagnostics(trace: Any) -> dict[str, Any]:
    """章節の拡張の記録(#1436)。"""
    raw = (trace or {}).get("section_expansion") if isinstance(trace, Mapping) else None
    if not isinstance(raw, Mapping):
        return {}
    return dict(raw)


# 本文の出典行（「根拠：」）の順番（1 始まり）を、出典行が指す根拠の chunk の metadata に
# 入れる key（#1330）。画面は n 番目の出典行を、この list に n を持つ根拠に結ぶ
# （ファイル名と頁で推測しない）。番号を付けるのは、出典行の主張を支える子と確定した
# chunk だけ（#2710）。
ANSWER_CITATION_LINES_KEY = "answer_citation_lines"
ANSWER_CITATION_PAGE_RANGES_KEY = "answer_citation_page_ranges"
# 出典行の主張を支える子が決まらなかったときの、候補の chunk の出典行の番号（#2710）。
# 画面はどれか 1 つを正しい位置として強調せず、「位置未確定」として候補を示す。
ANSWER_CITATION_CANDIDATE_LINES_KEY = "answer_citation_candidate_lines"
# 出典行の番号をどう決めたか（#2710）。``child`` は主張を支える子と確定した番号。この印の無い番号は
# 以前の回答の記録（同じ親・頁の子から並びで選んだ番号）で、画面は位置を確定したものとして扱わない。
ANSWER_CITATION_PROVENANCE_KEY = "answer_citation_provenance"
ANSWER_CITATION_PROVENANCE_CHILD = "child"
# 回答が親（まとまり）だけを参照した子の印（#2710）。
# 「回答で引用」（evidence_model_used）とは分ける。
EVIDENCE_PARENT_USED_KEY = "evidence_parent_used"


def _with_citation_lines(
    citations: list[RetrievedChunk], evidence_items: Any, refs: Any
) -> list[RetrievedChunk]:
    """出典行ごとの根拠（rag_engine の ``citation_lines``）を、引用の chunk に結ぶ（#1330）。

    出典行の根拠は親の範囲（``source_id`` / ``source_ids``）で、引用は子の chunk。
    出典行の主張を支える子が決まっていれば（``scope_source_ids``）その子に番号を付ける。
    決まっていなければ、どの子も確定の位置にしない（引用一覧の並び・回答に使った印・頁の
    一致で 1 つを選ばない。#2710）。候補（rag_engine の ``candidate_source_ids``。無ければ
    その親の子のうち出典行の頁に重なるもの）に候補の番号を付ける。
    親へ昇格していない原文は、木の唯一の子と出典の ID が同じ場合に直接結ぶ。
    """
    if not isinstance(refs, list) or not refs or not citations:
        return citations
    pages = {chunk.chunk_id: _chunk_page_range(chunk) for chunk in citations}
    children_by_parent: dict[str, list[str]] = {}
    for parent in evidence_items:
        if not isinstance(parent, Mapping):
            continue
        children = [
            str(child.get("chunk_id") or child.get("id") or "")
            for child in parent.get("children") or []
            if isinstance(child, Mapping)
        ]
        for key in ("chunk_uid", "id", "chunk_id"):
            if value := str(parent.get(key) or ""):
                children_by_parent.setdefault(value, children)
    lines: dict[str, list[int]] = {}
    line_pages: dict[str, list[dict[str, int]]] = {}
    candidate_lines: dict[str, list[int]] = {}
    for ordinal, ref in enumerate(refs, 1):
        if not isinstance(ref, Mapping):
            continue
        exact = _known_ids(ref.get("scope_source_ids"), pages)
        sources = ref.get("source_ids")
        source_ids = sources if isinstance(sources, list) and sources else [ref.get("source_id")]
        # 同じ ID の原文をそのまま引用した場合だけ。別の子を持つ親や、頁の一致では確定しない。
        exact = list(
            dict.fromkeys(
                [
                    *exact,
                    *(
                        source_id
                        for source_id in _known_ids(source_ids, pages)
                        if children_by_parent.get(source_id) == [source_id]
                    ),
                ]
            )
        )
        for chunk_id in exact:
            lines.setdefault(chunk_id, []).append(ordinal)
            # 終頁のある記録だけを確定した頁範囲として渡す。旧記録の先頭頁を単頁確定と扱わない。
            if ref.get("page_end") is not None:
                start = max(pages[chunk_id][0], _int(ref.get("page")))
                end = min(pages[chunk_id][1], _int(ref.get("page_end")))
                if 0 < start <= end:
                    line_pages.setdefault(chunk_id, []).append(
                        {"line": ordinal, "page_start": start, "page_end": end}
                    )
        candidates = [
            chunk_id
            for chunk_id in _known_ids(ref.get("candidate_source_ids"), pages)
            if chunk_id not in exact
        ]
        if not exact and not candidates:
            candidates = _page_candidates(ref, children_by_parent, pages)
        for chunk_id in candidates:
            candidate_lines.setdefault(chunk_id, []).append(ordinal)
    if not lines and not candidate_lines:
        return citations
    result: list[RetrievedChunk] = []
    for chunk in citations:
        update: dict[str, Any] = {}
        if chunk.chunk_id in lines:
            update[ANSWER_CITATION_LINES_KEY] = lines[chunk.chunk_id]
            update[ANSWER_CITATION_PROVENANCE_KEY] = ANSWER_CITATION_PROVENANCE_CHILD
        if chunk.chunk_id in line_pages:
            update[ANSWER_CITATION_PAGE_RANGES_KEY] = line_pages[chunk.chunk_id]
        if chunk.chunk_id in candidate_lines:
            update[ANSWER_CITATION_CANDIDATE_LINES_KEY] = candidate_lines[chunk.chunk_id]
        result.append(
            chunk.model_copy(update={"metadata": {**chunk.metadata, **update}}) if update else chunk
        )
    return result


def _known_ids(values: Any, pages: Mapping[str, tuple[int, int]]) -> list[str]:
    """引用にある chunk の ID だけを、重ねずに順に。"""
    if not isinstance(values, list | tuple):
        return []
    return list(dict.fromkeys(str(item) for item in values if str(item) in pages))


def _page_candidates(
    ref: Mapping[str, Any],
    children_by_parent: Mapping[str, list[str]],
    pages: Mapping[str, tuple[int, int]],
) -> list[str]:
    """子の決まらない出典行の候補。

    出典行の親の子のうち、出典行の頁に重なるもの（無ければ親の子すべて）。
    """
    sources = ref.get("source_ids")
    parents = [str(item) for item in sources if item] if isinstance(sources, list) else []
    parents = parents or [str(ref.get("source_id") or "")]
    children = list(
        dict.fromkeys(
            chunk_id
            for parent in parents
            for chunk_id in children_by_parent.get(parent, [])
            if chunk_id in pages
        )
    )
    start = _int(ref.get("page"))
    if not start:
        return children
    end = max(start, _int(ref.get("page_end"), start))
    on_page = [
        chunk_id
        for chunk_id in children
        if pages[chunk_id][0] <= end and start <= pages[chunk_id][1]
    ]
    return on_page or children


def _chunk_page_range(chunk: RetrievedChunk) -> tuple[int, int]:
    start = _int(chunk.metadata.get("page_start") or chunk.metadata.get("page_number"), 1)
    return start, max(start, _int(chunk.metadata.get("page_end"), start))


def _evaluation_input(result: Any) -> dict[str, Any] | None:
    """rag_poc の回答 payload から、標準回答での評価に使う部分だけを取り出す。"""
    from rag_engine.generation.answer_payload import answer_result_payload

    try:
        payload = answer_result_payload(result, answer_id="", run_id=ENGINE_SOURCE_RUN_ID)
    except Exception:  # noqa: BLE001 - 評価の入力は補助。回答の返却を止めない。
        logger.warning("evaluation input build failed", exc_info=True)
        return None
    # 根拠は評価が読む項目だけにする（回答の記録にもこの形で保存する。#1371）。
    return stored_evaluation_input({key: payload.get(key) for key in EVALUATION_INPUT_KEYS})


def answer_model_of(diagnostics: Mapping[str, Any] | None) -> str:
    """回答の診断(``models.llm.model_id``)から、回答を作ったモデルの ID。無ければ空。"""
    models = (diagnostics or {}).get("models")
    llm = models.get("llm") if isinstance(models, Mapping) else None
    model_id = llm.get("model_id") if isinstance(llm, Mapping) else None
    return model_id.strip() if isinstance(model_id, str) else ""


def evaluate_answer_record(
    evaluation_input: Mapping[str, Any],
    standard_answer: str,
    settings: Settings,
    *,
    judge_model_id: str | None = None,
) -> dict[str, Any]:
    """保存した回答を標準回答で評価する。

    LLM(rag_engine の evaluate_answer_payload)が標準回答に照らした正確性を 1 回で判定し、
    評価の基準の閾値で合否を付ける(#680)。同期関数で、呼び出し側は worker thread で動かす。
    判定の失敗(モデルの呼び出しの失敗・入力に無い id を指した出力)は元の例外のまま送出する
    (評価の実行器が種類を読んで、流量の制限を待って送り直す。#6050)。

    ``judge_model_id`` は判定のモデル(#3574。呼び出し側が回答を作ったモデルから
    `enterprise_ai_judge_model_id` で解決した ID)。省略時は回答のモデルが分からないものとして
    解決する。
    判定の LLM はそのモデルの接続・入力の上限・推論の量で呼び(回答のモデルの切り替えと同じ
    ``build_engine_settings``)、使ったモデルを ``judge_diagnostics.judge_model_id`` に残す。
    provider が判定の応答で返したモデルは ``judge_response_model_ids``、応答にモデルが
    無かった呼び出しの数は ``judge_unreported_response_model_calls`` に分けて残す(#5699。
    応答が無ければ出さない)。
    """
    from rag_engine.evaluation.answer_eval import evaluate_answer_payload
    from rag_engine.resources.llm_usage import RESPONSE_MODELS_KEY, bind_llm_usage

    judge_model = (judge_model_id or "").strip() or enterprise_ai_judge_model_id(settings)
    with tempfile.TemporaryDirectory(prefix="rag-engine-eval-") as work:
        engine_settings = build_engine_settings(
            settings, output_dir=Path(work), answer_model_id=judge_model
        )
        with bind_llm_usage() as usage:
            evaluation = evaluate_answer_payload(
                {**evaluation_input, "standard_answer": standard_answer},
                engine_settings,
                raise_errors=True,
            )
    diagnostics = evaluation.get("judge_diagnostics")
    responded = usage.snapshot().get(RESPONSE_MODELS_KEY) or {}
    evaluation = {
        **evaluation,
        "judge_diagnostics": {
            **(diagnostics if isinstance(diagnostics, Mapping) else {}),
            "judge_model_id": judge_model,
            **(
                {
                    "judge_response_model_ids": sorted(name for name in responded if name),
                    "judge_unreported_response_model_calls": int(responded.get("", 0)),
                }
                if responded
                else {}
            ),
        },
    }
    return score_answer_evaluation(evaluation, settings=settings)


def _mark_graph_origins(
    citations: list[RetrievedChunk], graph: GraphAnswer | None, handoff: GraphHandoff | None
) -> None:
    graph_ids = {c.chunk_id for c in graph.chunks} if graph else set()
    for citation in citations:
        for proof_key in ("graph_origin", "graph_source_id", "graph_profile_id"):
            citation.metadata.pop(proof_key, None)
        if isinstance(handoff, GraphHandoff) and citation.chunk_id in handoff.chunk_sources:
            citation.metadata.update(
                graph_origin="selected",
                graph_profile_id=handoff.profile_id,
                graph_source_id=handoff.chunk_sources[citation.chunk_id],
            )
        elif graph and citation.chunk_id in graph_ids:
            citation.metadata.update(
                graph_origin="retrieved",
                graph_profile_id=graph.request.search_answer_profile_id,
                graph_source_id=graph.source_ids[citation.chunk_id],
            )
