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

from app.config import EvaluationSuite, ReasoningEffortOverride
from app.schemas.search import (
    SEARCH_TOP_K_MAX,
    SearchDiagnostics,
    SearchFilters,
    format_search_id_filter,
    normalize_query_text,
    normalize_search_filters,
    normalize_search_id_list,
    parse_search_id_filter,
)
from app.search_defaults import search_top_k_default, search_top_k_schema

EvaluationSuiteName = EvaluationSuite

# 評価ケースの id の長さの上限(文字)。job の `current_case_id` の列(VARCHAR2(200 CHAR))。
EVALUATION_CASE_ID_MAX_CHARS = 200

# 標準回答の長さの上限(文字)。標準回答による評価の入力の予算(48,000 bytes)に収まる長さにする。
STANDARD_ANSWER_MAX_CHARS = 8000

# 評価のケースの分類（#1226。業務支援の改修 #1218 の評価の契約）。答えられるかの種類で結果を
# 分けて見る。
# - document_answerable: 資料だけで答えられる
# - clarification_required: 利用者に条件を確かめる必要がある
# - environment_data_required: 現場の値・記録（参照の道具）が要る
# - knowledge_missing: 資料に答えが無い（拒答・人への引き継ぎが正しい）
# - conflicting_sources: 資料どうしが矛盾する
EvaluationCaseCategory = Literal[
    "document_answerable",
    "clarification_required",
    "environment_data_required",
    "knowledge_missing",
    "conflicting_sources",
]
EVALUATION_UNCATEGORIZED = "uncategorized"

# 評価のケースの区分（#1284。handoff §14.1）。dev は設定・業務ガイドの調整に使ってよいケース、
# holdout は調整に使わず最後の確認だけに使うケース。同じ業務の流れ・資料の族のケースは同じ区分に
# する（言い換えの漏れを防ぐ）。区分の無いケースは内訳で unassigned にする。
EvaluationCaseSplit = Literal["dev", "holdout"]
# 品質評価の回答の方法（#5340）。chat は RAG チャットと同じ経路（登録済みQ&A・業務ガイド・根拠の
# 拡張あり）、search は基本の RAG（画面の RAG 検索と同じ。拡張なし）。
EvaluationAnswerMode = Literal["chat", "search"]
EVALUATION_ANSWER_MODES: tuple[EvaluationAnswerMode, ...] = ("chat", "search")
DEFAULT_EVALUATION_ANSWER_MODE: EvaluationAnswerMode = "chat"
EVALUATION_UNASSIGNED_SPLIT = "unassigned"

# 多段の質問（multi-hop）の種類（#1335）。複数の根拠をつないで初めて答えられる質問を、つなぎ方で
# 分けて見る。採点の方法は変えない。
# - single_hop: 1 つの根拠で答えられる（対照）
# - bridge: 橋渡し（A の属性で B を引き、B の属性で答える）
# - comparison: 2 つ以上の実体の属性を比べる
# - intra_document_reference: 同じ文書の中の参照（「第 3 章を参照」）をたどる
# - table_lookup: 本文の実体で表の行を引く（表の中の絞り込みを含む）
# - section_read: 複数ページの章節を読み切る（必要な根拠が同じ章節の別々のページにある。#1438）
# - document_read: 文書全体の複数の章に散らばる記載を、件数・章の範囲を示して網羅させる（#1503）
EvaluationReasoningType = Literal[
    "single_hop",
    "bridge",
    "comparison",
    "intra_document_reference",
    "table_lookup",
    "section_read",
    "document_read",
]
EVALUATION_UNSPECIFIED_REASONING = "unspecified"
# 段の数の上限と、2 段以上を求める種類（比べる・表を引くは 1 段でもよい）。
EVALUATION_MAX_HOPS = 10
EVALUATION_MULTI_HOP_REASONING_TYPES: frozenset[str] = frozenset(
    {"bridge", "intra_document_reference"}
)

# 1 ケースの往復の上限（最初の質問を除く）と、往復をまたいだ条件の数の上限
# （SearchRequest.conditions と同じ）。
EVALUATION_MAX_TURNS = 5
EVALUATION_MAX_CONDITIONS = 30

