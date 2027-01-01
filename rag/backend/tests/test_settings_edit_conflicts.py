"""RAG の設定の画面は、読んだ後に変わった内容を黙って上書きしない（D-7584・#7588）。"""

from collections.abc import Callable, Iterator
from pathlib import Path
from typing import Any

import httpx
import pytest

from app.api.routes import search_answer_profile_knowledge as knowledge_route
from app.api.routes import settings as settings_routes
from app.config import get_settings
from app.main import app
from tests.search_answer_profile_support import FakeKnowledgeOracle
from tests.support import AsgiTestClient
from tests.test_answer_prompts import CUSTOM_ROLE, ROLE_KEY, FakePromptOracle

client = AsgiTestClient(app)
SETTINGS = "/api/settings"
PROMPTS = f"{SETTINGS}/answer-prompts"
TERMS = "/api/search-answer-profiles/bv-1/runtime-knowledge"


@pytest.fixture(autouse=True)
def _files(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, available_external_parser: None
) -> Iterator[None]:
    monkeypatch.setenv("RAG_SECTION_RULES_FILE", str(tmp_path / "section-rules.json"))
    # 保存は process で 1 つの設定を書き換える。次のテストへ残さない（順序に依らない）。
    settings = get_settings()
    before = dict(settings.__dict__)
    yield
    settings.__dict__.clear()
    settings.__dict__.update(before)


def _read(path: str) -> dict[str, Any]:
    data: dict[str, Any] = client.get(f"{SETTINGS}/{path}").json()["data"]
    return data


def _own(data: dict[str, Any]) -> str:
    return str(data["etag"])


def _connection(data: dict[str, Any]) -> str:
    return str(next(item for item in data["connections"] if item["backend"] == "dots_ocr")["etag"])


@pytest.mark.parametrize(
    ("path", "version", "theirs", "mine"),
    [
        ("answering", _own, {"neighbor_child_count": 5}, {"rerank_enabled": False}),
        ("pipeline", _own, {"auto_index_after_chunk_enabled": False}, None),
        (
            "chunking",
            _own,
            {"strategy": "recursive_character", "chunk_size": 1200},
            {"strategy": "recursive_character", "chunk_size": 1300},
        ),
        (
            "file-type-defaults",
            _own,
            {"entries": {"json": {"parser_adapter_backend": "xml_tree_json"}}},
            {"entries": {}},
        ),
        ("section-rules", _own, {"mode": "legal", "rules": []}, {"mode": "custom", "rules": []}),
        ("parser-adapters", _own, {"xml_tree_json_enabled": True}, None),
        (
            "parser-adapters",
            lambda data: str(data["post_parse_etag"]),
            {"vision_concurrency": 6},
            {"vision_enabled": False},
        ),
        (
            "parser-adapters",
            _connection,
            {"connections": [{"backend": "dots_ocr", "model": "model-a"}]},
            {"connections": [{"backend": "dots_ocr", "model": "model-b"}]},
        ),
    ],
    ids=[
        "answering",
        "pipeline",
        "chunking",
        "file-type-defaults",
        "section-rules",
        "parser-engine",
        "post-parse",
        "connection",
    ],
)
def test_setting_changed_after_reading_is_not_overwritten(
    path: str,
    version: Callable[[dict[str, Any]], str],
    theirs: dict[str, object],
    mine: dict[str, object] | None,
) -> None:
    def save(body: dict[str, object], etag: str | None) -> httpx.Response:
        headers = {"If-Match": etag} if etag else {}
        return client.patch(f"{SETTINGS}/{path}", json=body, headers=headers)

    mine = mine or {key: not value for key, value in theirs.items() if isinstance(value, bool)}
    opened = version(_read(path))

    assert save(theirs, None).status_code == 428
    assert version(_read(path)) == opened
    assert save(theirs, opened).status_code == 200
    saved = _read(path)
    assert version(saved) != opened

    refused = save(mine, opened)
    assert (refused.status_code, refused.json()["error_code"]) == (409, "EDIT_CONFLICT")
    assert _read(path) == saved
    # 読み直した版なら保存できる。
    assert save(mine, version(saved)).status_code == 200


