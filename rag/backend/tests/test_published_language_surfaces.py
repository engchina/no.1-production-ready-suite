"""公開した言語資源が、回答・取込の外の画面と Wiki の構築にも届く(#7098。D-2181)。"""

import asyncio
from collections.abc import Iterator
from typing import Any

import pytest
from rag_parser_core.language import bind_pack, builtin_pack, current_pack, resolve

import app.clients.oracle as oracle_module
from app.api.errors import DatabaseUnavailableError
from app.api.routes import feedback as feedback_route
from app.api.routes import settings as settings_route
from app.api.routes import source_previews as previews_route
from app.api.routes import wiki_graph as wiki_graph_route
from app.api.routes import wiki_search as wiki_search_route
from app.clients.wiki_graph_store import WikiGraphStore
from app.config import get_settings
from app.main import app
from app.rag import published_language_runtime, section_map_service
from app.rag.reference_grammar import current_grammar
from app.rag.wiki_explorer import WikiExplorer
from app.schemas.knowledge_base import KnowledgeBaseRef
from app.services import source_reader
from tests import test_wiki_graph_api as graph
from tests.language_release_api_support import install_published_language
from tests.latest_version_client import LatestVersionClient
from tests.test_feedback_api import FakeFeedbackClient

client = LatestVersionClient(app)

# 文書名の照合で無視する記号に、組み込みに無い記号を足した言語資源。
IGNORE_STAR = {
    "symbols": {
        "title_ignored_chars": [*builtin_pack().words("symbols", "title_ignored_chars"), "☆"]
    }
}
RELATIONS = f"/units/{graph.U['a1']}/relations"


@pytest.fixture
def star_reference(monkeypatch: pytest.MonkeyPatch) -> None:
    """文書 B の名前に ☆ を入れる。☆ を無視したときだけ、参照の名前に当たる。"""
    monkeypatch.setitem(graph.DOC_NAMES, "doc-b", "synthetic☆b.pdf")
    monkeypatch.setattr(graph, "REFERENCES", [(graph.U["a1"], "synthetic-b", "付録", "exception")])


def _cross_document(items: list[dict[str, Any]]) -> list[bool]:
    return [item["unit"] is not None for item in items if item["scope"] == "cross_document"]


class _VisibleOracle(graph.FakeOracle):
    async def knowledge_base_is_visible(self, kb: str) -> bool:
        return True


def test_wiki_graph_matches_document_names_with_published_language(
    monkeypatch: pytest.MonkeyPatch, star_reference: None
) -> None:
    monkeypatch.setattr(wiki_graph_route, "OracleClient", _VisibleOracle)
    path = f"/api/knowledge-bases/{graph.KB}/wiki/graph{RELATIONS}"
    before = client.get(path)
    assert before.status_code == 200, before.text
    assert _cross_document(before.json()["data"]["items"]) == [False]

    install_published_language(monkeypatch, IGNORE_STAR)
    assert _cross_document(client.get(path).json()["data"]["items"]) == [True]


@pytest.fixture
def explorer_scope() -> Iterator[None]:
    async def scope() -> WikiExplorer:
        oracle: Any = graph.FakeOracle()
        return WikiExplorer(oracle, [KnowledgeBaseRef(id=graph.KB, name="合成")], get_settings())

    scopes = (wiki_search_route.kb_scope, wiki_search_route.profile_scope)
    app.dependency_overrides.update(dict.fromkeys(scopes, scope))
    yield
    for item in scopes:
        app.dependency_overrides.pop(item, None)


@pytest.mark.parametrize(
    "prefix", ["/api/knowledge-bases/kb-a/wiki/explore", "/api/wiki-search/profiles/bv-1"]
)
def test_wiki_explorer_matches_document_names_with_published_language(
    monkeypatch: pytest.MonkeyPatch, star_reference: None, explorer_scope: None, prefix: str
) -> None:
    install_published_language(monkeypatch, IGNORE_STAR)
    response = client.get(f"{prefix}{RELATIONS}")
    assert response.status_code == 200, response.text
    assert _cross_document(response.json()["data"]["items"]) == [True]


async def test_wiki_scope_is_not_reused_after_language_is_published(star_reference: None) -> None:
    """文書名の別名は言語資源で変わる。DB の版が同じでも、公開の前に作った別名を返さない。"""
    oracle: Any = graph.FakeOracle()
    store = WikiGraphStore(oracle)

    async def cross() -> list[bool]:
        found = await store.relations(graph.KB, graph.U["a1"], 0, 25)
        return _cross_document(found["items"])

    assert await cross() == [False]
    with bind_pack(resolve(builtin_pack(), IGNORE_STAR)):
        assert await cross() == [True]
    assert await cross() == [False]


