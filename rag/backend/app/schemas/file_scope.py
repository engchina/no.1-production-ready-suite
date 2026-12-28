"""Graph 検索・Wiki 検索を絞るファイルの候補（#7187）。"""

from pydantic import BaseModel


class FileCount(BaseModel):
    """検索に当たったファイル。`id` は原文の文書 ID で、Agent のチャットの検索の条件と同じ。"""

    id: str
    # 名前を出せない（正本だけが当たった）ときは None。
    name: str | None
    # このファイルで当たった数（全体の表示はエンティティ、質問の検索は原文）。
    count: int
