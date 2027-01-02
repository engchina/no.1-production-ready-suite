"""KB 詳細の Wiki の図（#5502）: 範囲の条件・段階的に開く木・関係の向き・API の 404。

SQL は実 Oracle のテスト（test_wiki_graph_store_oracle.py）で確かめ、
ここは合成の行で組み立てを確かめる。
"""

from __future__ import annotations

import asyncio
import itertools
import json
import sys
from dataclasses import replace
from typing import Any, cast

import httpx
import pytest
from fastapi import FastAPI, HTTPException
from pr_backend_core.text_match import contains_match
from rag_parser_core.language import bind_pack, builtin_pack

from app.api.routes import wiki_graph as routes
from app.clients.wiki_graph_store import WikiGraphStore, graph_scope, section_id
from app.clients.wiki_store import WIKI_PUBLISHED_SQL
from app.rag.cross_references import reference_name_key
from app.rag.request_context import (
    current_audit_request_context,
    reset_audit_request_context,
    set_audit_request_context,
)
from app.rag.wiki_models import WikiContext, WikiDependency, WikiPage, WikiUnit, fingerprint

KB = "kb-a"
# Fake ごとに別の DB の版（範囲のキャッシュをテストの間で共有しない）。
_VERSIONS = itertools.count()


def _unit(uid: str, document: str, path: list[str], title: str) -> WikiUnit:
    return WikiUnit(
        unit_id=uid,
        document_id=document,
        chunk_set_id=f"set-{document}",
        source_chunk_ids=[f"chunk-{uid[:6]}"],
        section_id=fingerprint(path),
        section_path=path,
        title=title,
        text="合成の原文。",
        source_hash=fingerprint(uid),
    )


def _page(unit: WikiUnit, deps: list[tuple[str, str]] = ()) -> WikiPage:  # type: ignore[assignment]
    return WikiPage(
        unit=unit,
        navigation=WikiContext(
            unit_id=unit.unit_id,
            context=f"{unit.title} の合成の案内。",
            possible_questions=["合成の質問？"],
            dependencies=[
                WikiDependency(unit_id=target, relation=relation) for target, relation in deps
            ],
            unresolved=["合成の未確認の点。"],
        ),
        input_fingerprint="input-a",
    )


U = {name: fingerprint(name) for name in ("a1", "a2", "a3", "a4", "b1", "c1")}
PAGES = {
    # 文書 A: 第 1 章 > 第 1 節 に a1・a2、第 1 章の直下に a3、章の無い a4。
    "a1": _page(
        _unit(U["a1"], "doc-a", ["第 1 章", "第 1 節"], "単位 a1"), [(U["a2"], "exception")]
    ),
    "a2": _page(
        _unit(U["a2"], "doc-a", ["第 1 章", "第 1 節"], "単位 a2"),
        # 今の保存版に無い単位・自分への依存は引かない。
        [(fingerprint("gone"), "reference"), (U["a2"], "warning")],
    ),
    "a3": _page(
        _unit(U["a3"], "doc-a", ["第 1 章"], "単位 a3"),
        [(U["a1"], "prerequisite"), (U["a2"], "continuation")],
    ),
    "a4": _page(_unit(U["a4"], "doc-a", [], "単位 a4")),
    "b1": _page(_unit(U["b1"], "doc-b", ["付録"], "単位 b1")),
    # 範囲の外の文書（関連の終点が見えない）。
    "c1": _page(_unit(U["c1"], "doc-c", [], "単位 c1")),
}
VISIBLE = {"a1", "a2", "a3", "a4", "b1"}
DOC_NAMES = {"doc-a": "synthetic-a.pdf", "doc-b": "synthetic-b.pdf", "doc-c": "synthetic-c.pdf"}
# 別の文書への参照（#5784。文書名と章節の表記）。a1 → 文書 B の「付録」（例外）、b1 → 文書 A の
# 「第 1 章」（前提）、a2 → 範囲の外の文書 C（参照先が決まらない）。
REFERENCES = [
    (U["a1"], "synthetic-b.pdf", "付録", "exception"),
    (U["b1"], "synthetic-a.pdf", "第 1 章", "prerequisite"),
    (U["a2"], "synthetic-c.pdf", "", "reference"),
]


def _stored_key(name: str) -> str | None:
    """構築時に保存した比較形。読むときの言語資源が違っても変わらない（#7098）。"""
    with bind_pack(builtin_pack()):
        return reference_name_key(name)


