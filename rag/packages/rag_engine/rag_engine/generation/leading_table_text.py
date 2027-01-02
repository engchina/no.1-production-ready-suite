"""表で始まる原文を、題名などの 1 行に使う平文にする（#7774）。"""

from rag_engine.generation.citation_content import _TABLE_TAG, table_html_as_rows
from rag_engine.retrieval.table_header_lines import _SEPARATOR_CELL, _TABLE_LINE, _cells


def leading_table_as_text(text: str) -> str:
    """表で始まる原文の表の行を「セル / セル」にし、続く行の間を ``; `` にする。

    表の記法（縦線・区切りの行・HTML のタグ）と空のセルは除く。表の外の行は変えない。
    表で始まらない原文と、セルの文字が無い表だけの原文は、そのまま返す。
    """
    body = text.lstrip()
    source = table_html_as_rows(body) if _TABLE_TAG.match(body) else body
    if source is body and not _TABLE_LINE.match(body.split("\n", 1)[0]):
        return text
    out = ""
    after_row = False
    for line in source.splitlines():
        is_row = _TABLE_LINE.match(line) is not None
        cells = [cell for cell in _cells(line) if cell] if is_row else []
        if is_row and all(_SEPARATOR_CELL.fullmatch(cell) for cell in cells):
            continue
        value = " / ".join(cells) if is_row else line.strip()
        if value:
            out += ("; " if is_row and after_row else " " if out else "") + value
            after_row = is_row
    return out or text
