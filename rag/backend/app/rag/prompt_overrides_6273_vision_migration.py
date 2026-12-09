"""図・画像の読み取りで編集欄を外した指示の保存値を消す一度限りの migration（#6273）。

図・画像の読み取りで編集できるのは、入力テンプレート（``image_retrieval``）と共通の読み取り指示
（``picture_description.rules``）だけになった。system・対象の指示・周辺の入力の読み方はコードの
固定の指示で、保存値は読まれないので消す（#4782 の ``generation_prompt_overrides`` と同じ扱い）。
"""

from __future__ import annotations

# 編集欄を外した key。編集できる key（answer_prompts.EDITABLE_PROMPT_KEYS）とは重ならない。
REMOVED_PROMPT_KEYS = (
    "picture_description.system",
    "picture_description.picture",
    "picture_description.table",
    "picture_description.contextImage",
    "picture_description.contextRecords",
    "picture_description.sourceShapes",
)


def removed_prompt_overrides_sql() -> str:
    keys = ",\n    ".join(f"'{key}'" for key in REMOVED_PROMPT_KEYS)
    return f"DELETE FROM RAG_ANSWER_PROMPTS\nWHERE PROMPT_KEY IN (\n    {keys}\n)"
