"""画面に出る文と LLM に渡す説明の文の、日本語と英数字の間の空白の検査（#6323）。

規則の正本は platform/docs/ux-contracts/messaging.md §4
「日本語と英数字の間は半角の空白を 1 つ空ける」。画面の辞書の検査
（`@production-ready/ui` の `copy-rules.ts`）と同じ判定を、backend が返す文・MCP の説明に
使う。判定は文字の並びだけで決め、語の一覧を持たない。各製品の pytest が、画面に出る文の
集まり（HTTP のエラーの `detail`・権限の一覧・MCP の instructions など）を集めて確かめる。

```python
entries = keyword_string_literals(Path("app").rglob("*.py"), {"detail"})
assert find_missing_script_spaces(entries) == []
```
"""

from __future__ import annotations

import ast
import re
from collections.abc import Iterable, Mapping
from pathlib import Path
from typing import Any

# 日本語と英数字が空白なしで隣り合う箇所（`copy-rules.ts` の NO_SPACE_BETWEEN_SCRIPTS と同じ）。
NO_SPACE_BETWEEN_SCRIPTS = re.compile(
    r"[ぁ-んァ-ヶー一-龠々][A-Za-z0-9]|[A-Za-z0-9][ぁ-んァ-ヶ一-龠々]"
)
_QUOTATION = re.compile(r"「[^「」]*」")

type CopyEntry = tuple[str, str]
"""(違反の一覧に出す名前, 文)。"""


def without_quotations(value: str) -> str:
    """「」の中（引用）を除いた文。

    引用は利用者の文書・入力の表記や画面の名前をそのまま写すので（「第3条」など）、和欧の空きを
    確かめない（messaging.md §4）。
    """

    return _QUOTATION.sub("「」", value)


def find_missing_script_spaces(entries: Iterable[CopyEntry]) -> list[str]:
    """日本語と英数字の間に空白が無い文（引用の中は除く）を `名前 = 文` の形で返す。"""

    return [
        f"{name} = {value}"
        for name, value in entries
        if NO_SPACE_BETWEEN_SCRIPTS.search(without_quotations(value))
    ]


def mapping_entries(values: Mapping[str, str], prefix: str = "") -> list[CopyEntry]:
    """key → 文の辞書を検査の入力にする。"""

    return [(f"{prefix}{key}", value) for key, value in values.items()]


def json_string_entries(data: Any, keys: frozenset[str], path: str = "") -> list[CopyEntry]:
    """JSON（MCP のツールの定義など）の中の、名前が `keys` の文字列の値を集める。"""

    entries: list[CopyEntry] = []
    if isinstance(data, Mapping):
        for key, value in data.items():
            child = f"{path}/{key}"
            if key in keys and isinstance(value, str):
                entries.append((child, value))
            else:
                entries.extend(json_string_entries(value, keys, child))
    elif isinstance(data, list):
        for index, value in enumerate(data):
            entries.extend(json_string_entries(value, keys, f"{path}/{index}"))
    return entries


def _literal_text(node: ast.expr) -> str | None:
    """文字列の定数か f-string なら、その文（差し込みは `{}` にする）。それ以外は None。"""

    if isinstance(node, ast.Constant) and isinstance(node.value, str):
        return node.value
    if isinstance(node, ast.JoinedStr):
        return "".join(
            part.value if isinstance(part, ast.Constant) and isinstance(part.value, str) else "{}"
            for part in node.values
        )
    return None


def keyword_string_literals(paths: Iterable[Path], keywords: Iterable[str]) -> list[CopyEntry]:
    """Python のソースから、名前が `keywords` のキーワード引数に直接書いた文字列を集める。

    例: `HTTPException(status_code=409, detail="…")` の `detail`。条件式・連結の中の文字列も含む。
    名前は `<path>:<行>`。
    """

    wanted = frozenset(keywords)
    entries: list[CopyEntry] = []
    for path in sorted(paths):
        tree = ast.parse(path.read_text(encoding="utf-8"), filename=str(path))
        for node in ast.walk(tree):
            if not isinstance(node, ast.Call):
                continue
            for keyword in node.keywords:
                if keyword.arg not in wanted:
                    continue
                children = list(ast.walk(keyword.value))
                # f-string の中の定数は f-string の文として 1 回だけ数える。
                inside_fstring = {
                    id(part)
                    for child in children
                    if isinstance(child, ast.JoinedStr)
                    for part in child.values
                }
                for child in children:
                    if not isinstance(child, ast.expr) or id(child) in inside_fstring:
                        continue
                    text = _literal_text(child)
                    if text is not None:
                        entries.append((f"{path}:{child.lineno}", text))
    return entries
