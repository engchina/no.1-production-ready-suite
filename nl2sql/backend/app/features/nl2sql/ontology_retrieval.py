# SPDX-FileCopyrightText: Copyright (c) 2024-2026, NVIDIA CORPORATION & AFFILIATES.
# All rights reserved.
# SPDX-License-Identifier: Apache-2.0
"""auto-ontology 7070611 の質問検索を、公開時のベクトルと OCI Cohere 用に変更した。"""

from __future__ import annotations

import asyncio
import hashlib
import json
import math
from collections import defaultdict, deque
from collections.abc import Coroutine
from concurrent.futures import ThreadPoolExecutor
from contextvars import copy_context
from dataclasses import dataclass, replace
from functools import lru_cache
from typing import Any

from pr_backend_core.text_match import match_key

from app.clients.oci_genai import OciGenAiClient
from app.settings import get_settings

from .incremental_store import VersionedTtlCache
from .object_identity import catalog_match_key, object_match_key, split_match_key
from .ontology_models import OntologyEdge, OntologyNode
from .ontology_semantic_layer import SemanticLayer, embed_layer


class RetrievedContext(str):
    """生成に渡したテキストと、その行が参照する物理名を同じ要求内で使う。"""

    references: frozenset[str]
    scores: dict[str, float] | None
    # 公開版の意味層の結合の基数から分かる表のキー（重複計数の検査が使う。#6480）。
    table_keys: dict[str, Any]

    def __new__(
        cls, text: str, references: set[str], scores: dict[str, float] | None = None
    ) -> RetrievedContext:
        value = super().__new__(cls, text)
        value.references = frozenset(references)
        value.scores = scores
        value.table_keys = {}
        return value

    @staticmethod
    def node_references(node: OntologyNode) -> set[str]:
        meta = node.metadata
        parts = [str(meta[key]) for key in ("owner", "object_name", "column_name") if meta.get(key)]
        refs = {catalog_match_key(*parts)} if parts else set()
        for mapping in node.physical_mappings:
            obj = mapping.object_ref
            if mapping.column_refs:
                refs.update(
                    catalog_match_key(c.owner, c.object_name, c.column_name)
                    for c in mapping.column_refs
                )
            else:
                refs.add(catalog_match_key(obj.owner, obj.object_name))
        if not refs and node.technical_name:
            refs.add(object_match_key(node.technical_name))
        return refs

    @classmethod
    def uses_only_tables(cls, node: OntologyNode, tables: set[str]) -> bool:
        """ノードが指す表がすべて tables（`object_match_key`。所有者なしも可）にあるか。"""
        refs = [split_match_key(ref)[:2] for ref in cls.node_references(node)]
        return bool(refs) and all(
            ".".join(parts) in tables or parts[-1] in tables for parts in refs
        )

    def matches_node(self, node: OntologyNode) -> bool:
        refs = self.node_references(node)
        return bool(refs) and refs <= self.references

    def matches_edge(self, edge: OntologyEdge) -> bool:
        return all(
            catalog_match_key(ref.owner, ref.object_name, ref.column_name) in self.references
            for condition in edge.join_conditions
            for ref in (condition.left, condition.right)
        )


@dataclass
class Candidate:
    table: str
    text: str
    names: list[str]
    embedding: list[float]
    physical: str = ""
    score: float = 0.0


def _similarity(left: list[float], right: list[float]) -> float:
    if not left or len(left) != len(right):
        return -1.0
    norm = math.hypot(*left) * math.hypot(*right)
    return sum(a * b for a, b in zip(left, right, strict=True)) / norm if norm else -1.0


@lru_cache(maxsize=1)
def _document_vectors(max_entries: int) -> VersionedTtlCache:
    # モデル・次元・公開本文で特定される値には有効期限を設けず、件数で制限する。
    return VersionedTtlCache(
        max_entries=max_entries, ttl_seconds=math.inf, name="ontology_documents"
    )


