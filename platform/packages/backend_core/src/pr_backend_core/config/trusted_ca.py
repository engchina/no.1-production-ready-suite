"""3 製品共通の信頼する CA 証明書の保存の場所（`PLATFORM_TRUSTED_CA_DIR`。#6469）。

読み込んだ値を :mod:`pr_backend_core.trusted_ca` に渡すため、Settings を作るどのプロセス
（API・worker）でも同じ場所を読む。
"""

from __future__ import annotations

from pydantic import BaseModel, Field, field_validator

from ..trusted_ca import DEFAULT_TRUSTED_CA_DIR, configure_trusted_ca_dir


class TrustedCaSettings(BaseModel):
    trusted_ca_dir: str = Field(
        default=DEFAULT_TRUSTED_CA_DIR,
        description="信頼する CA 証明書の保存のディレクトリ（3 製品で共有）",
    )

    @field_validator("trusted_ca_dir")
    @classmethod
    def _configure(cls, value: str) -> str:
        configure_trusted_ca_dir(value)
        return value
