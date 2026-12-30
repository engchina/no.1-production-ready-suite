"""RAG 評価スキーマ。"""

import unicodedata
from typing import Annotated, Any, Literal, Self

from pr_backend_core.timezones import UtcDatetime
from pydantic import (
    AfterValidator,
    BaseModel,
    ConfigDict,
    Field,
    field_validator,
    model_validator,
)

from app.schemas.search import SearchDiagnostics, normalize_query_text

# 評価ケースの id の長さの上限(文字)。job の `current_case_id` の列(VARCHAR2(200 CHAR))。
EVALUATION_CASE_ID_MAX_CHARS = 200

# 標準回答の長さの上限(文字)。標準回答による評価の入力の予算(48,000 bytes)に収まる長さにする。
STANDARD_ANSWER_MAX_CHARS = 8000

# 回答の対応（#1231。業務支援の評価）。
# - answered: 資料にもとづいて答えた
# - conditional: 条件・不足を示して答えた（一部に確認が要る）
# - needs_clarification: 利用者に条件を確かめた
# - needs_environment_data: 現場の値・記録が要ると示した
# - needs_human: 人への引き継ぎを示した
# - insufficient_evidence: 資料から答えられないと示した（拒答）
EvaluationOutcome = Literal[
    "answered",
    "conditional",
    "needs_clarification",
    "needs_environment_data",
    "needs_human",
    "insufficient_evidence",
]

# 失敗理由(#591)。保存済みの結果には削除した理由(content_kind_miss など)が残るため、
# 結果の model は str で受ける。
EvaluationFailureReason = Literal[
    "retrieval_miss",
    "partial_recall",
    "unexpected_answer",
    "unexpected_refusal",
    "answer_keyword_miss",
    "low_groundedness",
    "answer_failed",
    "answer_evaluation_error",
    "guardrail_warning",
    "step_missing",
    "forbidden_action",
    # 必要な根拠（required_evidence）の一部を回答の引用で取れなかった（#1284）。
    "evidence_miss",
    # 案内すべき画面（expected_screens）の一部を回答が案内しなかった（#2402）。
    "screen_missing",
    # 案内すべき画面のほかの画面を回答が案内した（#2402）。
    "wrong_screen",
    # 回答文の生成の出力が検査を通らず、参考情報へ退避した（#4104）。case_error とは別に数える。
    "answer_generation_fallback",
    "case_error",
]
# 回答文を生成できず参考情報へ退避した（#4104）。この問は不合格にし、全体も合格にしない（#5320）。
ANSWER_GENERATION_FALLBACK: EvaluationFailureReason = "answer_generation_fallback"

# 評価の指標(#591)。閾値で合否を決める 3 つ（検索 2・回答の正確性）。
EVALUATION_METRICS_VERSION = "four_metrics_v2"
EvaluationMetricName = Literal[
    "required_evidence_recall",
    "mrr",
    "answer_correctness",
]
EVALUATION_METRIC_NAMES: tuple[EvaluationMetricName, ...] = (
    "required_evidence_recall",
    "mrr",
    "answer_correctness",
)
# 合否と閾値には使わない参考の指標（#4341）。
# 順位の指標は引用の文書列で、語の重なりは標準回答との比較で計算する（#4714）。
# 回答の網羅（answer_coverage）は覆った要点の割合で、平均だけを出す（#5262）。
# 判定の正解率（verdict_accuracy）は、期待する判定と回答が述べた判定の一致の割合（#7147）。
EVALUATION_REPORT_ONLY_METRIC_NAMES: tuple[str, ...] = (
    "answer_coverage",
    "verdict_accuracy",
    "precision_at_10",
    "ndcg_at_3",
    "ndcg_at_10",
    "map",
    "bleu_1",
    "bleu_2",
    "bleu_4",
    "rouge_1",
    "rouge_2",
    "rouge_l",
)


def _clean_label(value: str | None) -> str | None:
    """期待する判定・分類の表記をそろえる（NFKC・空白）。空なら無いものとして扱う。"""
    return " ".join(unicodedata.normalize("NFKC", value or "").split()) or None


# 期待する判定・分類（どちらも自由に書ける短い語。#7147）。
EVALUATION_LABEL_MAX_CHARS = 100
EvaluationLabel = Annotated[
    str | None, Field(max_length=EVALUATION_LABEL_MAX_CHARS), AfterValidator(_clean_label)
]