class FakeOracle:
    """SQL の形で合成の行を返す。範囲の外の案内（c1）は照会の結果に出さない。"""

    def __init__(self, *, empty: bool = False) -> None:
        self.statements: list[tuple[str, dict[str, Any]]] = []
        self.visible = set() if empty else set(VISIBLE)
        self.version = next(_VERSIONS)

    def _pages(self) -> list[tuple[int, WikiPage]]:
        return [(index, PAGES[name]) for index, name in enumerate(PAGES) if name in self.visible]

    async def _fetch_one(self, statement: str, binds: Any = None) -> Any:
        rows = await self._fetch_all(statement, binds)
        return rows[0] if rows else None

    async def _fetch_all(self, statement: str, binds: Any = None) -> list[dict[str, Any]]:
        binds = dict(binds or {})
        self.statements.append((statement, binds))
        pages = self._pages()
        if "ORA_ROWSCN" in statement:
            return [{"v0": self.version}]
        # 表の行（範囲の外の案内 c1 も含む）。範囲の照合をしない照会はこちらを返す。
        stored = {page.unit.unit_id: page for page in PAGES.values()}
        if "FROM rag_documents doc" in statement:
            documents = sorted({page.unit.document_id for _, page in pages})
            if statement.startswith("SELECT COUNT(*) AS total"):
                return [{"total": len(documents)}]
            start = binds["graph_offset"]
            return [
                {"document_id": did, "file_name": DOC_NAMES[did]}
                for did in documents[start : start + binds["graph_limit"]]
            ]
        by_id = {page.unit.unit_id: page for _, page in pages}
        if "FROM rag_wiki_references r WHERE r.document_id IN" in statement:
            wanted = {v for k, v in binds.items() if k.startswith("graph_ref_doc")}
            return [
                {"page_id": source, "target_name": name, "relation": relation}
                for source, name, _, relation in REFERENCES
                if stored[source].unit.document_id in wanted
            ]
        if "SELECT page_id,unit_id,document_id FROM visible" in statement:
            return [
                {"page_id": uid, "unit_id": uid, "document_id": page.unit.document_id}
                for uid, page in by_id.items()
            ]
        if any(key.startswith("graph_hit_ex") for key in binds):
            wanted = {v for k, v in binds.items() if k.startswith("graph_hit_ex")}
            return [
                {"unit_id": uid, "excerpt": f"  {page.unit.title}  A\n\n{page.unit.text}  "}
                for uid, page in by_id.items()
                if uid in wanted
            ]
        if any(key.startswith("graph_hit_do") for key in binds):
            out_pages = {v for k, v in binds.items() if k.startswith("graph_hit_do")}
            in_units = {v for k, v in binds.items() if k.startswith("graph_hit_di")}
            result = []
            for page in stored.values():
                for dep in page.navigation.dependencies:
                    src, dst = page.unit.unit_id, dep.unit_id
                    if src == dst:
                        continue
                    if src in out_pages:
                        result.append(
                            {
                                "direction": "outgoing",
                                "page_id": src,
                                "target_unit_id": dst,
                                "relation": dep.relation,
                            }
                        )
                    if dst in in_units:
                        result.append(
                            {
                                "direction": "incoming",
                                "page_id": src,
                                "target_unit_id": dst,
                                "relation": dep.relation,
                            }
                        )
            return result
        if any(key.startswith("graph_hit_ro") for key in binds):
            wanted = {v for k, v in binds.items() if k.startswith("graph_hit_ro")}
            return [
                {
                    "page_id": source,
                    "target_name": name,
                    "target_section": section,
                    "relation": relation,
                }
                for source, name, section, relation in REFERENCES
                if source in wanted
            ]
        if "SELECT DISTINCT target_key,target_name" in statement:
            return [
                {"target_key": _stored_key(name), "target_name": name}
                for _, name, _, _ in REFERENCES
            ]
        if any(key.startswith("graph_hit_rk") for key in binds):
            keys = {v for k, v in binds.items() if k.startswith("graph_hit_rk")}
            return [
                {
                    "page_id": source,
                    "target_name": name,
                    "target_section": section,
                    "relation": relation,
                }
                for source, name, section, relation in REFERENCES
                if _stored_key(name) in keys
            ]
        if any(key.startswith("graph_conn_p") for key in binds):
            wanted_pages = {v for k, v in binds.items() if k.startswith("graph_conn_p")}
            # 依存は確かめた案内の ID で引く（相手が範囲にあるかは照合しない。#5966）。
            return [
                {"page_id": src, "target_id": dep.unit_id, "relation": dep.relation}
                for src, page in by_id.items()
                for dep in page.navigation.dependencies
                if src in wanted_pages
            ]
        if "FROM rag_wiki_references r WHERE r.page_id IN" in statement:
            sources = {v for k, v in binds.items() if k.startswith("graph_conn_s")}
            return [
                {
                    "page_id": source,
                    "target_name": name,
                    "target_section": section,
                    "relation": relation,
                }
                for source, name, section, relation in REFERENCES
                if source in by_id and source in sources
            ]
        if "WITH shown_pages AS" in statement:
            shown = set(binds.values())
            return [
                {"source_id": src, "target_id": dep.unit_id, "relation": dep.relation}
                for src, page in by_id.items()
                for dep in page.navigation.dependencies
                if src in shown
                and dep.unit_id in shown
                and src != dep.unit_id
                and page.unit.document_id == by_id[dep.unit_id].unit.document_id
            ]
        if "SELECT page_id,document_id FROM visible WHERE unit_id=" in statement:
            uid = binds["graph_unit"]
            return (
                [{"page_id": uid, "document_id": by_id[uid].unit.document_id}]
                if uid in by_id
                else []
            )
        if "SELECT 'outgoing' AS direction" in statement:
            # 保存した依存（自分への依存は保存しない）。相手が範囲にあるかは照合しない。
            uid = binds["graph_unit"]
            result = []
            for page in stored.values():
                for dep in page.navigation.dependencies:
                    src, dst = page.unit.unit_id, dep.unit_id
                    if uid not in (src, dst) or src == dst:
                        continue
                    result.append(
                        {
                            "direction": "outgoing" if src == uid else "incoming",
                            "relation": dep.relation,
                            "other": dst if src == uid else src,
                        }
                    )
            return result
        if "SELECT DISTINCT p.document_id,d.file_name" in statement:
            return [
                {
                    "document_id": page.unit.document_id,
                    "file_name": DOC_NAMES[page.unit.document_id],
                    "heading": None,
                }
                for page in by_id.values()
            ]
        if "WHERE page_id=:graph_page ORDER BY ordinal" in statement:
            return [
                {"target_name": name, "target_section": section, "relation": relation}
                for source, name, section, relation in REFERENCES
                if source == binds["graph_page"] and source in by_id
            ]
        if "r.target_key" in statement:
            keys = {value for key, value in binds.items() if key.startswith("graph_ref_key")}
            return [
                {
                    "relation": relation,
                    "page_id": source,
                    "target_name": name,
                    "target_section": section,
                }
                for source, name, section, relation in REFERENCES
                if _stored_key(name) in keys
                and stored[source].unit.document_id != binds["graph_doc"]
            ]
        if "AS target_path" in statement:
            wanted = {v for k, v in binds.items() if k.startswith("graph_target")}
            return [
                {
                    "unit_id": p.unit.unit_id,
                    "document_id": p.unit.document_id,
                    "target_path": p.unit.section_path,
                }
                for p in stored.values()
                if p.unit.document_id in wanted
            ]
        if "p.page_id IN" in statement or "graph_pages" in "".join(binds):
            wanted = {value for key, value in binds.items() if key.startswith("graph_pages")}
            return [
                {
                    "page_id": page.unit.unit_id,
                    "unit_id": page.unit.unit_id,
                    "document_id": page.unit.document_id,
                    "chunk_set_id": page.unit.chunk_set_id,
                    "source_hash": page.unit.source_hash,
                    "file_name": DOC_NAMES[page.unit.document_id],
                    "title": page.unit.title,
                    "section_path": json.dumps(page.unit.section_path),
                }
                for page in by_id.values()
                if page.unit.unit_id in wanted
            ]
        if "rag_wiki_graph_nodes" in statement:
            doc = binds["graph_doc"]
            children: dict[str, list[str]] = {}
            nodes = {}
            for _, page in pages:
                if page.unit.document_id != doc:
                    continue
                path = page.unit.section_path
                parent = doc
                for depth in range(1, len(path) + 2):
                    leaf = depth > len(path)
                    nid = page.unit.unit_id if leaf else section_id(doc, path[:depth])
                    siblings = children.setdefault(parent, [])
                    if nid not in nodes:
                        nodes[nid] = {
                            "node_id": nid,
                            "parent_id": parent,
                            "sibling_index": len(siblings),
                            "path_depth": -1 if leaf else depth,
                            "section_path": json.dumps(path),
                            "title": page.unit.title if leaf else None,
                            "summary": page.navigation.context if leaf else None,
                            "file_name": DOC_NAMES[doc],
                            "unit_count": 0,
                        }
                        siblings.append(nid)
                    nodes[nid]["unit_count"] += 1
                    parent = nid
            if "graph_node" in binds:
                return [nodes[binds["graph_node"]]] if binds["graph_node"] in nodes else []
            ids = children.get(binds["graph_parent"], [])
            return [
                dict(nodes[nid], total=len(ids), child_count=len(children.get(nid, [])))
                for nid in ids[binds["graph_offset"] :][: binds["graph_limit"]]
            ]
        if "COUNT(*) OVER ()" in statement:
            needle = str(binds["graph_query"])
            found = [
                page
                for _, page in pages
                if contains_match(needle, page.unit.title, page.navigation.context)
            ]
            return [
                {
                    "unit_id": page.unit.unit_id,
                    "document_id": page.unit.document_id,
                    "chunk_set_id": page.unit.chunk_set_id,
                    "source_hash": page.unit.source_hash,
                    "file_name": DOC_NAMES[page.unit.document_id],
                    "title": page.unit.title,
                    "total_count": len(found),
                }
                for page in found
            ]
        if "p.page_json" in statement:
            wanted = {value for key, value in binds.items() if key.startswith("graph_units")}
            return [
                {
                    "unit_id": page.unit.unit_id,
                    "document_id": page.unit.document_id,
                    "file_name": DOC_NAMES[page.unit.document_id],
                    "page_id": page.unit.unit_id,
                    "page_json": page.model_dump_json(),
                }
                for _, page in pages
                if page.unit.unit_id in wanted
            ]
        if "FROM rag_chunks c WHERE" in statement:
            return [
                {"chunk_id": value, "chunk_index": 0}
                for key, value in binds.items()
                if key.startswith("graph_chunks")
            ]
        raise AssertionError(statement)


