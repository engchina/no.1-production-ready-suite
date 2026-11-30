"""資料を選んで質問を送り直す面の、製品をまたぐ形（#6053・#6057）。

面は、回答で AI に渡した資料から使う資料を選び、同じ質問を検索の範囲つきで送り直す。検索と回答は
通常の送信と同じ処理で、この module は面へ返す形と、選べる数の上限の文だけを持つ。
"""

from typing import Any

from pydantic import BaseModel, Field


class FileReviewView(BaseModel):
    """資料を選ぶ面へ返す状態（外している資料は、会話・検索を持つ画面の側が足す）。"""

    # 回答で AI に渡した資料の根拠（見る人が今見られるものだけ）。
    citations: list[dict[str, Any]] = Field(default_factory=list)
    # 一度に選べる資料の数の上限。上限を決める製品（RAG）から読めなかったときは None
    # （画面は予備の値を使う）。
    selection_limit: int | None


def selection_limit_message(limit: int) -> str:
    return f"一度に選べる資料は {limit} 件までです。"