# 回答の対応（#1231。業務支援の評価）。評価のケースは受け入れる対応を複数持てる
# （例: 確認が要る質問は、確認の質問か、条件ごとに分けた回答のどちらでもよい）。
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
    "condition_missing",
    # 必要な根拠（required_evidence）の一部を最後の回答の引用で取れなかった（#1284）。
    "evidence_miss",
    # 質問・前の返答で渡した条件を、確認の質問でもう一度聞いた（#1284）。
    "known_condition_reasked",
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


# 期待する手順の別解の上限（列の数）。
EVALUATION_MAX_STEP_ALTERNATIVES = 5


def _clean_phrase_list(value: list[str]) -> list[str]:
    """前後の空白を除き、空の語を捨てる。"""
    return [item.strip() for item in value if item.strip()]


def _clean_label(value: str | None) -> str | None:
    """期待する判定・分類の表記をそろえる（NFKC・空白）。空なら無いものとして扱う。"""
    return " ".join(unicodedata.normalize("NFKC", value or "").split()) or None


# 期待する判定・分類（どちらも自由に書ける短い語。#7147）。
EVALUATION_LABEL_MAX_CHARS = 100
EvaluationLabel = Annotated[
    str | None, Field(max_length=EVALUATION_LABEL_MAX_CHARS), AfterValidator(_clean_label)
]


def _clean_conditions(value: dict[str, str]) -> dict[str, str]:
    """条件の id と値の前後の空白を除き、空の id・値を捨てる。"""
    cleaned: dict[str, str] = {}
    for key, item in value.items():
        condition_id, condition_value = key.strip(), item.strip()
        if condition_id and condition_value:
            cleaned[condition_id] = condition_value
    return cleaned


def _clean_alternatives(value: list[list[str]]) -> list[list[str]]:
    """別解の各列の語を整え、空になった列を捨てる。"""
    return [steps for steps in (_clean_phrase_list(item) for item in value) if steps]


class EvaluationHandlingExpectation(BaseModel):
    """意味による網羅の確認に使う必須要点と、確かめる条件。

    回答・確認・保留のどれを期待するかは標準回答に文で書き、回答の正確性で採点する（#5068）。
    """

    required_answer_points: list[str] = Field(default_factory=list, max_length=30)
    required_conditions: list[str] = Field(default_factory=list, max_length=30)


class EvaluationTurn(EvaluationHandlingExpectation):
    """確認の質問への返答の 1 往復（#1284。handoff §14.1「允许的澄清回应」）。

    ランナーはチャットと同じく、`reply` を次の質問にし、前の往復（質問と回答）を会話の履歴として
    渡す。`conditions` は返答で分かった条件の値で、前までの条件に足して渡す（チャットの確認の答え・
    MCP の `conditions` と同じ）。期待（手順・条件）は、この往復の回答だけを採点する。
    """

    model_config = ConfigDict(extra="forbid")

    reply: str = Field(..., min_length=1, max_length=8000)
    conditions: dict[str, str] = Field(default_factory=dict, max_length=EVALUATION_MAX_CONDITIONS)

    @field_validator("reply")
    @classmethod
    def validate_reply(cls, value: str) -> str:
        """SearchRequest の query と同じ規則で返答を正規化する。"""
        return normalize_query_text(value)

    @field_validator("conditions")
    @classmethod
    def validate_conditions(cls, value: dict[str, str]) -> dict[str, str]:
        """条件の id と値の前後の空白を除く。"""
        return _clean_conditions(value)


# 根拠の本文の抜粋・章節の見出しの長さの上限(文字)。
EVIDENCE_TEXT_MAX_CHARS = 300
EVIDENCE_SECTION_MAX_CHARS = 300
# 根拠の書いた元の文(Excel の 1 行。結果の表示に使う)の長さの上限(文字)。
EVIDENCE_LABEL_MAX_CHARS = 1000


# 必要な根拠の行の番号の基準（RAG の根拠の `locator.row_basis` と同じ語彙。#3547）。
EvidenceRowBasis = Literal["sheet", "csv", "word_table", "parsed_table"]


