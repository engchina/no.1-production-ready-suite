"""KB ごとの Graph 設定。表示の変更を抽出の版と分ける。"""

from typing import Annotated, Self

from pydantic import BaseModel, ConfigDict, Field, model_validator

from app.rag.graph_build_config import GraphBuildConfig, GraphDisplayConfig

Revision = Annotated[int, Field(ge=0, le=9007199254740991, strict=True)]


class GraphSettings(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    config: GraphBuildConfig
    display: GraphDisplayConfig

    @model_validator(mode="after")
    def validate_colors(self) -> Self:
        self.display.for_types(self.config)
        return self


class GraphConfigUpdate(GraphSettings):
    expected_revision: Revision
    expected_display_revision: Revision


class GraphConfigData(GraphSettings):
    revision: Revision
    display_revision: Revision
