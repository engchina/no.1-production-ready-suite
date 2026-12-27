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
_EXTENSION = r"\.[A-Za-z][A-Za-z0-9]{1,7}"
_FILE_EXTENSION = re.compile(rf"{_EXTENSION}(?![A-Za-z0-9])")
# 資料のファイルの名前だけ（スキーマ名の付いた表「APP.ITEMS」は含めない）。
# RAG が受け付ける形式の全部を含むことは、RAG のテストで確かめる。
_DOCUMENT_FILE = re.compile(
    r"\.(?:pdf|doc[xm]?|xls[xm]?|ppt[xm]?|od[tsp]|rtf|md|markdown|txt|html?|csv|tsv|json|xml|eml|msg"
    r"|jpe?g|png|gif|webp|bmp|tiff?)(?![A-Za-z0-9])",
    re.IGNORECASE,
)
_QUOTED = re.compile(r"「[^」\0]*」|（[^）\0]*）|\([^)\0]*\)")
_SEPARATOR = re.compile(r"[、，,・;；/／]")
# 区切りの間が場所だけ（「p.3、5」「第 2 章、第 3 章」）。
_PLACE = re.compile(
    r"\s*(?:(?:pp?\.\s*)?[0-9０-９][0-9０-９\s\-–~〜]*(?:頁|ページ|行)?"
    r"|第\s*[0-9０-９]+\s*[編章節条項])?\s*"
)
_ITEM = re.compile(r"\s*(?:[・•]|(?:[-*+]|[0-9]+[.)])\s)")
_HEADING = re.compile(r"\s*(?:#{1,6}\s.+|\*\*[^*]+\*\*[:：]?\s*)")
# 拡張子を省いた名前を、出典の行の資料の名前とみなす文字数の下限。
_MIN_STEM = 3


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

    def _replace(self, text: str, names: Collection[str], known: Iterable[str], new: str) -> str:
        # 見られる名前の一部が、見られない名前と同じことがあるので、長い名前から照合する。
        pattern = "|".join(map(re.escape, sorted(known, key=len, reverse=True)))
        if not pattern:
            return text
        return re.sub(pattern, lambda match: new if match[0] in names else match[0], text)

    def mask(self, text: str) -> str:
        """見られない資料の名前を伏せる。

        拡張子を省いた名前（「規程」など）は、ふつうの言葉と区別できないので、文の中では伏せない。
        """
        return self._replace(text, self.hidden, self.readable | self.hidden, WITHHELD_SOURCE)

    def cites_only_readable(self, line: str) -> bool:
        """根拠の記録の無い出典の行が、見られる資料の名前だけを書いているか（迷えば False）。"""
        readable = self.readable | _stems(self.readable)
        hidden = (self.hidden | _stems(self.hidden)) - readable
        rest = self._replace(line, readable, readable | hidden, "\0")
        if not self.hidden:
            # 会話の資料を全部見られる人には、データの表の名前などを書いた行を残す。
            return not _DOCUMENT_FILE.search(rest)
        if self._replace(rest, hidden, hidden, "") != rest or _FILE_EXTENSION.search(rest):
            return False
        parts = _SEPARATOR.split(re.sub(r"[「」（）()]", " ", _QUOTED.sub(" ", rest)))
        return "\0" in rest and all("\0" in part or _PLACE.fullmatch(part) for part in parts)


def _stems(names: Iterable[str]) -> frozenset[str]:
    stems = (re.sub(rf"{_EXTENSION}$", "", name) for name in names)
    return frozenset(stem for stem in stems if len(stem) >= _MIN_STEM)


def without_sections(text: str, titles: Collection[str]) -> str:
    """見出しが ``titles`` の節（見出しと、続くまとまり・箇条書き）を除く。"""
    kept: list[str] = []
    # None: 節の外、"head": 見出しの後、"body": 中身、"gap": 中身の後の空行。
    state: str | None = None
    for line in text.split("\n"):
        blank = not line.strip()
        if line.strip().strip("#*_:： 　") in titles:
            state = "head"
        elif state is None or _HEADING.fullmatch(line):
            state = None
            kept.append(line)
        elif blank:
            state = "gap" if state == "body" else state
        elif state == "gap" and not _ITEM.match(line):
            state = None
            kept.append(line)
        else:
            state = "body"
    return text if len(kept) == text.count("\n") + 1 else "\n".join(kept).rstrip()