class EvaluationEvidence(BaseModel):
    """回答に必要な根拠（#1284。handoff §14.2 の「各必需证据召回」）。

    最後の回答の引用（chunk）のうち、次の条件をすべて満たす chunk が 1 つでもあれば、この根拠を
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
    文書（`relevant_document_ids`）に書く。文書 ID は評価セットでは `file:<ファイル名>` で書き、
    `evaluation_corpus_cli` が配備先の ID に置き換える。`label` は利用者が書いた元の文（Excel の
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


# 案内すべき画面の数・別名の数・名前の長さの上限（#2402）。
EVALUATION_MAX_SCREENS = 20
EVALUATION_MAX_SCREEN_ALIASES = 10
EVALUATION_SCREEN_NAME_MAX_CHARS = 200


class EvaluationScreen(BaseModel):
    """回答が案内すべき画面（#2402）。名前と、同じ画面の別の呼び方（別名）。

    回答の手順の見出しに名前か別名が出れば、その画面を案内したとみなす（文字の比較は NFKC・
    大小文字・空白を無視する）。
    """

    model_config = ConfigDict(extra="forbid")

    name: str = Field(..., min_length=1, max_length=EVALUATION_SCREEN_NAME_MAX_CHARS)
    aliases: list[str] = Field(default_factory=list, max_length=EVALUATION_MAX_SCREEN_ALIASES)

    @field_validator("name")
    @classmethod
    def validate_name(cls, value: str) -> str:
        """前後の空白を除き、空の名前を拒否する。"""
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("画面の名前を入力してください。")
        return cleaned

    @field_validator("aliases")
    @classmethod
    def validate_aliases(cls, value: list[str]) -> list[str]:
        """前後の空白を除き、空の別名・長すぎる別名を拒否する。"""
        cleaned = _clean_phrase_list(value)
        if any(len(item) > EVALUATION_SCREEN_NAME_MAX_CHARS for item in cleaned):
            raise ValueError(
                f"画面の別名は {EVALUATION_SCREEN_NAME_MAX_CHARS} 文字以内にしてください。"
            )
        return list(dict.fromkeys(cleaned))


class EvaluationCase(EvaluationHandlingExpectation):
    """評価入力。本文・位置の根拠、正解文書、標準回答・必須要点を持つ。

    検索と回答の意味上の評価は最後の回答を使う。評価情報がない指標は未評価とする
    （標準回答の無いケースは回答の正確性を採点しない）。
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
    answerable: bool | None = None
    # 分類（任意。#1226）。結果の分類ごとの内訳に使う。採点の方法は変えない。
    category: EvaluationCaseCategory | None = None
    # 質問への答えになる判定（任意。#7147）。「正しい」「該当しない」など、値は自由に書く。あれば、
    # 回答がどの判定を述べたかを読んで比べる（合否には使わない）。
    expected_verdict: EvaluationLabel = None
    # 業務の分野などの自由な分類（任意。#7147）。固定の `category` とは別の内訳に使う。
    group: EvaluationLabel = None
    # 区分（任意。#1284）。結果の区分ごとの内訳に使う。採点の方法は変えない。
    split: EvaluationCaseSplit | None = None
    # 質問と一緒に渡す既知の条件の値（条件の id → 値。#1284）。チャットの確認の答え・MCP の
    # conditions と同じく SearchRequest.conditions に渡す。業務ガイドの条件の id に合わせて書き、
    # 業務ガイドを使わない評価（検索・回答プロファイルを指定しない評価）では回答に影響しない。
    conditions: dict[str, str] = Field(default_factory=dict, max_length=EVALUATION_MAX_CONDITIONS)
    # 確認の質問への返答の列（#1284）。最初の質問の後に順に送る。
    turns: list[EvaluationTurn] = Field(default_factory=list, max_length=EVALUATION_MAX_TURNS)
    # 最後の回答に必要な根拠（#1284）。根拠ごとの再現率を求める。多段の質問（#1335）は段ごとの
    # 根拠を全部書く。
    required_evidence: list[EvaluationEvidence] = Field(default_factory=list, max_length=30)
    # 多段の質問の種類と段の数（任意。#1335）。結果の種類別・段の数別の内訳に使う。採点の方法は
    # 変えない。段の数は、根拠をたどる回数（比べる質問は 1 つの実体あたりの回数）。
    reasoning_type: EvaluationReasoningType | None = None
    hops: int | None = Field(default=None, ge=1, le=EVALUATION_MAX_HOPS)
    # 新しい版に置き換えた文書（旧版）も検索して答えるケース（版の比較など。#1366）。true なら、
    # 利用者が旧版・変更点を尋ねるときと同じく filters に include_superseded=true を足して回答する。
    include_superseded: bool = False

    def canonical_document_id(self, document_id: str) -> str:
        """同じ文書とみなす文書（`equivalent_document_ids`）を、正解の文書の ID にそろえる。"""
        for canonical, others in self.equivalent_document_ids.items():
            if document_id in others:
                return canonical
        return document_id

    @property
    def expects_answer(self) -> bool:
        """答えるべき質問か(明示が無ければ、期待する内容を 1 つでも持つか)。"""
        if self.answerable is not None:
            return self.answerable
        return bool(
            self.relevant_document_ids
            or self.standard_answer
            or self.required_evidence
            or self.required_answer_points
        )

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

    @field_validator("conditions")
    @classmethod
    def validate_conditions(cls, value: dict[str, str]) -> dict[str, str]:
        """条件の id と値の前後の空白を除く。"""
        return _clean_conditions(value)

    @model_validator(mode="after")
    def validate_case_contract(self) -> Self:
        """根拠の id の重複と、往復をまたいだ条件の数の上限（SearchRequest と同じ）を確かめる。"""
        evidence_ids = [item.id for item in self.required_evidence]
        duplicates = sorted({item for item in evidence_ids if evidence_ids.count(item) > 1})
        if duplicates:
            raise ValueError(f"必要な根拠の id が重複しています: {', '.join(duplicates)}")
        if len(self.all_condition_ids()) > EVALUATION_MAX_CONDITIONS:
            raise ValueError(
                f"条件は往復をまたいで {EVALUATION_MAX_CONDITIONS} 個までにしてください。"
            )
        self._validate_reasoning()
        return self

    def _validate_reasoning(self) -> None:
        """多段の質問の種類と段の数の組み合わせを確かめる（#1335）。

        段の数は種類と一緒に書く。1 段の質問（single_hop）は 1 段、橋渡し・文書の中の参照は 2 段
        以上。段ごとの根拠を書くため、必要な根拠があるときは段の数より少なくしない。
        """
        if self.hops is None:
            return
        if self.reasoning_type is None:
            raise ValueError("hops は reasoning_type と一緒に指定してください。")
        if self.reasoning_type == "single_hop" and self.hops != 1:
            raise ValueError("single_hop の質問の hops は 1 にしてください。")
        if self.reasoning_type in EVALUATION_MULTI_HOP_REASONING_TYPES and self.hops < 2:
            raise ValueError(f"{self.reasoning_type} の質問の hops は 2 以上にしてください。")
        if self.required_evidence and len(self.required_evidence) < self.hops:
            raise ValueError(
                "必要な根拠は段ごとに書いてください"
                f"（hops={self.hops}、根拠 {len(self.required_evidence)} 件）。"
            )

    def all_condition_ids(self) -> set[str]:
        """質問と往復で渡す条件の id の集合。"""
        ids = set(self.conditions)
        for turn in self.turns:
            ids.update(turn.conditions)
        return ids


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