# 根拠の本文の抜粋・章節の見出しの長さの上限(文字)。
EVIDENCE_TEXT_MAX_CHARS = 300
EVIDENCE_SECTION_MAX_CHARS = 300
# 根拠の書いた元の文(Excel の 1 行。結果の表示に使う)の長さの上限(文字)。
EVIDENCE_LABEL_MAX_CHARS = 1000


# 必要な根拠の行の番号の基準（RAG の根拠の `locator.row_basis` と同じ語彙。#3547）。
EvidenceRowBasis = Literal["sheet", "csv", "word_table", "parsed_table"]


class EvaluationEvidence(BaseModel):
    """回答に必要な根拠（#1284。handoff §14.2 の「各必需证据召回」）。

    回答の引用（chunk）のうち、次の条件をすべて満たす chunk が 1 つでもあれば、この根拠を
    取れたとみなす（#2065。書いた条件だけを確かめる）。

    - `document_id`: その文書の chunk（省略時はどの文書でもよい）。
    - `page_start`〜`page_end`: chunk のページ（`page_start`〜`page_end`、無ければ `page_number`）が
      範囲と重なる（ページの分からない chunk は一致しない）。`page_end` を省くと 1 ページ。
      PDF にしたスライドはスライドの番号がページの番号になる。
    - `sheet`: chunk のシート名（`sheet_name`）が一致する（表計算の文書。#2086）。
    - `row_start`〜`row_end`: chunk の行（`row_start`〜`row_end`）が範囲と重なる（行の分からない
      chunk は一致しない）。`row_end` を省くと 1 行。行は `row_basis`（行の番号の基準。RAG の根拠の
      `locator.row_basis` と同じ語彙: `sheet` / `csv` / `word_table` / `parsed_table`）が同じ chunk
      だけと照合する。`row_basis` を省くと原本の行（表計算のシート・CSV の記録・Word の表）として
      照合し、解析が組み立てた表の格子の行（`parsed_table`。原本の座標ではない）には一致させない
      （#3547）。
    - `section`: chunk の章節の見出しの道筋（`section_path`）が `section` を含む。
    - `text`: chunk の本文が `text` を含む。

    文字の比較は NFKC・大小文字・空白を無視する。文書だけの根拠（条件の無い根拠）は書かず、正解の
    文書（`relevant_document_ids`）に書く。文書は ID で書く（評価の Excel の
    ファイル名は、取り込みのときに ID にする）。`label` は利用者が書いた元の文（Excel の
    「期待する根拠」の 1 行）で、採点には使わない。
    """

    model_config = ConfigDict(extra="forbid")

    id: str = Field(..., min_length=1, max_length=80)
    document_id: str | None = Field(default=None, max_length=200)
    text: str | None = Field(default=None, max_length=EVIDENCE_TEXT_MAX_CHARS)
    page_start: int | None = Field(default=None, ge=1)
    page_end: int | None = Field(default=None, ge=1)
    section: str | None = Field(default=None, max_length=EVIDENCE_SECTION_MAX_CHARS)
    sheet: str | None = Field(default=None, max_length=EVIDENCE_SECTION_MAX_CHARS)
    row_start: int | None = Field(default=None, ge=1)
    row_end: int | None = Field(default=None, ge=1)
    row_basis: EvidenceRowBasis | None = None
    label: str | None = Field(default=None, max_length=EVIDENCE_LABEL_MAX_CHARS)

    @field_validator("id")
    @classmethod
    def validate_required_text(cls, value: str) -> str:
        """前後の空白を除き、空の値を拒否する。"""
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("根拠の id を入力してください。")
        return cleaned

    @field_validator("document_id", "text", "section", "sheet", "label")
    @classmethod
    def validate_optional_text(cls, value: str | None) -> str | None:
        """空の値は指定なしとして扱う。"""
        if value is None:
            return None
        return value.strip() or None

    @model_validator(mode="after")
    def validate_conditions(self) -> Self:
        """条件（本文・ページ・章節・シート・行）を 1 つ以上と、範囲の向きを確かめる。"""
        for start, end, name in (
            (self.page_start, self.page_end, "page"),
            (self.row_start, self.row_end, "row"),
        ):
            if end is not None and start is None:
                raise ValueError(f"根拠の {name}_end は {name}_start と一緒に指定してください。")
            if start is not None and end is not None and end < start:
                raise ValueError(f"根拠の {name}_end は {name}_start 以上にしてください。")
        if self.row_basis is not None and self.row_start is None:
            raise ValueError("根拠の row_basis は row_start と一緒に指定してください。")
        if (
            self.text is None
            and self.page_start is None
            and self.section is None
            and self.sheet is None
            and self.row_start is None
        ):
            raise ValueError(
                "根拠には本文の語句・ページ・章節・シート・行のどれかを指定してください。"
            )
        return self


