"""原文に書かれた略称宣言の抽出。参照先の文書の決定は検索範囲が分かってから行う。"""

from collections.abc import Iterable
from unicodedata import normalize

from rag_parser_core.language import current_pack

MAX_DECLARATIONS = 64


def declaration_patterns() -> list[tuple[str, str]]:
    """実体索引と同じ言語資源を SQL の絞り込みと宣言の照合で共有する。"""
    pack = current_pack()
    return [
        (opening + word + quotes[0], quotes[1])
        for opening in ("(", "（")
        for word in pack.words("entity_cues", "paren_alias_words")
        for quotes in pack.words("symbols", "quote_brackets")
    ]


def declarations(texts: Iterable[str]) -> dict[str, set[str]]:
    patterns = declaration_patterns()
    definitions: dict[str, set[str]] = {}
    uncertain: set[str] = set()
    for text in texts:
        for line in text.splitlines():
            entries: list[tuple[str, str]] = []
            for prefix, suffix in patterns:
                rest = line
                while prefix in rest:
                    name, _, rest = rest.partition(prefix)
                    alias, end, tail = rest.partition(suffix)
                    if end and name.strip() and alias and any(c in tail for c in (")", "）")):
                        entries.append((normalize("NFKC", alias), name.strip()))
            for alias, name in entries:
                if len(entries) > 1:
                    # 一行に複数宣言があり、次の文書名の始点を確定できない。
                    uncertain.add(alias)
                definitions.setdefault(alias, set()).add(name)
    for alias in uncertain:
        definitions[alias] = set()
    return definitions
