"""公開済みの Wiki をプロファイルまたは KB の範囲で手動検索し、原文と照合する。"""

import asyncio
from collections import Counter
from collections.abc import Awaitable, Callable, Mapping, Sequence
from contextlib import AbstractContextManager
from dataclasses import dataclass

from fastapi import HTTPException
from pr_backend_core.observability.tracing import SpanDisplay, observed_span

from app.clients.oci_genai import OciGenAiClient
from app.clients.oracle import OracleClient
from app.clients.wiki_graph_index import section_id
from app.clients.wiki_graph_store import WikiGraphStore
from app.clients.wiki_store import WikiStore
from app.config import Settings, get_settings
from app.rag.file_review import scoped_filters
from app.rag.request_context import current_audit_request_context
from app.rag.search_answer_profile_config import resolve_search_answer_profile_settings
from app.rag.span_display import ANSWER_STEP_KIND
from app.rag.stored_answer import stored_citation
from app.rag.wiki_models import SameOriginals, WikiPage
from app.schemas.file_scope import FileCount
from app.schemas.knowledge_base import KnowledgeBaseRef
from app.schemas.search import RetrievedChunk
from app.schemas.wiki_graph import WikiOriginal, WikiSearchHit, WikiSearchHits, WikiSourceRef


def _stage(name: str) -> AbstractContextManager[object]:
    """Wiki 検索の段を、回答の工程と同じ span で記録する（処理の経過に出す。#6247）。

    名前は ``span_display.ANSWER_STEP_DISPLAY_NAMES`` に登録する。同じ仕事は回答の Wiki の経路
    （``wiki_retrieval``）・RAG 検索と同じ名前にする。
    """
    return observed_span(
        "rag.engine.stage",
        attributes={"pr.stage": name},
        display=SpanDisplay(kind=ANSWER_STEP_KIND, params={"name": name}),
    )


def _file_counts(hits: Mapping[str, WikiSearchHit]) -> dict[str, FileCount]:
    counts = Counter(hit.document_id for hit in hits.values())
    names = {hit.document_id: hit.document_name for hit in hits.values()}
    return {key: FileCount(id=key, name=names[key], count=count) for key, count in counts.items()}