class EvaluationCase(BaseModel):
    """評価入力。質問と、評価の Excel の列（期待する根拠・標準回答・期待する判定・分類）を持つ。

    評価情報がない指標は未評価とする（標準回答の無いケースは回答の正確性を採点しない）。
    """

    # 結果の表・job の実行中のケース（`rag_evaluation_jobs.current_case_id` は 200 文字）で
    # ケースを区別するため、空でない 200 文字までにする（#977）。
    id: str = Field(..., min_length=1, max_length=EVALUATION_CASE_ID_MAX_CHARS)
    query: str = Field(..., min_length=1)
    relevant_document_ids: list[str] = Field(default_factory=list)
    # 同じ文書とみなす別の文書の ID（正解の文書の ID → 別の文書の ID の列。#2086）。評価の Excel で
    # 同じ名前の文書が複数あるとき、どれが引用されても正解の文書・必要な根拠の文書に一致させる。
    # 評価の実行では、解析後の本文が同じ文書も足す（#5325。`with_same_text_equivalents`）。
    equivalent_document_ids: dict[str, list[str]] = Field(default_factory=dict)
    standard_answer: str | None = Field(default=None, max_length=STANDARD_ANSWER_MAX_CHARS)
    # 質問への答えになる判定（任意。#7147）。「正しい」「該当しない」など、値は自由に書く。あれば、
    # 回答がどの判定を述べたかを読んで比べる（合否には使わない）。
    expected_verdict: EvaluationLabel = None
    # 業務の分野などの自由な分類（任意。#7147）。結果の分類ごとの内訳に使う。
    group: EvaluationLabel = None
    # 回答に必要な根拠（#1284）。根拠ごとの再現率を求める。
    required_evidence: list[EvaluationEvidence] = Field(default_factory=list, max_length=30)

    def canonical_document_id(self, document_id: str) -> str:
        """同じ文書とみなす文書（`equivalent_document_ids`）を、正解の文書の ID にそろえる。"""
        for canonical, others in self.equivalent_document_ids.items():
            if document_id in others:
                return canonical
        return document_id

    @field_validator("id")
    @classmethod
    def validate_id(cls, value: str) -> str:
        """前後の空白を除き、空の id を拒否する。"""
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("評価ケースの id を入力してください。")
        return cleaned

    @field_validator("query")
    @classmethod
    def validate_query(cls, query: str) -> str:
        """SearchRequest と同じ規則で query を正規化する。"""
        return normalize_query_text(query)

    @field_validator("standard_answer")
    @classmethod
    def validate_standard_answer(cls, value: str | None) -> str | None:
        """空白だけの標準回答は無いものとして扱う。"""
        if value is None:
            return None
        cleaned = value.strip()
        return cleaned or None

    @model_validator(mode="after")
    def validate_case_contract(self) -> Self:
        """根拠の id の重複を確かめる。"""
        evidence_ids = [item.id for item in self.required_evidence]
        duplicates = sorted({item for item in evidence_ids if evidence_ids.count(item) > 1})
        if duplicates:
            raise ValueError(f"必要な根拠の id が重複しています: {', '.join(duplicates)}")
        return self


class EvaluationJudgeDiagnostics(BaseModel):
    """標準回答による評価の判定の診断（rag_engine の ``judge_diagnostics``）。

    ``judge_calls`` は正確性の判定の呼び出しの数（評価の実行器の送り直しを含む）、
    ``judge_retries`` は実行器が送り直した回数（流量の制限の後など。#6050）、``retry_reasons`` は
    その原因の例外の型（「correctness:RateLimitError」）。判定の 1 回の呼び出しの中の再試行
    （LLM の client の枠）は数えない。
    """

    judge_retries: int = Field(default=0, ge=0)
    retry_reasons: list[str] = Field(default_factory=list)
    # 判定に使ったモデルの ID（#3574。共通のモデル設定の既定の判定モデルで解決した ID）。
    judge_model_id: str | None = None
    # provider が判定の応答で返したモデルの ID と、応答にモデルが無かった呼び出しの数（#5699。
    # ``judge_model_id`` は要求したモデル。None は記録の無い旧い結果）。
    judge_response_model_ids: list[str] | None = None
    judge_unreported_response_model_calls: int = Field(default=0, ge=0)
    judge_calls: int = Field(default=0, ge=0)


