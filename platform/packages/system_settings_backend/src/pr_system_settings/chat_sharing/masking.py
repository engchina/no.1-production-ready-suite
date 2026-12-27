"""共有した会話の回答の本文から、見る人が見られない資料の名前を除く（RAG・Agent 共通。D-7303）。

根拠の記録がある行は、製品が記録で判定する。ここは、記録の無い行（続きの質問の回答が、前の往復の
資料の名前を書いた行など）と、コードが本文に足した節・名前を扱う。
"""

from __future__ import annotations

import re
from collections.abc import Collection, Iterable
from dataclasses import dataclass

# 見られない資料の名前の代わり（根拠の一覧の「権限の無い根拠」と同じ語）。
WITHHELD_SOURCE = "（権限の無い根拠）"
_FILE_EXTENSION = re.compile(r"\.[A-Za-z][A-Za-z0-9]{1,4}(?![A-Za-z0-9])")
_QUOTED = re.compile(r"「[^」]*」|（[^）]*）|\([^)]*\)")
_SEPARATOR = re.compile(r"[、，,・;；/／]")
_ITEM = re.compile(r"\s*(?:[-*+・•]|[0-9]+[.)])")


@dataclass(frozen=True)
class SourceNames:
    """会話の根拠の資料の名前を、見る人が見られるものと見られないものに分けたもの。"""

    readable: frozenset[str]
    hidden: frozenset[str]

    @classmethod
    def of(cls, readable: Iterable[str | None], all_names: Iterable[str | None]) -> SourceNames:
        """同じ名前の資料が 1 つでも見られれば、その名前は見られるものにする。"""
        shown = frozenset(name for name in readable if name)
        return cls(shown, frozenset(name for name in all_names if name) - shown)

    def _replace(self, text: str, names: Collection[str], new: str) -> str:
        # 見られる名前の一部が、見られない名前と同じことがあるので、長い名前から照合する。
        known = sorted(self.readable | self.hidden, key=len, reverse=True)
        if not names or not known:
            return text
        pattern = "|".join(map(re.escape, known))
        return re.sub(pattern, lambda match: new if match[0] in names else match[0], text)

    def mask(self, text: str) -> str:
        """見られない資料の名前を伏せる。"""
        return self._replace(text, self.hidden, WITHHELD_SOURCE)

    def cites_only_readable(self, line: str) -> bool:
        """根拠の記録の無い出典の行が、見られる資料の名前だけを書いているか（迷えば False）。"""
        rest = self._replace(line, self.readable, " ")
        return (
            rest != line
            and self.mask(rest) == rest
            and not _FILE_EXTENSION.search(rest)
            and not _SEPARATOR.search(_QUOTED.sub(" ", rest))
        )


def without_sections(text: str, titles: Collection[str]) -> str:
    """見出しが ``titles`` の節（見出しと、続くまとまり・箇条書き）を除く。"""
    kept: list[str] = []
    # None: 節の外、"head": 見出しの後、"body": 中身、"gap": 中身の後の空行。
    state: str | None = None
    for line in text.split("\n"):
        blank = not line.strip()
        if line.strip().strip("#*_:： 　") in titles:
            state = "head"
        elif state is None:
            kept.append(line)
        elif blank:
            state = "gap" if state == "body" else state
        elif state == "gap" and not _ITEM.match(line):
            state = None
            kept.append(line)
        else:
            state = "body"
    return text if len(kept) == text.count("\n") + 1 else "\n".join(kept).rstrip()
