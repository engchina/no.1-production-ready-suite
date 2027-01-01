"""言語資源の下書き・不変な公開版・CAS・検証・試行の API 契約。"""

from __future__ import annotations

import json
from typing import Any

import pytest
from rag_parser_core.language import FIELD_SPECS, builtin_pack, current_pack, resolve

from app.api.routes import language_pack, search_answer_profiles
from app.clients.oracle import OracleClient
from app.main import app
from app.rag.search_answer_profile_config import PROFILE_LANGUAGE_PACK_SECTIONS
from app.schemas.language_pack_release import LanguagePackRelease
from tests.frontend_i18n_support import frontend_i18n_text
from tests.language_release_api_support import FakeReleaseStore
from tests.security_support import enable_production_auth, login
from tests.support import AsgiTestClient

client = AsgiTestClient(app)


@pytest.fixture(autouse=True)
def release_store(monkeypatch: pytest.MonkeyPatch) -> FakeReleaseStore:
    store = FakeReleaseStore()

    async def initialized() -> FakeReleaseStore:
        return store

    async def count(_self: OracleClient, **_kwargs: Any) -> int:
        return 0

    monkeypatch.setattr(language_pack, "release_store", initialized)
    monkeypatch.setattr(OracleClient, "count_documents", count)
    return store


def test_get_returns_complete_published_snapshot() -> None:
    data = client.get("/api/settings/language-pack").json()["data"]
    assert data["effective"] == data["builtin"]
    assert data["hash"] == builtin_pack().hash
    assert data["current_release"]["effective"] == builtin_pack().to_dict()
    assert data["current_release"]["version"] == 1


def test_profile_editor_reads_only_the_overridable_values_with_its_own_permission(
    monkeypatch: pytest.MonkeyPatch, release_store: FakeReleaseStore
) -> None:
    """プロファイルの画面の権限だけで、上書きできる項目の継承する値だけを読める（#7637）。"""
    builtin = builtin_pack()
    published = resolve(
        builtin,
        {
            "answer_labels": {
                "insufficient_evidence_summary": "全体に残った前置き。",
                "abstention_guidance": "全体の案内。",
            }
        },
    )
    current = release_store.snapshot.current.model_copy(
        update={
            "effective": published.to_dict(),
            "hash": published.hash,
            "ingest_hash": published.ingest_hash,
        }
    )

    async def initialized() -> LanguagePackRelease:
        return current

    monkeypatch.setattr(search_answer_profiles, "initialized_current_release", initialized)
    auth = enable_production_auth(monkeypatch)
    auth.user_with_permissions("profile_editor", ["menu.search_answer_profiles"])
    auth.user_with_permissions("chat_user", ["menu.chat"])
    path = "/api/search-answer-profiles/inherited-language-pack"

    headers = login(client, "profile_editor")
    response = client.get(path, headers=headers)
    assert response.status_code == 200, response.text
    data = response.json()["data"]
    # 公開の版・文書の件数・取込の項目は返さない。
    assert set(data) == {"fields", "values"}
    keys = {(field["section"], field["key"]) for field in data["fields"]}
    assert keys == {
        (spec.section, spec.key)
        for spec in FIELD_SPECS
        if not spec.ingest and spec.section in PROFILE_LANGUAGE_PACK_SECTIONS
    }
    assert keys == {(section, key) for section, items in data["values"].items() for key in items}
    # 全体の値を継承し、プロファイルだけの項目は組み込みの値にする（#5463）。
    labels = data["values"]["answer_labels"]
    assert labels["abstention_guidance"] == "全体の案内。"
    assert labels["insufficient_evidence_summary"] == builtin.value(
        "answer_labels", "insufficient_evidence_summary"
    )
    # 言語資源の設定の権限は広げない。
    for settings_path in ("", "/draft", "/releases"):
        denied = client.get("/api/settings/language-pack" + settings_path, headers=headers)
        assert denied.status_code == 403, settings_path

    assert client.get(path, headers=login(client, "chat_user")).status_code == 403

    # プロファイルの管理の権限にも、言語資源の設定を見せない（#7643）。
    auth.user_with_permissions("profile_manager", ["rag.search_answer_profiles.manage"])
    manager = login(client, "profile_manager")
    assert client.get(path, headers=manager).status_code == 200
    assert client.get("/api/settings/language-pack", headers=manager).status_code == 403