class EvaluationTurnResult(BaseModel):
    """往復ごとの回答の記録（回答の自己申告の対応）。"""

    turn: int
    trace_id: str
    observed_outcome: EvaluationOutcome | None = None
    outcome_source: str | None = None
    elapsed_ms: float


class EvaluationCaseResult(BaseModel):
    """成功したケースの指標。資料不足は None。"""

    case_id: str
    trace_id: str
    category: EvaluationCaseCategory | None = None
    group: str | None = None
    split: EvaluationCaseSplit | None = None
    reasoning_type: EvaluationReasoningType | None = None
    hops: int | None = None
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
    turn_results: list[EvaluationTurnResult] = Field(default_factory=list)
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


class EvaluationCategorySummary(BaseModel):
    """ケースの分類ごとの指標と対象数。"""

    case_count: int
    error_count: int = 0
    metrics: dict[str, float | None] = Field(default_factory=dict)
    metric_case_counts: dict[str, int] = Field(default_factory=dict)


class EvaluationGroupSummary(EvaluationCategorySummary):
    """自由な分類ごとの指標と、判定の macro-F1（#7147。判定を読めたケースが無ければ None）。"""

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


class EvaluationReasoningSummary(BaseModel):
    """多段の質問の種類別・段の数別の結果（#1335）。

    `metrics` は根拠と回答の指標（`EVALUATION_REASONING_METRIC_NAMES`）を、そのケースだけで求めた値
    （測れなければ None）。
    """

    case_count: int
    error_count: int = 0
    metrics: dict[str, float | None] = Field(default_factory=dict)
    metric_case_counts: dict[str, int] = Field(default_factory=dict)


