"""チャットの会話の分岐（3 製品共通。#7236・D-7236）。

過去の質問をやり直すと、その質問の直前の往復までを文脈にした新しい往復を足し、元の往復は残す。
会話は「親の往復」を持つ木になる。3 製品は往復の ID と親の ID だけを渡し、どの往復を文脈に使うか
（根から末端までの path）と、前後の分岐をここで決める。

- 親が None の往復は、この機能より前に保存したもの。並びの 1 つ前の往復を親にする（1 本の並び）。
- 最初の往復は、親に `CHAT_BRANCH_ROOT` を書く（Oracle は空文字を NULL にするため、値で区別する）。
- 親が会話に無い往復（消えた・壊れた記録）は、最初の往復として扱う。ほかの分岐の内容を文脈に
  混ぜないため。
"""

from __future__ import annotations

from collections.abc import Iterable
from typing import Final

CHAT_BRANCH_ROOT: Final = "root"


class ChatBranches:
    """作成順に並べた往復 `(往復の ID, 親の ID)` から、分岐の木を読む。"""

    def __init__(self, turns: Iterable[tuple[str, str | None]]) -> None:
        self._parents: dict[str, str] = {}
        previous = CHAT_BRANCH_ROOT
        for turn_id, parent_id in turns:
            self._parents[turn_id] = previous if parent_id is None else parent_id
            previous = turn_id
        for turn_id, parent in self._parents.items():
            if parent not in self._parents or parent == turn_id:
                self._parents[turn_id] = CHAT_BRANCH_ROOT

    def __contains__(self, turn_id: object) -> bool:
        return turn_id in self._parents

    def parent(self, turn_id: str) -> str | None:
        """親の往復の ID（最初の往復は None）。"""
        parent = self._parents[turn_id]
        return None if parent == CHAT_BRANCH_ROOT else parent

    def leaf(self, active_id: str | None) -> str | None:
        """会話の今の末端。記録が無い・消えたときは最後の往復。往復が無ければ None。

        記録した往復に続きがあれば、その先まで進める（別のタブの送信と前後した・前の版が記録を
        進めずに足した）。
        """
        if active_id is None or active_id not in self._parents:
            return self.newest
        return self.latest_leaf(active_id)

    @property
    def newest(self) -> str | None:
        """最後に足した往復（続きの無い往復のうち、並びの最後）。"""
        parents = set(self._parents.values())
        return next((item for item in reversed(self._parents) if item not in parents), None)

    def path(self, leaf_id: str | None) -> list[str]:
        """最初の往復から `leaf_id` までの往復の ID（古い順。None は空）。"""
        path: list[str] = []
        current = leaf_id
        # 時計が戻ると親が後ろに並ぶことがある。壊れた記録の循環だけ、ここで止める。
        while current is not None and current not in path:
            path.append(current)
            current = self.parent(current)
        return path[::-1]

    def latest_leaf(self, turn_id: str) -> str:
        """`turn_id` を通る分岐のうち、最も新しい往復（分岐を選んだときの末端）。"""
        parents = set(self._parents.values())
        for candidate in reversed(self._parents):
            if candidate not in parents and turn_id in self.path(candidate):
                return candidate
        return turn_id

    def neighbours(self, turn_id: str) -> tuple[str | None, str | None]:
        """同じ所から分かれた前と後の往復の ID（無ければ None）。"""
        parent = self._parents[turn_id]
        siblings = [key for key, value in self._parents.items() if value == parent]
        index = siblings.index(turn_id)
        return (
            siblings[index - 1] if index else None,
            siblings[index + 1] if index + 1 < len(siblings) else None,
        )