def test_paragraph_editor_metadata_preserves_multiline_values_and_published_pack() -> None:
    before = client.get("/api/settings/language-pack").json()["data"]
    fields = {(item["section"], item["key"]): item for item in before["fields"]}
    assert fields["answer_labels", "insufficient_evidence_summary"]["multiline"] is True
    assert fields["answer_labels", "empty_search_guidance"]["multiline"] is True
    assert fields["answer_labels", "applications_section"]["multiline"] is False
    assert fields["labels", "field_id"]["multiline"] is False
    assert all(item["kind"] == "text" for item in fields.values() if item["multiline"])
    body = "合成の前置き。\n合成の末尾の案内。"
    response = client.put(
        "/api/settings/language-pack/draft",
        json={
            "overrides": {"answer_labels": {"deadline_summary": body}},
            "expected_revision": 1,
        },
    )
    assert response.status_code == 200
    assert response.json()["data"]["draft_effective"]["answer_labels"]["deadline_summary"] == body
    assert client.get("/api/settings/language-pack").json()["data"] == before


@pytest.mark.parametrize("key", ["insufficient_evidence_summary", "empty_search_guidance"])
def test_empty_evidence_reply_is_not_saved_globally(key: str) -> None:
    """根拠がないときの固定返信は検索・回答プロファイルだけで設定する(#5463)。全体では保存させない。"""
    response = client.put(
        "/api/settings/language-pack/draft",
        json={
            "overrides": {"answer_labels": {key: "合成の全体の固定文。"}},
            "expected_revision": 1,
        },
    )
    assert response.status_code == 422
    assert f"answer_labels.{key}" in str(response.json())
    state = client.get("/api/settings/language-pack/draft").json()["data"]
    assert state["draft_revision"] == 1


def test_added_builtin_stopwords_come_back_with_reset_to_default() -> None:
    """同梱に足した止め語(#4784)は保存済みの値を書き換えず、「既定に戻す」(組み込みとの差なし)で入る。"""
    added = {"as", "into", "through", "whom", "whose", "なぜ", "どうして", "いかが"}
    builtin = client.get("/api/settings/language-pack").json()["data"]["builtin"]
    assert added <= set(builtin["search_terms"]["stopwords"])
    before = [w for w in builtin["search_terms"]["stopwords"] if w not in added]
    saved = client.put(
        "/api/settings/language-pack/draft",
        json={"overrides": {"search_terms": {"stopwords": before}}, "expected_revision": 1},
    ).json()["data"]
    assert not added & set(saved["draft_effective"]["search_terms"]["stopwords"])
    reset = client.put(
        "/api/settings/language-pack/draft", json={"overrides": {}, "expected_revision": 2}
    ).json()["data"]
    assert added <= set(reset["draft_effective"]["search_terms"]["stopwords"])


def test_draft_comparison_is_read_only_and_bound_to_both_revisions() -> None:
    saved = client.put(
        "/api/settings/language-pack/draft",
        json={
            "overrides": {"entity_cues": {"alias_column_words": ["合成の語"]}},
            "expected_revision": 1,
        },
    )
    assert saved.status_code == 200
    url = "/api/settings/language-pack/draft/comparison"
    query = {"expected_revision": 2, "expected_current_id": "synthetic-1"}
    comparison = client.get(url, params=query)
    assert comparison.status_code == 200
    assert comparison.json()["data"]["affected_stages"] == ["INDEX"]
    assert comparison.json()["data"]["after_id"] == "draft:2"
    assert (
        client.get("/api/settings/language-pack").json()["data"]["current_release"]["version"] == 1
    )
    for wrong in ({**query, "expected_revision": 1}, {**query, "expected_current_id": "previous"}):
        assert client.get(url, params=wrong).status_code == 409


def test_draft_publish_restore_cas_and_paginated_immutable_releases() -> None:
    before = client.get("/api/settings/language-pack").json()["data"]
    saved = client.put(
        "/api/settings/language-pack/draft",
        json={
            "overrides": {"numbers": {"article_units": ["条", " 款 ", "款"]}},
            "expected_revision": 1,
        },
    )
    assert saved.status_code == 200
    state = saved.json()["data"]
    assert state["draft_revision"] == 2
    assert state["draft_effective"]["numbers"]["article_units"] == ["条", "款"]
    assert client.get("/api/settings/language-pack").json()["data"] == before
    assert (
        client.put(
            "/api/settings/language-pack/draft", json={"overrides": {}, "expected_revision": 1}
        ).status_code
        == 409
    )
    payload = {"expected_revision": 2, "expected_current_id": "synthetic-1"}
    published = client.post("/api/settings/language-pack/publish", json=payload)
    assert published.status_code == 200
    assert client.post("/api/settings/language-pack/publish", json=payload).status_code == 409
    assert (
        client.get("/api/settings/language-pack/releases/synthetic-1").json()["data"]
        == before["current_release"]
    )
    page = client.get("/api/settings/language-pack/releases?limit=1&offset=1").json()["data"]
    assert page["total"] == 2 and page["releases"][0]["id"] == "synthetic-1"
    restored = client.post(
        "/api/settings/language-pack/releases/synthetic-1/restore",
        json={"expected_revision": 3, "expected_current_id": "synthetic-2"},
    )
    assert restored.status_code == 200
    now = restored.json()["data"]["current"]
    assert now["id"] == "synthetic-3" and now["restored_from"] == "synthetic-1"
    assert now["effective"] == before["current_release"]["effective"]
    assert (
        client.post(
            "/api/settings/language-pack/releases/missing/restore",
            json={"expected_revision": 4, "expected_current_id": "synthetic-3"},
        ).status_code
        == 404
    )