# 種類別・段の数別の内訳に出す指標（#1335）。
EVALUATION_REASONING_METRIC_NAMES: tuple[str, ...] = (*EVALUATION_METRIC_NAMES,)


class EvaluationSplitSummary(BaseModel):
    """区分（dev / holdout）ごとの結果（#1284）。

    `metrics` は全体と同じ指標（と参考の集計 `required_evidence_recall`）を、その区分のケースだけで
    求めた値（測れなければ None）。
    """

    case_count: int
    error_count: int = 0
    metrics: dict[str, float | None] = Field(default_factory=dict)
    metric_case_counts: dict[str, int] = Field(default_factory=dict)
    failure_reason_counts: dict[str, int] = Field(default_factory=dict)
    # 区分の中の多段の質問の種類別・段の数別の内訳（#1335。ケースに種類・段の数があるときだけ）。
    reasoning_type_breakdown: dict[str, EvaluationReasoningSummary] = Field(default_factory=dict)
    hops_breakdown: dict[str, EvaluationReasoningSummary] = Field(default_factory=dict)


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
    category_breakdown: dict[str, EvaluationCategorySummary] = Field(default_factory=dict)
    split_breakdown: dict[str, EvaluationSplitSummary] = Field(default_factory=dict)
    reasoning_type_breakdown: dict[str, EvaluationReasoningSummary] = Field(default_factory=dict)
    hops_breakdown: dict[str, EvaluationReasoningSummary] = Field(default_factory=dict)
    case_results: list[EvaluationCaseResult] = Field(default_factory=list)
    comparison: "EvaluationComparison | None" = None
    # 評価の実行条件（#59。`app.rag.evaluation_manifest`）。#59 より前の結果は None。
    run_manifest: dict[str, Any] | None = None
    # 各ケースの回答の診断（`diagnostics.answer`）を外して保存した（#4107）。診断は回答の記録に
    # `trace_id` で残っている。False は実行中の結果か、この変更の前に保存した結果。
    answer_diagnostics_omitted: bool = False


PairedVerdict = Literal[
    "improved", "regressed", "unchanged", "inconclusive", "insufficient_cases", "not_measured"
]


class EvaluationPairedMetric(BaseModel):
    """1 指標の、同じケースの対応のある差（target − base。#2576）。

    ``verdict``: improved / regressed（区間・検定で差の向きが確か）、unchanged（全ケースが同値）、
    inconclusive（区間が 0 をまたぐ）、insufficient_cases（対の数が最小の件数に満たない小標本）、
    not_measured（両方で測れたケースが無い）。片方でもエラー・未測定のケースは平均に入れない。
    """

    metric: str
    binary: bool
    method: Literal["paired_bootstrap", "exact_sign_test"]
    paired_cases: int
    missing_cases: int
    error_cases: int
    improved: int
    regressed: int
    unchanged: int
    base_mean: float | None = None
    target_mean: float | None = None
    mean_difference: float | None = None
    interval: tuple[float, float] | None = None
    p_value: float | None = None
    verdict: PairedVerdict


class EvaluationPairedCase(BaseModel):
    """1 ケースの両側の状態と、指標ごとの差（片方でも測れなければ None。#2576）。"""

    case_id: str
    base_status: Literal["success", "error"]
    target_status: Literal["success", "error"]
    differences: dict[str, float | None] = Field(default_factory=dict)


class EvaluationPairedComparison(BaseModel):
    """2 つの評価の、同じケースの対応のある比較（#2576）。

    ``status`` が not_comparable（評価セットの違い・ケースの id の不一致・実行中の条件の変化）なら
    指標の差を出さない。``target_gate_failed`` は既存の絶対の閾値・失敗したケースによる不合格で、
    統計の判定（verdict）とは別に、差の有無に関係なく失敗にする。
    """

    status: Literal["compared", "not_comparable"]
    reasons: list[str] = Field(default_factory=list)
    warnings: list[str] = Field(default_factory=list)
    paired_case_count: int = 0
    base_only_case_ids: list[str] = Field(default_factory=list)
    target_only_case_ids: list[str] = Field(default_factory=list)
    condition_differences: list[str] = Field(default_factory=list)
    seed: int
    resamples: int
    confidence: float
    min_cases: int
    metrics: list[EvaluationPairedMetric] = Field(default_factory=list)
    cases: list[EvaluationPairedCase] = Field(default_factory=list)
    base_gate_failed: bool
    target_gate_failed: bool
    target_threshold_failures: list[EvaluationThresholdFailure] = Field(default_factory=list)


