"""原文中の明示参照を検索範囲内で二段まで読む。Wiki のリンクは使わない。"""

from __future__ import annotations

from collections import deque
from collections.abc import Awaitable, Callable, Sequence
from dataclasses import dataclass, field, replace

from rag_parser_core.language import current_pack
from rag_parser_core.language.text import parse_number

from app.rag.cross_references import ReferenceTarget
from app.rag.derived_evidence import is_derived_chunk
from app.rag.element_locator import chunk_element_ids
from app.rag.reference_grammar import current_grammar
from app.schemas.search import RetrievedChunk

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


def paragraph_targets(
    source: RetrievedChunk, links: list[ReferenceTarget]
) -> list[ReferenceTarget]:
    """既存の索引で同じ条に集約された項を原文から復元する。"""
    from app.rag.cross_references import extract_references

    if not any(link.kind == "article" for link in links):
        return links
    specs = extract_references(source.text, keep_paragraphs=True)
    result = list(links)
    for spec in specs:
        if spec.kind != "article" or not current_grammar().paragraph_label.search(spec.label):
            continue
        for link in links:
            if (link.kind, link.key, link.document_title) == (
                spec.kind,
                spec.key,
                spec.document_title,
            ):
                result.append(replace(link, label=spec.label))
    return list(dict.fromkeys(result))


def bind_declarations(
    source: RetrievedChunk, links: list[ReferenceTarget], rows: Sequence[RetrievedChunk]
) -> list[ReferenceTarget]:
    """原文で参照番号の直前に現れる、同版の略称だけを展開する。"""
    links = paragraph_targets(source, links)
    if not rows:
        return links
    patterns = declaration_patterns()
    definitions: dict[str, set[str]] = {}
    # SQL の打ち切りは派生の行を除く前の件数で判定する。
    truncated = len(rows) > MAX_DECLARATIONS
    for row in rows:
        if is_derived_chunk(row):
            continue
        if row.document_id != source.document_id or row.metadata.get(
            "chunk_set_id"
        ) != source.metadata.get("chunk_set_id"):
            continue
        for prefix, suffix in patterns:
            for line in row.text.splitlines():
                name, sep, rest = line.partition(prefix)
                alias, end, tail = rest.partition(suffix)
                if sep and end and name.strip() and alias and any(c in tail for c in (")", "）")):
                    definitions.setdefault(alias, set()).add(name.strip())
    result = []
    for link in links:
        aliases = [
            a
            for a in definitions
            if a + link.label in source.text
            and (not link.document_title or link.document_title == a)
        ]
        if truncated and (aliases or not link.section_path):
            link = replace(link, document_title=None, section_path=None)
        elif aliases:
            names = {name for a in aliases for name in definitions[a]}
            if len(names) != 1:
                link = replace(link, document_title=None, section_path=None)
            else:
                link = replace(link, document_title=names.pop(), section_path=None)
        result.append(link)
    return result


def previous(source: RetrievedChunk) -> ReferenceTarget | None:
    meta = source.metadata
    number = str(meta.get("xml_tree_paragraph_num") or "")
    path = str(meta.get("section_path") or "")
    match = current_grammar().previous_paragraph.search(source.text)
    if not (
        match
        and path
        and number.isdecimal()
        and int(number) > 1
        and meta.get("xml_tree_parent_label")
    ):
        return None
    return ReferenceTarget(match[0], "article", str(int(number) - 1), section_path=path)


def paragraph_rows(
    source: RetrievedChunk, target: ReferenceTarget, rows: Sequence[RetrievedChunk]
) -> list[RetrievedChunk]:
    """同じ項の全分片を残す。項を特定できないときは条全体に広げない。"""
    grammar = current_grammar()
    relative = grammar.previous_paragraph.fullmatch(target.label)
    match = grammar.paragraph_label.search(target.label)
    if target.kind != "article" or not (relative or match):
        return list(rows)
    wanted = target.key if relative else str(parse_number(match[1])) if match else ""
    chosen = [
        row
        for row in rows
        if str(row.metadata.get("xml_tree_paragraph_num") or "") == wanted
        and (
            not relative
            or (
                row.document_id == source.document_id
                and all(
                    row.metadata.get(k) == source.metadata.get(k)
                    for k in (
                        "chunk_set_id",
                        "section_path",
                        "xml_tree_part_ref",
                        "xml_tree_parent_label",
                    )
                )
            )
        )
    ]
    identities = {
        (
            r.document_id,
            r.metadata.get("chunk_set_id"),
            r.metadata.get("section_path"),
            r.metadata.get("xml_tree_parent_label"),
            r.metadata.get("xml_tree_part_ref"),
            tuple(chunk_element_ids(r.metadata)) or (r.chunk_id,),
        )
        for r in chosen
    }
    if relative:
        source_ids = tuple(chunk_element_ids(source.metadata)) or (source.chunk_id,)
        same = [
            r
            for r in rows
            if r.metadata.get("xml_tree_paragraph_num")
            == source.metadata.get("xml_tree_paragraph_num")
            and r.metadata.get("section_path") == source.metadata.get("section_path")
        ]
        if not same or any(
            (tuple(chunk_element_ids(r.metadata)) or (r.chunk_id,)) != source_ids for r in same
        ):
            return []
        if chosen and rows.index(chosen[-1]) >= rows.index(same[0]):
            return []
    return chosen if len(identities) == 1 else []


@dataclass
class Walk:
    rows: list[RetrievedChunk] = field(default_factory=list)
    edges: list[dict[str, str]] = field(default_factory=list)
    unresolved: list[dict[str, str]] = field(default_factory=list)
    reads: int = 0
    duplicates: int = 0
    stopped: bool = False


async def walk_references(
    root: RetrievedChunk,
    targets: Callable[[RetrievedChunk], Awaitable[list[ReferenceTarget]]],
    read: Callable[[RetrievedChunk, ReferenceTarget], Awaitable[list[RetrievedChunk]]],
    expired: Callable[[], bool],
    max_reads: int,
    max_chars: int,
) -> Walk:
    result = Walk()
    queue = deque([(root, 0)])
    seen = {root.chunk_id}
    while queue:
        source, depth = queue.popleft()
        if expired():
            result.stopped = True
            break
        links = [t for t in await targets(source) if t.kind != "document"]
        if prior := previous(source):
            links.insert(0, prior)
        for link in dict.fromkeys(links):
            if result.reads >= max_reads or expired():
                result.stopped = True
                return result
            result.reads += 1
            label = link.label
            edge = {"source": source.chunk_id, "label": label}
            rows = paragraph_rows(source, link, await read(source, link))
            if not rows:
                result.unresolved.append(edge)
                continue
            fresh = [r for r in rows if r.chunk_id not in seen]
            result.duplicates += len(rows) - len(fresh)
            size = sum(len(r.text) for r in fresh)
            if size > max_chars:
                result.unresolved.append(edge)
                result.stopped = True
                continue
            max_chars -= size
            for row in fresh:
                seen.add(row.chunk_id)
                result.edges.append({**edge, "target": row.chunk_id})
                result.rows.append(row)
                if depth == 0:
                    queue.append((row, 1))
    return result
