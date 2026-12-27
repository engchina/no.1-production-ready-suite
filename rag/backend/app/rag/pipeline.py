"""検索 RAG パイプライン: 安全チェック -> 回答フロー -> 回答側の安全チェック。

回答は回答フロー(``AnswerEngine``)だけで行う(#594)。旧 standard の回答エンジン
(検索モード・根拠確認・回答スタイル・高度な検索)は #595 で削除した。
"""

import asyncio
import json
import logging
from collections.abc import Awaitable, Callable, Iterator, Mapping, Sequence
from contextlib import contextmanager
from dataclasses import asdict, dataclass, field, replace
from time import perf_counter, time
from typing import Any, Literal, cast

from pr_backend_core.chat_history import (
    ChatHistoryBudget,
    ChatHistoryTurn,
    build_chat_history,
)
from pr_backend_core.logging import safe_error_code, safe_exception_fields
from pr_backend_core.observability.genai import record_genai_usage
from pr_backend_core.observability.model_purpose import (
    async_call_with_model_purpose,
    model_purpose_attributes,
)
from pr_backend_core.observability.tracing import (
    ObservedSpan,
    SpanDisplay,
    SpanUpdate,
    finish_operation_trace,
    observed_span,
    operation_trace,
)
from pr_system_settings.chat_attachments import AttachmentNotice
from pr_system_settings.guardrails import GuardrailPolicy, GuardrailResult
from pydantic import ValidationError
from rag_engine.generation.answer_models import with_question_suffix
from rag_engine.resources.deadline import current_deadline
from rag_engine.resources.runtime import resolve_prompt
from rag_engine.resources.tracing import CallObservation, bind_trace_observer

from app.clients.oci_enterprise_ai import OciEnterpriseAiClient
from app.clients.oci_genai import OciGenAiClient
from app.clients.oci_snapshot import oci_call_snapshot
from app.clients.oracle import OracleClient
from app.clients.oracle_call_timeout import db_call_timeout
from app.clients.oracle_read_stats import track_db_calls
from app.config import Settings, get_settings
from app.rag.answer_engine import (
    ANSWER_ENGINE,
    AnswerEngine,
    AnswerOutcome,
    AnswerScope,
    _trace_chunks,
    answer_step_stage,
)
from app.rag.answer_notice import AnswerNoticeSource, compose_rag_answer_notice
from app.rag.answer_route import answer_route
from app.rag.approved_faq_answer import (
    APPROVED_FAQ_ANSWER_STAGE,
    approved_faq_outcome,
    approved_faq_snapshot,
)
from app.rag.audit import AuditOutcome, record_rag_search_audit
from app.rag.chat_question_token import context_digest
from app.rag.degraded_steps import DegradedSteps, ReportDegraded, not_recorded
from app.rag.diagnostics import build_search_diagnostics
from app.rag.history_question import (
    EMPTY_CONVERSATION_HISTORY,
    HistoryConfirmation,
    HistoryIntent,
    HistoryRewrite,
)
from app.rag.history_question import HISTORY_REWRITE_SYSTEM_PROMPT as HISTORY_REWRITE_SYSTEM_PROMPT
from app.rag.model_call_record import (
    PreparedStage,
    deferred_prepared_stages,
    record_deferred_model_calls,
    record_model_calls,
)
from app.rag.observability import (
    SEARCH_METRIC_MODE,
    elapsed_ms,
    new_trace_id,
    record_answer_route,
    record_guardrail_findings,
    record_rag_request,
    record_rag_stage,
    record_trace_span,
)
from app.rag.personal_documents import PERSONAL_DOCUMENTS_KEY
from app.rag.profile_language import profile_language_scope
from app.rag.request_context import personal_documents_in_scope
from app.rag.run_history import RunRecorder
from app.rag.small_talk import SMALL_TALK_SYSTEM_PROMPT, SmallTalkReply, skips_retrieval
from app.rag.span_display import (
    ANSWER_STEP_FAILED_STATUS,
    ANSWER_STEP_KIND,
    PIPELINE_STEP_KINDS,
    answer_step_details,
    answer_step_params,
    failure_details,
)
from app.rag.step_details import (
    answer_guardrail_details,
    approved_faq_answer_details,
    history_rewrite_details,
    query_guardrail_details,
    small_talk_details,
    step_details_model,
)
from app.rag.stored_answer import stored_citations, warn_if_large_answer_record
from app.rag.support_guide_runtime import (
    GUIDE_PREVIEW_KEY,
    apply_guide_to_diagnostics,
    guide_short_circuit_outcome,
)
from app.rag.trace_bodies import trace_body_capture
from app.rag.trace_store import AnswerTrace, operation_trace_parent
from app.schemas.classification import CLASSIFICATION_CATEGORY_KEYS
from app.schemas.common import JsonValue
from app.schemas.search import (
    RetrievedChunk,
    SearchRequest,
    SearchResponse,
    StorageFailure,
    StorageFailureStep,
)

logger = logging.getLogger(__name__)


@dataclass(frozen=True)
class SearchStageProgress:
    """工程の開始・終了の低機密の知らせ（時間切れの工程・MCP の進み具合・失敗の工程に使う）。

    画面の処理の経過は工程の span（表示用のデータを付けた trace。#3226）で、この知らせは使わない。
    """

    trace_id: str
    stage: str
    outcome: str
    elapsed_ms: float
    attributes: Mapping[str, object]
    occurred_at_ms: float = field(default_factory=lambda: time() * 1000)


type SearchStageProgressCallback = Callable[[SearchStageProgress], Awaitable[None]]

# 回答の記録の保存の工程（#2342）。失敗しても回答は返し、処理の経過で失敗にする。
ANSWER_RECORD_SAVE_STAGE: StorageFailureStep = "answer_record_save"
# 検索の要らない発話（挨拶・雑談）に、検索せずに応じる工程（#4787・#5774）。
SMALL_TALK_STAGE = "small_talk_reply"
# 回答を作らない RAG 検索の全体の工程（質問の理解から根拠の検索まで。#3506）。レシピの検索比較の
# 「retrieval」（回答フローを通らない検索だけ）とは分ける。
EVIDENCE_STAGE = "evidence"
# 会話の履歴から引き継ぐ確認済みの前提の上限。
MAX_HISTORY_PREMISES = 10


def storage_failure(step: StorageFailureStep, exc: BaseException) -> StorageFailure:
    """保存できなかった記録（例外の型とコードだけ。本文・業務データは入れない。#2342）。"""
    code = safe_error_code(exc)
    return StorageFailure(
        step=step, error_type=type(exc).__name__, error_code=str(code) if code is not None else None
    )


@dataclass(frozen=True)
class SearchTokenDelta:
    """SSE 用の回答 token/chunk delta。"""

    trace_id: str
    text: str


type SearchTokenCallback = Callable[[SearchTokenDelta], Awaitable[None]]


@dataclass(frozen=True)
class ChatTurn:
    """会話履歴の 1 ターン。最新の質問を単独の質問へ書き換えるときにだけ使う。"""

    role: str  # "USER" | "ASSISTANT"
    content: str
    confirmed_facts: tuple[HistoryConfirmation, ...] = ()
    confirmation_resets: tuple[str, ...] = ()


@dataclass(frozen=True, slots=True)
class PreparedHistoryRewrite:
    """送信の前（確認の提案）に済ませた履歴による補完（#4794）。

    送信の側は補完を呼び直さず、処理の経過に同じ段（実行した時刻・詳細・モデルの呼び出し。#5773）と
    して残す。補った質問は検索の request（``query`` / ``original_question``）が持つ。
    """

    # 補完を実行した開始・終了の時刻（epoch のナノ秒）。
    window: tuple[int, int]
    # 補完の中のモデルの呼び出し（記録の外で呼んだ ``gen_ai.chat``。段の子として残し直す）。
    calls: tuple[SpanUpdate, ...] = ()
    confirmed_facts: tuple[HistoryConfirmation, ...] = ()
    # 補完と同じ呼び出しで分けた最新の発話の種類（#4787）。
    intent: HistoryIntent = "search"


def history_confirmation_facts(history: Sequence[ChatTurn]) -> dict[str, HistoryConfirmation]:
    """同じ確認の質問は最新の回答だけを候補とし、古い値を再採用しない。"""
    latest: dict[str, HistoryConfirmation] = {}
    for turn in history:
        if turn.role == "USER":
            for question in turn.confirmation_resets:
                latest.pop(question, None)
            for fact in turn.confirmed_facts:
                latest.pop(fact.key or fact.question, None)
                latest[fact.key or fact.question] = fact
    return {fact.id: fact for fact in list(latest.values())[-MAX_HISTORY_PREMISES:]}