async def test_incoming_wiki_relations_do_not_depend_on_the_language_at_build(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """公開で比較形が変わっても、構築し直さずに入る向きの関連と件数が出る向きとそろう。"""
    monkeypatch.setattr(graph, "REFERENCES", [(graph.U["b1"], "synthetic☆a", "第 1 章", "warning")])
    oracle: Any = graph.FakeOracle()
    store = WikiGraphStore(oracle)
    target, source = graph.U["a3"], graph.U["b1"]

    async def cross(unit: str) -> list[tuple[str, bool]]:
        items = (await store.relations(graph.KB, unit, 0, 25))["items"]
        return [
            (item["direction"], item["unit"] is not None)
            for item in items
            if item["scope"] == "cross_document"
        ]

    assert (await cross(source), await cross(target)) == ([("outgoing", False)], [])
    before = (await store.hit_summaries(graph.KB, [target]))[target]["relation_count"]
    with bind_pack(resolve(builtin_pack(), IGNORE_STAR)):
        assert await cross(source) == [("outgoing", True)]
        assert await cross(target) == [("incoming", True)]
        after = (await store.hit_summaries(graph.KB, [target]))[target]["relation_count"]
    assert after == before + 1


def test_source_preview_reads_references_with_published_language(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    install_published_language(monkeypatch, {"references": {"previous_words": ["合成の先"]}})
    seen: list[bool] = []

    async def read(*_args: object, **_kwargs: object) -> dict[str, object]:
        seen.append(current_grammar().previous_paragraph.search("合成の先項") is not None)
        return {}

    async def no_user(*_args: object) -> None:
        return None

    async def target(*_args: object) -> tuple[None, None]:
        return None, None

    class Claims:
        document_id = chunk_id = chunk_set_id = "synthetic"

    monkeypatch.setattr(source_reader, "read_source_context", read)
    monkeypatch.setattr(source_reader, "read_original_context", read)
    monkeypatch.setattr(previews_route, "_claims", lambda _token: Claims())
    monkeypatch.setattr(previews_route, "_enter", no_user)
    monkeypatch.setattr(previews_route, "_readable_target", target)
    for view in ("reader", "source-map"):
        response = client.get(f"/api/source-previews/synthetic/content?view={view}")
        assert response.status_code == 200, response.text
    assert seen == [True, True]


def test_section_rule_presets_use_published_language(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Any
) -> None:
    """プリセットの表示と、保存の後の章節の対応の作り直しが、公開版の章の単位を使う。"""
    monkeypatch.setenv("RAG_SECTION_RULES_FILE", str(tmp_path / "section-rules.json"))
    install_published_language(monkeypatch, {"numbers": {"chapter_units": ["合成章"]}})
    rebuilt: list[tuple[str, ...]] = []

    async def refresh(**_kwargs: object) -> int:
        rebuilt.append(current_pack().words("numbers", "chapter_units"))
        return 0

    def schedule(*, reason: str) -> None:
        asyncio.get_running_loop().create_task(section_map_service._refresh_all(reason))

    monkeypatch.setattr(section_map_service, "refresh_all_section_maps", refresh)
    monkeypatch.setattr(settings_route, "schedule_refresh_all_section_maps", schedule)
    path = "/api/settings/section-rules"
    for response in (client.get(path), client.patch(path, json={"mode": "legal", "rules": []})):
        assert response.status_code == 200, response.text
        assert "合成章" in [rule["name"] for rule in response.json()["data"]["presets"]["legal"]]
    assert rebuilt == [("合成章",)]


def test_feedback_search_splits_words_with_published_language(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    queries: list[str | None] = []

    class Client(FakeFeedbackClient):
        async def list_feedback_dashboard_rows(self, **kwargs: Any) -> Any:
            queries.append(oracle_module._oracle_text_query(kwargs["search_query"]))
            return self.dashboard

    monkeypatch.setattr(feedback_route, "OracleClient", Client)
    path = "/api/feedback?q=alpha%20synthetic"
    assert client.get(path).status_code == 200
    words = [*builtin_pack().words("search_terms", "stopwords"), "synthetic"]
    install_published_language(monkeypatch, {"search_terms": {"stopwords": words}})
    assert client.get(path).status_code == 200
    before, after = queries
    assert before is not None and "synthetic" in before
    assert after is not None and "alpha" in after and "synthetic" not in after


def test_unreachable_database_keeps_the_error_code_of_the_screen(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    """公開版の読み取りが先に失敗しても、画面が見分ける 503 のまま返す(#4217)。"""

    async def unreachable() -> None:
        raise ConnectionRefusedError("synthetic")

    monkeypatch.setattr(published_language_runtime, "initialized_current_release", unreachable)
    response = client.get(f"/api/knowledge-bases/{graph.KB}/wiki/graph?offset=0&limit=25")
    assert response.status_code == 503, response.text
    assert response.json()["error_code"] == DatabaseUnavailableError.code
    assert "published_language_read_failed" in caplog.messages
