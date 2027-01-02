"""ナレッジベース関連スキーマ。"""

from enum import StrEnum

from pr_backend_core.input_text import check_name_chars, check_text_chars
from pr_backend_core.timezones import UtcDatetime
from pydantic import BaseModel, Field, field_validator

from app.rag.kb_adapter_config import KnowledgeBaseAdapterConfig
from app.schemas.search import SearchMode

DEFAULT_KNOWLEDGE_BASE_NAME = "DEFAULT"
# DEFAULT は改名できないため、説明は既定の文言を補う（作成・読み込み時と migration。#521）。
DEFAULT_KNOWLEDGE_BASE_DESCRIPTION = (
    "ナレッジベースを指定せずにアップロードした文書が入る、既定のナレッジベースです。"
)
DESCRIPTION_REQUIRED_MESSAGE = "説明を入力してください。"
# `retrieval_config` は使っていない保存値で、作成・更新では受け付けない（#6189・#7162）。
RETRIEVAL_CONFIG_REMOVED_DESCRIPTION = "廃止(#6189)。指定すると 422。"


class KnowledgeBaseStatus(StrEnum):
    """ナレッジベースの運用状態。"""

    ACTIVE = "ACTIVE"
    ARCHIVED = "ARCHIVED"


class KnowledgeBaseRef(BaseModel):
    """他スキーマへ埋め込む軽量なナレッジベース参照。"""

    id: str
    name: str


class KnowledgeBaseSummary(KnowledgeBaseRef):
    """一覧表示用のナレッジベース要約。"""

    description: str | None = None
    status: KnowledgeBaseStatus
    default_search_mode: SearchMode = SearchMode.HYBRID
    document_count: int = 0
    indexed_document_count: int = 0
    error_document_count: int = 0
    searchable_chunk_count: int | None = Field(
        default=None,
        description="検索対象Chunk数。一覧では集計せずnull。正確な値は詳細で取得する。",
    )
    created_at: UtcDatetime
    updated_at: UtcDatetime
    archived_at: UtcDatetime | None = None


class KnowledgeBaseDetail(KnowledgeBaseSummary):
    """詳細表示用のナレッジベース情報。"""

    etag: str = Field(description="編集の版。更新のときに `If-Match` で送る(#7584)。")
    searchable_chunk_count: int = 0
    retrieval_config: dict[str, object] = Field(default_factory=dict)
    adapter_config: KnowledgeBaseAdapterConfig = Field(
        default_factory=KnowledgeBaseAdapterConfig,
        description=(
            "KB 単位の legacy 構築設定(互換のための保存値)。3 層モデルでは文書レシピが"
            "global から解決するため、取込・検索・回答 runtime へは反映しない。"
        ),
    )


class KnowledgeBaseCreateRequest(BaseModel):
    """ナレッジベース作成 request。"""

    name: str = Field(..., min_length=1, max_length=256)
    description: str = Field(..., max_length=2000)
    default_search_mode: SearchMode = SearchMode.HYBRID
    retrieval_config: object | None = Field(
        default=None,
        description=RETRIEVAL_CONFIG_REMOVED_DESCRIPTION,
        json_schema_extra={"deprecated": True},
    )
    adapter_config: object | None = Field(
        default=None,
        description=(
            "廃止(#302)。指定すると 422。KB は所属だけを持ち、構築設定は文書レシピ、"
            "検索・回答設定は検索・回答プロファイルで指定する。"
        ),
        json_schema_extra={"deprecated": True},
    )

    _name_chars = field_validator("name", mode="before")(check_name_chars)
    _description_chars = field_validator("description", mode="before")(check_text_chars)

    @field_validator("name")
    @classmethod
    def normalize_name(cls, value: str) -> str:
        """前後空白を取り、空名を拒否する。"""
        return _knowledge_base_name(value)

    @field_validator("description")
    @classmethod
    def normalize_description(cls, value: str) -> str:
        """前後空白を取り、空の説明を拒否する（#521）。"""
        return _required_clean_text(value, DESCRIPTION_REQUIRED_MESSAGE)


class KnowledgeBaseUpdateRequest(BaseModel):
    """ナレッジベース更新 request。"""

    name: str | None = Field(default=None, min_length=1, max_length=256)
    description: str | None = Field(default=None, max_length=2000)
    default_search_mode: SearchMode | None = None
    retrieval_config: object | None = Field(
        default=None,
        description=RETRIEVAL_CONFIG_REMOVED_DESCRIPTION,
        json_schema_extra={"deprecated": True},
    )
    adapter_config: object | None = Field(
        default=None,
        description=(
            "廃止(#302)。指定すると 422。KB は所属だけを持ち、構築設定は文書レシピ、"
            "検索・回答設定は検索・回答プロファイルで指定する。"
        ),
        json_schema_extra={"deprecated": True},
    )

    _name_chars = field_validator("name", mode="before")(check_name_chars)
    _description_chars = field_validator("description", mode="before")(check_text_chars)

    @field_validator("name")
    @classmethod
    def normalize_name(cls, value: str | None) -> str | None:
        """更新時も空名は拒否する。"""
        if value is None:
            return None
        return _knowledge_base_name(value)

    @field_validator("description")
    @classmethod
    def normalize_description(cls, value: str | None) -> str:
        """指定したときは空・空白だけ・null を拒否する。省略すれば変更しない（#521）。"""
        return _required_clean_text(value or "", DESCRIPTION_REQUIRED_MESSAGE)


class KnowledgeBaseDocumentAssignmentRequest(BaseModel):
    """既存文書をナレッジベースへ追加する request。"""

    document_ids: list[str] = Field(..., min_length=1, max_length=200)

    @field_validator("document_ids")
    @classmethod
    def normalize_document_ids(cls, values: list[str]) -> list[str]:
        """文書 ID の前後空白と重複を取り除く。"""
        return _unique_clean_ids(values)


class DocumentKnowledgeBasesData(BaseModel):
    """文書の所属ナレッジベースと、その版（保存のとき `If-Match` で送る。#7588）。"""

    etag: str
    knowledge_bases: list[KnowledgeBaseRef]


class DocumentKnowledgeBaseReplaceRequest(BaseModel):
    """文書の所属ナレッジベースを置換する request。"""

    knowledge_base_ids: list[str] = Field(..., min_length=1, max_length=200)

    @field_validator("knowledge_base_ids")
    @classmethod
    def normalize_knowledge_base_ids(cls, values: list[str]) -> list[str]:
        """ナレッジベース ID の前後空白と重複を取り除く。"""
        return _unique_clean_ids(values)


def _required_clean_text(value: str, message: str) -> str:
    cleaned = value.strip()
    if not cleaned:
        raise ValueError(message)
    return cleaned


def _knowledge_base_name(value: str) -> str:
    cleaned = _required_clean_text(value, "名前を入力してください。")
    if cleaned.casefold() == DEFAULT_KNOWLEDGE_BASE_NAME.casefold():
        raise ValueError("DEFAULT は予約名のため使用できません。")
    return cleaned


def _unique_clean_ids(values: list[str]) -> list[str]:
    seen: set[str] = set()
    cleaned_values: list[str] = []
    for value in values:
        cleaned = value.strip()
        if not cleaned or cleaned in seen:
            continue
        seen.add(cleaned)
        cleaned_values.append(cleaned)
    if not cleaned_values:
        raise ValueError("ID を 1 件以上指定してください。")
    return cleaned_values