def test_preview_compares_current_and_draft_without_publishing() -> None:
    response = client.post(
        "/api/settings/language-pack/preview",
        json={
            "text": "第二款 見出し\n第二款を参照",
            "overrides": {"numbers": {"article_units": ["条", "款"]}},
        },
    )
    assert response.status_code == 200
    result = response.json()["data"]
    assert "article:2" in result["draft"]["heading_keys"]
    assert "article:2" not in result["saved"]["heading_keys"]
    assert client.get("/api/settings/language-pack/draft").json()["data"]["draft_revision"] == 1


@pytest.mark.parametrize(
    ("section", "key", "value"),
    [
        ("symbols", "bracket_pairs", ["("]),
        ("english", "en_section_words", ["part=volume"]),
        ("symbols", "normalization", "NFKC"),
        ("numbers", "kanji_digits", ["一=いち"]),
        ("numbers", "kanji_multipliers", ["十十=10"]),
        ("symbols", "name_chars", ["あいう"]),
        ("references", "separate_part_patterns", ["改正"]),
        ("references", "abbreviation_targets", ["法"]),
        ("numbers", "unknown_key", ["x"]),
    ],
    ids=[
        "bracket-not-pair",
        "en-kind-unknown",
        "normalization-removed",
        "kanji-not-number",
        "multiplier-not-one-char",
        "name-char-not-range",
        "pattern-without-number",
        "map-without-value",
        "unknown-field",
    ],
)
def test_put_rejects_malformed_values(section: str, key: str, value: object) -> None:
    resp = client.put(
        "/api/settings/language-pack/draft",
        json={"overrides": {section: {key: value}}, "expected_revision": 1},
    )
    assert resp.status_code == 422
    assert f"{section}.{key}" in json.dumps(resp.json(), ensure_ascii=False)
    assert current_pack().hash == builtin_pack().hash


def test_every_field_has_screen_label_and_help() -> None:
    """言語資源の項目は、画面の名前と説明(frontend の i18n)を持つ(#2181)。"""
    import re

    from rag_parser_core.language import FIELD_SPECS, SECTIONS

    i18n = frontend_i18n_text()
    keys = set(re.findall(r'^\s*"(settings\.language\.[^"]+)":', i18n, re.MULTILINE))
    missing = [
        key
        for spec in FIELD_SPECS
        for key in (
            f"settings.language.field.{spec.key}",
            f"settings.language.field.{spec.key}.help",
        )
        if key not in keys
    ]
    missing += [
        key
        for section in SECTIONS
        for key in (
            f"settings.language.section.{section}",
            f"settings.language.section.{section}.help",
        )
        if key not in keys
    ]
    assert missing == []


@pytest.mark.parametrize(
    ("key", "value"),
    [
        ("roman_digits", ["i=1", "v=0"]),
        ("kanji_multipliers", ["十=0"]),
        ("kanji_digits", ["一=²"]),
        ("kanji_digits", ["一=１"]),
    ],
)
def test_numeric_mapping_rejection_preserves_saved_pack(key: str, value: list[str]) -> None:
    accepted = client.put(
        "/api/settings/language-pack/draft",
        json={"overrides": {"numbers": {"article_units": ["款"]}}, "expected_revision": 1},
    )
    assert accepted.status_code == 200
    before = client.get("/api/settings/language-pack/draft").json()["data"]
    response = client.put(
        "/api/settings/language-pack/draft",
        json={"overrides": {"numbers": {key: value}}, "expected_revision": 2},
    )
    assert response.status_code == 422
    assert f"numbers.{key}" in json.dumps(response.json())
    assert client.get("/api/settings/language-pack/draft").json()["data"] == before


