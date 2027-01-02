"""業務ガイド（SupportGuide。#1237・#7229）の内容と API の型。

業務ガイドは「どんなときに・何を確かめて・どの順で・どの資料を見て答えるか」を書いた手順。検索・回答
プロファイルの知識として持ち、公開した版だけを回答に使う。利用者が書くのは 9 項目だけで、id は画面が
付ける。実在の顧客の内容は配備先で登録し、リポジトリには架空の例だけを置く。
"""

from __future__ import annotations

import unicodedata
from typing import Any, Literal

from pr_backend_core.input_text import check_name_chars
from pr_backend_core.timezones import UtcDatetime
from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from app.schemas.document import FileStatus
from app.schemas.search import RetrievedChunk

SUPPORT_GUIDE_SCHEMA_VERSION: Literal[3] = 3
# 1 つの資料の頁の範囲・1 つの手順の資料の数の上限（#2395）。
MAX_REFERENCE_PAGE_RANGES = 10
MAX_STEP_REFERENCES = 10
MAX_PAGE_NUMBER = 100_000
# 表計算の行の番号の上限（Excel のシートの行の数）。
MAX_SHEET_ROW = 1_048_576
# 確認に並べられる選択肢の数（``GuideConditionClarification`` と同じ）。
MIN_QUESTION_OPTIONS = 2
MAX_QUESTION_OPTIONS = 8
MAX_QUESTIONS = 5
_ID_PATTERN = r"^[A-Za-z][A-Za-z0-9_-]{0,31}$"
_SHORT = 200
_TEXT = 2000


def text_key(value: str) -> str:
    """文字の形（NFKC・大小・空白）をそろえた値。選択肢の重複と、答えの照合に使う。"""
    return "".join(unicodedata.normalize("NFKC", value).casefold().split())


