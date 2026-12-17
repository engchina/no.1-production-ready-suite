"""原文中の明示参照を検索範囲内で二段まで読む。Wiki のリンクは使わない。"""

from __future__ import annotations

from collections import deque
from collections.abc import Awaitable, Callable, Sequence
from dataclasses import dataclass, field, replace

from rag_parser_core.language.text import parse_number

from app.rag.cross_references import ReferenceTarget
from app.rag.derived_evidence import is_derived_chunk
from app.rag.element_locator import chunk_element_ids
from app.rag.reference_declarations import MAX_DECLARATIONS as MAX_DECLARATIONS
from app.rag.reference_declarations import declaration_patterns as declaration_patterns
from app.rag.reference_declarations import declarations
from app.rag.reference_grammar import current_grammar
from app.schemas.search import RetrievedChunk


def paragraph_targets(
    source: RetrievedChunk, links: list[ReferenceTarget]
) -> list[ReferenceTarget]:
    """既存の索引で同じ条に集約された項を原文から復元する。"""
    from app.rag.cross_references import extract_references

    if not any(link.kind == "article" for link in links):
        return links
    aliases = frozenset(link.declared_alias for link in links if link.declared_alias)
    specs = extract_references(source.text, keep_paragraphs=True, aliases=aliases)
    result = list(links)
    for spec in specs:
        if (
            spec.declared_alias
            or spec.kind != "article"
            or not current_grammar().paragraph_label.search(spec.label)
        ):
            continue
        for link in links:
            if not link.declared_alias and (link.kind, link.key, link.document_title) == (
                spec.kind,
                spec.key,
                spec.document_title,
            ):
                result.append(replace(link, label=spec.label))
    return list(dict.fromkeys(result))


def visible_declarations(
    source: RetrievedChunk, rows: Sequence[RetrievedChunk]
) -> dict[str, set[str]]:
    return declarations(
        row.text
        for row in rows
        if not is_derived_chunk(row)
        and row.document_id == source.document_id
        and row.metadata.get("chunk_set_id") == source.metadata.get("chunk_set_id")
    )


def bind_declarations(
    source: RetrievedChunk, links: list[ReferenceTarget], rows: Sequence[RetrievedChunk]
) -> list[ReferenceTarget]:
    """原文で参照番号の直前に現れる、同版の略称だけを展開する。"""
    links = paragraph_targets(source, links)
    definitions = visible_declarations(source, rows)
    truncated = len(rows) > MAX_DECLARATIONS
    marked = {link.declared_alias for link in links if link.declared_alias}
    result = []
    for link in _bind_marked(source, links, definitions, truncated):
        if link.declared_alias:
            result.append(link)
            continue
        aliases = [
            a
            for a in definitions
            if a not in marked
            and a + link.label in source.text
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


def bind_marked(
    source: RetrievedChunk, links: list[ReferenceTarget], rows: Sequence[RetrievedChunk]
) -> list[ReferenceTarget]:
    return _bind_marked(
        source, links, visible_declarations(source, rows), len(rows) > MAX_DECLARATIONS
    )


def _bind_marked(
    source: RetrievedChunk,
    links: list[ReferenceTarget],
    definitions: dict[str, set[str]],
    truncated: bool,
) -> list[ReferenceTarget]:
    # 取込で見た宣言を信用せず、今回読める原文で正式名を一つに確定できた場合だけ使う。
    from app.rag.cross_references import extract_references

    if not any(link.declared_alias for link in links):
        return links
    specs = set(extract_references(source.text, aliases=frozenset(definitions)))
    result = []
    for link in links:
        if link.declared_alias:
            names = definitions.get(link.declared_alias, set())
            verified = (
                not truncated
                and len(names) == 1
                and replace(link.spec, document_title=None) in specs
            )
            link = replace(
                link, document_title=next(iter(names)) if verified else None, section_path=None
            )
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
    *,
    published_ids: frozenset[str] | None = None,
    direct_only: bool = False,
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
            # 項の解決前に候補を減らすと、別の項を一意の参照先と誤認する。
            # 一部しか公開されていない節は、途中まで読んで次の段に進まない。
            if not rows or (
                published_ids is not None and any(r.chunk_id not in published_ids for r in rows)
            ):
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
            # 提案ではラベルごとの候補をすべて残す。先に見た項や起点自体を
            # 除くと、複数の項を含む参照が一件に見えてしまう。本文だけは共有する。
            for row in rows if direct_only else fresh:
                result.edges.append({**edge, "target": row.chunk_id})
            for row in fresh:
                seen.add(row.chunk_id)
                result.rows.append(row)
                if depth == 0 and not direct_only:
                    queue.append((row, 1))
    return result
