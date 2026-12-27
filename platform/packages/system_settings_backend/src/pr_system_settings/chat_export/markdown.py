"""回答の本文の Markdown の解析（#7302）。

画面の `packages/ui/src/lib/markdown.ts` と `tabular-data.ts` の `splitMarkdownTables` と同じ規則に
する（画面で箇条書き・表に見えるものが、Word でも同じに見える）。画面と違うのは 2 つ: RAG の回答の
書式の「・」の行を箇条書きにすることと、区切りの行の無い表の行をどの製品でも表にすること。
"""

from __future__ import annotations

import re
from collections.abc import Collection
from dataclasses import dataclass, field
from typing import Literal

HEADING = re.compile(r"^ {0,3}(#{1,6})(?:[ \t]+(.*?))?(?:[ \t]+#+)?[ \t]*$")
FENCE = re.compile(r"^ {0,3}(`{3,}|~{3,})[ \t]*([^`\s]*)[^`]*$")
FENCE_CLOSE = re.compile(r"^ {0,3}(`{3,}|~{3,})[ \t]*$")
LIST_ITEM = re.compile(r"^( {0,3})([-*+]|[0-9]{1,9}[.)])( {1,4}|\t)(.*)$")
# 中身の無い項目（`-` だけの行）も項目にする。
EMPTY_LIST_ITEM = re.compile(r"^( {0,3})([-*+]|[0-9]{1,9}[.)])[ \t]*$")
DOT_LIST_ITEM = re.compile(r"^( {0,3})(・)[ \t]*(.*)$")
RULE = re.compile(r"^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$")
QUOTE = re.compile(r"^ {0,3}>[ \t]?(.*)$")
TABLE_FENCE = re.compile(r"^\s*(?:```|~~~)")
CELL_SEPARATOR = re.compile(r"(?<!\\)\|")
SEPARATOR_CELL = re.compile(r"^\s*:?-+:?\s*$")
SAFE_HREF = re.compile(r"^(?:https?://\S+|mailto:\S+)$", re.IGNORECASE)


@dataclass(slots=True)
class Block:
    kind: Literal["heading", "paragraph", "list", "code", "quote", "rule", "table"]
    # 見出しの文・コードの中身。
    text: str = ""
    level: int = 1
    lines: list[str] = field(default_factory=list)
    ordered: bool = False
    start: int = 1
    # 箇条書きの項目ごとの中身。
    items: list[list[Block]] = field(default_factory=list)
    blocks: list[Block] = field(default_factory=list)
    # 表の行（表頭があれば先頭の行）。
    rows: list[list[str]] = field(default_factory=list)
    has_header: bool = False


@dataclass(frozen=True, slots=True)
class Inline:
    text: str
    bold: bool = False
    italic: bool = False
    code: bool = False
    href: str | None = None


def parse_blocks(source: str, headings: Collection[str] = ()) -> list[Block]:
    """本文をブロックの並びにする。`headings` は、記号の無い見出しの行（RAG の節の見出し）。"""
    lines = source.replace("\r\n", "\n").replace("\r", "\n").split("\n")
    blocks: list[Block] = []
    buffer: list[str] = []
    in_fence = False
    index = 0

    def flush() -> None:
        blocks.extend(_parse_lines(buffer))
        buffer.clear()

    while index < len(lines):
        line = lines[index]
        if TABLE_FENCE.match(line):
            in_fence = not in_fence
        elif not in_fence:
            if line.strip() in headings:
                flush()
                blocks.append(Block("heading", text=line.strip(), level=3))
                index += 1
                continue
            found = _table_at(lines, index)
            if found:
                flush()
                blocks.append(found[0])
                index = found[1]
                continue
        buffer.append(line)
        index += 1
    flush()
    return blocks


# --- 表 ---


def _table_at(lines: list[str], start: int) -> tuple[Block, int] | None:
    """`start` の行から始まる表と、次に読む行の位置。"""
    line = lines[start]
    if "|" not in line:
        return None
    following = lines[start + 1] if start + 1 < len(lines) else ""
    header = _cells(line)
    if _is_separator(following, len(header)):
        rows = [header]
        end = start + 2
        while end < len(lines) and "|" in lines[end] and not TABLE_FENCE.match(lines[end]):
            cells = _cells(lines[end])
            rows.append([*cells, *[""] * len(header)][: len(header)])
            end += 1
        return Block("table", rows=rows, has_header=True), end
    rows = []
    end = start
    while end < len(lines) and _is_headerless_row(lines[end]):
        cells = _cells(lines[end])
        if end + 1 < len(lines) and _is_separator(lines[end + 1], len(cells)):
            break
        rows.append(cells)
        end += 1
    width = max((len(row) for row in rows), default=0)
    if len(rows) < 2 or width < 2:
        return None
    return Block("table", rows=[[*row, *[""] * (width - len(row))] for row in rows]), end