class EvaluationJudgedClaim(BaseModel):
    """回答の主張 1 つの判定の印（#5262）。原文はコードが段落・文の番号から切り出したもの。"""

    verdict: Literal["supported", "contradicted", "not_in_standard"]
    # 判定のモデルが条件・適用範囲ごと 1 文で書いた主張（#5408。rubric 35 から。旧い結果は空）。
    claim: str = ""
    answer: str
    standard: str = ""


class EvaluationCoveredPoint(BaseModel):
    """網羅の要点 1 つと、回答が覆ったか（#5262）。"""

    point: str
    covered: bool


class EvaluationAnswerJudgement(BaseModel):
    """標準回答による評価(正確性・網羅の判定と、評価の基準の閾値による合否)の要約。

    詳細は trace_id の回答の記録にも保存する(#680)。`status` は completed / error /
    input_too_large / timeout / unavailable(評価の記録が無いなど)。`passed` はこの問の合否で、
    正確性で決める（網羅は参考。#5262）。回答文を生成できず参考情報へ退避した問は、正確性に
    関わらず不合格（#5320。正確性の値は判定のまま）。`rubric_version` が無い結果は、主張ごとの
    判定の前の旧方式の結果。
    """

    status: str
    passed: bool | None = None
    answer_correctness: float | None = Field(default=None, ge=0, le=1)
    # 網羅すべき要点のうち回答が覆った割合（参考。合否と閾値に使わない。#5262）。
    answer_coverage: float | None = Field(default=None, ge=0, le=1)
    # 判定の理由。主張ごとの判定では、矛盾した主張の一覧（コードが印から作る）。
    reason: str | None = None
    rubric_version: int | None = None
    claims: list[EvaluationJudgedClaim] = Field(default_factory=list)
    points: list[EvaluationCoveredPoint] = Field(default_factory=list)
    message: str | None = None
    # 判定を完了できなかった原因の例外の型（「RateLimitError」など。#6050）。例外の文は接続情報を
    # 含み得るので残さない。完了した判定と、原因の記録の無い旧い結果は None。
    error_type: str | None = Field(default=None, max_length=200)
    # 判定の診断（呼び出しの数・出力の誤りで再試行した回数）。
    # 評価を完了できなかったケースでも残す。判定が記録を返さなかった（時間切れなど）ときは None。
    judge_diagnostics: EvaluationJudgeDiagnostics | None = None
    # 判定のモデルの ID（#3574）。判定を完了できなかった（時間切れ・失敗）ケースにも残す。
    judge_model_id: str | None = None


class EvaluationVerdictReading(BaseModel):
    """期待する判定と、回答が述べた判定（#7147）。`status` は `EvaluationAnswerJudgement` と同じ。

    完了したのに `stated` が無いのは、回答がどの判定も述べていないとき（不一致に数える）。
    """

    status: str
    expected: str
    stated: str | None = None
    # 判定を述べた回答の原文。
    evidence: str | None = None
    message: str | None = None
    error_type: str | None = Field(default=None, max_length=200)
    judge_model_id: str | None = None