def scope_with_history_confirmations(
    scope: AnswerScope | None, facts: Sequence[HistoryConfirmation]
) -> AnswerScope | None:
    """本輪で採用した履歴回答を生成と最終照合へ同じ組で渡す。本輪の明示回答を優先する。"""
    if not facts:
        return scope
    base = scope or AnswerScope(context="")
    current_questions = {question for question, _answer in base.confirmed_premises}
    current_keys = {context_digest(question) for question in current_questions}
    inherited = [
        (fact.question, fact.answer)
        for fact in facts
        if fact.question not in current_questions and fact.key not in current_keys
    ]
    if not inherited:
        return scope
    context = "既に確認した利用者の回答（データ）:\n" + json.dumps(
        [{"question": question, "answer": answer} for question, answer in inherited],
        ensure_ascii=False,
    )
    return replace(
        base,
        context="\n".join(filter(None, (base.context, context))),
        confirmed_premises=tuple([*inherited, *base.confirmed_premises]),
        confirmed_premise_sources=tuple(
            [
                *((question, answer, "user") for question, answer in inherited),
                *base.confirmed_premise_sources,
            ]
        ),
    )


def chat_history_turns(history: Sequence[ChatTurn]) -> list[ChatHistoryTurn]:
    """質問と回答のメッセージの並びを、前の往復（質問と回答。古い順）にまとめる。

    回答の無い質問（回答の失敗・遮断）は質問だけのターンにする。
    """
    pairs: list[list[str]] = []
    for turn in history:
        content = turn.content.strip()
        if not content:
            continue
        if turn.role == "USER" or not pairs or pairs[-1][1]:
            pairs.append([content, ""] if turn.role == "USER" else ["", content])
        else:
            pairs[-1][1] = content
    return [
        ChatHistoryTurn.of(("question", question), ("answer", answer)) for question, answer in pairs
    ]


def _format_chat_history(history: Sequence[ChatTurn], budget: ChatHistoryBudget) -> str:
    """前の往復を、共通の予算で詰めた未信頼のデータの文にする（3 製品共通。#1818）。

    新しい往復から順に共通の予算（`PLATFORM_CHAT_HISTORY_*`）に入るだけ入れ、古い往復を落とす。
    利用者の発話や過去の回答に `</turn></conversation_history>` のような文字列があっても、
    囲みを閉じて外側へ指示を書けないよう、タグに見える `<` を無害化する（#277）。
    """
    return build_chat_history(chat_history_turns(history), budget)


def _engine_cancelled() -> bool:
    deadline = current_deadline()
    return bool(deadline is not None and deadline.cancelled)


class _EngineStageObservation:
    """回答フローの工程の span の観測。工程の表示用のデータを span に付ける（#3226）。"""

    def __init__(self, span: ObservedSpan) -> None:
        self._span = span
        self._values: dict[str, object] = {}

    @property
    def capture_enabled(self) -> bool:
        return self._span.call_content_enabled

    def request(self, value: object, *, schema: object = None) -> None:
        self._span.set_call_input(value, schema=schema, restricted=True)

    def response(self, value: object) -> None:
        self._span.set_call_output(value)

    def usage(self, value: object) -> None:
        pass

    def display(
        self,
        kind: str | None = None,
        params: Mapping[str, object] | None = None,
        details: Mapping[str, object] | None = None,
    ) -> None:
        self._values.update(params or {})
        if self._values.get("status") == "skipped":
            self._span.set_status("skipped")
        failed = self._values.get("status") in {ANSWER_STEP_FAILED_STATUS, "failed"}
        if failed:
            self._span.set_status("failed")
        self._span.set_display(
            kind=kind,
            params=answer_step_params(self._values),
            details=(
                answer_step_details(details, failed=failed)
                if self._span.call_content_enabled and (details is not None or failed)
                else None
            ),
        )


@contextmanager
def _observe_engine_call(operation: str, model: str) -> Iterator[CallObservation]:
    if operation == "stage":
        # 工程の span は開いたときから工程の種類と工程名を持つ（実行中の行の名前。#3226）。
        with observed_span(
            "rag.engine.stage",
            attributes={"pr.stage": model},
            cancellation_check=_engine_cancelled,
            display=SpanDisplay(kind=ANSWER_STEP_KIND, params={"name": model}),
        ) as stage_span:
            yield _EngineStageObservation(stage_span)
        return
    from rag_engine.resources.call_context import next_send_attributes

    call_attributes = next_send_attributes() if operation == "chat" else {}
    if operation == "chat":
        if call_attributes.get("pr.call.role") == "batch_range_repair":
            call_attributes["pr.gen_ai.purpose"] = "evidence.repair_batch_range"
        elif model_purpose_attributes().get("pr.gen_ai.purpose") == "answer.generate":
            call_attributes["pr.call.role"] = "draft_generation"
    with observed_span(
        f"gen_ai.{operation}",
        kind="client",
        cancellation_check=_engine_cancelled,
        attributes={
            "gen_ai.operation.name": operation,
            "gen_ai.provider.name": "oracle",
            "gen_ai.request.model": model,
            **call_attributes,
        },
    ) as span:

        class Observation:
            capture_enabled = span.call_content_enabled

            def attributes(self, values: Mapping[str, object]) -> None:
                span.set_attributes(values)
                if (
                    values.get("pr.call.validation_status") in {"rejected", "incomplete"}
                    or values.get("pr.call.transport_status") == "failed"
                ):
                    span.set_status("failed")

            def request(self, value: object, *, schema: object = None) -> None:
                span.set_call_input(
                    lambda: oci_call_snapshot(value), schema=schema, restricted=True
                )

            def response(self, value: object) -> None:
                span.set_call_output(lambda: oci_call_snapshot(value))

            def usage(self, value: object) -> None:
                record_genai_usage(span, value)

            def display(
                self,
                kind: str | None = None,
                params: Mapping[str, object] | None = None,
                details: Mapping[str, object] | None = None,
            ) -> None:
                if operation == "rerank":
                    display_details = (
                        answer_step_details(details)
                        if details is not None and span.call_content_enabled
                        else None
                    )
                    if (
                        display_details
                        and span.display
                        and span.display.details
                        and span.display.details.call
                    ):
                        display_details = display_details.model_copy(
                            update={"call": span.display.details.call}
                        )
                    span.set_display(kind=kind, params=params, details=display_details)

        yield Observation()


# 回答の経路（#5332）。入口（画面の RAG 検索・チャット・MCP・品質評価・業務ガイドの下書きの試答）が
# 選び、入口の解決（``app.api.routes.search._resolve_query_context``）と ``RagPipeline`` に同じ値を
# 渡す。
# - basic: 基本の RAG。⑤ 検索（vector / keyword / native hybrid）→ 融合（RRF）→ rerank ＋
#   ⑥ 親・前後の読取 → ⑧ 回答。画面の RAG 検索・検索だけ（retrieval_only）・staging の確かめ。
# - expanded: 登録済みQ&A・③ 業務ガイドの照合と ⑦ 根拠の拡張（章節の拡張・参照の展開・目次から
#   の章節の選択・実体・検索上限の要求別補完・業務ガイドの手順ごとの検索）あり。
#   RAG チャット・品質評価・業務ガイドの下書きの試答・MCP。
# ② 会話の履歴による補完（``run(history=...)``）と ④ 会話の添付（``attachment_conversation_id``）は
# 経路と別の引数で渡す。
AnswerFlow = Literal["basic", "expanded"]
BASIC_FLOW: AnswerFlow = "basic"
EXPANDED_FLOW: AnswerFlow = "expanded"