@dataclass
class WikiExplorer:
    oracle: OracleClient
    knowledge_bases: list[KnowledgeBaseRef]
    settings: Settings
    # 検索・回答プロファイルの範囲のとき、その ID（実行履歴に残す。#6128）。KB の範囲は None。
    profile_id: str | None = None

    @classmethod
    async def for_profile(
        cls, oracle: OracleClient, profile_id: str, kb: str | None = None
    ) -> "WikiExplorer":
        access = current_audit_request_context()
        if (
            access.allowed_search_answer_profile_ids is not None
            and profile_id not in access.allowed_search_answer_profile_ids
        ):
            raise HTTPException(404, "検索・回答プロファイルが見つかりません。")
        profile = await oracle.get_search_answer_profile(profile_id)
        if not profile or profile.status != "ACTIVE":
            raise HTTPException(404, "検索・回答プロファイルが見つかりません。")
        allowed = access.allowed_knowledge_base_ids
        scope = [
            KnowledgeBaseRef(id=item.id, name=item.name)
            for item in profile.knowledge_bases
            if item.status == "ACTIVE"
            and (allowed is None or item.id in allowed)
            and (kb is None or kb == item.id)
        ]
        if kb and not scope:
            raise HTTPException(404, "対象が見つかりません。")
        settings, _ = resolve_search_answer_profile_settings(
            get_settings(), profile.config, apply_answer_model=False
        )
        return cls(oracle, scope, settings, profile_id)

    @property
    def ids(self) -> str:
        if not self.knowledge_bases:
            raise HTTPException(409, "この範囲で検索できるナレッジベースがありません。")
        return ",".join(item.id for item in self.knowledge_bases)

    @property
    def graph(self) -> WikiGraphStore:
        return WikiGraphStore(self.oracle)

    async def _candidates(
        self, question: str, filters: Mapping[str, str], embed: Callable[[], Awaitable[list[float]]]
    ) -> tuple[dict[str, WikiSearchHit], bool]:
        """意味とキーワードのそれぞれの順位を付けた当たりと、どちらかが候補の上限で切れたか。"""
        ids = self.ids
        hits: dict[str, WikiSearchHit] = {}
        depth = self.settings.rag_retrieval_query_limit
        with _stage("Wiki: キーワードの検索"):
            keywords = await self.graph.search(
                ids, question, offset=0, limit=depth, filters=dict(filters)
            )
        # レシピだけが違う同じ原文は 1 件にまとめる（#7857）。
        same = SameOriginals()
        for rank, item in enumerate(keywords["items"], 1):
            same.retained(
                unit_id=item["id"],
                document_id=item["document_id"],
                chunk_set_id=item["chunk_set_id"],
                source_hash=item["source_hash"],
            )
            hits[item["id"]] = WikiSearchHit(**item, keyword_rank=rank)
        cut = keywords["total"] > depth
        store = WikiStore(self.oracle)
        with _stage("Wiki: 目録の読み込み"):
            scope = await store.resolve({**filters, "knowledge_base_id": ids})
        if scope.sources:
            vector = await embed()
            with _stage("Wiki: 案内の候補の検索"):
                pages = await store.pages(
                    scope,
                    query_vector=vector,
                    min_similarity=self.settings.rag_min_similarity,
                    limit=depth,
                )
            # 意味の検索は総数を数えないので、上限まで返ったら切れたとみなす。
            cut = cut or len(pages) >= depth
            names = {row["document_id"]: row["title"] for row in scope.catalog}
            # 残す版を順位で変えない（キーワードの検索と同じ版の順。図の隣の単位と版がそろう）。
            for page in sorted(pages, key=lambda page: page.unit.chunk_set_id):
                same.of(page.unit)
            units = {page.unit.unit_id: page.unit for page in pages}
            rank = 0
            for page in pages:
                retained = same.of(page.unit)
                unit = units.get(retained, page.unit)
                hit = hits.setdefault(
                    retained,
                    WikiSearchHit(
                        id=unit.unit_id,
                        label=unit.title,
                        document_id=unit.document_id,
                        document_name=names[unit.document_id],
                    ),
                )
                if hit.vector_rank is None:
                    rank += 1
                    hit.vector_rank = rank
        return hits, cut

    async def search(
        self,
        question: str,
        offset: int,
        limit: int,
        *,
        filters: dict[str, str] | None = None,
        documents: Sequence[str] = (),
    ) -> WikiSearchHits:
        """意味（ベクトル）とキーワードの順位を融合する（検索方法は選ばせない。#6127）。

        `documents` があれば、そのファイルだけを探し直す（#7187）。候補のファイルは、選んでいない
        ものも返す。
        """
        ids = self.ids
        depth = self.settings.rag_retrieval_query_limit
        vector: list[float] | None = None
        embedding = asyncio.Lock()

        async def embed() -> list[float]:
            nonlocal vector
            async with embedding:
                if vector is None:
                    with _stage("Wiki: 質問のベクトル化"):
                        client = OciGenAiClient(self.settings)
                        vector = (await client.embed([question], input_type="SEARCH_QUERY"))[0]
            return vector

        base = filters or {}
        if documents:
            narrowed = scoped_filters(base, list(documents), [])
            (hits, cut), (everywhere, _) = await asyncio.gather(
                self._candidates(question, narrowed, embed),
                self._candidates(question, base, embed),
            )
            # 件数は選ぶ前の当たりで数え、選択で変えない。
            files = {**_file_counts(hits), **_file_counts(everywhere)}
        else:
            hits, cut = await self._candidates(question, base, embed)
            files = _file_counts(hits)
        weights = self.settings.rag_rrf_method_ratio
        k = self.settings.rag_rrf_k

        def score(item: WikiSearchHit) -> float:
            return sum(
                weight / (k + rank)
                for weight, rank in zip(weights, (item.vector_rank, item.keyword_rank), strict=True)
                if rank is not None
            )

        with _stage("検索結果の統合（RRF）"):
            ranked = sorted(
                hits.values(), key=lambda hit: (-score(hit), hit.vector_rank or depth + 1, hit.id)
            )
        ordered = ranked[offset : offset + limit]
        if ordered:
            with _stage("Wiki: 要約と関係の読み込み"):
                memberships, summaries = await asyncio.gather(
                    self.oracle.knowledge_base_ids_by_retrieved_document(
                        list(dict.fromkeys(hit.document_id for hit in ordered)),
                        [kb.id for kb in self.knowledge_bases],
                    ),
                    self.graph.hit_summaries(ids, [hit.id for hit in ordered]),
                )
            for hit in ordered:
                hit.knowledge_base_ids = sorted(memberships.get(hit.document_id, set()))
                summary = summaries.get(hit.id)
                if summary is not None:
                    hit.excerpt = str(summary.get("excerpt") or "")
                    hit.relation_count = int(summary.get("relation_count") or 0)
        return WikiSearchHits(
            items=ordered,
            total=len(ranked),
            offset=offset,
            hit_ids=[hit.id for hit in ranked],
            files=list(files.values()),
            candidate_limit=depth if cut else None,
        )

    async def original(self, unit_id: str) -> WikiOriginal:
        row = (await self.graph.pages_by_unit(self.ids, [unit_id])).get(unit_id)
        if row is None:
            raise HTTPException(404, "原文が見つかりません。")
        page: WikiPage = row["page"]
        chunks = await self._originals([page], {})
        return WikiOriginal(
            id=unit_id,
            parent_id=section_id(page.unit.document_id, page.unit.section_path)
            if page.unit.section_path
            else None,
            label=page.unit.title,
            document_id=page.unit.document_id,
            document_name=row["document_name"],
            path=page.unit.section_path,
            chunks=[stored_citation(chunk) for chunk in chunks],
            context=page.navigation.context,
            possible_questions=page.navigation.possible_questions,
            unresolved=page.navigation.unresolved,
        )

    async def selected(
        self, refs: Sequence[WikiSourceRef], filters: Mapping[str, str] | None = None
    ) -> list[RetrievedChunk]:
        rows = await self.graph.pages_by_unit(self.ids, [ref.unit_id for ref in refs])
        pages = []
        for ref in refs:
            row = rows.get(ref.unit_id)
            if row is None or row["page"].unit.source_hash != ref.source_hash:
                raise HTTPException(
                    409,
                    "選択した原文が更新されたか、閲覧できなくなりました。"
                    "Wiki 検索で選び直してください。",
                )
            pages.append(row["page"])
        return await self._originals(pages, filters or {})

    async def _originals(
        self, pages: Sequence[WikiPage], filters: Mapping[str, str]
    ) -> list[RetrievedChunk]:
        ids = self.ids
        if requested := filters.get("knowledge_base_id"):
            permitted = set(ids.split(",")) & set(requested.split(","))
            if not permitted:
                raise HTTPException(409, "選択した原文を現在の検索範囲で確認できません。")
            ids = ",".join(sorted(permitted))
        chunks = await WikiStore(self.oracle).read_sources(
            pages, {**filters, "knowledge_base_id": ids}
        )
        if {c.chunk_id for c in chunks} != {sid for p in pages for sid in p.unit.source_chunk_ids}:
            raise HTTPException(
                409, "選択した原文を確認できません。Wiki 検索で選び直してください。"
            )
        return chunks