class EvaluationCaseResult(BaseModel):
    """成功したケースの指標。資料不足は None。"""

    case_id: str
    trace_id: str
    group: str | None = None
    status: Literal["success", "error"] = "success"
    retrieved_document_ids: list[str] = Field(default_factory=list)
    relevant_document_ids: list[str] = Field(default_factory=list)
    hit_document_ids: list[str] = Field(default_factory=list)
    # 同じ文書とみなして正解の文書の ID にそろえた引用の文書（正解の文書の ID → 引用の文書の ID の
    # 列。同じファイル名・解析後の本文が同じ文書。#2086・#5325）。前の結果には無い。
    equated_document_ids: dict[str, list[str]] = Field(default_factory=dict)
    required_evidence_recall: float | None = None
    mrr: float | None = None
    answer_correctness: float | None = None
    answer_coverage: float | None = None
    verdict_accuracy: float | None = None
    precision_at_10: float | None = None
    ndcg_at_3: float | None = None
    ndcg_at_10: float | None = None
    map: float | None = None
    bleu_1: float | None = None
    bleu_2: float | None = None
    bleu_4: float | None = None
    rouge_1: float | None = None
    rouge_2: float | None = None
    rouge_l: float | None = None
    observed_outcome: EvaluationOutcome | None = None
    outcome_source: str | None = None
    missing_evidence: list[str] = Field(default_factory=list)
    answer_evaluation: EvaluationAnswerJudgement | None = None
    verdict_reading: EvaluationVerdictReading | None = None
    guardrail_warnings: list[str] = Field(default_factory=list)
    failure_reasons: list[str] = Field(default_factory=list)
    diagnostics: SearchDiagnostics = Field(default_factory=SearchDiagnostics)
    elapsed_ms: float
    error_type: str | None = None
    error_stage: str | None = None
    error_message: str | None = None


class EvaluationThresholdFailure(BaseModel):
    """閾値を下回った aggregate metric。保存済みの結果の削除した指標も読めるよう str で受ける。"""

    metric: str
    actual: float
    threshold: float


class EvaluationGroupSummary(BaseModel):
    """自由な分類ごとの指標と、判定の macro-F1（#7147。判定を読めたケースが無ければ None）。"""

    case_count: int
    error_count: int = 0
    metrics: dict[str, float | None] = Field(default_factory=dict)
    metric_case_counts: dict[str, int] = Field(default_factory=dict)
    verdict_macro_f1: float | None = None


class EvaluationVerdictScore(BaseModel):
    """判定の値ごとの適合率・再現率・F1（#7147）。分母が 0 の率は None。"""

    model_config = ConfigDict(from_attributes=True)

    verdict: str
    expected_count: int
    stated_count: int
    correct_count: int
    precision: float | None
    recall: float | None
    f1: float


class EvaluationVerdictSummary(BaseModel):
    """判定の一致の集計（#7147）。`unstated_count` は、どの判定も述べていない回答の数。"""

    model_config = ConfigDict(from_attributes=True)

    case_count: int
    unstated_count: int
    accuracy: float
    macro_f1: float
    scores: list[EvaluationVerdictScore]


class EvaluationMetrics(BaseModel):
    """検索二・回答一の指標。対象外は None。"""

    metrics_version: str = EVALUATION_METRICS_VERSION
    case_count: int
    error_count: int = 0
    evaluation_suite: str = "standard"
    required_evidence_recall: float | None = None
    mrr: float | None = None
    answer_correctness: float | None = None
    answer_coverage: float | None = None
    verdict_accuracy: float | None = None
    precision_at_10: float | None = None
    ndcg_at_3: float | None = None
    ndcg_at_10: float | None = None
    map: float | None = None
    bleu_1: float | None = None
    bleu_2: float | None = None
    bleu_4: float | None = None
    rouge_1: float | None = None
    rouge_2: float | None = None
    rouge_l: float | None = None
    metric_case_counts: dict[str, int] = Field(default_factory=dict)
    passed: bool | None = None
    applied_thresholds: dict[str, float] = Field(default_factory=dict)
    threshold_failures: list[EvaluationThresholdFailure] = Field(default_factory=list)
    failure_reason_counts: dict[str, int] = Field(default_factory=dict)
    # 期待する判定のあるケースの一致の集計と、自由な分類ごとの内訳（#7147。無ければ None・空）。
    verdict_summary: EvaluationVerdictSummary | None = None
    group_breakdown: dict[str, EvaluationGroupSummary] = Field(default_factory=dict)
    case_results: list[EvaluationCaseResult] = Field(default_factory=list)
    # 評価の実行条件（#59。`app.rag.evaluation_manifest`）。#59 より前の結果は None。
    run_manifest: dict[str, Any] | None = None
    # 各ケースの回答の診断（`diagnostics.answer`）を外して保存した（#4107）。診断は回答の記録に
    # `trace_id` で残っている。False は実行中の結果か、この変更の前に保存した結果。
    answer_diagnostics_omitted: bool = False


class EvaluationThresholds(BaseModel):
    """現行の指標にだけ適用する最低値。"""

    model_config = ConfigDict(extra="forbid")
    required_evidence_recall: float | None = Field(default=None, ge=0, le=1)
    mrr: float | None = Field(default=None, ge=0, le=1)
    answer_correctness: float | None = Field(default=None, ge=0, le=1)


