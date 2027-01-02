"""実 Oracle で KB 詳細の Wiki の図の読み取り（#5502）の SQL を確かめる。

AI は使わない（合成の案内）。
"""

from dataclasses import replace
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest
from pr_backend_core.graph_display import GRAPH_DISPLAY_NODES_LIMIT

from app.clients.oci_genai import OciGenAiClient
from app.clients.oracle import OracleClient, _execute
from app.clients.wiki_graph_index import backfill_graph_index
from app.clients.wiki_graph_store import WikiGraphStore, section_id
from app.clients.wiki_store import WikiSnapshot, WikiStore
from app.config import get_settings
from app.rag.wiki_explorer import WikiExplorer
from app.rag.wiki_models import WikiContext, WikiDependency, WikiPage, fingerprint
from app.schemas.extraction import StructuredExtraction
from app.schemas.knowledge_base import KnowledgeBaseRef
from app.schemas.wiki_graph import WikiSourceRef
from tests.test_document_summary_oracle import _EMBEDDING, _body_chunks, _indexed_document
from tests.test_wiki_store_oracle import annotate_references

pytestmark = pytest.mark.usefixtures("oracle_db")


async def _publish(
    store: WikiStore, did: str, context: str, *, chain: bool = False
) -> tuple[WikiSnapshot, list[WikiPage]]:
    """合成の案内を公開した文書。``chain`` は各単位が次の単位を「続く手順」として結ぶ。"""
    revision = await store.revision_fingerprint(did)
    source = await store.source_units(did)
    assert revision is not None and source is not None
    source = replace(
        source, compiler_fingerprint=fingerprint("compiler-a"), revision_fingerprint=revision
    )
    await store.enqueue(source)
    lease = await store.claim(source, lease_seconds=300)
    assert lease
    units = list(source.units)
    pages = [
        WikiPage(
            unit=unit,
            navigation=WikiContext(
                unit_id=unit.unit_id,
                context=context,
                possible_questions=["合成の質問？"],
                dependencies=[
                    WikiDependency(unit_id=units[index + 1].unit_id, relation="continuation")
                ]
                if chain and index + 1 < len(units)
                else [],
                unresolved=["合成の未確認の点。"],
            ),
            input_fingerprint="input-a",
        )
        for index, unit in enumerate(units)
    ]
    await store.checkpoint(source, lease, pages, vectors=[_EMBEDDING] * len(pages))
    await store.finish(source, lease)
    return source, pages