def _cells(line: str) -> list[str]:
    body = line.strip().removeprefix("|")
    if body.endswith("|") and not body.endswith("\\|"):
        body = body[:-1]
    return [cell.strip().replace("\\|", "|") for cell in CELL_SEPARATOR.split(body)]


def _is_separator(line: str, columns: int) -> bool:
    if "-" not in line:
        return False
    cells = _cells(line)
    return len(cells) == columns and all(SEPARATOR_CELL.match(cell) for cell in cells)


def _is_headerless_row(line: str) -> bool:
    text = line.strip()
    if len(text) < 2 or not (text.startswith("|") and text.endswith("|")) or text.endswith("\\|"):
        return False
    return not all(SEPARATOR_CELL.match(cell) for cell in _cells(text))


# --- 段落・箇条書きなど ---


def _indent(line: str) -> int:
    return len(line) - len(line.lstrip(" "))


def _list_item(line: str) -> tuple[int, str, int, str] | None:
    """箇条書きの行の（字下げ, 記号, 記号の後の空白の数, 文）。"""
    match = LIST_ITEM.match(line)
    if match:
        return len(match[1]), match[2], len(match[3]), match[4]
    match = EMPTY_LIST_ITEM.match(line)
    if match:
        return len(match[1]), match[2], 1, ""
    match = DOT_LIST_ITEM.match(line)
    return (len(match[1]), match[2], 1, match[3]) if match else None


def _starts_block(line: str) -> bool:
    return bool(
        HEADING.match(line)
        or FENCE.match(line)
        or RULE.match(line)
        or QUOTE.match(line)
        or _list_item(line)
    )


def _parse_lines(lines: list[str]) -> list[Block]:
    blocks: list[Block] = []
    index = 0
    while index < len(lines):
        line = lines[index]
        if not line.strip():
            index += 1
        elif fence := FENCE.match(line):
            index = _parse_fence(lines, index, fence[1], blocks)
        elif heading := HEADING.match(line):
            blocks.append(Block("heading", text=heading[2] or "", level=len(heading[1])))
            index += 1
        elif RULE.match(line):
            blocks.append(Block("rule"))
            index += 1
        elif QUOTE.match(line):
            index = _parse_quote(lines, index, blocks)
        elif _list_item(line):
            index = _parse_list(lines, index, blocks)
        else:
            paragraph: list[str] = []
            while index < len(lines) and lines[index].strip():
                if paragraph and _starts_block(lines[index]):
                    break
                paragraph.append(lines[index].strip())
                index += 1
            blocks.append(Block("paragraph", lines=paragraph))
    return blocks


def _parse_fence(lines: list[str], start: int, marker: str, blocks: list[Block]) -> int:
    indent = _indent(lines[start])
    body: list[str] = []
    index = start + 1
    while index < len(lines):
        # 閉じの囲みは、開きと同じ記号で同じ数以上（無ければ末尾まで）。
        close = FENCE_CLOSE.match(lines[index])
        if close and close[1][0] == marker[0] and len(close[1]) >= len(marker):
            break
        body.append(lines[index][min(indent, _indent(lines[index])) :])
        index += 1
    blocks.append(Block("code", text="\n".join(body)))
    return index + 1


def _parse_quote(lines: list[str], start: int, blocks: list[Block]) -> int:
    body: list[str] = []
    index = start
    while index < len(lines):
        quote = QUOTE.match(lines[index])
        if quote:
            body.append(quote[1])
        elif lines[index].strip() and not _starts_block(lines[index]) and body[-1].strip():
            # `>` の無い続きの行（段落の続き）は引用に含める。
            body.append(lines[index].strip())
        else:
            break
        index += 1
    blocks.append(Block("quote", blocks=_parse_lines(body)))
    return index


def _next_filled(lines: list[str], index: int) -> int:
    while index < len(lines) and not lines[index].strip():
        index += 1
    return index