class EvaluationComparison(BaseModel):
    """比べるために、検索・回答プロファイルの範囲で流した評価の結果（#2402）。"""

    search_answer_profile_id: str
    metrics: EvaluationMetrics
    # 全体の既定（base）とプロファイル（target）の、同じケースの対応のある比較（#2576）。
    paired: EvaluationPairedComparison | None = None


EvaluationMetrics.model_rebuild()


class EvaluationThresholds(BaseModel):
    """現行の指標にだけ適用する最低値。"""

    model_config = ConfigDict(extra="forbid")
    required_evidence_recall: float | None = Field(default=None, ge=0, le=1)
    mrr: float | None = Field(default=None, ge=0, le=1)
    answer_correctness: float | None = Field(default=None, ge=0, le=1)


class EvaluationRagOverrides(BaseModel):
    """評価の実行に一時適用する非 secret の回答設定(#591)。

    回答エンジンの全体の既定(近傍 child 数・rerank)と、検索の
    RRF 定数・同じ group から足す child の上限・交差参照の有無(#1280)・ベクトル検索の
    target accuracy を上書きする。
    削除したキー(query_expansion_* / context_window_chars など)は受け付けない。
    """

    model_config = ConfigDict(extra="forbid")

    neighbor_child_count: int | None = Field(default=None, ge=1, le=5)
    rerank_enabled: bool | None = None
    rrf_k: int | None = Field(default=None, ge=1, le=1000)
    context_group_max_chunks: int | None = Field(default=None, ge=1, le=20)
    reference_expansion_enabled: bool | None = None
    # 実体の 1 段の拡張(#1362)。実体の抽出を選んだ文書で、拡張の有り / 無しを比べる。
    entity_expansion_enabled: bool | None = None
    entity_expansion_max_chunks: int | None = Field(default=None, ge=1, le=10)
    # 章節の拡張(#1436)。拡張の有り / 無し・上限を比べる。
    section_expansion_enabled: bool | None = None
    section_expansion_max_levels: int | None = Field(default=None, ge=1, le=3)
    # rerank の後、起点に採る同じ文書の chunk の上限(#2167)。0 は上限なし。
    max_anchors_per_document: int | None = Field(default=None, ge=0, le=20)
    # 検索経路ごとの候補(rerank の前)に 1 つの文書が占める数の上限(#5854)。0 は上限なし。
    retrieval_max_candidates_per_document: int | None = Field(default=None, ge=0, le=200)
    oracle_vector_target_accuracy: int | None = Field(default=None, ge=1, le=100)
    # 回答文の生成の推論の量(#1499)。
    generation_reasoning_effort: ReasoningEffortOverride | None = None


def _reject_duplicate_case_ids(cases: list[EvaluationCase]) -> None:
    """結果のケースを id で区別できるよう、ケースの id の重複を拒否する(#977)。"""
    ids = [case.id for case in cases]
    duplicates = sorted({case_id for case_id in ids if ids.count(case_id) > 1})
    if duplicates:
        raise ValueError(f"評価ケースの id が重複しています: {', '.join(duplicates)}")