def test_scope_reads_saved_guidance_of_kb_documents() -> None:
    where, binds = graph_scope(KB)
    # 所属・権限は検索と同じ判定（KB の ID を束縛）。
    assert KB in binds.values()
    assert "rag_document_knowledge_bases" in where
    # 公開済みで今の原文の保存版の案内だけ。構築の条件の指紋（モデル）は問わない。
    assert "w.published_fingerprint=w.source_fingerprint" in where
    assert "current_set.is_active=1" in where
    assert "wiki_compiler" not in where


async def test_overview_reads_only_one_document_page_without_link_counts() -> None:
    oracle = FakeOracle()
    store = WikiGraphStore(oracle)  # type: ignore[arg-type]
    first = await store.overview(KB, limit=1)
    assert first == {
        "status": "ok",
        "has_more": True,
        "documents": [{"id": "doc-a", "document_id": "doc-a", "name": DOC_NAMES["doc-a"]}],
    }
    assert len(oracle.statements) == 1 and "rag_wiki_links" not in oracle.statements[0][0]
    assert await store.document_count(KB) == {"total": 2}
    last = await store.overview(KB, offset=1, limit=1)
    assert not last["has_more"] and last["documents"][0]["id"] == "doc-b"


async def test_tree_opens_documents_sections_and_units_step_by_step() -> None:
    store = WikiGraphStore(FakeOracle())  # type: ignore[arg-type]
    root = await store.children(KB, "doc-a", parent_id=None, offset=0, limit=100)
    chapter = section_id("doc-a", ["第 1 章"])
    assert [(item["id"], item["kind"]) for item in root["items"]] == [
        (chapter, "section"),
        (U["a4"], "unit"),
    ]
    # 章節は配下の単位の数と、配下の文書をまたぐ関連の数を持つ。
    assert root["items"][0]["unit_count"] == 3 and root["items"][0]["child_count"] == 2
    level = await store.children(KB, "doc-a", parent_id=chapter, offset=0, limit=100)
    section = section_id("doc-a", ["第 1 章", "第 1 節"])
    assert [item["id"] for item in level["items"]] == [section, U["a3"]]
    units = await store.children(KB, "doc-a", parent_id=section, offset=1, limit=1)
    assert units["total"] == 2 and [item["id"] for item in units["items"]] == [U["a2"]]
    first = (await store.children(KB, "doc-a", parent_id=section, offset=0, limit=1))["items"][0]
    assert first["summary"] == "単位 a1 の合成の案内。" and level["items"][0]["summary"] == ""
    assert "outgoing" not in first
    with pytest.raises(KeyError):
        await store.children(KB, "doc-a", parent_id=U["a1"], offset=0, limit=100)
    with pytest.raises(KeyError):
        await store.children(KB, "doc-c", parent_id=None, offset=0, limit=100)


