"""検索と Graph の両方で Agent の実行環境が指定する資料の範囲。"""

from pydantic import BaseModel, Field


class FileSelection(BaseModel):
    """この質問で利用者が確認した資料の範囲。"""

    include: list[str] = Field(default_factory=list, description="この資料の中で根拠を探す。")
    exclude: list[str] = Field(default_factory=list, description="今回の検索から除く文書 ID。")
    required: list[str] = Field(
        default_factory=list,
        max_length=50,
        description="検索の範囲は絞らずに、必ず根拠に渡す文書 ID。",
    )
    candidates_only: bool = Field(default=False, description="回答を作らず資料の候補を返す。")
