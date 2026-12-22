"""Graph の全件構築の共通設定。抽出モデルが空なら構築を受け付けない。"""

from pr_backend_core.oci_genai_regions import GenAiRegion
from pr_system_settings.model import (
    DEFAULT_ENTERPRISE_AI_REASONING_EFFORT,
    EnterpriseAiReasoningEffort,
)
from pydantic import BaseModel, ConfigDict, Field


class GraphPolicy(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True, str_strip_whitespace=True)

    generation_model: str = Field(max_length=512)
    generation_region: GenAiRegion
    # 登録モデルの一覧と同じ値・既定（#7024）。項目の無い保存済みの設定は既定として読む。
    reasoning_effort: EnterpriseAiReasoningEffort = DEFAULT_ENTERPRISE_AI_REASONING_EFFORT
    max_concurrent: int = Field(ge=1, le=64)
    max_daily_runs: int = Field(ge=1, le=10**6)
    max_documents: int = Field(ge=1, le=10**6)
    max_characters: int = Field(ge=1, le=10**9)
    max_daily_characters: int = Field(ge=1, le=10**12)
    timeout_seconds: int = Field(ge=60, le=86400)


class PolicyUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    revision: int = Field(strict=True, ge=0, lt=10**18)
    policy: GraphPolicy


class PolicyStatus(PolicyUpdate):
    generation_regions: list[GenAiRegion]
    embedding_model: str
    embedding_region: GenAiRegion
    credential_configured: bool
    database_ready: bool
    can_start: bool
    reasons: list[str]