async def test_locate_returns_steps_from_document_to_node() -> None:
    store = WikiGraphStore(FakeOracle())  # type: ignore[arg-type]
    located = await store.locate(KB, "doc-a", U["a2"])
    assert located["path"] == [
        {"id": section_id("doc-a", ["第 1 章"]), "index": 0},
        {"id": section_id("doc-a", ["第 1 章", "第 1 節"]), "index": 0},
        {"id": U["a2"], "index": 1},
    ]
    with pytest.raises(KeyError):
        await store.locate(KB, "doc-a", U["b1"])


async def test_unit_detail_separates_directions_and_hides_relations_outside_scope() -> None:
    store = WikiGraphStore(FakeOracle())  # type: ignore[arg-type]
    detail = await store.unit(KB, U["a1"])
    assert detail["context"] == "単位 a1 の合成の案内。"
    assert detail["possible_questions"] == ["合成の質問？"]
    assert detail["unresolved"] == ["合成の未確認の点。"]
    assert detail["source_chunks"] == [{"chunk_id": f"chunk-{U['a1'][:6]}", "chunk_index": 0}]
    items = (await store.relations(KB, U["a1"], 0, 25))["items"]
    relations = {
        (item["direction"], item["scope"], item["relation"], item["unit"]["id"]) for item in items
    }
    assert relations == {
        ("outgoing", "same_document", "exception", U["a2"]),
        ("incoming", "same_document", "prerequisite", U["a3"]),
        # 別の文書への参照（#5784）: 出る向きは参照先の章節の単位、
        # 入る向きは実際に指す章節でのみ表示する。
        ("outgoing", "cross_document", "exception", U["b1"]),
    }
    directed = await store.relations(
        KB, U["a1"], 0, 1, relation="exception", direction="outgoing", grouped=True
    )
    assert len(directed["items"]) == 1 and directed["has_more"]
    assert directed["total"] == 2
    neighborhood = await store.relations(KB, U["a1"], 0, 6, grouped=True)
    assert {item["unit"]["id"] for item in neighborhood["preview"]} == {U["a2"], U["a3"], U["b1"]}
    assert neighborhood["connections"] == [
        {"source_id": U["a3"], "target_id": U["a2"], "relation": "continuation"}
    ]
    assert directed["groups"] == [
        {"relation": "exception", "direction": "outgoing", "count": 2, "neighbor_count": 2},
        {"relation": "prerequisite", "direction": "incoming", "count": 1, "neighbor_count": 1},
    ]
    incoming = (await store.relations(KB, U["a3"], 0, 25))["items"]
    assert any(i["unit"]["id"] == U["b1"] and i["direction"] == "incoming" for i in incoming)
    cross = next(
        item
        for item in items
        if item["scope"] == "cross_document" and item["direction"] == "outgoing"
    )
    assert cross["unit"]["document_name"] == "synthetic-b.pdf"
    assert (cross["target_name"], cross["target_section"]) == ("synthetic-b.pdf", "付録")
    # 章節の表記（第 1 章）は、見出しが完全に一致する単位（a3）に当たる。
    outgoing = (await store.relations(KB, U["b1"], 0, 25))["items"]
    assert [item["unit"]["id"] for item in outgoing if item["direction"] == "outgoing"] == [U["a3"]]
    # 参照先が範囲に無い参照は、原文の表記だけを返す（開けない）。
    dangling = [
        item
        for item in (await store.relations(KB, U["a2"], 0, 25))["items"]
        if item["scope"] == "cross_document" and item["direction"] == "outgoing"
    ]
    assert [(item["unit"], item["target_name"]) for item in dangling] == [(None, "synthetic-c.pdf")]
    with pytest.raises(KeyError):
        await store.unit(KB, U["c1"])