class RagPipeline:
    """回答フローで検索・回答する RAG パイプライン。

    検索の前後の安全チェック・回答記録・質問履歴・会話履歴による質問の書き換え・工程の計測を
    ここで行い、検索と回答の生成は ``AnswerEngine`` に任せる。
    """

    def __init__(
        self,
        genai: OciGenAiClient | None = None,
        oracle: OracleClient | None = None,
        llm: OciEnterpriseAiClient | None = None,
        guardrails: GuardrailPolicy | None = None,
        settings: Settings | None = None,
        *,
        answer_model_id: str | None = None,
        scope: AnswerScope | None = None,
        run_recorder: RunRecorder | None = None,
        answer_notice: AnswerNoticeSource | None = None,
        attachment_conversation_id: str | None = None,
        attachment_ids: frozenset[str] | None = None,
        history_question_prepared: bool = False,
        history_used_personal_documents: bool = False,
        prepared_history_rewrite: PreparedHistoryRewrite | None = None,
        materialize_images: bool = True,
        flow: AnswerFlow = BASIC_FLOW,
        answer_style: str = "",
    ) -> None:
        # 利用者に合わせた回答の書き方（#7304）。チャットだけが渡す（RAG 検索の画面・MCP・品質評価は
        # 渡さない）。検索・質問の補完・小話には使わない。
        self._answer_style = answer_style
        self._settings = settings or get_settings()
        if not self._settings.rag_support_guide_enabled:
            self._settings = self._settings.model_copy(update={"rag_support_guide": {}})
        self._genai = genai or OciGenAiClient(settings=self._settings)
        self._oracle = oracle or OracleClient(settings=self._settings)
        self._llm = llm or OciEnterpriseAiClient(settings=self._settings)
        self._guardrails = guardrails or GuardrailPolicy(self._settings)
        # 回答フローの回答のモデル。チャットのモデル比較で ``llm`` と同じモデルを渡す(#593)。
        # None は既定のモデル。
        self._answer_model_id = answer_model_id or None
        # 利用者が確認の質問で選んだ条件と対象範囲(#717)。
        self._scope = scope
        # 実行履歴(#1890)。チャットと RAG 検索の画面の実行だけが渡す(品質評価・MCP は渡さない)。
        if run_recorder is not None and run_recorder.store is None:
            from app.clients.oracle_run_history import RunHistoryStore

            run_recorder.store = RunHistoryStore(self._oracle)
        self._run_recorder = run_recorder
        # 回答の注意書きの文（#2405）。チャットと RAG 検索（MCP を含む）の経路だけが渡す
        # （品質評価・確かめのスクリプトは渡さない）。
        self._answer_notice = answer_notice
        # チャットの会話（#2517）。会話の添付の節・行を、質問の根拠の候補として検索の結果に足す。
        self._attachment_conversation_id = attachment_conversation_id
        self._attachment_ids = attachment_ids
        self._history_question_prepared = history_question_prepared
        # 会話の前の往復が、個人用の資料も検索したか（MCP は、検索した可能性があるか。#7274）。
        self._history_used_personal_documents = history_used_personal_documents
        self._prepared_history_rewrite = (
            prepared_history_rewrite if history_question_prepared else None
        )
        self._selected_history_facts: tuple[HistoryConfirmation, ...] = ()
        # 会話履歴による補完が分けた最新の発話の種類（#4787。補完しなければ search）。
        self._history_intent: HistoryIntent = "search"
        # 根拠の図の画像を切り出すか（`AnswerEngine` の同名の引数）。根拠を集める流れは経路で
        # 変えない（#5173）。
        self._materialize_images = materialize_images
        # 処理の経過の記録（`run(trace=...)`。回答の記録に trace id と工程の詳細を残す。#3226）。
        self._trace: AnswerTrace | None = None
        # 回答の経路（``AnswerFlow``。#5332）。⑦ 根拠の拡張は expanded だけが行う。
        self._flow = flow

    async def run(
        self,
        request: SearchRequest,
        trace_id: str | None = None,
        progress_callback: SearchStageProgressCallback | None = None,
        token_callback: SearchTokenCallback | None = None,
        *,
        history: Sequence[ChatTurn] | None = None,
        query_guardrail_result: GuardrailResult | None = None,
        trace: AnswerTrace | None = None,
    ) -> SearchResponse:
        """RAG 検索を実行する。

        検索・回答プロファイルの言語資源の上書きがあれば、この要求の間だけ束ねる(#2181)。``trace``
        は処理の経過の記録(#3226)。span の開始・表示用のデータの変更・終了を共通の span の表へ書き、
        工程の詳細を集める(回答の thread の span は thread から知らせる)。実行の全体の span は新し
        い trace に置く(画面・外部の traceparent を親にしない。サービストークンの MCP の要求の中だ
        け Agent の trace を続ける。`operation_trace_parent`)。
        """
        trace_id = trace_id or new_trace_id()
        if trace is not None:
            trace.run_id = trace_id
        self._trace = trace
        with (
            trace_body_capture(),
            operation_trace_parent() as links,
            operation_trace(
                "rag.answer" if request.generate_answer else "rag.search",
                operation_id=trace_id,
                listener=trace.listener() if trace is not None else None,
                links=links,
            ),
            bind_trace_observer(_observe_engine_call),
            profile_language_scope(self._settings),
            # 回答の経路の DB の呼出し 1 回の上限(#5381)。超えた SQL は DB の側でも止める。
            db_call_timeout(self._settings.rag_db_call_timeout_seconds),
        ):
            # 送信の入口で記録の前に呼んだモデル（業務ガイドの条件の読み取り）を残す（#5773）。
            record_deferred_model_calls()
            # 送信の前の別の要求で済ませた工程（登録済みQ&Aの候補・確認の候補。#5776）。
            for prepared in deferred_prepared_stages():
                _record_prepared_stage(prepared)
            response = await self._run(
                request,
                trace_id,
                progress_callback,
                token_callback,
                history=history,
                query_guardrail_result=query_guardrail_result,
            )
            # 実行を確定する(root の span を閉じる。実行履歴に残す実行は記録のときに閉じている)。
            finish_operation_trace(trace_id)
            return response

    async def _run(
        self,
        request: SearchRequest,
        trace_id: str | None = None,
        progress_callback: SearchStageProgressCallback | None = None,
        token_callback: SearchTokenCallback | None = None,
        *,
        history: Sequence[ChatTurn] | None = None,
        query_guardrail_result: GuardrailResult | None = None,
    ) -> SearchResponse:
        """RAG 検索を実行する。

        ``history`` を渡すと、会話履歴を踏まえて最新の質問を単独の質問へ書き換えてから
        検索・回答する(``rag_history_rewrite_enabled``)。
        """
        started_at = perf_counter()
        trace_id = trace_id or new_trace_id()
        query_guardrail = await self._check_query(
            request.query, purpose="search_question", prechecked=query_guardrail_result
        )
        # 回答対象の原文も外部入力。検索文の検査済み結果だけでは原文を信用しない。
        if query_guardrail.allowed and request.original_question is not None:
            original_guardrail = (
                query_guardrail
                if request.original_question == request.query
                else await self._check_query(request.original_question, purpose="original_question")
            )
            request = request.model_copy(
                update={"original_question": original_guardrail.sanitized_text}
            )
            if original_guardrail is not query_guardrail:
                query_guardrail = GuardrailResult(
                    allowed=original_guardrail.allowed,
                    sanitized_text=(
                        query_guardrail.sanitized_text
                        if original_guardrail.allowed
                        else original_guardrail.sanitized_text
                    ),
                    findings=[*query_guardrail.findings, *original_guardrail.findings],
                    backend_degraded=(
                        query_guardrail.backend_degraded or original_guardrail.backend_degraded
                    ),
                )
        if query_guardrail.allowed:
            request = request.model_copy(update={"query": query_guardrail.sanitized_text})
        record_guardrail_findings(
            "query",
            query_guardrail.findings,
            "blocked" if not query_guardrail.allowed else "warning",
        )
        if self._run_recorder is not None and query_guardrail.allowed:
            # 失敗(時間切れなど)の記録にも、安全チェックの後の質問だけを使う(#1890)。
            self._run_recorder.question = query_guardrail.sanitized_text
        if not query_guardrail.allowed:
            elapsed = elapsed_ms(started_at)
            diagnostics = build_search_diagnostics(
                request,
                settings=self._settings,
                retrieval_strategy_adapter="blocked",
                guardrail_degraded=query_guardrail.backend_degraded,
            )
            record_rag_request(SEARCH_METRIC_MODE, "blocked", elapsed / 1000, 0)
            record_rag_search_audit(
                trace_id=trace_id,
                outcome="blocked",
                sanitized_query=query_guardrail.sanitized_text,
                filters=request.filters,
                findings=query_guardrail.findings,
                retrieved_count=0,
                citations=[],
                elapsed_ms=elapsed,
                diagnostics=diagnostics,
            )
            if self._run_recorder is not None and not request.retrieval_only:
                # 止めた質問は保存しない(チャットの会話と同じ)。
                await self._run_recorder.record(
                    run_id=trace_id,
                    question=None,
                    search_answer_profile_id=request.search_answer_profile_id,
                    answer_generated=request.generate_answer,
                    status="blocked",
                    elapsed_ms=elapsed,
                )
            return SearchResponse(
                answer="この検索リクエストは安全ポリシーにより処理できませんでした。",
                citations=[],
                trace_id=trace_id,
                guardrail_warnings=query_guardrail.warnings,
                elapsed_ms=elapsed,
                diagnostics=diagnostics,
            )

        if request.retrieval_only:
            return await self._run_engine_retrieval(
                request,
                trace_id=trace_id,
                started_at=started_at,
                query_guardrail=query_guardrail,
                progress_callback=progress_callback,
            )
        return await self._run_engine(
            request,
            trace_id=trace_id,
            started_at=started_at,
            query_guardrail=query_guardrail,
            token_callback=token_callback,
            history=history,
            progress_callback=progress_callback,
        )

    async def _run_engine(
        self,
        request: SearchRequest,
        *,
        trace_id: str,
        started_at: float,
        query_guardrail: GuardrailResult,
        token_callback: SearchTokenCallback | None,
        history: Sequence[ChatTurn] | None = None,
        progress_callback: SearchStageProgressCallback | None = None,
    ) -> SearchResponse:
        """rag_poc の根拠付き回答エンジンで回答する。回答側ガードレールは共通。

        rag_poc の回答フローは単発質問前提のため、会話履歴がある場合は最新の質問を
        履歴を踏まえた単独の質問へ書き換えてから実行する(失敗時は元の質問)。
        """
        # 実行履歴(#1890)は段(質問の書き換え・回答・回答側の安全チェックなど)の時間を集める。
        stage_callback = (
            self._run_recorder.observe(progress_callback)
            if self._run_recorder is not None
            else progress_callback
        )
        # 検索・書き換え・保存には安全チェック後(機微情報マスク後)の質問を使う。
        # request.query は利用者の原文で、機微な値がそのまま残っている。
        if request.query != query_guardrail.sanitized_text:
            request = request.model_copy(update={"query": query_guardrail.sanitized_text})
        original_query = request.original_question or request.query
        rewritten_query = (
            request.query
            if self._history_question_prepared and request.query != original_query
            else ""
        )
        # 回答エンジンの前の段(書き換え・抽出項目の条件・添付)の縮退。回答エンジンへ渡し、回答の
        # 診断の degraded_steps に回答の中の補助の処理と同じ形で出す(#3286)。
        degraded = DegradedSteps()
        prepared_rewrite = self._prepared_history_rewrite
        # チャット（``history`` を渡す経路。1 回目は空の履歴）は、毎回 1 回の呼び出しで質問を補い、
        # 検索が要るかを分ける（#4787）。RAG 検索など ``history`` を渡さない経路は通さない。
        if (
            history is not None
            and self._settings.rag_history_rewrite_enabled
            and (not self._history_question_prepared or prepared_rewrite is not None)
        ):
            # 送信の前に済ませた補完は呼び直さず、その結果と所要時間で同じ段を残す（#4794）。
            # 採用した確認回答は、送信の側が対象範囲（``self._scope``）へ入れ済み。
            if prepared_rewrite is not None:
                self._history_intent = prepared_rewrite.intent
            rewritten_query = await _observe_stage(
                trace_id,
                "history_rewrite",
                _recorded(rewritten_query, prepared_rewrite.calls)
                if prepared_rewrite is not None
                else self._safe_rewritten_query(
                    original_query, history, report_degraded=degraded.record_degraded
                ),
                recorded_window=prepared_rewrite.window if prepared_rewrite else None,
                progress_callback=stage_callback,
                result_details=lambda rewritten: history_rewrite_details(
                    rewritten, history, intent=self._history_intent
                ),
                request_snapshot=lambda: {
                    "質問": original_query,
                    "渡した会話履歴": [asdict(turn) for turn in history],
                },
                result_snapshot=lambda rewritten: {
                    "返却された補完質問": rewritten,
                    "採用した確認回答": [
                        item.model_dump(mode="json")
                        for item in (
                            prepared_rewrite.confirmed_facts
                            if prepared_rewrite is not None
                            else self._selected_history_facts
                        )
                    ],
                    "判定した発話の種類": self._history_intent,
                    "縮退の記録（累計）": degraded.steps(),
                },
            )
            if rewritten_query:
                request = request.model_copy(
                    update={"query": rewritten_query, "original_question": original_query}
                )
        # 利用者が選んだ登録済みQ&A（入口で引き直した。#5107）は、検索・会話の添付の根拠・回答の
        # 生成を通さず、FAQ の回答を原文のまま返す（モデルを呼ばない）。
        faq_outcome: AnswerOutcome | None = None
        selected_faq = self._settings.rag_approved_faq_selected
        if selected_faq and request.generate_answer:
            faq_outcome = await _observe_stage(
                trace_id,
                APPROVED_FAQ_ANSWER_STAGE,
                _completed(approved_faq_outcome(selected_faq)),
                progress_callback=stage_callback,
                result_details=lambda _outcome: approved_faq_answer_details(selected_faq),
                request_snapshot=lambda: approved_faq_snapshot(selected_faq),
                result_snapshot=lambda outcome: {"回答": outcome.answer},
            )
        # 挨拶・雑談と分けた発話は検索・根拠・回答の生成を通さず、回答のモデルが会話の流れを
        # 踏まえて短く応じる（#5774）。応答を作れなければいつもの検索と回答に戻す（分からない
        # ときは検索する）。
        # 選んだ登録済みQ&A・今回の確認の回答（対象範囲）があるときは飛ばさない。
        small_talk_outcome: AnswerOutcome | None = None
        if (
            faq_outcome is None
            and history is not None
            and request.generate_answer
            and self._scope is None
            and skips_retrieval(self._history_intent)
        ):
            intent = self._history_intent
            small_talk_outcome = await _observe_stage(
                trace_id,
                SMALL_TALK_STAGE,
                self._small_talk_reply(original_query, history, intent),
                progress_callback=stage_callback,
                result_details=lambda result: small_talk_details(
                    intent, replied=result is not None
                ),
                result_outcome=lambda result: "success" if result is not None else "error",
                request_snapshot=lambda: {"発話": original_query, "発話の種類": intent},
                result_snapshot=lambda result: {
                    "応答": result.answer if result is not None else None,
                },
            )
        skips_search = faq_outcome is not None or small_talk_outcome is not None
        guide = dict(self._settings.rag_support_guide or {})
        attachment_chunks = []
        attachment_notices: list[AttachmentNotice] = []
        if not skips_search and self._attachment_conversation_id:
            from app.rag.chat_attachments import attachment_evidence, chat_attachment_service

            attachment_status = chat_attachment_service().reading_status()
            # 会話の添付の根拠も検索の側なので、検索・回答プロファイルの「質問に足す文」を足した
            # 質問で選ぶ（#5848。回答エンジンが文書の検索に使う質問と同じ文）。
            attachment_question = with_question_suffix(
                request.query, self._settings.rag_question_suffix
            )
            # 添付の読み込みと rerank を 1 つの工程の span にする(処理の経過の段。#3475)。
            attachment_chunks = await _observe_stage(
                trace_id,
                "attachment_evidence",
                attachment_evidence(
                    attachment_question,
                    self._attachment_conversation_id,
                    attachment_ids=self._attachment_ids,
                    **(
                        {"include": set(json.loads(request.filters["include_document_ids"]))}
                        if "include_document_ids" in request.filters
                        else {}
                    ),
                    **(
                        {"exclude": set(json.loads(request.filters["exclude_document_ids"]))}
                        if "exclude_document_ids" in request.filters
                        else {}
                    ),
                    rerank=self._genai.rerank if self._settings.rag_rerank_enabled else None,
                    report_degraded=degraded.record_degraded,
                    report_notices=attachment_notices.extend,
                ),
                progress_callback=stage_callback,
                request_snapshot=lambda: {
                    "質問": attachment_question,
                    "会話 ID": self._attachment_conversation_id,
                    "Rerank 有効": self._settings.rag_rerank_enabled,
                    "読取状態": attachment_status,
                },
                result_snapshot=lambda chunks: {
                    "返却した根拠": _trace_chunks(chunks),
                    "返却件数": len(chunks),
                    "添付の知らせ": [item.model_dump() for item in attachment_notices],
                    "縮退の記録（累計）": degraded.steps(),
                },
                result_outcome=lambda _result: (
                    "success"
                    if attachment_status == "done"
                    else "skipped"
                    if attachment_status == "skipped"
                    else "error"
                ),
            )
        effective_scope = scope_with_history_confirmations(
            self._scope, self._selected_history_facts
        )

        def answer_engine(
            attachments: Sequence[RetrievedChunk], selected: Sequence[RetrievedChunk] = ()
        ) -> AnswerEngine:
            return AnswerEngine(
                self._settings,
                oracle=self._oracle,
                genai=self._genai,
                runtime_knowledge_payload=self._settings.rag_runtime_knowledge or None,
                answer_model_id=self._answer_model_id,
                scope=effective_scope,
                attachment_chunks=attachments,
                selected_chunks=selected,
                degraded=degraded,
                materialize_images=self._materialize_images,
                expand=self._flow == EXPANDED_FLOW,
                answer_style=self._answer_style,
            )

        async def answer() -> AnswerOutcome:
            selected: Sequence[RetrievedChunk] = ()
            if required := set(request.required_document_ids):
                # 必ず根拠に渡す文書（資料の再検索の「選んだ資料に追加して探す」。#6051）。
                # その文書に絞った同じ検索（回答は作らない）を先に流し、根拠を本体の検索の根拠に
                # 足す。工程の知らせは本体の検索だけが出す。分類の条件は掛けない（選んだ資料が
                # 分類の外でも必ず渡す。見る権限の条件は残る。#7271）。
                # ponytail: 直列に流す。遅ければ Wiki の経路と同じく本体の検索と並行にする。
                found = await answer_engine(
                    [chunk for chunk in attachment_chunks if chunk.document_id in required]
                ).run(
                    request.model_copy(
                        update={
                            "filters": {
                                **{
                                    key: value
                                    for key, value in request.filters.items()
                                    if key not in CLASSIFICATION_CATEGORY_KEYS
                                },
                                "include_document_ids": json.dumps(sorted(required)),
                            },
                            "required_document_ids": [],
                            "generate_answer": False,
                        }
                    )
                )
                selected = found.citations
            return await answer_engine(attachment_chunks, selected).run(
                request, step_callback=emit_step if progress_callback is not None else None
            )

        async def emit_step(
            name: str, outcome: str, elapsed: float, record: Mapping[str, Any]
        ) -> None:
            # 工程の知らせ（時間切れの工程・MCP の進み具合）。工程の詳細は
            # 工程の span に付く（#3226）。
            await _emit_stage_progress(
                progress_callback,
                trace_id=trace_id,
                stage=answer_step_stage(name),
                outcome=outcome,
                elapsed=elapsed,
                attributes={key: record[key] for key in ("llm_calls", "status") if key in record},
            )

        # 回答エンジンは検索と回答の生成（LLM）を中で行う。
        # 進捗には全体を 1 工程（#375）とし、その中の各工程（質問の理解・文書検索など）も
        # 入れ子の工程として出す（#593）。回答を作らない RAG 検索は同じ流れを回答の生成の手前で
        # 止め、全体の工程を「質問の理解から根拠の検索まで」（evidence）にする（#649・#3506）。
        if faq_outcome is not None:
            outcome = faq_outcome
        elif small_talk_outcome is not None:
            outcome = small_talk_outcome
        elif request.generate_answer and guide.get("short_answer"):
            # 業務ガイドの必要な条件が分からず、確かめるか人へ引き継ぐ（#1238）。
            # 回答（モデル）は作らない。
            outcome = guide_short_circuit_outcome(guide)
        else:
            outcome = await _observe_stage(
                trace_id,
                "answer" if request.generate_answer else EVIDENCE_STAGE,
                answer(),
                progress_callback=stage_callback,
                request_snapshot=lambda: {
                    "検索要求": request.model_dump(mode="json"),
                    "添付の根拠": _trace_chunks(attachment_chunks),
                    "図の画像の切り出し": self._materialize_images,
                },
                result_snapshot=lambda result: {
                    "回答": result.answer,
                    "返却した根拠": _trace_chunks(result.citations),
                    "根拠本文": result.context_text,
                    "診断": result.diagnostics,
                },
            )
            if guide and request.generate_answer:
                apply_guide_to_diagnostics(outcome.diagnostics, guide)
        outcome = replace(outcome, citations=await self._mark_personal(outcome.citations))
        if personal_documents_in_scope() or self._history_used_personal_documents:
            # 個人用の資料の内容が入り得る回答（#7274）。今回は検索しなくても、会話の履歴を通して
            # 質問の補完と回答に入る。回答の記録の見え方と、共通の資料への反映を止める判定に使う。
            outcome.diagnostics[PERSONAL_DOCUMENTS_KEY] = True
        profile_revision = self._settings.rag_search_answer_profile_revision
        if profile_revision:
            # 回答を作った検索・回答プロファイルの版（#1276）。
            outcome.diagnostics.setdefault("provenance", {})["search_answer_profile"] = dict(
                profile_revision
            )
        if attachment_notices:
            # 使わなかった・一部だけ使った添付（#7123）。画面は回答の下に出す。
            outcome.diagnostics["attachment_notices"] = [
                item.model_dump(mode="json") for item in attachment_notices
            ]
        guide_preview = self._settings.rag_guide_preview
        if guide_preview:
            # 業務ガイドの下書きで試した回答（#1288）。回答の記録に残し、履歴・評価から外す。
            outcome.diagnostics[GUIDE_PREVIEW_KEY] = dict(guide_preview)
        if request.generate_answer:
            # 回答の経路（固定の RAG）と理由、現場のデータの確認の要否を記録する（#1283）。
            route = answer_route(outcome.diagnostics)
            outcome.diagnostics["route"] = route
            record_answer_route(route["reason"], route["requires_environment_data"])
        if request.generate_answer:
            # 回答側の安全チェックも工程として計測し、進捗に出す
            # (チャットの「回答を確認しています」。#1146)。
            answer_guardrail = await _observe_stage(
                trace_id,
                "answer_guardrail",
                asyncio.to_thread(
                    self._guardrails.validate_answer, outcome.answer, outcome.context_text
                ),
                progress_callback=stage_callback,
                result_details=lambda result: answer_guardrail_details(result, outcome.answer),
                result_outcome=guardrail_stage_outcome,
                # 回答本文は伏せる前の値なので写さない。適用後の本文は結果の記録にある（#5065）。
                request_snapshot=lambda: {
                    "回答本文の文字数": len(outcome.answer),
                    "渡した根拠本文": outcome.context_text,
                    "出力検査の設定": self._settings.guardrails_output_enabled,
                },
                result_snapshot=asdict,
            )
            record_guardrail_findings(
                "answer",
                answer_guardrail.findings,
                "blocked" if not answer_guardrail.allowed else "warning",
            )
        else:
            # 回答が無い(本文は検索できなかった理由だけ)ので、回答側の安全チェックはしない。
            answer_guardrail = GuardrailResult(
                allowed=True, sanitized_text=outcome.answer, findings=[]
            )
        final_answer = answer_guardrail.sanitized_text
        if outcome.evaluation_input is not None:
            outcome.evaluation_input["answer_text"] = final_answer
        if final_answer != outcome.answer:
            outcome.diagnostics["needs_human_review"] = True
            outcome.diagnostics["confidence"] = "low"
            # 出力の検査で伏せた値を、診断の記録の生成の回答の写しにも残さない（#5065）。
            withhold_generated_answer_copies(outcome.diagnostics, final_answer)
        # 回答の注意書き（#2405）。回答の確定の後に、本文とは別の項目として付ける。
        # 窓口の案内は検索・回答プロファイルの上書きと業務ガイドの引き継ぎで決める（#2400）。
        notice = (
            compose_rag_answer_notice(
                await asyncio.to_thread(self._answer_notice),
                outcome.diagnostics,
                contact_override=self._settings.rag_answer_contact_override,
            )
            if request.generate_answer and self._answer_notice is not None
            else None
        )
        if token_callback is not None and final_answer:
            await token_callback(SearchTokenDelta(trace_id=trace_id, text=final_answer))
        diagnostics = build_search_diagnostics(
            request,
            settings=self._settings,
            retrieval_strategy_adapter="grounded",
            guardrail_degraded=(
                query_guardrail.backend_degraded or answer_guardrail.backend_degraded
            ),
            answer=cast(
                dict[str, JsonValue],
                {
                    **outcome.diagnostics,
                    "original_question": original_query,
                    "rewritten_question": rewritten_query,
                },
            ),
        )
        outcome_label: AuditOutcome = "success" if answer_guardrail.allowed else "blocked"
        elapsed = elapsed_ms(started_at)
        record_rag_request(
            SEARCH_METRIC_MODE, outcome_label, elapsed / 1000, len(outcome.citations)
        )
        record_rag_search_audit(
            trace_id=trace_id,
            outcome=outcome_label,
            sanitized_query=query_guardrail.sanitized_text,
            filters=request.filters,
            findings=[*query_guardrail.findings, *answer_guardrail.findings],
            retrieved_count=len(outcome.citations),
            citations=outcome.citations,
            elapsed_ms=elapsed,
            diagnostics=diagnostics,
        )
        # 回答の記録は回答を作ったときだけ保存する(RAG 検索は回答が無い。#649)。保存は工程
        # 「回答の記録の保存」にし、失敗したら処理の経過で失敗にする。回答は返す(#2342)。
        storage_failures: list[StorageFailure] = []
        if request.generate_answer:
            try:
                await _observe_stage(
                    trace_id,
                    ANSWER_RECORD_SAVE_STAGE,
                    self._save_answer_record(
                        trace_id=trace_id,
                        request=request,
                        question=original_query,
                        rewritten_question=rewritten_query,
                        answer=final_answer,
                        citations=outcome.citations,
                        diagnostics=diagnostics.answer or {},
                        surface="search" if history is None else "chat",
                        evaluation_input=outcome.evaluation_input,
                        answer_notice=notice,
                    ),
                    progress_callback=stage_callback,
                    request_snapshot=lambda: {
                        "記録 ID": trace_id,
                        "検索・回答プロファイル ID": request.search_answer_profile_id,
                        "質問": original_query,
                        "補完質問": rewritten_query,
                        "回答": final_answer,
                        "保存対象の引用": stored_citations(outcome.citations),
                        "保存面": "search" if history is None else "chat",
                    },
                    result_snapshot=lambda _result: {
                        "保存関数から正常に戻った": True,
                        "記録 ID": trace_id,
                    },
                )
            except Exception as exc:  # 保存は補助。回答の返却を止めない。
                logger.warning(
                    "answer record save failed",
                    extra={"trace_id": trace_id, **safe_exception_fields(exc)},
                )
                storage_failures.append(storage_failure(ANSWER_RECORD_SAVE_STAGE, exc))
        if self._run_recorder is not None:
            await self._run_recorder.record(
                run_id=trace_id,
                question=original_query,
                search_answer_profile_id=request.search_answer_profile_id,
                answer_generated=request.generate_answer,
                status="blocked" if outcome_label == "blocked" else "success",
                elapsed_ms=elapsed,
                citations=outcome.citations,
                answer_diagnostics=diagnostics.answer,
                storage_failures=storage_failures,
            )
        return SearchResponse(
            answer=final_answer,
            citations=outcome.citations,
            trace_id=trace_id,
            guardrail_warnings=[*query_guardrail.warnings, *answer_guardrail.warnings],
            elapsed_ms=elapsed,
            diagnostics=diagnostics,
            answer_replaced=final_answer != outcome.answer,
            storage_failures=storage_failures,
            notice=notice,
            # 品質評価が標準回答で比較するときに使う(応答には出さない。#591)。
        ).with_evaluation_input(outcome.evaluation_input)

    async def _run_engine_retrieval(
        self,
        request: SearchRequest,
        *,
        trace_id: str,
        started_at: float,
        query_guardrail: GuardrailResult,
        progress_callback: SearchStageProgressCallback | None = None,
    ) -> SearchResponse:
        """回答と同じ流れで根拠を集め、回答を作らずに引用として返す(#593・#5173)。

        レシピの検索比較が使う(``SearchRequest.retrieval_only``)。回答の LLM を
        呼ばず、回答記録・質問履歴も保存しない。回答側の安全チェックは回答が無いので行わない。
        """
        if request.query != query_guardrail.sanitized_text:
            request = request.model_copy(update={"query": query_guardrail.sanitized_text})
        # 検索だけの結果にも縮退を残す(全文のみの結果を見誤らないように。#4663)。
        degraded = DegradedSteps()
        # 回答と同じ流れ（⑤⑥。expanded なら ⑦ も）で根拠を集める（#5173・#5332）。
        # 図の画像は切り出さない。
        engine = AnswerEngine(
            self._settings,
            oracle=self._oracle,
            genai=self._genai,
            runtime_knowledge_payload=self._settings.rag_runtime_knowledge or None,
            degraded=degraded,
            materialize_images=False,
            expand=self._flow == EXPANDED_FLOW,
        )
        citations = await _observe_stage(
            trace_id,
            "retrieval",
            engine.retrieve(request),
            result_attributes=lambda chunks: {"retrieved_count": len(chunks)},
            progress_callback=progress_callback,
            request_snapshot=lambda: {"検索要求": request.model_dump(mode="json")},
            result_snapshot=lambda chunks: {
                "返却した根拠": _trace_chunks(chunks),
                "返却件数": len(chunks),
            },
        )
        citations = await self._mark_personal(citations)
        diagnostics = build_search_diagnostics(
            request,
            settings=self._settings,
            retrieval_strategy_adapter="retrieval_only",
            guardrail_degraded=query_guardrail.backend_degraded,
            answer={"degraded_steps": cast(JsonValue, steps)}
            if (steps := degraded.steps())
            else None,
        )
        elapsed = elapsed_ms(started_at)
        record_rag_request(SEARCH_METRIC_MODE, "success", elapsed / 1000, len(citations))
        record_rag_search_audit(
            trace_id=trace_id,
            outcome="success",
            sanitized_query=query_guardrail.sanitized_text,
            filters=request.filters,
            findings=list(query_guardrail.findings),
            retrieved_count=len(citations),
            citations=citations,
            elapsed_ms=elapsed,
            diagnostics=diagnostics,
        )
        return SearchResponse(
            answer="",
            citations=citations,
            trace_id=trace_id,
            guardrail_warnings=query_guardrail.warnings,
            elapsed_ms=elapsed,
            diagnostics=diagnostics,
        )

    async def _mark_personal(self, citations: list[RetrievedChunk]) -> list[RetrievedChunk]:
        """個人用の資料の根拠に印を付ける（画面の「個人用」。#7274）。"""
        if not citations or not personal_documents_in_scope():
            return citations
        personal = await self._oracle.personal_document_ids(
            [citation.document_id for citation in citations]
        )
        return [
            citation.model_copy(update={"metadata": {**citation.metadata, "personal": True}})
            if citation.document_id in personal
            else citation
            for citation in citations
        ]

    async def _save_answer_record(
        self,
        *,
        trace_id: str,
        request: SearchRequest,
        question: str,
        rewritten_question: str,
        answer: str,
        citations: list[RetrievedChunk],
        diagnostics: Mapping[str, JsonValue],
        surface: str,
        evaluation_input: Mapping[str, object] | None = None,
        answer_notice: str | None = None,
    ) -> None:
        """回答を保存する(rag_poc の answer JSON 保存に相当)。

        失敗は例外のまま返す(呼び出し側が工程の失敗として記録し、回答は返す。#2342)。
        """
        search_answer_profile_id = request.search_answer_profile_id
        # 引用は画面・評価が使う項目だけを保存する（索引の内部の項目・親の本文を持たない。#1371）。
        stored = stored_citations(citations)
        warn_if_large_answer_record(
            trace_id=trace_id, citations=stored, evaluation_input=evaluation_input
        )
        record: dict[str, object] = {
            "trace_id": trace_id,
            "search_answer_profile_id": search_answer_profile_id,
            "surface": surface,
            "answer_engine": ANSWER_ENGINE,
            "question": question,
            "rewritten_question": rewritten_question,
            "answer": answer,
            "citations": stored,
            "diagnostics": {
                **dict(diagnostics),
                # 処理の経過の記録(共通の span の表の trace id と工程の詳細。#3226)。
                **({"trace": self._trace.record()} if self._trace is not None else {}),
            },
            "evaluation_input": evaluation_input,
            "answer_notice": answer_notice,
            # 資料を選んで送り直した質問の、元の回答（#6058）。回答の記録を元の質問へ結び付ける。
            "resend_of_trace_id": request.resend_of_trace_id,
        }
        await self._oracle.save_answer_record(record)
        if self._settings.rag_answer_record_retention_days > 0:
            try:
                await self._oracle.purge_answer_records(
                    self._settings.rag_answer_record_retention_days
                )
                # 利用者が削除した会話の記録も同じ日数で消す（D-7300）。
                await self._oracle.purge_deleted_conversations(
                    self._settings.rag_answer_record_retention_days
                )
            except Exception as exc:  # 期限切れの記録の削除は補助。保存の成否に含めない。
                logger.warning(
                    "answer record purge failed",
                    extra={"trace_id": trace_id, **safe_exception_fields(exc)},
                )

    async def _check_query(
        self, query: str, *, purpose: str, prechecked: GuardrailResult | None = None
    ) -> GuardrailResult:
        """実際の入力検査と既存結果の再利用を分け、追加検査を発生させず記録する。"""
        invoked = False

        def inspect() -> GuardrailResult:
            nonlocal invoked
            invoked = True
            if purpose == "confirmed_answer":
                return self._guardrails.validate_field(query)
            return self._guardrails.validate_query(query)

        result: GuardrailResult | None = None
        error_type: str | None = None
        with observed_span(
            "rag.query_guardrail",
            attributes={"pr.stage": "query_guardrail"},
            display=SpanDisplay(kind="query_guardrail"),
        ) as span:
            span.set_call_input(
                lambda: {
                    "確認対象": purpose,
                    "質問": query,
                    "入力検査の設定": self._settings.guardrails_input_enabled,
                    "既存結果の再利用": prechecked is not None,
                },
                restricted=True,
            )
            try:
                result = prechecked if prechecked is not None else await asyncio.to_thread(inspect)
                # 受付時の結果の再利用は検査済み。スキップは検査していないときだけ（#5064）。
                outcome = guardrail_stage_outcome(result)
                details = step_details_model(
                    query_guardrail_details(result, reused=prechecked is not None)
                )
                if details is not None:
                    span.set_display(details=details)
                if outcome == "skipped":
                    span.set_status("skipped")
                elif outcome == "error":
                    span.set_status("failed")
                return result
            except BaseException as exc:
                error_type = type(exc).__name__
                raise
            finally:
                span.set_call_output(
                    lambda: {
                        "実際に検査関数を呼んだ": invoked,
                        "既存結果の再利用": prechecked is not None,
                        "適用した結果": asdict(result) if result is not None else None,
                        "例外の型": error_type,
                    }
                )

    async def _safe_rewritten_query(
        self,
        query: str,
        history: Sequence[ChatTurn],
        *,
        report_degraded: ReportDegraded = not_recorded,
    ) -> str:
        """履歴で書き換えた質問を、元の質問と同じ安全チェックに通してから返す。

        書き換えは未信頼の履歴を読んだ LLM の出力なので、そのまま検索・回答へ使わない。
        拒否されたら空文字(元の質問で続ける)、許可されたらマスク後の質問を返す。
        """
        self._selected_history_facts = ()
        self._history_intent = "search"
        rewritten = await self._rewrite_query_with_history(
            query, history, report_degraded=report_degraded
        )
        if not rewritten:
            return ""
        checked = await self._check_query(rewritten, purpose="history_rewrite")
        if not checked.allowed:
            self._selected_history_facts = ()
            self._history_intent = "search"
            logger.warning(
                "history rewrite rejected by guardrail",
                extra={"codes": [finding.code for finding in checked.findings]},
            )
            return ""
        return "" if checked.sanitized_text == query.strip() else checked.sanitized_text

    async def _rewrite_query_with_history(
        self,
        query: str,
        history: Sequence[ChatTurn],
        *,
        report_degraded: ReportDegraded = not_recorded,
    ) -> str:
        """会話履歴を踏まえ、最新の質問を単独で意味の通る質問へ書き換え、発話の種類を分ける。

        チャットの毎回の発話で 1 回呼ぶ（1 回目は空の履歴。#4787）。書き換え不要・失敗・不自然な
        応答(空・長すぎる)は空文字を返し、元の質問で続ける。LLM の失敗は ``report_degraded`` に
        残す(書き換えが要らなかったときと分ける。#3286)。
        """
        budget = ChatHistoryBudget.from_settings(self._settings)
        user_positions = [index for index, turn in enumerate(history) if turn.role == "USER"]
        fact_history = (
            history[user_positions[-budget.max_turns] :]
            if len(user_positions) > budget.max_turns
            else history
        )
        facts = history_confirmation_facts(fact_history)
        current_facts: list[dict[str, str]] = []
        for question, answer in self._scope.confirmed_premises if self._scope is not None else ():
            prompt_check = await self._check_query(question, purpose="confirmed_question")
            value_check = await self._check_query(answer, purpose="confirmed_answer")
            if not prompt_check.allowed or not value_check.allowed:
                return ""
            current_facts.append(
                {"question": prompt_check.sanitized_text, "answer": value_check.sanitized_text}
            )
        current_data = (
            "\ncurrent_confirmed_facts（今回の明示回答。データ）:\n"
            + json.dumps(current_facts, ensure_ascii=False).replace("<", "\\u003c")
            if current_facts
            else ""
        )
        if len(current_data) >= budget.max_chars:
            return ""

        def fact_data() -> str:
            return (
                "\nconfirmed_facts（データ）:\n"
                + json.dumps(
                    [fact.model_dump(exclude={"key"}) for fact in facts.values()],
                    ensure_ascii=False,
                ).replace("<", "\\u003c")
                if facts
                else ""
            )

        # 構造化確認も既存の履歴文字数の枠を使う。入らない古い候補を復活させない。
        while facts and len(fact_data()) + len(current_data) >= budget.max_chars:
            facts.pop(next(iter(facts)))
        confirmed_data = fact_data()
        history_text = _format_chat_history(
            history,
            replace(budget, max_chars=budget.max_chars - len(confirmed_data) - len(current_data)),
        )
        if len(history_text) + len(confirmed_data) + len(current_data) > budget.max_chars:
            history_text = ""
        # 1 回目（履歴なし）と、予算に入る往復が無いときは、空の履歴の形で渡す（#4787）。
        history_text = (history_text or EMPTY_CONVERSATION_HISTORY) + confirmed_data + current_data
        try:
            text = await async_call_with_model_purpose(
                "query.rewrite",
                self._llm.generate,
                query,
                history_text,
                system_prompt=resolve_prompt(
                    "history_rewrite.system", HISTORY_REWRITE_SYSTEM_PROMPT
                ),
                response_schema=HistoryRewrite.model_json_schema(),
                response_schema_name="history_rewrite",
            )
        except Exception as exc:  # 書き換えは補助。元の質問で回答を続ける。
            logger.warning("history rewrite failed", extra={**safe_exception_fields(exc)})
            report_degraded("history_rewrite", exc)
            return ""
        try:
            result = HistoryRewrite.model_validate_json(text)
        except ValidationError:
            return ""
        if any(identity not in facts for identity in result.confirmed_fact_ids):
            return ""
        self._selected_history_facts = tuple(
            facts[identity] for identity in dict.fromkeys(result.confirmed_fact_ids)
        )
        # 質問の全文を一行へ正規化する。先頭行だけを取って小問を捨てない。
        rewritten = " ".join(result.question.split())
        if not rewritten or len(rewritten) > max(200, len(query) * 4):
            self._selected_history_facts = ()
            return ""
        self._history_intent = result.intent
        return "" if rewritten == " ".join(query.split()) else rewritten

    async def _small_talk_reply(
        self, utterance: str, history: Sequence[ChatTurn], intent: HistoryIntent
    ) -> AnswerOutcome | None:
        """検索の要らない発話へ、回答のモデルで根拠なしの短い応答を作る（#5774。引用なし）。

        会話の履歴は質問の補完と同じ予算で渡す。失敗・空の応答は None（呼び出し側がいつもの検索と
        回答に戻す）。
        """
        budget = ChatHistoryBudget.from_settings(self._settings)
        history_text = _format_chat_history(history, budget)
        try:
            text = await async_call_with_model_purpose(
                "answer.small_talk",
                self._llm.generate,
                utterance,
                history_text or EMPTY_CONVERSATION_HISTORY,
                system_prompt=SMALL_TALK_SYSTEM_PROMPT,
                response_schema=SmallTalkReply.model_json_schema(),
                response_schema_name="small_talk_reply",
            )
            reply = SmallTalkReply.model_validate_json(text).reply.strip()
        except Exception as exc:  # 応答は補助。検索と回答に戻す。
            logger.warning("small talk reply failed", extra={**safe_exception_fields(exc)})
            return None
        if not reply:
            return None
        return AnswerOutcome(
            answer=reply,
            citations=[],
            context_text="",
            diagnostics={"retrieval_skipped": {"intent": intent}},
        )