async def _fill_missing_vectors(
    candidates: list[Candidate], dimension: int, client: OciGenAiClient
) -> None:
    settings = get_settings()
    cache = _document_vectors(settings.nl2sql_ontology_document_vector_cache_max_entries)
    namespace = "\0".join(
        (
            settings.oci_genai_embedding_region,
            settings.oci_genai_embedding_model,
            str(dimension),
            "",
        )
    )
    missing: dict[str, list[Candidate]] = defaultdict(list)
    # 全候補の hit を先に退避してから miss を保存し、同じ要求内での LRU 追い出しを避ける。
    for candidate in candidates:
        if len(candidate.embedding) == dimension:
            continue
        key = hashlib.sha256((namespace + candidate.text).encode()).hexdigest()
        saved = cache.get(key)
        if saved is None:
            missing[key].append(candidate)
        else:
            candidate.embedding = saved
    keys = list(missing)
    for start in range(0, len(keys), 32):
        batch = keys[start : start + 32]
        texts = [missing[key][0].text for key in batch]
        vectors = await client.embed(texts, input_type="SEARCH_DOCUMENT")
        for key, embedding in zip(batch, vectors, strict=True):
            cache.put(key, embedding)
            for candidate in missing[key]:
                candidate.embedding = embedding


async def _rank(
    question: str,
    vector: list[float],
    candidates: list[Candidate],
    client: OciGenAiClient,
    limit: int,
) -> list[Candidate]:
    if not candidates:
        return []
    # ベクトルと名前のどちらかに当たったものを rerank の候補にする。
    size = limit * 3
    # 全件を rerank に渡せる場合は、古い公開版の文書ベクトルを補う必要がない。
    if len(candidates) > size:
        await _fill_missing_vectors(candidates, len(vector), client)
    scores = [_similarity(vector, item.embedding) for item in candidates]
    nearest = sorted(range(len(scores)), key=lambda i: scores[i], reverse=True)[:size]
    question_key = match_key(question)
    matches = [
        i
        for i, item in enumerate(candidates)
        if any(
            (key := match_key(name)) and (key in question_key or question_key in key)
            for name in item.names
        )
    ]
    matches.sort(key=lambda i: scores[i], reverse=True)
    pool = list(dict.fromkeys([*matches[:size], *nearest]))
    ranked = await client.rerank(
        question, [candidates[i].text for i in pool], min(limit, len(pool))
    )
    return [replace(candidates[pool[index]], score=score) for index, score in ranked]


def _visible_candidates(
    layer: dict[str, Any], allowed: dict[str, set[str]], *, include_qa: bool
) -> list[Candidate]:
    rows = []
    for concept in layer["concepts"]:
        table = object_match_key(concept["table"])
        if table not in allowed:
            continue
        for item in [concept, *concept["attributes"]]:
            column = item.get("column", "")
            if column and object_match_key(column) not in allowed[table]:
                continue
            aliases = item.get("qa_synonyms", []) if include_qa else []
            names = [item["name"], *item.get("synonyms", []), *aliases, column or table]
            physical = f"{table}.{column}" if column else table
            text = " ".join(
                filter(
                    None,
                    [physical, *names[:-1], item.get("description", ""), item.get("format", "")],
                )
            )
            rows.append(Candidate(table, text, names, item.get("embedding", []), physical))
    return rows


def _endpoint(refs: list[str], allowed: dict[str, set[str]]) -> str:
    tables = set()
    for ref in refs:
        parts = split_match_key(object_match_key(ref))
        if len(parts) != 3:
            return ""
        table = ".".join(parts[:-1])
        if parts[-1] not in allowed.get(table, set()):
            return ""
        tables.add(table)
    return next(iter(tables)) if len(tables) == 1 else ""


def _join_paths(
    layer: dict[str, Any], allowed: dict[str, set[str]], hits: list[Candidate]
) -> dict[str, set[str]]:
    graph: dict[str, list[tuple[str, str]]] = defaultdict(list)
    endpoints: dict[str, set[str]] = {}
    for edge in sorted(layer["joins"], key=lambda e: not e.get("is_default")):
        source = _endpoint(edge["source"], allowed)
        target = _endpoint(edge["target"], allowed)
        if not source or not target or len(edge["source"]) != len(edge["target"]):
            continue
        terms = [f"{a} = {b}" for a, b in zip(edge["source"], edge["target"], strict=True)]
        condition = " AND ".join(terms)
        if not edge.get("verified", False):
            condition += "（未確認）"
        endpoints[condition] = {
            source,
            target,
            *(object_match_key(ref) for ref in [*edge["source"], *edge["target"]]),
        }
        graph[source].append((target, condition))
        graph[target].append((source, condition))
    targets = list(dict.fromkeys(hit.table for hit in hits))
    selected: dict[str, None] = {}
    for i, start in enumerate(targets[:-1]):
        pending = set(targets[i + 1 :])
        queue = deque([start])
        parents: dict[str, tuple[str, str]] = {start: ("", "")}
        while pending and queue:
            node = queue.popleft()
            for neighbor, condition in graph[node]:
                if neighbor in parents:
                    continue
                parents[neighbor] = (node, condition)
                queue.append(neighbor)
                if neighbor in pending:
                    pending.remove(neighbor)
                    step = neighbor
                    while step != start:
                        step, term = parents[step]
                        selected[term] = None
    return {term: endpoints[term] for term in selected}