async def test_relations_resolve_document_names_once_per_request() -> None:
    oracle = FakeOracle()
    store = WikiGraphStore(oracle)  # type: ignore[arg-type]
    everything = await store.relations(KB, U["a1"], 0, 500, grouped=True)
    assert not everything["has_more"] and len(everything["items"]) == everything["total"] == 3
    # 文書の名前の照合は 1 回の要求で 1 回だけ（#5916）。図の索引の最上位の節点の案内だけを
    # 読み、範囲の案内を全件は読まない（#5966）。
    names = [sql for sql, _ in oracle.statements if "SELECT DISTINCT p.document_id" in sql]
    assert len(names) == 1
    assert "n.parent_id=n.document_id" in names[0]


async def test_document_graph_ranks_documents_by_references_and_links_them() -> None:
    store = WikiGraphStore(FakeOracle())  # type: ignore[arg-type]
    sample = await store.document_graph(KB, offset=0, limit=25)
    assert [(d["id"], d["reference_count"]) for d in sample["documents"]] == [
        ("doc-a", 2),
        ("doc-b", 2),
    ]
    # 範囲の外の文書（doc-c）への参照は解けないので線にしない。
    assert sample["links"] == [
        {"source_id": "doc-a", "target_id": "doc-b", "relation": "exception", "count": 1},
        {"source_id": "doc-b", "target_id": "doc-a", "relation": "prerequisite", "count": 1},
    ]
    assert sample["total"] == 2 and not sample["has_more"]
    first = await store.document_graph(KB, offset=0, limit=1)
    assert first["has_more"] and first["links"] == []
    # 続きは、足す文書と、それより前に出した文書の間の線も返す（図に足すと線がそろう。#7177）。
    rest = await store.document_graph(KB, offset=1, limit=1)
    assert [d["id"] for d in rest["documents"]] == ["doc-b"] and rest["links"] == sample["links"]
    # 選んだ文書の間の参照は、文書ごとに照会せずに 1 回で返す。
    assert await store.document_links(KB, ["doc-a", "doc-b", "doc-c"]) == sample["links"]
    assert await store.document_links(KB, ["doc-a"]) == []
    around = await store.document_graph(KB, offset=0, limit=25, document="doc-b")
    assert [d["id"] for d in around["documents"]] == ["doc-a"] and len(around["links"]) == 2
    with pytest.raises(KeyError):
        await store.document_graph(KB, offset=0, limit=25, document="doc-c")