def _parse_list(lines: list[str], start: int, blocks: list[Block]) -> int:
    """`start` の行から 1 つの箇条書きを読み、次に読む行の位置を返す。"""
    first = _list_item(lines[start])
    ordered = bool(first and first[1][0].isdigit())
    block = Block("list", ordered=ordered)
    if first and ordered:
        block.start = int(first[1][:-1])
    index = start
    while index < len(lines):
        item = _list_item(lines[index])
        if item is None or item[1][0].isdigit() != ordered:
            break
        indent, marker, gap, text = item
        # 項目の中身の字下げ（記号の後の空白まで）。これ以上字下げした行は、この項目の続き・入れ子。
        content_indent = indent + len(marker) + gap
        body = [text]
        index += 1
        while index < len(lines):
            current = lines[index]
            if not current.strip():
                following = _next_filled(lines, index + 1)
                if following < len(lines) and _indent(lines[following]) >= content_indent:
                    body.append("")
                    index += 1
                    continue
                break
            nested = _list_item(current)
            if _indent(current) >= content_indent or (nested and nested[0] > indent):
                # 字下げが足りない入れ子（2 文字の字下げ）も、この項目の入れ子にする。
                body.append(current[min(content_indent, _indent(current)) :])
            elif not _starts_block(current) and body[-1].strip():
                # 字下げの無い続きの行（段落の続き）は、この項目の文に足す。
                body.append(current.strip())
            else:
                break
            index += 1
        block.items.append(_parse_lines(body))
        # 項目の間の空行は、次が同じ種類の項目なら読み飛ばす。
        following = _next_filled(lines, index)
        next_item = _list_item(lines[following]) if following < len(lines) else None
        if following != index and next_item and next_item[1][0].isdigit() == ordered:
            index = following
    blocks.append(block)
    return index


# --- 行の中 ---

INLINE = re.compile(
    "|".join(
        [
            # 1: 記号の取り消し（`\*` は文字の *）。
            r"\\([\\`*_{}\[\]()#+\-.!|>~<])",
            # 2, 3: `code`（同じ数の ` で閉じる）。
            r"(`+)([\s\S]*?[^`])\2(?!`)",
            # 4, 5: [文字](URL "題名")。URL の中の 1 段の括弧を許す。
            r"\[([^\]\n]+)\]\(\s*<?([^\s()<>]+(?:\([^\s()]*\)[^\s()<>]*)*)>?(?:\s+\"[^\"\n]*\")?\s*\)",
            # 6: <https://…>
            r"<((?:https?://|mailto:)[^\s<>]+)>",
            # 7: **強調**
            r"\*\*(?=\S)([\s\S]*?\S)\*\*(?!\*)",
            # 8: *斜体*（`2 * 3 * 4` のように空白で囲んだ * は斜体にしない）。
            r"\*(?=[^\s*])([^*\n]*?[^\s*\\])\*(?!\*)",
            # 9: 裸の URL。日本語の句読点・括弧の手前で切る。
            r"(https?://[^\s<>\"'`、。，．「」『』（）【】]+)",
        ]
    )
)


def parse_inline(
    text: str, *, bold: bool = False, italic: bool = False, href: str | None = None
) -> list[Inline]:
    """行の中の要素に分ける。リンクにできない URL・閉じていない記号は文字のまま。"""
    parts: list[Inline] = []

    def plain(value: str) -> None:
        if value:
            parts.append(Inline(value, bold=bold, italic=italic, href=href))

    last = 0
    for match in INLINE.finditer(text):
        plain(text[last : match.start()])
        last = match.end()
        if match[1]:
            plain(match[1])
        elif match[2]:
            # 前後の 1 つの空白は区切りなので外す。
            code = re.sub(r"^ (.*) $", r"\1", match[3])
            parts.append(Inline(code, bold=bold, italic=italic, code=True, href=href))
        elif match[4]:
            if SAFE_HREF.match(match[5]):
                parts.extend(parse_inline(match[4], bold=bold, italic=italic, href=match[5]))
            else:
                plain(match[0])
        elif match[6]:
            parts.append(Inline(match[6], bold=bold, italic=italic, href=match[6]))
        elif match[7]:
            parts.extend(parse_inline(match[7], bold=True, italic=italic, href=href))
        elif match[8]:
            parts.extend(parse_inline(match[8], bold=bold, italic=True, href=href))
        else:
            url = _trim_bare_url(match[9])
            last = match.start() + len(url)
            parts.append(Inline(url, bold=bold, italic=italic, href=href or url))
    plain(text[last:])
    return parts


def _trim_bare_url(url: str) -> str:
    """裸の URL の末尾の句読点・閉じ括弧は URL に含めない（URL の中の括弧の対は残す）。"""
    while url and (url[-1] in ".,;:!?'\"" or (url[-1] == ")" and url.count(")") > url.count("("))):
        url = url[:-1]
    return url