async def semantic_context(
    layer: dict[str, Any],
    allowed: dict[str, set[str]],
    *,
    full_scope: bool,
    question: str,
    client: OciGenAiClient,
    max_chars: int,
    top_k: int,
) -> str:
    if not question.strip() or not allowed:
        return RetrievedContext("", set(), {})
    rows = _visible_candidates(layer, allowed, include_qa=full_scope)
    examples = layer.get("qa_pairs", []) if full_scope else []
    # rerank には質問文だけを送る。SQL は採用した質問に対応するものだけを生成器に渡す。
    pairs = [
        Candidate("", p["question"], [p["question"]], p.get("embedding", []), str(index))
        for index, p in enumerate(examples)
    ]
    if layer.get("embedding_model") != get_settings().oci_genai_embedding_model:
        for candidate in [*rows, *pairs]:
            candidate.embedding = []
    if rows or pairs:
        [vector] = await client.embed([question], input_type="SEARCH_QUERY")
        rows, pairs = await asyncio.gather(
            _rank(question, vector, rows, client, top_k),
            _rank(question, vector, pairs, client, min(3, top_k)),
        )
    accepted = [
        examples[int(p.physical)]
        for p in pairs
        if p.score >= get_settings().nl2sql_ontology_qa_min_relevance_score
    ]
    lines: list[tuple[str, set[str]]] = []
    ranked_rows = [("表・列 " + row.text, {row.table, row.physical}) for row in rows]
    paths = _join_paths(layer, allowed, rows) if rows else {}
    if ranked_rows:
        first, refs = ranked_rows.pop(0)
        lines.append((first[:max_chars], refs))
    lines.extend(("結合 " + line, refs) for line, refs in paths.items())
    for pair in accepted:
        example = json.dumps({"question": pair["question"], "sql": pair["sql"]}, ensure_ascii=False)
        lines.append(("質問と SQL の例 " + example, set()))
    lines.extend(ranked_rows)
    remaining = max_chars
    selected: list[str] = []
    references: set[str] = set()
    for line, refs in lines:
        size = len(line) + bool(selected)
        if size <= remaining:
            selected.append(line)
            references.update(refs)
            remaining -= size
    instructions = layer.get("business_text", "") if full_scope else ""
    # 字数枠は検索する資料にだけ適用する。指示を途中で切り、条件や例外の意味を変えない。
    if instructions or accepted:
        steps = []
        if instructions:
            steps.append(
                "## Step 1: 許可された表・列の範囲で個別の指示を SQL 生成の制約として適用する"
                + "\n"
                + instructions
            )
        steps.append(
            f"## Step {len(steps) + 1}: 質問に必要な資料を参照する\n"
            "質問と SQL の例は類似した問いの参考例です。例の WHERE 条件、"
            "結合、集計、件数制限は、今回の質問や個別の指示でも必要な場合だけ使います。"
        )
        selected = [*steps, *selected]
    return RetrievedContext(
        "\n".join(selected),
        references,
        {r.physical: r.score for r in rows if r.physical in references},
    )


def published_semantic_context(
    layer: dict[str, Any],
    allowed: dict[str, set[str]],
    *,
    full_scope: bool,
    question: str,
) -> str:
    settings = get_settings()
    action = semantic_context(
        layer,
        allowed,
        full_scope=full_scope,
        question=question,
        client=OciGenAiClient(settings=settings),
        max_chars=settings.nl2sql_ontology_context_max_chars,
        top_k=settings.nl2sql_ontology_retrieval_top_k,
    )
    return _run_sync(action)


def _run_sync[T](action: Coroutine[Any, Any, T]) -> T:
    try:
        asyncio.get_running_loop()
    except RuntimeError:
        return asyncio.run(action)
    with ThreadPoolExecutor(max_workers=1) as pool:
        return pool.submit(copy_context().run, asyncio.run, action).result()


def embed_public_layer(layer: SemanticLayer) -> None:
    settings = get_settings()
    if not settings.oci_compartment_id or not settings.oci_genai_embedding_model:
        return
    client = OciGenAiClient(settings=settings)
    embed_layer(layer, lambda texts: _run_sync(client.embed(texts, input_type="SEARCH_DOCUMENT")))
    layer.embedding_model = settings.oci_genai_embedding_model