async def test_connections_return_relations_between_selected_units_only() -> None:
    oracle = FakeOracle()
    store = WikiGraphStore(oracle)  # type: ignore[arg-type]
    found = await store.connections(KB, [U["a1"], U["a2"], U["a3"], U["b1"], U["c1"]])
    # 範囲の照合（案内・文書・chunk を結ぶ CTE）は、選んだ単位を確かめる 1 回だけ（#5966）。
    assert len([sql for sql, _ in oracle.statements if "WITH visible AS" in sql]) == 1
    assert {(c["source_id"], c["target_id"], c["relation"], c["scope"]) for c in found} == {
        (U["a1"], U["a2"], "exception", "same_document"),
        (U["a3"], U["a1"], "prerequisite", "same_document"),
        (U["a3"], U["a2"], "continuation", "same_document"),
        (U["a1"], U["b1"], "exception", "cross_document"),
        (U["b1"], U["a3"], "prerequisite", "cross_document"),
    }
    pair = await store.connections(KB, [U["a1"], U["a3"]])
    assert [(c["source_id"], c["target_id"]) for c in pair] == [(U["a3"], U["a1"])]
    assert await store.connections(KB, [U["a1"]]) == []


def _scope_loads(oracle: FakeOracle) -> int:
    return len([sql for sql, _ in oracle.statements if "WITH visible AS" in sql])


async def test_graph_reads_reuse_the_scope_until_the_database_changes() -> None:
    """範囲の照合と文書の名前は DB の版ごとに 1 回（#5966）。版が変われば読み直す。"""
    oracle = FakeOracle()
    store = WikiGraphStore(oracle)  # type: ignore[arg-type]
    first = await store.relations(KB, U["a1"], 0, 25, grouped=True)
    assert _scope_loads(oracle) == 1
    oracle.statements.clear()
    # 要求ごとに作る store でも使い回す（route は要求ごとに作る）。
    again = WikiGraphStore(oracle)  # type: ignore[arg-type]
    assert await again.relations(KB, U["a1"], 0, 25, grouped=True) == first
    await again.connections(KB, [U["a1"], U["a2"], U["b1"]])
    await again.document_graph(KB, offset=0, limit=25)
    assert _scope_loads(oracle) == 0
    assert not [sql for sql, _ in oracle.statements if "SELECT DISTINCT p.document_id" in sql]
    # 参照先の章節・単位の見出しも、読んだ文書・案内は読み直さない。
    assert not [sql for sql, _ in oracle.statements if "AS target_path" in sql]
    assert not [sql for sql, _ in oracle.statements if "'$.unit.title') AS title" in sql]
    # 文書 B の公開を取り消すと版が変わり、B への参照は開けない参照になる。
    oracle.visible.discard("b1")
    oracle.version = next(_VERSIONS)
    changed = await again.relations(KB, U["a1"], 0, 25)
    assert _scope_loads(oracle) == 1
    cross = [item for item in changed["items"] if item["scope"] == "cross_document"]
    assert [(item["unit"], item["target_name"]) for item in cross] == [(None, "synthetic-b.pdf")]


async def test_concurrent_graph_reads_share_one_scope_load() -> None:
    """変更の直後に同時に来た要求（線 1 本と関係数件）は、範囲を 1 回だけ照合する。"""
    oracle = FakeOracle()
    store = WikiGraphStore(oracle)  # type: ignore[arg-type]
    results = await asyncio.gather(
        store.connections(KB, [U["a1"], U["a2"], U["b1"]]),
        *(store.relations(KB, U[name], 0, 25, grouped=True) for name in ("a1", "a2", "a3")),
    )
    assert _scope_loads(oracle) == 1
    assert results[1] == await store.relations(KB, U["a1"], 0, 25, grouped=True)


async def test_graph_scope_cache_is_separate_per_access_scope() -> None:
    """権限（読める文書）の違う利用者は、別の範囲として照合する（使い回さない）。"""
    oracle = FakeOracle()
    store = WikiGraphStore(oracle)  # type: ignore[arg-type]
    await store.relations(KB, U["a1"], 0, 25)
    narrowed = replace(current_audit_request_context(), allowed_document_ids=frozenset({"doc-a"}))
    token = set_audit_request_context(narrowed)
    try:
        await store.relations(KB, U["a1"], 0, 25)
    finally:
        reset_audit_request_context(token)
    await store.relations(KB, U["a1"], 0, 25)
    assert _scope_loads(oracle) == 2