def _reject_duplicate_case_ids(cases: list[EvaluationCase]) -> None:
    """結果のケースを id で区別できるよう、ケースの id の重複を拒否する(#977)。"""
    ids = [case.id for case in cases]
    duplicates = sorted({case_id for case_id in ids if ids.count(case_id) > 1})
    if duplicates:
        raise ValueError(f"評価ケースの id が重複しています: {', '.join(duplicates)}")


class EvaluationRunRequest(BaseModel):
    """評価実行リクエスト。

    評価は、選んだ検索・回答プロファイルと設定画面の値で動く。検索の件数・絞り込み・閾値を
    評価のときだけ変える項目は持たない（#7479。前の項目を送っても無視する）。
    """

    cases: list[EvaluationCase] = Field(default_factory=list)
    testset_id: str | None = Field(default=None, min_length=1, max_length=64)
    testset_revision: int | None = Field(default=None, ge=1)
    answer_model_id: str | None = Field(default=None, min_length=1, max_length=200)

    @model_validator(mode="after")
    def input_source(self) -> Self:
        if self.testset_id:
            if self.testset_revision is None or self.cases or self.source_workbook_id:
                raise ValueError(
                    "テストセットの版だけを指定してください。ケースの差し込みはできません。"
                )
        elif not self.cases or self.testset_revision is not None:
            raise ValueError("評価するケースを指定してください。")
        return self

    # 検索・回答プロファイル（任意。#1249）。指定しなければ全体の既定で評価する（#301）。
    search_answer_profile_id: str | None = Field(default=None, max_length=128)
    # 画面の「拡張あり」（#7456）。False は RAG 検索の既定と同じ基本の RAG、True は業務ガイドと
    # 根拠の拡張も使う（MCP の rag_chat と同じ経路）。
    expanded: bool = False
    # 画面の「LLM で回答を生成する」（#7469）。False は回答を作らず、検索の指標だけを測る。
    generate_answer: bool = True
    # アップロードした Excel（`POST /cases/import` が返す ID。#4212）。結果をこのファイルに足して
    # ダウンロードする。ケースの id はこのファイルの行（`row-<行番号>`）でなければならない。
    source_workbook_id: str | None = Field(default=None, max_length=64)

    @model_validator(mode="after")
    def validate_cases_and_profile(self) -> Self:
        """ケースの id の重複を拒否し、空白だけのプロファイルの指定を無いものとして扱う。"""
        _reject_duplicate_case_ids(self.cases)
        if self.search_answer_profile_id is not None:
            self.search_answer_profile_id = self.search_answer_profile_id.strip() or None
        return self


# run: 品質評価（#390）。
EvaluationJobKind = Literal["run"]
EvaluationJobStatus = Literal["RUNNING", "SUCCEEDED", "FAILED", "CANCELLED"]


class EvaluationJob(BaseModel):
    """品質評価の job（非同期の実行・進捗・取り消し。#390）。

    進捗は、終わったケースの数と今のケースで示す。結果は、成功（`SUCCEEDED`）のときだけ
    `run_result` で返す。
    失敗・取り消し（`FAILED` / `CANCELLED`）のときは、それまでに保存したケースの結果を
    `partial_result` で返す（#4208。閾値の判定はせず、実行条件も持たない）。
    時間の上限に達して打ち切ったケースは、結果の中で失敗のケースとして返す。質問・回答・根拠の
    本文は持たない（#4107）。
    """

    job_id: str
    kind: EvaluationJobKind
    status: EvaluationJobStatus
    total_cases: int
    completed_cases: int
    current_case_id: str | None = None
    current_case_started_at: UtcDatetime | None = None
    # job 全体の時間の上限（秒）。上限に達したら、残りのケースは実行せずに失敗として記録する。
    time_limit_seconds: int
    error_message: str | None = None
    created_at: UtcDatetime
    started_at: UtcDatetime | None = None
    finished_at: UtcDatetime | None = None
    heartbeat_at: UtcDatetime | None = None
    run_result: EvaluationMetrics | None = None
    partial_result: EvaluationMetrics | None = None
    # アップロードした Excel（#4212）。無い job の結果のファイルは、結果だけのファイルになる。
    source_workbook_id: str | None = None
    # 使った検索・回答プロファイルと名前（#4811。記録の無い古い job は None）。
    search_answer_profile_id: str | None = None
    search_answer_profile_name: str | None = None
    # 「拡張あり」で実行したか（#7456）。
    expanded: bool = False
    # 回答を生成したか（#7469）。
    generate_answer: bool = True
    # 回答したモデル（#7472。生成しない・分からない評価は None）。名前は登録が無ければ ID。
    answer_model_id: str | None = None
    answer_model_name: str | None = None
    # 実行した利用者の表示名（分からない古い job・引けない利用者は None）。UUID は表示名を引く
    # ためだけに使い、応答には出さない。
    actor_user_uuid: str | None = Field(default=None, exclude=True)
    actor_display_name: str | None = None
    # 見ている利用者が実行した job か、取り消せるか（本人と system_admin。#4811）。
    owned: bool = True
    can_cancel: bool = True


