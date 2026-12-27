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
# 資料のファイルの名前だけ（スキーマ名の付いた表「APP.ITEMS」は含めない）。
# RAG が受け付ける形式の全部を含むことは、RAG のテストで確かめる。
_DOCUMENT_FILE = re.compile(
    r"\.(?:pdf|doc[xm]?|xls[xm]?|ppt[xm]?|od[tsp]|rtf|md|markdown|txt|html?|csv|tsv|json|xml|eml|msg"
    r"|jpe?g|png|gif|webp|bmp|tiff?)(?![A-Za-z0-9])",
    re.IGNORECASE,
)
_ITEM = re.compile(r"\s*(?:[・•]|(?:[-*+]|[0-9]+[.)])\s)")
_HEADING = re.compile(r"\s*(?:#{1,6}\s.+|\*\*[^*]+\*\*[:：]?\s*)")


@dataclass(frozen=True)
class SourceNames:
    """会話の全体の根拠の資料の名前（見る人が見られるものと、見られないもの）。"""

    readable: frozenset[str]
    hidden: frozenset[str]
    # 見られない資料が 1 つでもあるか（名前の無い資料・見られる資料と同じ名前の資料も数える）。
    withheld: bool

    @classmethod
    def of(cls, readable: Iterable[str | None], hidden: Iterable[str | None]) -> SourceNames:
        """``hidden`` は見られない資料の名前。同じ名前の資料が見られれば、その名前は伏せない。"""
        shown = frozenset(name for name in readable if name)
        withheld = list(hidden)
        return cls(shown, frozenset(name for name in withheld if name) - shown, bool(withheld))

    def mask(self, text: str) -> str:
        """文の中の、見られない資料のファイルの名前を伏せる。"""
        if not self.hidden:
            return text
        # 見られる名前の一部が、見られない名前と同じことがあるので、長い名前から照合する。
        known = sorted(self.readable | self.hidden, key=len, reverse=True)
        return re.sub(
            "|".join(map(re.escape, known)),
            lambda match: WITHHELD_SOURCE if match[0] in self.hidden else match[0],
            text,
        )

    def keeps_unrecorded_source(self, line: str) -> bool:
        """根拠の記録の無い出典の行を残すか。

        どの資料の行かを確かめられないので、会話の資料を全部見られる人にだけ残す。会話の根拠に無い
        ファイルの名前を書いた行は、だれにも残さない。
        """
        for name in sorted(self.readable, key=len, reverse=True):
            # 知らないファイルの名前の一部（「最新規程.pdf」の「新規程.pdf」）は除かない。
            line = re.sub(rf"(?<!\w){re.escape(name)}", " ", line)
        return not self.withheld and not _DOCUMENT_FILE.search(line)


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
