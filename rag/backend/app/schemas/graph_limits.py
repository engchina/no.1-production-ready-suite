"""Graph の全件構築と試行の共通設定。金額が不明な場合はハード上限を優先する。"""

from pr_backend_core.oci_genai_regions import GenAiRegion
from pydantic import BaseModel, ConfigDict, Field


class GraphPolicy(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True, str_strip_whitespace=True)

    generation_model: str = Field(max_length=512)
    generation_region: GenAiRegion
    allow_unknown_cost: bool
    hard_cost_limit_usd: float | None = Field(ge=0, le=10**9, allow_inf_nan=False)
    max_concurrent: int = Field(ge=1, le=64)
    max_daily_runs: int = Field(ge=1, le=10**6)
    max_documents: int = Field(ge=1, le=10**6)
    max_characters: int = Field(ge=1, le=10**9)
    max_daily_characters: int = Field(ge=1, le=10**12)
    timeout_seconds: int = Field(ge=60, le=86400)

    @property
    def permits_unknown(self) -> bool:
        return self.allow_unknown_cost and self.hard_cost_limit_usd is None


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