async def test_wiki_graph_reads_published_guidance_in_kb_scope_with_links(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    oracle, token = OracleClient(), uuid4().hex[:12]
    store, graph = WikiStore(oracle), WikiGraphStore(oracle)
    kb = await oracle.create_knowledge_base(name=f"synthetic-wiki-graph-{token}")
    other = await oracle.create_knowledge_base(name=f"synthetic-wiki-graph-other-{token}")
    a, _, _ = await _indexed_document(oracle, knowledge_base_id=kb.id, token=f"{token}a")
    b, _, _ = await _indexed_document(oracle, knowledge_base_id=kb.id, token=f"{token}b")
    # 範囲の外（別の KB だけに所属する）文書。
    c, _, _ = await _indexed_document(oracle, knowledge_base_id=other.id, token=f"{token}c")
    assert (await graph.overview(kb.id))["status"] == "empty"
    # a → b と、範囲の外の文書 c への参照（取込の参照。#5784）。
    await annotate_references(oracle, a, [f"summary-{token}b.pdf", f"summary-{token}c.pdf"])
    _, pages_a = await _publish(store, a, "合成の案内 syntheticgraphalpha。", chain=True)
    _, pages_b = await _publish(store, b, "合成の案内 syntheticgraphbeta。")
    _, pages_c = await _publish(store, c, "合成の案内 syntheticgraphgamma。")
    first_a, first_b, first_c = (pages[0].unit.unit_id for pages in (pages_a, pages_b, pages_c))

    # 既存の公開版の状態を再現し、移行を繰り返しても同じ章節と依存が読めることを確かめる。
    await oracle._run_transaction(
        lambda connection: _execute(
            connection, "DELETE FROM rag_wiki_graph_nodes WHERE document_id=:doc", {"doc": a}
        )
    )
    await oracle._run_transaction(backfill_graph_index)
    await oracle._run_transaction(backfill_graph_index)

    overview = await graph.overview(kb.id)
    docs = {doc["document_id"]: doc for doc in overview["documents"]}
    assert set(docs) == {a, b}
    assert await graph.document_count(kb.id) == {"total": 2}
    assert not overview["has_more"]
    assert (await graph.overview(kb.id, limit=1))["has_more"]

    # 文書 → 章節（section_path の階層）→ 単位を段階的に開く。
    path = pages_a[0].unit.section_path
    root = await graph.children(kb.id, a, parent_id=None, offset=0, limit=100)
    assert [item["id"] for item in root["items"]] == [section_id(a, path[:1])]
    leaf = section_id(a, path)
    units = await graph.children(kb.id, a, parent_id=leaf, offset=0, limit=100)
    assert [item["id"] for item in units["items"]] == [page.unit.unit_id for page in pages_a]
    assert "outgoing" not in units["items"][0]
    located = await graph.locate(kb.id, a, pages_a[-1].unit.unit_id)
    assert located["path"][-1] == {"id": pages_a[-1].unit.unit_id, "index": len(pages_a) - 1}

    detail = await graph.unit(kb.id, first_a)
    assert detail["context"] == "合成の案内 syntheticgraphalpha。"
    assert [chunk["chunk_id"] for chunk in detail["source_chunks"]] == (
        pages_a[0].unit.source_chunk_ids
    )
    relations = (await graph.relations(kb.id, first_a, 0, 25))["items"]
    assert {
        (
            r["direction"],
            r["scope"],
            r["unit"]["id"] if r["unit"] else None,
            r["document"]["document_id"] if r["document"] else None,
        )
        for r in relations
    } == {
        ("outgoing", "same_document", pages_a[1].unit.unit_id, None),
        # 章節の無い参照は、範囲にある文書なら文書へ結ぶ（先頭の単位にしない。#6127）。
        # 範囲の外の文書は表記だけ。
        ("outgoing", "cross_document", None, b),
        ("outgoing", "cross_document", None, None),
    }
    # 文書への参照は、参照先の文書の単位の入る向きには出さない。
    assert all(
        r["scope"] != "cross_document"
        for r in (await graph.relations(kb.id, first_b, 0, 25))["items"]
    )
    # 参照の多い文書の見本と文書の間の参照、選んだ単位の間の関係（#5916）。
    sample = await graph.document_graph(kb.id, offset=0, limit=25)
    assert {doc["document_id"] for doc in sample["documents"]} == {a, b}
    assert {(link["source_id"], link["target_id"]) for link in sample["links"]} == {(a, b)}
    around = await graph.document_graph(kb.id, offset=0, limit=25, document=b)
    assert [doc["document_id"] for doc in around["documents"]] == [a]
    second_a = pages_a[1].unit.unit_id
    connections = await graph.connections(kb.id, [first_a, second_a, first_b, first_c])
    linked = {(c["source_id"], c["target_id"], c["scope"]) for c in connections}
    # 取込の参照は文書の全体を指すので、文書 b の単位とは結ばない（#6127）。
    assert (first_a, second_a, "same_document") in linked
    assert all(scope != "cross_document" for _, _, scope in linked)
    assert all(first_c not in (source, target) for source, target, _ in linked)
    # 図の候補: 当たりが先、直接の隣が後。文書への参照は文書の節点（#7177）。
    around_hit = await graph.neighborhood(kb.id, [first_a, first_c])
    assert [(n["id"], n["kind"], n["owner_id"]) for n in around_hit["nodes"]][0] == (
        first_a,
        "unit",
        None,
    )
    assert {(n["id"], n["owner_id"]) for n in around_hit["nodes"][1:]} == {
        (second_a, first_a),
        (b, first_a),
    }
    assert {(c["source_id"], c["target_id"]) for c in around_hit["connections"]} == {
        (first_a, second_a),
        (first_a, b),
    }
    # 図の件数の設定の上限（5,000 件）を渡しても、SQL の IN と bind の上限に当たらない。
    scope = await graph._scope(kb.id)
    fake = {uuid4().hex * 2: (uuid4().hex, a) for _ in range(GRAPH_DISPLAY_NODES_LIMIT)}
    wide = replace(
        scope,
        units={**scope.units, **fake},
        pages={**scope.pages, **{page: (uid, did) for uid, (page, did) in fake.items()}},
        refs={},
    )
    links = await graph._direct_links(wide, [first_a, *fake])
    assert len(links) == len(fake) + 1 and links[first_a]
    refs = await graph._unit_refs(wide, [scope.units[first_a][0], *(p for p, _ in fake.values())])
    assert [ref["id"] for ref in refs.values()] == [first_a]
    assert {
        (link["source_id"], link["target_id"]) for link in await graph.document_links(kb.id, [a, b])
    } == {(a, b)}
    found = await graph.search(kb.id, "SyntheticGraphBeta", offset=0, limit=25)
    assert found["total"] == len(pages_b) and {i["document_id"] for i in found["items"]} == {b}
    assert (await graph.search(kb.id, "syntheticgraphgamma", offset=0, limit=25))["total"] == 0
    with pytest.raises(KeyError):
        await graph.children(kb.id, c, parent_id=None, offset=0, limit=100)
    with pytest.raises(KeyError):
        await graph.unit(kb.id, first_c)

    assert {doc["document_id"] for doc in (await graph.overview(kb.id))["documents"]} == {a, b}
    # 2 KB を対象にした手動検索は保存済みの原文を読める。
    explorer = WikiExplorer(
        oracle, [KnowledgeBaseRef(id=k.id, name=k.name) for k in (kb, other)], get_settings()
    )
    # 質問の埋め込みは合成の案内と同じベクトル（OCI を呼ばない）。
    monkeypatch.setattr(OciGenAiClient, "embed", AsyncMock(return_value=[_EMBEDDING]))
    hits = await explorer.search("syntheticgraph", 0, 50)
    assert {h.document_id for h in hits.items} == {a, b, c}
    assert [kb.id] in [h.knowledge_base_ids for h in hits.items]
    original = await explorer.original(first_a)
    unit = (await graph.pages_by_unit(explorer.ids, [first_a]))[first_a]["page"].unit
    ref = WikiSourceRef(unit_id=first_a, source_hash=unit.source_hash)
    assert original.chunks and await explorer.selected([ref])
    groups = await graph.relations(explorer.ids, first_a, 0, 1, grouped=True)
    assert len(groups["items"]) == 1 and sum(groups["counts"].values()) == groups["total"]
    # 検索結果の抜粋と直接関係件数が relations の total と一致することを実 Oracle で確認する。
    summaries = await graph.hit_summaries(explorer.ids, [first_a, first_b])
    assert summaries[first_a]["relation_count"] == groups["total"]
    assert summaries[first_a]["excerpt"]
    groups_b = await graph.relations(explorer.ids, first_b, 0, 1, grouped=True)
    assert summaries[first_b]["relation_count"] == groups_b["total"]
    by_id = {h.id: h for h in hits.items}
    assert by_id[first_a].relation_count == groups["total"]
    assert by_id[first_a].excerpt == summaries[first_a]["excerpt"]
    # 文書を KB から外すと図から消え、その文書への参照は開けない参照になる（#5784）。
    await oracle.remove_document_from_knowledge_base(kb.id, b)
    overview = await graph.overview(kb.id)
    assert [doc["document_id"] for doc in overview["documents"]] == [a]
    assert await graph.document_count(kb.id) == {"total": 1}
    assert not overview["has_more"]
    assert all(
        r["unit"] is None
        for r in (await graph.relations(kb.id, first_a, 0, 25))["items"]
        if r["scope"] == "cross_document"
    )
    for did in (a, b, c):
        await oracle.delete_document(did)


async def test_original_shared_by_two_recipes_is_listed_once(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """レシピを 2 つ持つ文書の同じ原文は、検索の結果と図に 1 回だけ出る（#7857）。"""
    oracle, token = OracleClient(), uuid4().hex[:12]
    store, graph = WikiStore(oracle), WikiGraphStore(oracle)
    kb = await oracle.create_knowledge_base(name=f"synthetic-recipes-{token}")
    did, _, _ = await _indexed_document(oracle, knowledge_base_id=kb.id, token=token)
    recipe = await oracle.create_document_recipe(did)
    recipe_id, second_set = str(recipe["recipe_id"]), f"cs_recipes_{uuid4().hex[:16]}"
    await oracle.upsert_chunk_set(
        chunk_set_id=second_set,
        document_id=did,
        recipe_id=recipe_id,
        extraction_recipe_id=f"ex_{token}_2",
    )
    chunks = _body_chunks()
    await oracle.save_index(
        did,
        StructuredExtraction(raw_text="本文", confidence=0.9, document_type="手順書"),
        chunks,
        [_EMBEDDING] * len(chunks),
        chunk_set_id=second_set,
    )
    await oracle.mark_chunk_set_indexed(
        chunk_set_id=second_set, chunk_count=len(chunks), vector_count=len(chunks)
    )
    await oracle.activate_recipe_chunk_set(
        recipe_id=recipe_id,
        chunk_set_id=second_set,
        expected_base_chunk_set_id=None,
        materialized_revision=int(str(recipe.get("config_revision") or 1)),
    )
    _, pages = await _publish(store, did, "合成の案内 syntheticrecipes。", chain=True)
    assert len(pages) == 2 * len(chunks)
    found = await graph.search(kb.id, "syntheticrecipes", offset=0, limit=2)
    assert found["total"] == len(chunks) and len(found["items"]) == 2
    rest = await graph.search(kb.id, "syntheticrecipes", offset=2, limit=2)
    hashes = [item["source_hash"] for item in [*found["items"], *rest["items"]]]
    assert len(set(hashes)) == len(hashes) == len(chunks)
    monkeypatch.setattr(OciGenAiClient, "embed", AsyncMock(return_value=[_EMBEDDING]))
    explorer = WikiExplorer(oracle, [KnowledgeBaseRef(id=kb.id, name=kb.name)], get_settings())
    for question in ("syntheticrecipes", "合成の別の質問"):
        hits = await explorer.search(question, 0, 50)
        assert hits.total == len(hits.items) == len(chunks)
        around = await graph.neighborhood(kb.id, hits.hit_ids)
        assert [node["id"] for node in around["nodes"]] == hits.hit_ids
    # すべての版の単位を渡しても、図は 1 つずつ。
    every = await graph.neighborhood(kb.id, [page.unit.unit_id for page in pages])
    assert len(every["nodes"]) == len(chunks)