class _Strict(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


class SupportGuideOption(_Strict):
    id: str = Field(pattern=_ID_PATTERN)
    label: str = Field(min_length=1, max_length=80)


class SupportGuideQuestion(_Strict):
    """利用者への確認。答えは選択肢から選ぶ。"""

    id: str = Field(pattern=_ID_PATTERN)
    question: str = Field(min_length=1, max_length=_SHORT)
    options: list[SupportGuideOption] = Field(
        min_length=MIN_QUESTION_OPTIONS, max_length=MAX_QUESTION_OPTIONS
    )

    @model_validator(mode="after")
    def _unique_options(self) -> SupportGuideQuestion:
        # 答えの照合と同じ基準で、見分けられない選択肢を断る。
        if len({text_key(option.label) for option in self.options}) != len(self.options):
            raise ValueError(f"確認「{self.question}」に同じ選択肢があります。")
        return self


class SupportGuidePageRange(_Strict):
    """参照する資料のページの範囲（両端を含む）。``page_end`` を省けば 1 ページ。"""

    page_start: int = Field(ge=1, le=MAX_PAGE_NUMBER)
    page_end: int | None = Field(default=None, ge=1, le=MAX_PAGE_NUMBER)

    @model_validator(mode="after")
    def _ordered(self) -> SupportGuidePageRange:
        if self.page_end is None:
            self.page_end = self.page_start
        if self.page_start > self.page_end:
            raise ValueError("ページの範囲の終わりは始まり以降のページにしてください。")
        return self


class SupportGuideSheetRange(_Strict):
    """参照する表計算の資料のシートと行の範囲（両端を含む。#2663）。行を省けばシートの全体。"""

    sheet_name: str = Field(min_length=1, max_length=_SHORT)
    row_start: int | None = Field(default=None, ge=1, le=MAX_SHEET_ROW)
    row_end: int | None = Field(default=None, ge=1, le=MAX_SHEET_ROW)

    @model_validator(mode="after")
    def _ordered(self) -> SupportGuideSheetRange:
        if self.row_start is None:
            if self.row_end is not None:
                raise ValueError("行の範囲は始まりの行から書いてください。")
            return self
        if self.row_end is None:
            self.row_end = self.row_start
        if self.row_start > self.row_end:
            raise ValueError("行の範囲の終わりは始まり以降の行にしてください。")
        return self


class SupportGuideReference(_Strict):
    """手順が見る資料。ページもシートも空なら、その資料の全体を検索する。"""

    document_id: str = Field(min_length=1, max_length=64)
    title: str = Field(
        default="", max_length=_SHORT, description="表示名（参照の正本は document_id）。"
    )
    page_ranges: list[SupportGuidePageRange] = Field(
        default_factory=list, max_length=MAX_REFERENCE_PAGE_RANGES
    )
    sheet_ranges: list[SupportGuideSheetRange] = Field(
        default_factory=list,
        max_length=MAX_REFERENCE_PAGE_RANGES,
        description="表計算の資料のシートと行の範囲。ページの範囲とは同時に書かない。",
    )

    @model_validator(mode="after")
    def _one_location_kind(self) -> SupportGuideReference:
        if self.page_ranges and self.sheet_ranges:
            raise ValueError("1 つの資料には、ページかシートの行のどちらかだけを書いてください。")
        return self


class SupportGuideCase(_Strict):
    """手順を使う場合（利用者への確認の、この選択肢のとき）。"""

    question_id: str = Field(pattern=_ID_PATTERN)
    option_id: str = Field(pattern=_ID_PATTERN)


class SupportGuideStep(_Strict):
    id: str = Field(pattern=_ID_PATTERN)
    instruction: str = Field(min_length=1, max_length=_TEXT, description="手順の内容。")
    references: list[SupportGuideReference] = Field(
        default_factory=list,
        max_length=MAX_STEP_REFERENCES,
        description=(
            "この手順で見る資料。空なら、検索・回答プロファイルのナレッジベースのうち"
            "質問した人が見られる資料の全体を検索する。"
        ),
    )
    cases: list[SupportGuideCase] = Field(
        default_factory=list,
        max_length=MAX_QUESTIONS * MAX_QUESTION_OPTIONS,
        description=(
            "この場合だけ使う手順（空なら全場合）。同じ確認の選択肢が複数ならどれかに、"
            "複数の確認ならすべてに当たるときに使う。"
        ),
    )


class SupportGuideContent(_Strict):
    """業務ガイドの内容（下書き・公開の版で同じ形）。"""

    schema_version: Literal[3] = SUPPORT_GUIDE_SCHEMA_VERSION
    title: str = Field(min_length=1, max_length=_SHORT)
    when_to_use: str = Field(
        default="",
        max_length=_TEXT,
        description="どんなときに使うか。使うガイドをモデルが選ぶ手がかり（公開には必須）。",
    )
    questions: list[SupportGuideQuestion] = Field(default_factory=list, max_length=MAX_QUESTIONS)
    steps: list[SupportGuideStep] = Field(default_factory=list, max_length=50)
    handoff: str = Field(default="", max_length=_TEXT, description="人へ引き継ぐ場合。")


class SupportGuideRevisionSummary(BaseModel):
    revision: int
    title: str
    content_sha256: str
    published_at: UtcDatetime
    published_by: str | None = None
    rollback_from: int | None = None


class SupportGuideRevision(SupportGuideRevisionSummary):
    content: SupportGuideContent


class SupportGuideSummary(BaseModel):
    guide_id: str
    search_answer_profile_id: str
    title: str
    draft_revision: int
    published_revision: int | None = None
    # 下書きが公開の版と違うか（公開していなければ True）。
    has_unpublished_changes: bool
    updated_at: UtcDatetime
    updated_by: str | None = None


class SupportGuideDetail(SupportGuideSummary):
    draft: SupportGuideContent
    revisions: list[SupportGuideRevisionSummary] = Field(default_factory=list)
    # 公開の履歴に残す版の数（画面の公開の履歴の案内に出す。#2356）。
    max_published_revisions: int = 5


def _check_title_chars(draft: SupportGuideContent) -> SupportGuideContent:
    """名前の文字を、入力のときだけ調べる（保存済みの版は同じ型で読むため。#7988）。"""
    check_name_chars(draft.title)
    return draft


class SupportGuideCreateRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    draft: SupportGuideContent

    _title_chars = field_validator("draft")(_check_title_chars)


class SupportGuideDraftUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    draft: SupportGuideContent
    base_revision: int = Field(ge=1, description="読み込んだときの draft_revision。")

    _title_chars = field_validator("draft")(_check_title_chars)


class SupportGuidePublishRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    base_revision: int = Field(ge=1, description="公開する下書きの draft_revision。")


class SupportGuideRollbackRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    revision: int = Field(ge=1, description="戻す公開の版。新しい版として公開する。")
    base_revision: int = Field(
        ge=1,
        description=(
            "読み込んだときの draft_revision（下書きを戻す版の内容で置き換えるため照合する）。"
        ),
    )


class SupportGuideDocumentCandidate(BaseModel):
    """業務ガイドの資料に選べる文書（D-7644）。選ぶ画面に出す項目だけを返す。

    文書を読む権限の無い人にも見えるので、文書の一覧（``DocumentSummary``）の項目を足さない。
    """

    id: str
    file_name: str
    category_name: str | None = None
    uploaded_at: UtcDatetime
    status: FileStatus


class SupportGuideDraftTryRequest(BaseModel):
    """下書きで試す（#1288）。保存した下書きの版を指定し、公開の版を変えずに回答を作る。"""

    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    query: str = Field(min_length=1, max_length=2000)
    draft_revision: int = Field(ge=1, description="試す下書きの draft_revision。")


class SupportGuideDraftTryData(BaseModel):
    """下書きで試した回答。

    回答の記録には ``guide_preview`` を残し、利用者の履歴・評価に混ぜない。記録は
    ``GET /api/search/answers/{trace_id}`` で読める（回答の履歴の一覧には出ない）。
    """

    trace_id: str
    guide_id: str
    draft_revision: int
    published_revision: int | None = None
    # この下書きのガイドが回答に使われたか（別のガイド・ガイドなしで答えたときは False）。
    guide_used: bool
    # 回答に使った業務ガイドの要約（guide_id・版・判断・分かった / 分からない確認）。無ければ None。
    guide: dict[str, Any] | None = None
    outcome: str | None = None
    notice: str | None = None
    answer: str
    citations: list[RetrievedChunk] = Field(default_factory=list)
    clarifications: list[dict[str, Any]] = Field(default_factory=list)
    elapsed_ms: float