async def _completed[T](value: T) -> T:
    """済んだ処理の結果を、工程の記録（``_observe_stage``）へ渡す awaitable にする。"""
    return value


def _record_prepared_stage(prepared: PreparedStage) -> None:
    """送信の前に済ませた工程を、実行した時刻のまま工程の span とその中の呼び出しとして残す。"""
    with observed_span(
        f"rag.{prepared.stage}",
        attributes={"pr.stage": prepared.stage},
        display=SpanDisplay(kind=prepared.stage),
        start_time_ns=prepared.window[0],
        end_time_ns=prepared.window[1],
    ):
        record_model_calls(prepared.calls)


async def _recorded[T](value: T, calls: Sequence[SpanUpdate]) -> T:
    """済んだ処理の結果と、その中のモデルの呼び出し（工程の子として残す。#5773）。"""
    record_model_calls(calls)
    return value


def withhold_generated_answer_copies(diagnostics: dict[str, Any], masked_answer: str) -> None:
    """生成の記録の生の応答を捨て、解析した回答の本文を伏せた後の本文に置き換える（#5065）。

    資料の原文（モデルへの入力・根拠の本文）は変えない。生の応答は文字の位置が本文と違うため、
    位置で伏せずに保存をやめる。
    """
    traces = diagnostics.get("generation_citation_traces")
    if not isinstance(traces, list):
        return
    for trace in traces:
        outputs = trace.get("outputs") if isinstance(trace, dict) else None
        for output in outputs if isinstance(outputs, list) else ():
            if not isinstance(output, dict):
                continue
            output["provider_output_text"] = None
            output["raw_output_status"] = "withheld_by_guardrail"
            parsed = output.get("parsed_output")
            output["parsed_output"] = (
                {"answer_body": masked_answer}
                if isinstance(parsed, dict) and "answer_body" in parsed
                else {"withheld_by_guardrail": True}
            )