class EvaluationRunRequest(BaseModel):
    """評価実行リクエスト。

    検索・回答プロファイルを指定すると、その設定で評価する。検索の方式(mode)と
    rerank の件数(rerank_top_n)は回答エンジンが使わないため持たない(#591。以前の golden set の
    指定は無視する)。
    """

    cases: list[EvaluationCase] = Field(default_factory=list)
    testset_id: str | None = Field(default=None, min_length=1, max_length=64)
    testset_revision: int | None = Field(default=None, ge=1)
    answer_model_id: str | None = Field(default=None, min_length=1, max_length=200)
    # 回答の方法（#5340）。省略時は RAG チャットと同じ経路。
    answer_mode: EvaluationAnswerMode = DEFAULT_EVALUATION_ANSWER_MODE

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

    # 省略時はチャット・RAG 検索と同じ既定(#3512)。
    top_k: int = Field(
        default_factory=search_top_k_default,
        ge=1,
        le=SEARCH_TOP_K_MAX,
        json_schema_extra=search_top_k_schema,
    )
    filters: SearchFilters = Field(default_factory=dict)
    knowledge_base_ids: list[str] = Field(default_factory=list, max_length=200)
    thresholds: EvaluationThresholds | None = None
    suite: EvaluationSuiteName | None = None
    rag_overrides: EvaluationRagOverrides | None = None
    # 検索・回答プロファイル（任意。#1249）。指定しなければ全体の既定で評価する（#301）。
    search_answer_profile_id: str | None = Field(default=None, max_length=128)
    # 同じケースを別の検索・回答プロファイルでも評価する。
    compare_search_answer_profile_id: str | None = Field(default=None, max_length=128)
    # アップロードした Excel（`POST /cases/import` が返す ID。#4212）。結果をこのファイルに足して
    # ダウンロードする。ケースの id はこのファイルの行（`row-<行番号>`）でなければならない。
    source_workbook_id: str | None = Field(default=None, max_length=64)

    @field_validator("filters")
    @classmethod
    def validate_filters(cls, filters: dict[str, str]) -> dict[str, str]:
        """検索評価に使う filters を SearchRequest と同じ規則で正規化する。"""
        return normalize_search_filters(filters)

    @field_validator("knowledge_base_ids")
    @classmethod
    def validate_knowledge_base_ids(cls, values: list[str]) -> list[str]:
        """評価実行のナレッジベース ID を重複排除する。"""
        return normalize_search_id_list(values)

    @model_validator(mode="after")
    def validate_search_options(self) -> Self:
        """SearchRequest と同じ KB 指定制約を適用し、ケースの id の重複を拒否する。"""
        _reject_duplicate_case_ids(self.cases)
        if self.compare_search_answer_profile_id is not None:
            self.compare_search_answer_profile_id = (
                self.compare_search_answer_profile_id.strip() or None
            )
        if self.search_answer_profile_id is not None:
            self.search_answer_profile_id = self.search_answer_profile_id.strip() or None
        if (
            self.compare_search_answer_profile_id
            and self.compare_search_answer_profile_id == self.search_answer_profile_id
        ):
            raise ValueError("比べる検索・回答プロファイルは、評価するものと別にしてください。")
        self.filters, self.knowledge_base_ids = _sync_knowledge_base_filter(
            self.filters,
            self.knowledge_base_ids,
        )
        return self


def _sync_knowledge_base_filter(
    filters: dict[str, str],
    knowledge_base_ids: list[str],
) -> tuple[dict[str, str], list[str]]:
    """評価 request の明示 KB 指定を既存 filters 経路へ同期する。"""
    filter_knowledge_base_ids = parse_search_id_filter(filters.get("knowledge_base_id"))
    if (
        knowledge_base_ids
        and filter_knowledge_base_ids
        and knowledge_base_ids != filter_knowledge_base_ids
    ):
        raise ValueError(
            "knowledge_base_ids と filters.knowledge_base_id は同じ値を指定してください。"
        )
    resolved_knowledge_base_ids = knowledge_base_ids or filter_knowledge_base_ids
    if not resolved_knowledge_base_ids:
        return filters, []
    return (
        {
            **filters,
            "knowledge_base_id": format_search_id_filter(resolved_knowledge_base_ids),
        },
        resolved_knowledge_base_ids,
    )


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
    # 使った検索・回答プロファイル（主・比べる）と名前（#4811。記録の無い古い job は None）。
    search_answer_profile_id: str | None = None
    compare_search_answer_profile_id: str | None = None
    search_answer_profile_name: str | None = None
    compare_search_answer_profile_name: str | None = None
    # 回答の方法（#5340。記録の無い古い job は None＝未記録）。
    answer_mode: EvaluationAnswerMode | None = None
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
    # 評価したケースの数（比べるプロファイルの 2 回目は数えない）。
    case_count: int
    total_cases: int
    completed_cases: int
    created_at: UtcDatetime
    finished_at: UtcDatetime | None = None
    # 全体の判定（成功した job だけ。閾値の判定が無い・終わっていない job は None）。
    passed: bool | None = None
    # 比べた検索・回答プロファイルの判定（比べた成功の job だけ。#5074）。
    compare_passed: bool | None = None
    search_answer_profile_id: str | None = None
    compare_search_answer_profile_id: str | None = None
    search_answer_profile_name: str | None = None
    compare_search_answer_profile_name: str | None = None
    # 回答の方法（#5340。記録の無い古い job は None＝未記録）。
    answer_mode: EvaluationAnswerMode | None = None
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
    required_answer_points: list[str] = Field(default_factory=list)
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
    compare_profile_name: str | None = Field(default=None, max_length=256)