def test_numeric_mapping_metadata_exposes_minimum() -> None:
    fields = client.get("/api/settings/language-pack").json()["data"]["fields"]
    minimums = {f["key"]: f["min_value"] for f in fields if f["section"] == "numbers"}
    assert minimums["kanji_digits"] == 0
    assert minimums["roman_digits"] == minimums["kanji_multipliers"] == 1
    entity = next(f for f in fields if f["key"] == "organization_suffix_min_chars")
    assert (entity["kind"], entity["min_value"], entity["ingest"]) == ("char_values", 1, True)


@pytest.mark.parametrize("invalid", [False, True])
def test_draft_api_fills_missing_fields_and_rejects_only_invalid_values(
    monkeypatch: pytest.MonkeyPatch, invalid: bool
) -> None:
    """欠けた項目は組み込みの値で読み、値が検証に通らないときだけ項目の名前つきで 409(#5476)。"""
    from copy import deepcopy

    from app.clients.language_pack_release_store import LanguagePackReleaseStore
    from tests.test_language_pack_release_store import release_row
    from tests.test_oracle_adapter import FakeOraclePool, _oci_settings, _run_inline

    row = release_row()
    draft = deepcopy(row["effective_json"])
    assert isinstance(draft, dict)
    for key in (
        "insufficient_evidence_summary",
        "empty_search_guidance",
        "abstention_guidance",
        "answer_evidence_budget_limited",
    ):
        del draft["answer_labels"][key]
    if invalid:
        draft["answer_labels"]["gaps_section"] = "合成の値" * 200
    before = deepcopy(draft)
    pool = FakeOraclePool(
        execute_results=[
            [
                {
                    "draft_revision": 7,
                    "draft_effective_json": draft,
                    "current_release_id": "release-a",
                }
            ],
            [row],
        ]
    )
    oracle = OracleClient(settings=_oci_settings(), pool=pool, db_call_runner=_run_inline)

    async def initialized() -> LanguagePackReleaseStore:
        return LanguagePackReleaseStore(oracle)

    monkeypatch.setattr(language_pack, "release_store", initialized)
    response = client.get("/api/settings/language-pack/draft")
    data = response.json()
    if invalid:
        assert response.status_code == 409
        assert data["data"] is None
        [message] = data["error_messages"]
        assert "下書き" in message and "answer_labels.gaps_section" in message
        assert "合成の値" not in message
    else:
        assert response.status_code == 200
        assert data["data"]["draft_effective"] == row["effective_json"]
    assert draft == before
    assert all(call.statement.lstrip().startswith("SELECT") for call in pool.connection.calls)


def test_metadata_history_keeps_unsupported_release_read_and_restore_strict(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """有効な現在/草稿と同居する旧版は履歴だけ表示し、内容実行を許可しない。"""
    from copy import deepcopy

    from app.clients.language_pack_release_store import LanguagePackReleaseStore
    from tests.test_language_pack_release_store import release_row
    from tests.test_oracle_adapter import FakeOraclePool, _oci_settings, _run_inline

    current = {**release_row(), "release_id": "synthetic-current", "version": 2}
    old = {**release_row(), "release_id": "synthetic-old"}
    effective = deepcopy(old["effective_json"])
    assert isinstance(effective, dict)
    del effective["answer_labels"]["insufficient_evidence_summary"]
    old["effective_json"] = effective
    original = deepcopy(old)
    state = {
        "draft_revision": 1,
        "draft_effective_json": builtin_pack().to_dict(),
        "current_release_id": current["release_id"],
    }
    pool = FakeOraclePool(
        execute_results=[[state], [current], [{"total": 2}], [current, old], [old], [old]]
    )
    store = LanguagePackReleaseStore(
        OracleClient(settings=_oci_settings(), pool=pool, db_call_runner=_run_inline)
    )

    async def initialized() -> LanguagePackReleaseStore:
        return store

    monkeypatch.setattr(language_pack, "release_store", initialized)
    assert client.get("/api/settings/language-pack/draft").status_code == 200
    listing = client.get("/api/settings/language-pack/releases")
    assert listing.status_code == 200
    summaries = listing.json()["data"]["releases"]
    assert [item["id"] for item in summaries] == ["synthetic-current", "synthetic-old"]
    assert all("effective" not in item and "validated" not in item for item in summaries)
    assert client.get("/api/settings/language-pack/releases/synthetic-old").status_code == 409
    assert (
        client.post(
            "/api/settings/language-pack/releases/synthetic-old/restore",
            json={"expected_revision": 1, "expected_current_id": "synthetic-current"},
        ).status_code
        == 409
    )
    assert old == original
    assert all(call.statement.startswith("SELECT") for call in pool.connection.calls)