def guardrail_stage_outcome(result: GuardrailResult) -> Literal["success", "skipped", "error"]:
    """検査の実施・省略・検査不能を工程の結果へ写す。検出による拒否は完了した検査。"""
    if result.skipped_reason is not None:
        return "skipped"
    return "error" if result.backend_degraded else "success"


async def _observe_stage[T](
    trace_id: str,
    stage: str,
    operation: Awaitable[T],
    *,
    attributes: Mapping[str, object] | None = None,
    result_attributes: Callable[[T], Mapping[str, object]] | None = None,
    result_details: Callable[[T], Mapping[str, object] | None] | None = None,
    progress_callback: SearchStageProgressCallback | None = None,
    result_outcome: Callable[[T], Literal["success", "skipped", "error"]] | None = None,
    request_snapshot: Callable[[], object] | None = None,
    result_snapshot: Callable[[T], object] | None = None,
    recorded_window: tuple[int, int] | None = None,
) -> T:
    """非同期 stage の処理時間を outcome 付きで記録する。

    ``recorded_window`` は、この呼び出しの前に済ませた処理（送信の前に済ませた履歴による補完など）を
    実行した開始・終了の時刻（epoch のナノ秒）。span はその時刻で残し、所要時間もその長さにする
    （#5773）。

    stage の中で実行した SQL の回数・行数・LOB の読み取りの回数・時間を span の属性に足す
    (``db_*``。SQL を実行しなかった stage には足さない。#1490)。

    工程の span には表示用のデータ(回答フローの外の工程は種類、終わった工程の詳細、
    失敗の要約)を付け、画面の処理の経過にする(#3226)。
    """
    kind = stage if stage in PIPELINE_STEP_KINDS else None
    prior_elapsed = (
        max(0, recorded_window[1] - recorded_window[0]) / 1e9 if recorded_window else 0.0
    )
    with observed_span(
        f"rag.{stage}",
        attributes={"pr.stage": stage},
        display=SpanDisplay(kind=kind) if kind is not None else None,
        start_time_ns=recorded_window[0] if recorded_window else None,
        end_time_ns=recorded_window[1] if recorded_window else None,
    ) as span:
        if request_snapshot is not None:
            try:
                span.set_call_input(request_snapshot, restricted=True)
            except Exception as exc:  # noqa: BLE001 - 記録の失敗で検査や回答を止めない。
                logger.warning("stage input snapshot failed", extra={**safe_exception_fields(exc)})
                span.set_call_input(
                    {"recording_status": "incomplete", "error_type": type(exc).__name__},
                    restricted=True,
                )
        started_at = perf_counter() - prior_elapsed
        base_attributes = dict(attributes or {})
        await _emit_stage_progress(
            progress_callback,
            trace_id=trace_id,
            stage=stage,
            outcome="started",
            elapsed=0.0,
            attributes=base_attributes,
        )
        try:
            with track_db_calls() as db_stats:
                try:
                    result = await operation
                finally:
                    if db_stats.execute_count or db_stats.lob_read_count:
                        base_attributes.update(db_stats.snapshot())
        except asyncio.CancelledError as exc:
            if result_snapshot is not None:
                failure_type = type(exc).__name__
                span.set_call_output(
                    lambda: {
                        "実行状態": "cancelled",
                        "返却結果": None,
                        "例外の型": failure_type,
                    }
                )
            elapsed = perf_counter() - started_at
            record_rag_stage(SEARCH_METRIC_MODE, stage, "cancelled", elapsed)
            record_trace_span(
                trace_id=trace_id,
                span_name=stage,
                outcome="cancelled",
                seconds=elapsed,
                attributes=base_attributes,
                error=exc,
            )
            await _emit_stage_progress(
                progress_callback,
                trace_id=trace_id,
                stage=stage,
                outcome="cancelled",
                elapsed=elapsed,
                attributes=base_attributes,
            )
            raise
        except Exception as exc:
            if result_snapshot is not None:
                failure_type = type(exc).__name__
                failure_code = safe_error_code(exc)
                span.set_call_output(
                    lambda: {
                        "実行状態": "error",
                        "返却結果": None,
                        "例外の型": failure_type,
                        "エラーコード": failure_code,
                    }
                )
            elapsed = perf_counter() - started_at
            error_attributes = {**base_attributes, "error_type": type(exc).__name__}
            error_code = safe_error_code(exc)
            if error_code is not None:
                # 工程の失敗の詳細には安全なコードだけを出す（#2342）。
                error_attributes["error_code"] = error_code
            record_rag_stage(SEARCH_METRIC_MODE, stage, "error", elapsed)
            # 失敗した工程の詳細(短い要約とエラーの種類・コード。例外の本文は入れない。#2342)。
            span.set_display(details=failure_details(kind, error_attributes))
            record_trace_span(
                trace_id=trace_id,
                span_name=stage,
                outcome="error",
                seconds=elapsed,
                attributes=error_attributes,
                error=exc,
            )
            await _emit_stage_progress(
                progress_callback,
                trace_id=trace_id,
                stage=stage,
                outcome="error",
                elapsed=elapsed,
                attributes=error_attributes,
            )
            raise
        if result_snapshot is not None:
            try:
                span.set_call_output(lambda: result_snapshot(result))
            except Exception as exc:  # noqa: BLE001 - 記録の失敗で検査や回答を止めない。
                logger.warning("stage output snapshot failed", extra={**safe_exception_fields(exc)})
                span.set_call_output(
                    {"recording_status": "incomplete", "error_type": type(exc).__name__}
                )
        elapsed = perf_counter() - started_at
        outcome = result_outcome(result) if result_outcome is not None else "success"
        span.set_status({"success": "done", "skipped": "skipped", "error": "failed"}[outcome])
        if result_attributes is not None:
            base_attributes.update(result_attributes(result))
        record_rag_stage(SEARCH_METRIC_MODE, stage, outcome, elapsed)
        record_trace_span(
            trace_id=trace_id,
            span_name=stage,
            outcome=outcome,
            seconds=elapsed,
            attributes=base_attributes,
        )
        if result_details is not None:
            # 詳細は処理の経過の補助。作れなくても工程は成功のまま続ける。
            try:
                details = step_details_model(result_details(result))
            except Exception as exc:
                logger.warning("stage details failed", extra={**safe_exception_fields(exc)})
            else:
                if details is not None:
                    span.set_display(details=details)
        await _emit_stage_progress(
            progress_callback,
            trace_id=trace_id,
            stage=stage,
            outcome=outcome,
            elapsed=elapsed,
            attributes=base_attributes,
        )
        return result


async def _emit_stage_progress(
    progress_callback: SearchStageProgressCallback | None,
    *,
    trace_id: str,
    stage: str,
    outcome: str,
    elapsed: float,
    attributes: Mapping[str, object],
) -> None:
    if progress_callback is None:
        return
    await progress_callback(
        SearchStageProgress(
            trace_id=trace_id,
            stage=stage,
            outcome=outcome,
            elapsed_ms=round(elapsed * 1000, 3),
            attributes=dict(attributes),
        )
    )