async def test_graph_ignores_dependencies_and_references_from_outside_the_scope(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """依存・参照は索引から案内の ID で引くので、範囲の外の案内（c1）の行は範囲で落とす。"""
    monkeypatch.setattr(
        sys.modules[__name__],
        "REFERENCES",
        [*REFERENCES, (U["c1"], "synthetic-a.pdf", "第 1 章", "reference")],
    )
    monkeypatch.setitem(
        PAGES, "c1", _page(_unit(U["c1"], "doc-c", [], "単位 c1"), [(U["a3"], "reference")])
    )
    store = WikiGraphStore(FakeOracle())  # type: ignore[arg-type]
    items = (await store.relations(KB, U["a3"], 0, 25))["items"]
    assert U["c1"] not in {item["unit"]["id"] for item in items if item["unit"]}
    sample = await store.document_graph(KB, offset=0, limit=25)
    assert {d["id"] for d in sample["documents"]} == {"doc-a", "doc-b"}
    assert all("doc-c" not in (link["source_id"], link["target_id"]) for link in sample["links"])


async def test_search_matches_unit_titles_and_guidance() -> None:
    store = WikiGraphStore(FakeOracle())  # type: ignore[arg-type]
    found = await store.search(KB, "単位　Ａ3", offset=0, limit=25)
    assert found["total"] == 1 and found["items"][0]["id"] == U["a3"]
    assert (await store.search(KB, "  ", offset=0, limit=25))["total"] == 0


async def test_routes_hide_invisible_knowledge_base_and_unknown_nodes(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    visible = {"value": True}

    class Oracle(FakeOracle):
        async def knowledge_base_is_visible(self, kb: str) -> bool:
            return visible["value"]

    monkeypatch.setattr(routes, "OracleClient", Oracle)
    tree = await routes.get_wiki_graph_tree(KB, "doc-a", parent=None, offset=0, limit=100)
    assert tree.data is not None and tree.data.total == 2
    overview = await routes.get_wiki_graph_overview(KB, offset=0, limit=25)
    assert overview.data is not None and overview.data.status == "ok"
    unit = await routes.get_wiki_graph_unit(KB, U["a1"])
    assert unit.data is not None and unit.data.relations == []
    with pytest.raises(HTTPException) as caught:
        await routes.locate_wiki_graph_node(KB, "doc-a", node=U["c1"])
    assert caught.value.status_code == 404
    visible["value"] = False
    with pytest.raises(HTTPException) as caught:
        await routes.get_wiki_graph_overview(KB, offset=0, limit=25)
    assert caught.value.status_code == 404
    assert WIKI_PUBLISHED_SQL in graph_scope(KB)[0]


@pytest.mark.asyncio
async def test_overview_prompts_unpaged_client_to_reload(monkeypatch: pytest.MonkeyPatch) -> None:
    class Oracle(FakeOracle):
        async def knowledge_base_is_visible(self, kb: str) -> bool:
            return True

    monkeypatch.setattr(routes, "OracleClient", Oracle)
    app = FastAPI()
    app.include_router(routes.router)
    path = f"/{KB}/wiki/graph"
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as client:
        response = await client.get(path)
        assert response.status_code == 409
        assert "ブラウザーでページを再読み込み" in response.json()["detail"]
        for params in ({"offset": 0}, {"limit": 25}, {"offset": 0, "limit": 25}):
            response = await client.get(path, params=params)
            assert response.status_code == 200
            assert response.json()["data"]["documents"][0]["id"] == "doc-a"


@pytest.mark.asyncio
async def test_explore_routes_serve_document_graph_connections_and_locate() -> None:
    from app.api.routes import wiki_search
    from app.config import get_settings
    from app.rag.wiki_explorer import WikiExplorer
    from app.schemas.knowledge_base import KnowledgeBaseRef

    async def scope() -> WikiExplorer:
        oracle: Any = FakeOracle()
        return WikiExplorer(oracle, [KnowledgeBaseRef(id=KB, name="合成")], get_settings())

    app = FastAPI()
    app.include_router(wiki_search.explorer_router(scope), prefix="/explore")
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as client:
        sample = (await client.get("/explore/document-graph")).json()["data"]
        assert [d["id"] for d in sample["documents"]] == ["doc-a", "doc-b"]
        asked = {"unit_ids": [U["a1"], U["a2"]], "document_ids": ["doc-a", "doc-b"]}
        found = (await client.post("/explore/connections", json=asked)).json()["data"]
        assert found["connections"][0]["scope"] == "same_document"
        assert len(found["document_links"]) == 2
        for path in ("connections", "neighborhood"):
            wrong = await client.post(f"/explore/{path}", json={"unit_ids": ["x", "y"]})
            assert wrong.status_code == 422
        around = await client.post("/explore/neighborhood", json={"unit_ids": [U["a1"]]})
        assert around.json()["data"]["nodes"][0]["id"] == U["a1"]
        # 図の件数は共通の設定の値を画面へ返す（#7177）。
        settings = get_settings()
        assert (await client.get("/explore/scope")).json()["data"]["graph_display"] == {
            "initial_nodes": settings.graph_display_initial_nodes,
            "expand_nodes": settings.graph_display_expand_nodes,
            "max_nodes": settings.graph_display_max_nodes,
        }
        # 設定で許す数まで 1 回で読める。
        assert (await client.get("/explore/document-graph?limit=5000")).status_code == 200
        assert (await client.get("/explore/document-graph?limit=5001")).status_code == 422
        located = await client.get("/explore/documents/doc-a/locate", params={"node": U["a2"]})
        assert located.json()["data"]["path"][-1] == {"id": U["a2"], "index": 1}
        missing = await client.get("/explore/documents/doc-a/locate", params={"node": U["c1"]})
        assert missing.status_code == 404
        everything = await client.get(f"/explore/units/{U['a1']}/relations", params={"limit": 500})
        assert everything.status_code == 200 and len(everything.json()["data"]["items"]) == 3
        too_many = await client.get(f"/explore/units/{U['a1']}/relations", params={"limit": 501})
        assert too_many.status_code == 422


@pytest.mark.asyncio
async def test_hit_summaries_match_relations_total_and_normalize_excerpt() -> None:
    oracle: Any = FakeOracle()
    store = WikiGraphStore(oracle)
    target_units = [U["a1"], U["a2"], U["a3"], U["a4"], U["b1"], U["c1"]]
    summaries = await store.hit_summaries(KB, target_units)
    # 範囲外の c1 は含めない。
    assert set(summaries) == {U["a1"], U["a2"], U["a3"], U["a4"], U["b1"]}
    for uid, summary in summaries.items():
        relations = await store.relations(KB, uid, 0, 500, grouped=True)
        assert summary["relation_count"] == relations["total"]
        # 表の行を画面で見分けるので改行は残し、空の行と続く空白だけをつめる（#7767）。
        title, text = summary["excerpt"].split("\n")
        assert title.endswith(" A") and "  " not in title
        assert text.endswith("合成の原文。")
    assert await store.hit_summaries(KB, []) == {}


async def test_neighborhood_lists_hits_first_then_their_neighbors_in_one_round() -> None:
    store = WikiGraphStore(cast(Any, FakeOracle()))
    found = await store.neighborhood(KB, [U["b1"], U["a1"], U["c1"]])
    # 当たった単位を渡した順に、続けて隣を当たった単位の順に並べる。範囲の外の c1 は出さない。
    assert [(n["id"], n["kind"], n["owner_id"]) for n in found["nodes"]] == [
        (U["b1"], "unit", None),
        (U["a1"], "unit", None),
        (U["a3"], "unit", U["b1"]),
        (U["a2"], "unit", U["a1"]),
    ]
    assert {(c["source_id"], c["target_id"], c["relation"]) for c in found["connections"]} == {
        (U["b1"], U["a3"], "prerequisite"),
        (U["a1"], U["b1"], "exception"),
        (U["a1"], U["a2"], "exception"),
        (U["a3"], U["a1"], "prerequisite"),
    }
    # 関係の行は「関係」の照会と同じ（単位ごとに照会したときと食い違わない）。
    for uid in (U["a1"], U["b1"]):
        items = (await store.relations(KB, uid, 0, 500))["items"]
        others = {item["unit"]["id"] for item in items if item["unit"]}
        linked = {
            c["target_id"] if c["source_id"] == uid else c["source_id"]
            for c in found["connections"]
            if uid in (c["source_id"], c["target_id"])
        }
        assert linked == others
    # 照会の本数は、当たった単位の数で増えない。
    counts = []
    for ids in ([U["a1"]], [U["a1"], U["a2"], U["a3"], U["a4"], U["b1"]]):
        fresh = FakeOracle()
        await WikiGraphStore(cast(Any, fresh)).neighborhood(KB, ids)
        counts.append(len(fresh.statements))
    assert counts[0] == counts[1]


async def test_neighborhood_links_a_reference_without_a_section_to_the_document(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(
        sys.modules[__name__], "REFERENCES", [(U["a4"], "synthetic-b.pdf", "", "reference")]
    )
    found = await WikiGraphStore(cast(Any, FakeOracle())).neighborhood(KB, [U["a4"]])
    assert [(n["id"], n["kind"], n["label"]) for n in found["nodes"]] == [
        (U["a4"], "unit", "単位 a4"),
        ("doc-b", "document", "synthetic-b.pdf"),
    ]
    assert [(c["source_id"], c["target_id"]) for c in found["connections"]] == [(U["a4"], "doc-b")]


async def test_neighborhood_shows_an_original_shared_by_two_recipes_once(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """レシピだけが違う同じ原文は 1 つの節点にし、関係はその節点へ結ぶ（#7857）。"""
    first, second = PAGES["a1"].unit, PAGES["a2"].unit
    other = {"chunk_set_id": "set-other"}
    twin_first = first.model_copy(update={**other, "unit_id": fingerprint("twin-1")})
    twin_second = second.model_copy(update={**other, "unit_id": fingerprint("twin-2")})
    monkeypatch.setitem(PAGES, "twin-1", _page(twin_first, [(twin_second.unit_id, "exception")]))
    monkeypatch.setitem(PAGES, "twin-2", _page(twin_second))
    monkeypatch.setattr(sys.modules[__name__], "REFERENCES", [])
    store = WikiGraphStore(cast(Any, FakeOracle()))
    # 別の版の同じ原文が、当たり同士（a1）でも、当たりと隣（a2）でも重ならない。
    found = await store.neighborhood(KB, [first.unit_id, twin_first.unit_id])
    ids = [node["id"] for node in found["nodes"]]
    assert ids.count(first.unit_id) == ids.count(second.unit_id) == 1
    assert not {twin_first.unit_id, twin_second.unit_id} & set(ids)
    assert {(c["source_id"], c["target_id"]) for c in found["connections"]} >= {
        (first.unit_id, second.unit_id)
    }
    assert all({c["source_id"], c["target_id"]} <= set(ids) for c in found["connections"])