def test_sections_of_the_parser_screen_do_not_conflict_with_each_other() -> None:
    """同じ画面の別の区画の保存では、開いている編集を断らない。"""
    opened = _read("parser-adapters")
    post_parse = client.patch(
        f"{SETTINGS}/parser-adapters",
        json={"vision_concurrency": 6},
        headers={"If-Match": opened["post_parse_etag"]},
    )
    connection = client.patch(
        f"{SETTINGS}/parser-adapters",
        json={"connections": [{"backend": "dots_ocr", "model": "model-a"}]},
        headers={"If-Match": _connection(opened)},
    )
    engine = client.patch(
        f"{SETTINGS}/parser-adapters",
        json={"xml_tree_json_enabled": True},
        headers={"If-Match": opened["etag"]},
    )
    assert [post_parse.status_code, connection.status_code, engine.status_code] == [200, 200, 200]


def test_single_answering_switch_neither_needs_nor_changes_the_version() -> None:
    """「登録した用語を回答に使う」は 1 つの値だけの別の画面。互いに断らない。"""
    opened = _read("answering")["etag"]
    switched = client.patch(f"{SETTINGS}/answering", json={"runtime_terms_answer_enabled": True})
    assert switched.status_code == 200
    assert _read("answering")["etag"] == opened


def test_prompt_changed_after_reading_is_neither_overwritten_nor_reset(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake = FakePromptOracle()
    monkeypatch.setattr(settings_routes, "OracleClient", lambda: fake)

    def etag(key: str) -> str:
        prompts = client.get(PROMPTS).json()["data"]["prompts"]
        return str(next(item["etag"] for item in prompts if item["key"] == key))

    opened = etag(ROLE_KEY)
    path = f"{PROMPTS}/{ROLE_KEY}"
    assert client.put(path, json={"content": CUSTOM_ROLE}).status_code == 428
    assert client.delete(path).status_code == 428
    headers = {"If-Match": opened}
    assert client.put(path, json={"content": CUSTOM_ROLE}, headers=headers).status_code == 200

    mine = client.put(path, json={"content": "## Step 1: 別の内容"}, headers=headers)
    reset = client.delete(path, headers=headers)
    assert [mine.json()["error_code"], reset.json()["error_code"]] == ["EDIT_CONFLICT"] * 2
    assert fake.saved[ROLE_KEY]["content"] == CUSTOM_ROLE
    assert client.delete(path, headers={"If-Match": etag(ROLE_KEY)}).status_code == 200
    # ほかのプロンプトの保存では、版は変わらない。
    assert etag(ROLE_KEY) == opened


def test_term_changed_or_removed_after_opening_is_not_overwritten(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake = FakeKnowledgeOracle()
    monkeypatch.setattr(knowledge_route, "OracleClient", lambda: fake)

    def edit(body: dict[str, object], etag: str | None = None) -> httpx.Response:
        headers = {"If-Match": etag} if etag else {}
        return client.post(f"{TERMS}/edit", json=body, headers=headers)

    def terms() -> list[dict[str, Any]]:
        data: list[dict[str, Any]] = client.get(TERMS).json()["data"]["terms"]
        return data

    # 新しい用語は、比べる版が無い。
    assert edit({"name": "用語 A", "content": "説明 1"}).status_code == 200
    opened = terms()[0]["etag"]
    change = {"selected": "用語 A", "name": "用語 A"}
    assert edit({**change, "content": "説明 2"}).status_code == 428
    assert edit({**change, "content": "説明 2"}, opened).status_code == 200
    # 別の用語の追加では、開いている用語の版は変わらない。
    latest = terms()[0]["etag"]
    assert edit({"name": "用語 B"}).status_code == 200
    assert next(term for term in terms() if term["term"] == "用語 A")["etag"] == latest

    before = terms()
    assert edit({**change, "content": "説明 3"}, opened).json()["error_code"] == "EDIT_CONFLICT"
    assert edit({"selected": "用語 A", "delete": True}, opened).status_code == 409
    assert terms() == before
    assert edit({"selected": "用語 A", "delete": True}, latest).status_code == 200
    # 先に削除された用語を保存しても、作り直さない。
    assert edit({**change, "content": "説明 3"}, latest).status_code == 404
    assert [term["term"] for term in terms()] == ["用語 B"]