class EvaluationJobSummary(BaseModel):
    """過去の品質評価の一覧の行（#4811）。結果の本体は持たず、全体の判定だけを持つ。"""

    job_id: str
    status: EvaluationJobStatus
    total_cases: int
    completed_cases: int
    created_at: UtcDatetime
    finished_at: UtcDatetime | None = None
    # 全体の判定（成功した job だけ。閾値の判定が無い・終わっていない job は None）。
    passed: bool | None = None
    search_answer_profile_id: str | None = None
    search_answer_profile_name: str | None = None
    # 「拡張あり」で実行したか（#7456）。
    expanded: bool = False
    # 回答を生成したか（#7469）。
    generate_answer: bool = True
    # 回答したモデル（#7472。生成しない・分からない評価は None）。名前は登録が無ければ ID。
    answer_model_id: str | None = None
    answer_model_name: str | None = None
    # 実行した利用者の UUID は表示名を引くためだけに使い、応答には出さない。
    actor_user_uuid: str | None = Field(default=None, exclude=True)
    actor_display_name: str | None = None
    owned: bool = False
    can_cancel: bool = False


class EvaluationImportIssue(BaseModel):
    """評価リクエストの Excel の誤り（#2065）。行・列はファイル全体の誤りでは None。"""

    row: int | None = None
    column: str | None = None
    message: str


class EvaluationImportRow(BaseModel):
    """評価リクエストの Excel の 1 行のプレビュー（#2065）。

    標準回答は長いため、プレビューには先頭だけを返す（評価に使う全文は `cases` に入る）。
    """

    row: int
    case_id: str
    question: str
    evidence: list[str] = Field(default_factory=list)
    standard_answer_preview: str | None = None
    has_standard_answer: bool = False
    expected_verdict: str | None = None
    group: str | None = None


class EvaluationImportResult(BaseModel):
    """評価リクエストの Excel の検証の結果（#2065）。

    ケースは保存しない（投入のときに渡す）。元のファイルは `source_workbook_id` で参照する
    （#4212）。

    誤り（`errors`）が 1 つでもあれば `cases` は空で、評価を実行できない。`error_count` は誤りの
    総数（`errors` は先頭の一部）。警告（`warnings`）があっても評価は実行できる。`document_names` は
    根拠に書いた文書の ID → ファイル名（結果の表示用）。
    """

    file_name: str
    row_count: int
    cases: list[EvaluationCase] = Field(default_factory=list)
    rows: list[EvaluationImportRow] = Field(default_factory=list)
    errors: list[EvaluationImportIssue] = Field(default_factory=list)
    error_count: int = 0
    # 警告（#2086）。評価は実行できる（形式に合わない位置の条件・同じ名前の文書など）。
    warnings: list[EvaluationImportIssue] = Field(default_factory=list)
    warning_count: int = 0
    search_answer_profile_id: str | None = None
    knowledge_base_ids: list[str] = Field(default_factory=list)
    document_names: dict[str, str] = Field(default_factory=dict)
    # 保存した元のファイルの ID（#4212。誤りがある・保存できないときは None）。
    source_workbook_id: str | None = None
    max_rows: int
    max_bytes: int


class EvaluationResultExportRequest(BaseModel):
    """実行時に画面へ保持した入力。指標は所有者を検証した job から取得する。"""

    rows: list[EvaluationImportRow] = Field(default_factory=list, max_length=200)
    cases: list[EvaluationCase] = Field(default_factory=list, max_length=200)
    profile_name: str | None = Field(default=None, max_length=256)
