"""共有した会話の回答の本文から、見る人が見られない資料の名前を除く（RAG・Agent 共通。D-7303）。

根拠の記録がある行は、製品が記録で判定する。ここは、記録の無い行（続きの質問の回答が、前の往復の
資料の名前を書いた行など）と、コードが本文に足した節・名前を扱う。
"""

from __future__ import annotations

import re
import unicodedata
from collections.abc import Collection, Iterable
from dataclasses import dataclass
from functools import cached_property

# 見られない資料の名前の代わり（根拠の一覧の「権限の無い根拠」と同じ語）。
WITHHELD_SOURCE = "（権限の無い根拠）"
# 資料のファイルの名前だけ（スキーマ名の付いた表「APP.ITEMS」は含めない）。
# RAG が受け付ける形式の全部を含むことは、RAG のテストで確かめる。
# 名前の無い拡張子（「.pdf、.docx」）は、ファイルの名前としない。
_DOCUMENT_FILE = re.compile(
    r"(?<!^)(?<![\s、・,(/「`])\.(?:pdf|doc[xm]?|xls[xm]?|ppt[xm]?|od[tsp]|rtf|md|markdown|txt|html?|csv|tsv|json|xml|eml|msg"
    r"|jpe?g|png|gif|webp|bmp|tiff?)(?![A-Za-z0-9])",
    re.IGNORECASE,
)
# 項目の番号（「1.csv出力」の「1.」）。
_NUMBER = re.compile(r"\d{1,2}\.(?=[a-z]+[^\W\da-z_])")
_ITEM = re.compile(r"\s*(?:[・•]|(?:[-*+]|[0-9]+[.)])\s)")
_HEADING = re.compile(r"\s*(?:#{1,6}\s.+|\*\*[^*]+\*\*[:：]?\s*)")


# 同じとみなすダッシュ（モデルは「-」を「‑」などに書き換えることがある。Agent が根拠を結び付ける
# `answer_evidence._comparable` と同じ基準。違うと、結び付いた資料の名前を伏せられない）。
_DASHES = str.maketrans(dict.fromkeys("‐‑‒–—―−－", "-"))
# 比べるときの 1 文字（Markdown のエスケープと、後に続く濁点などの結合文字を含む）。
_LETTER = re.compile(
    r"(?:\\(?=[!-/:-@\[-`{-~]))?.[\u0300-\u036f\u3099\u309a\uff9e\uff9f]*", re.DOTALL
)
# 表のセル（エスケープした「|」では分けない）。
_CELL = re.compile(r"(?:\\.|[^|\\])+")


def _fold(text: str) -> tuple[str, list[int]]:
    """名前を比べる形と、その各文字の元の位置（最後は元の長さ）。

    表記の揺れだけをそろえる: NFKC（濁点の分かれ・全角と半角・「Ⅱ」「㈱」）・ダッシュ・
    大文字と小文字・Markdown のエスケープ。
    """
    folded: list[str] = []
    starts: list[int] = []
    for match in _LETTER.finditer(text):
        letter = match[0][1:] if len(match[0]) > 1 and match[0][0] == "\\" else match[0]
        form = unicodedata.normalize("NFKC", letter).translate(_DASHES).casefold()
        folded.append(form)
        starts += [match.start()] * len(form)
    return "".join(folded), [*starts, len(text)]


def names_file(text: str) -> bool:
    """資料のファイルの名前を書いた文か。"""
    return _DOCUMENT_FILE.search(_fold(text)[0]) is not None


def _key(name: str) -> str:
    # 名前の途中で改行されることがあるので、空白は比べない。
    return "".join(_fold(name)[0].split())


def _keys(names: Iterable[str | None]) -> frozenset[str]:
    return frozenset(key for name in names if name and (key := _key(name)))


def _names_pattern(keys: Iterable[str], before: str) -> re.Pattern[str]:
    """``_fold`` した文の中の名前（長い名前から照合する）。``before`` は名前の前の境界。"""
    ordered = sorted(keys, key=len, reverse=True)
    names = "|".join(r"\s*".join(map(re.escape, key)) for key in ordered)
    return re.compile(f"{before}(?:{names})" if names else "(?!)")


@dataclass(frozen=True)
class SourceNames:
    """会話の全体の根拠の資料の名前（見る人が見られるものと、見られないもの。比べる形で持つ）。"""

    readable: frozenset[str]
    hidden: frozenset[str]
    # 見られない資料が 1 つでもあるか（名前の無い資料・見られる資料と同じ名前の資料も数える）。
    withheld: bool

    @classmethod
    def of(cls, readable: Iterable[str | None], hidden: Iterable[str | None]) -> SourceNames:
        """``hidden`` は見られない資料の名前。同じ名前の資料が見られれば、その名前は伏せない。"""
        shown = _keys(readable)
        withheld = list(hidden)
        return cls(shown, _keys(withheld) - shown, bool(withheld))

    @cached_property
    def _known(self) -> re.Pattern[str]:
        # 英字の途中（「data.md」の「a.md」）だけを外す。日本語は語を空けずに続け、項目の番号
        # （「①a.md」）は比べる形で数字になるので、外さない。
        return _names_pattern(self.readable | self.hidden, "(?:(?<![a-z])|(?![a-z0-9]))")

    @cached_property
    def _whole(self) -> re.Pattern[str]:
        # 知らないファイルの名前の一部（「最新規程.pdf」の「新規程.pdf」）は外す。
        return _names_pattern(self.readable | self.hidden, r"(?<!\w)")

    def mask(self, text: str) -> str:
        """文の中の、見られない資料のファイルの名前を伏せる。"""
        if not self.hidden:
            return text
        folded, starts = _fold(text)
        parts: list[str] = []
        done = 0
        # 見られる名前の一部が、見られない名前と同じことがあるので、見られる名前も照合する。
        for match in self._known.finditer(folded):
            if "".join(match[0].split()) in self.hidden:
                parts += [text[done : starts[match.start()]], WITHHELD_SOURCE]
                done = starts[match.end()]
        return "".join([*parts, text[done:]])

    def mask_row(self, line: str) -> str:
        """表の行の名前を伏せる。行と値のセルは残す（欠けた表を、完全な表と読ませない）。

        会話の根拠に無いファイルの名前があるセルは、そのセルだけを伏せる。名前の始まりが分からない
        （「詳細は規程.pdf」）セルも、別のファイルの名前かもしれないので伏せる。
        """
        return _CELL.sub(
            lambda match: (
                f" {WITHHELD_SOURCE} "
                if self._names_unknown_file(match[0])
                else self.mask(match[0])
            ),
            line,
        )

    def keeps_unrecorded_source(self, line: str) -> bool:
        """根拠の記録の無い出典の行を残すか。

        どの資料の行かを確かめられないので、会話の資料を全部見られる人にだけ残す。会話の根拠に無い
        ファイルの名前を書いた行は、だれにも残さない。
        """
        return not self.withheld and not self._names_unknown_file(line)

    def _names_unknown_file(self, text: str) -> bool:
        folded = _fold(text.strip())[0]
        if number := _NUMBER.match(folded):
            folded = folded[number.end() :]
        # 知っている名前に続く拡張子（「規程.xlsx.pdf」）は別のファイルなので、空白にはしない。
        return _DOCUMENT_FILE.search(self._whole.sub("\0", folded)) is not None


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
