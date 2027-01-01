"""検索・回答プロファイル単位の知識(登録済み Q&A・用語・同義語)の API schema。"""

from pydantic import BaseModel, Field, ValidationInfo, field_validator

from app.schemas.common import JsonValue


class ApprovedFaqRecordData(BaseModel):
    """登録済み Q&A 1 件(質問と回答。#5107)。"""

    id: str
    question: str
    answer: str


class ApprovedFaqListData(BaseModel):
    search_answer_profile_id: str
    records: list[ApprovedFaqRecordData] = Field(default_factory=list)
    # 回答の前に FAQ の候補を提示するか(検索・回答プロファイルごと。未設定はオン。#684)。
    enabled: bool = True
    # 候補の一致度の下限と最大件数(全体設定 RAG_APPROVED_FAQ_MIN_SCORE / MAX_SUGGESTIONS の値。
    # 画面の説明に出す。#5107)。
    min_score: float
    max_suggestions: int


class ApprovedFaqSettingsRequest(BaseModel):
    """プロファイルごとの FAQ の設定。"""

    enabled: bool


class ApprovedFaqAddRequest(BaseModel):
    # 空・空白だけは画面の欄の下と同じ文言で拒否する（#541）。前後の空白は画面と同じく除く。
    question: str = Field(max_length=1000)
    answer: str = Field(max_length=20000)

    @field_validator("question", "answer")
    @classmethod
    def _require_text(cls, value: str, info: ValidationInfo) -> str:
        cleaned = value.strip()
        if not cleaned:
            label = "質問" if info.field_name == "question" else "回答"
            raise ValueError(f"{label}を入力してください。")
        return cleaned


class ApprovedFaqDeleteRequest(BaseModel):
    ids: list[str] = Field(min_length=1, max_length=1000)


class ApprovedFaqMutationData(ApprovedFaqListData):
    inserted_count: int = 0
    deleted_count: int = 0


class ApprovedFaqImportRowData(BaseModel):
    question: str
    answer: str
    row: int = 0


class ApprovedFaqImportPreviewData(BaseModel):
    """Excel 取込のプレビュー(先頭 10 件)と有効行数。"""

    total: int
    rows: list[ApprovedFaqImportRowData] = Field(default_factory=list)


class RuntimeKnowledgeData(BaseModel):
    """検索・回答プロファイルの用語・同義語(rag_poc runtime knowledge の標準形式)。"""

    search_answer_profile_id: str
    # 各行の `etag` は、その用語の編集の版（更新・削除のとき `If-Match` で送る。#7588）。
    terms: list[dict[str, JsonValue]] = Field(default_factory=list)


class RuntimeKnowledgeEditRequest(BaseModel):
    """用語 1 行の追加・更新・削除。selected 未指定は追加。"""

    selected: str | None = Field(default=None, max_length=160)
    name: str = Field(default="", max_length=160, description="用語")
    labels: str = Field(default="", max_length=8000, description="別名(改行・読点区切り)")
    content: str = Field(default="", max_length=8000, description="説明")
    source: str = Field(default="", max_length=800)
    enabled: bool = True
    delete: bool = False
