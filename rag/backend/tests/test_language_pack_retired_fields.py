"""言語資源の保存データから廃止した項目を取り除く migration を、合成の行で確かめる(#4666)。"""

from __future__ import annotations

import copy
import re
from dataclasses import replace
from datetime import UTC, datetime
from typing import Any

import pytest
from rag_parser_core.language import build_pack, builtin_pack

from app.rag import language_pack_retired_fields as module
from app.rag import system_schema
from app.rag.language_pack_retired_fields import (
    RETIRED_QUESTION_CUE_FIELDS,
    remove_retired_language_pack_fields,
)
from app.rag.oracle_schema import oracle_schema_migration_sections, split_sql_statements
from app.rag.search_answer_profile_config import SearchAnswerProfileConfig
from app.rag.system_schema import SystemSchemaManager
from app.schemas.language_pack_release import LanguagePackRelease
from tests.test_oracle_adapter import FakeOraclePool
from tests.test_system_schema_manager import _FakeDatabase

_NAME = "20261109_4666_language_pack_retired_question_cues"
_KEEP = "comma_chars"


def _with_retired(pack: dict[str, Any]) -> dict[str, Any]:
    old = copy.deepcopy(pack)
    old["question_cues"].update({key: ["合成語"] for key in RETIRED_QUESTION_CUE_FIELDS})
    return old


class _Cursor:
    def __init__(self, db: _Db) -> None:
        self.db = db
        self.rows: list[tuple[Any, ...]] = []
        self.description: list[tuple[str, ...]] = []

    def setinputsizes(self, **_: object) -> None:
        return None

    def close(self) -> None:
        return None

    def fetchall(self) -> list[tuple[Any, ...]]:
        return self.rows

    def execute(self, sql: str, binds: dict[str, Any] | None = None, **_: object) -> None:
        import json

        binds = binds or {}
        self.rows = []
        if "user_tables" in sql:
            self.description = [("FOUND",)]
            self.rows = [(1,)] if binds["name"] in self.db.tables else []
            return
        table = next(name for name in self.db.tables if name.lower() in sql.lower())
        rows = self.db.tables[table]
        if sql.startswith("SELECT"):
            columns = re.match(r"SELECT (.*?) FROM", sql)
            assert columns is not None
            names = [c.strip() for c in columns.group(1).split(",")]
            self.description = [(name.upper(),) for name in names]
            self.rows = [
                tuple(copy.deepcopy(row[name]) for name in names)
                for row in rows
                if "JSON_EXISTS" not in sql or row["profile_config"].get("language_pack")
            ]
            return
        assert sql.startswith("UPDATE")
        self.db.updates += 1
        assignments = re.findall(r"(\w+)=:(\w+)", sql.split(" WHERE ")[0])
        conditions = re.findall(r"(\w+)=:(\w+)", sql.split(" WHERE ")[1])
        for row in rows:
            if all(row[key] == binds[bind] for key, bind in conditions):
                for column, name in assignments:
                    value = binds[name]
                    row[column] = (
                        json.loads(value) if column.endswith(("json", "config")) else value
                    )


class _Db:
    def __init__(self, **tables: list[dict[str, Any]]) -> None:
        self.tables = {name.upper(): rows for name, rows in tables.items()}
        self.commits = 0
        self.updates = 0

    def cursor(self) -> _Cursor:
        return _Cursor(self)

    def commit(self) -> None:
        self.commits += 1


def _db(*releases: dict[str, Any], draft: dict[str, Any], profile: dict[str, Any]) -> _Db:
    return _Db(
        rag_language_pack_releases=list(releases),
        rag_language_pack_state=[
            {"singleton_id": 1, "draft_revision": 7, "draft_effective_json": draft}
        ],
        rag_search_answer_profiles=[{"search_answer_profile_id": "p", "profile_config": profile}],
    )


def _release(effective: dict[str, Any], *, content_hash: str = "stale") -> dict[str, Any]:
    return {
        "release_id": "r1",
        "version": 3,
        "effective_json": effective,
        "content_hash": content_hash,
        "ingest_hash": "ingest",
    }


def test_retired_fields_are_removed_from_snapshots_and_hash_is_recomputed() -> None:
    current = builtin_pack().to_dict()
    old = _with_retired(current)
    profile = {
        "query": {"marker": 1},
        "language_pack": {
            "question_cues": {"wish_endings": ["合成語"], _KEEP: ["合成語"]},
            "search_terms": {"stopwords": ["合成語"]},
        },
    }
    db = _db(_release(old), draft=old, profile=profile)

    remove_retired_language_pack_fields(db)

    release = db.tables["RAG_LANGUAGE_PACK_RELEASES"][0]
    assert release["effective_json"] == current
    pack = build_pack(release["effective_json"])
    assert pack.to_dict() == current
    assert release["content_hash"] == pack.hash
    assert (release["version"], release["ingest_hash"]) == (3, "ingest")
    state = db.tables["RAG_LANGUAGE_PACK_STATE"][0]
    assert state["draft_effective_json"] == current
    assert state["draft_revision"] == 7
    config = db.tables["RAG_SEARCH_ANSWER_PROFILES"][0]["profile_config"]
    assert config == {
        "query": {"marker": 1},
        "language_pack": {
            "question_cues": {_KEEP: ["合成語"]},
            "search_terms": {"stopwords": ["合成語"]},
        },
    }


def test_running_twice_gives_the_same_result() -> None:
    old = _with_retired(builtin_pack().to_dict())
    db = _db(_release(old), draft=old, profile={"language_pack": {}})
    remove_retired_language_pack_fields(db)
    snapshot = copy.deepcopy(db.tables)
    updates = db.updates

    remove_retired_language_pack_fields(db)

    assert db.tables == snapshot
    assert db.updates == updates


def test_profile_section_with_only_retired_fields_becomes_no_override() -> None:
    profile = {"language_pack": {"question_cues": {"means_cues": ["合成語"]}}}
    db = _db(draft=builtin_pack().to_dict(), profile=profile)
    remove_retired_language_pack_fields(db)
    config = db.tables["RAG_SEARCH_ANSWER_PROFILES"][0]["profile_config"]
    assert config == {"language_pack": {}}
    assert SearchAnswerProfileConfig.model_validate(config).language_pack == {}


def test_rows_without_retired_fields_are_not_touched() -> None:
    current = builtin_pack().to_dict()
    db = _db(_release(current, content_hash="kept"), draft=current, profile={})
    remove_retired_language_pack_fields(db)
    assert db.updates == 0
    assert db.tables["RAG_LANGUAGE_PACK_RELEASES"][0]["content_hash"] == "kept"


def test_missing_tables_and_empty_tables_do_not_fail() -> None:
    remove_retired_language_pack_fields(_Db())
    db = _Db(
        rag_language_pack_releases=[], rag_language_pack_state=[], rag_search_answer_profiles=[]
    )
    remove_retired_language_pack_fields(db)
    assert db.updates == 0


def test_release_unreadable_for_another_reason_keeps_its_content_and_hash() -> None:
    """廃止項目と、別の項目の値の誤りがある公開版は、本文も hash も書き換えない(#5035)。

    欠けた項目は組み込みの値を入れて直す(#7674)。値の誤りだけが読めない版。
    """
    old = _with_retired(builtin_pack().to_dict())
    old["answer_labels"]["deadline_summary"] = "合" * 1000
    db = _db(
        _release(copy.deepcopy(old), content_hash="kept"),
        draft=builtin_pack().to_dict(),
        profile={},
    )
    for _ in range(2):
        remove_retired_language_pack_fields(db)
        release = db.tables["RAG_LANGUAGE_PACK_RELEASES"][0]
        assert release["effective_json"] == old
        assert release["content_hash"] == "kept"
        assert release["ingest_hash"] == "ingest"
    # 下書き・プロファイルにも消す項目が無いので、どの表も更新しない。
    assert db.updates == 0


def test_retired_fields_are_no_longer_part_of_the_pack() -> None:
    assert not RETIRED_QUESTION_CUE_FIELDS & builtin_pack().to_dict()["question_cues"].keys()
    assert module.without_retired_fields({"question_cues": {_KEEP: []}}) is None


def test_migration_is_registered_as_a_destructive_data_step() -> None:
    section = next(s for s in oracle_schema_migration_sections() if s.name == _NAME)
    assert section.data_step is remove_retired_language_pack_fields
    assert section.destructive_note
    assert len(statements := split_sql_statements(section.sql)) == 1
    assert statements[0].startswith("BEGIN")
    for field in RETIRED_QUESTION_CUE_FIELDS:
        assert field in section.sql


def test_data_step_runs_once_when_the_migration_is_pending(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    calls: list[object] = []
    monkeypatch.setattr(
        system_schema,
        "MIGRATIONS",
        tuple(
            replace(item, data_step=calls.append) if item.name == _NAME else item
            for item in system_schema.MIGRATIONS
        ),
    )
    database = _FakeDatabase()
    manager = SystemSchemaManager(database.connection)
    manager.initialize()
    assert calls == []  # 未初期化の DB は記録だけで、データの移行を呼ばない。

    database.migrations.pop(_NAME)
    manager.initialize(allow_destructive=True)
    assert len(calls) == 1
    assert _NAME in database.migrations

    manager.initialize()
    assert len(calls) == 1


def test_answer_check_fields_and_guide_check_section_are_retired() -> None:
    """回答の生成後の確認の項目と節を除き、作り直した公開版は今の契約で読める(#4714)。"""
    pack = builtin_pack().to_dict()
    old = copy.deepcopy(pack)
    old["answer_labels"]["removed_section"] = "合成語"
    old["guide_check_cues"] = {"approval_terms": ["合成語"]}
    stripped = module.without_retired_fields(old)
    assert stripped is not None
    assert "guide_check_cues" not in stripped
    assert "removed_section" not in stripped["answer_labels"]
    assert build_pack(stripped).hash == build_pack(pack).hash
    assert module.without_retired_fields(pack) is None


_UNREAD_NAME = "20261109_4668_language_pack_retired_unread_checks"


def test_unread_fields_and_section_are_retired() -> None:
    """動いていない語の判定だけが読んでいた項目と節を除き、作り直した公開版は今の契約で読める。"""
    pack = builtin_pack().to_dict()
    old = copy.deepcopy(pack)
    old["operation_audit_cues"] = {"instruction_phrases": ["合成語"]}
    for section, fields in (
        ("answer_check_cues", module.RETIRED_UNREAD_ANSWER_CHECK_CUE_FIELDS),
        ("search_terms", module.RETIRED_UNREAD_SEARCH_TERM_FIELDS),
        ("evidence_cues", module.RETIRED_UNREAD_EVIDENCE_CUE_FIELDS),
    ):
        old[section].update({key: ["合成語"] for key in fields})
    old["answer_labels"].update(
        {key: "合成語" for key in module.RETIRED_UNREAD_ANSWER_LABEL_FIELDS}
    )
    stripped = module.without_retired_fields(old)
    assert stripped is not None
    assert "operation_audit_cues" not in stripped
    for section, fields in (
        ("answer_check_cues", module.RETIRED_UNREAD_ANSWER_CHECK_CUE_FIELDS),
        ("search_terms", module.RETIRED_UNREAD_SEARCH_TERM_FIELDS),
        ("evidence_cues", module.RETIRED_UNREAD_EVIDENCE_CUE_FIELDS),
        ("answer_labels", module.RETIRED_UNREAD_ANSWER_LABEL_FIELDS),
    ):
        assert not fields & stripped[section].keys()
    assert build_pack(stripped).hash == build_pack(pack).hash
    assert not module.RETIRED_UNREAD_FIELDS & {
        key for fields in pack.values() if isinstance(fields, dict) for key in fields
    }
    assert "operation_audit_cues" not in pack


def test_unread_fields_migration_is_a_destructive_data_step() -> None:
    section = next(s for s in oracle_schema_migration_sections() if s.name == _UNREAD_NAME)
    assert section.data_step is remove_retired_language_pack_fields
    assert section.destructive_note
    assert len(split_sql_statements(section.sql)) == 1
    for field in (*module.RETIRED_UNREAD_FIELDS, *module.RETIRED_UNREAD_SECTIONS):
        assert field in section.sql


def test_unread_fields_are_removed_from_synthetic_rows_and_hash_is_recomputed() -> None:
    """公開版・下書き・プロファイルの合成の行から、#4668 で廃止した項目と節を除く。"""
    current = builtin_pack().to_dict()
    old = copy.deepcopy(current)
    old["operation_audit_cues"] = {"instruction_phrases": ["合成語"]}
    old["answer_check_cues"]["unexplained_words"] = ["合成語"]
    old["answer_labels"]["predicate_endings"] = ["合成語"]
    old["search_terms"]["feedback_split_words"] = ["合成語"]
    old["evidence_cues"]["link_verbs"] = ["合成語"]
    profile = {
        "language_pack": {
            "operation_audit_cues": {"instruction_phrases": ["合成語"]},
            "evidence_cues": {"link_verbs": ["合成語"]},
            "answer_check_cues": {"unexplained_words": ["合成語"]},
        }
    }
    db = _db(_release(old), draft=old, profile=profile)

    remove_retired_language_pack_fields(db)

    release = db.tables["RAG_LANGUAGE_PACK_RELEASES"][0]
    assert release["effective_json"] == current
    assert release["content_hash"] == build_pack(release["effective_json"]).hash
    assert release["ingest_hash"] == "ingest"
    assert db.tables["RAG_LANGUAGE_PACK_STATE"][0]["draft_effective_json"] == current
    config = db.tables["RAG_SEARCH_ANSWER_PROFILES"][0]["profile_config"]
    assert config == {"language_pack": {}}


_EVIDENCE_TAG_NAME = "20261110_4668_language_pack_retired_evidence_tags"
_EVIDENCE_TAG_SECTIONS = (
    ("question_cues", module.RETIRED_EVIDENCE_TAG_QUESTION_CUE_FIELDS),
    ("evidence_cues", module.RETIRED_EVIDENCE_TAG_EVIDENCE_CUE_FIELDS),
    ("answer_check_cues", module.RETIRED_EVIDENCE_TAG_ANSWER_CHECK_CUE_FIELDS),
    ("grounding_cues", module.RETIRED_EVIDENCE_TAG_GROUNDING_CUE_FIELDS),
)


def test_evidence_tag_fields_are_retired() -> None:
    """根拠の語の印と本文の語の書き換えだけが読んでいた項目を除き、作り直した公開版は今の契約で読める。"""
    pack = builtin_pack().to_dict()
    old = copy.deepcopy(pack)
    for section, fields in _EVIDENCE_TAG_SECTIONS:
        old[section].update({key: ["合成語"] for key in fields})
    stripped = module.without_retired_fields(old)
    assert stripped is not None
    for section, fields in _EVIDENCE_TAG_SECTIONS:
        assert not fields & stripped[section].keys()
    assert build_pack(stripped).hash == build_pack(pack).hash
    assert not module.RETIRED_EVIDENCE_TAG_FIELDS & {
        key for fields in pack.values() if isinstance(fields, dict) for key in fields
    }


def test_evidence_tag_migration_is_a_destructive_data_step() -> None:
    section = next(s for s in oracle_schema_migration_sections() if s.name == _EVIDENCE_TAG_NAME)
    assert section.data_step is remove_retired_language_pack_fields
    assert section.destructive_note
    assert len(split_sql_statements(section.sql)) == 1
    for field in module.RETIRED_EVIDENCE_TAG_FIELDS:
        assert field in section.sql


def test_evidence_tag_fields_are_removed_from_synthetic_rows_and_hash_is_recomputed() -> None:
    """公開版・下書き・プロファイルの合成の行から、#4668 で廃止した項目を除く。"""
    current = builtin_pack().to_dict()
    old = copy.deepcopy(current)
    for section, fields in _EVIDENCE_TAG_SECTIONS:
        old[section].update({key: ["合成語"] for key in fields})
    profile = {"language_pack": {"answer_check_cues": {"constraint_words": ["合成語"]}}}
    db = _db(_release(old), draft=old, profile=profile)
    remove_retired_language_pack_fields(db)
    release = db.tables["RAG_LANGUAGE_PACK_RELEASES"][0]
    assert release["effective_json"] == current
    assert release["content_hash"] == build_pack(release["effective_json"]).hash
    assert db.tables["RAG_LANGUAGE_PACK_STATE"][0]["draft_effective_json"] == current
    assert db.tables["RAG_SEARCH_ANSWER_PROFILES"][0]["profile_config"]["language_pack"] == {}


_QUESTION_WORD_NAME = "20261110_4668_language_pack_retired_question_word_checks"
_QUESTION_WORD_SECTIONS = (
    ("question_cues", module.RETIRED_QUESTION_WORD_QUESTION_CUE_FIELDS),
    ("evidence_cues", module.RETIRED_QUESTION_WORD_EVIDENCE_CUE_FIELDS),
    ("grounding_cues", module.RETIRED_QUESTION_WORD_GROUNDING_CUE_FIELDS),
    ("answer_labels", module.RETIRED_QUESTION_WORD_ANSWER_LABEL_FIELDS),
)


def test_question_word_fields_and_sections_are_retired() -> None:
    """質問の種類の語の判定だけが読んでいた項目と節を除き、作り直した公開版は今の契約で読める。"""
    pack = builtin_pack().to_dict()
    old = copy.deepcopy(pack)
    for section, fields in _QUESTION_WORD_SECTIONS:
        old[section].update({key: ["合成語"] for key in fields})
    for section in module.RETIRED_QUESTION_WORD_SECTIONS:
        old[section] = {"合成の項目": ["合成語"]}
    stripped = module.without_retired_fields(old)
    assert stripped is not None
    for section, fields in _QUESTION_WORD_SECTIONS:
        assert not fields & stripped[section].keys()
    assert not module.RETIRED_QUESTION_WORD_SECTIONS & stripped.keys()
    assert build_pack(stripped).hash == build_pack(pack).hash


def test_question_word_migration_is_a_destructive_data_step() -> None:
    section = next(s for s in oracle_schema_migration_sections() if s.name == _QUESTION_WORD_NAME)
    assert section.data_step is remove_retired_language_pack_fields
    assert section.destructive_note
    assert len(split_sql_statements(section.sql)) == 1
    for field in module.RETIRED_QUESTION_WORD_FIELDS:
        assert field in section.sql


def test_crag_labels_are_retired_by_a_destructive_data_step() -> None:
    """CRAG の工程と一緒に、表示の文の保存値も消す（#4749）。"""
    old = builtin_pack().to_dict()
    old["answer_labels"].update({key: "合成語" for key in module.RETIRED_CRAG_ANSWER_LABEL_FIELDS})
    stripped = module.without_retired_fields(old)
    assert stripped is not None
    assert not module.RETIRED_CRAG_ANSWER_LABEL_FIELDS & stripped["answer_labels"].keys()
    section = next(
        s
        for s in oracle_schema_migration_sections()
        if s.name == "20261110_4749_language_pack_retired_crag_labels"
    )
    assert section.data_step is remove_retired_language_pack_fields
    assert section.destructive_note


_UNREAD_4784_NAME = "20261110_4784_language_pack_retired_unread"


def _with_4784_retired(pack: dict[str, Any]) -> dict[str, Any]:
    old = copy.deepcopy(pack)
    old["numbers"].update({key: ["合成語"] for key in module.RETIRED_4784_NUMBER_FIELDS})
    old["symbols"]["normalization"] = "NFKC"
    old["grounding_cues"].update(
        {key: ["合成語"] for key in module.RETIRED_4784_GROUNDING_CUE_FIELDS}
    )
    old["answer_labels"]["aspect_labels"] = ["合成語=procedure"]
    old["evidence_cues"].update(
        {key: ["合成語"] for key in module.RETIRED_4784_EVIDENCE_CUE_FIELDS}
    )
    old["inquiry_cues"] = {"condition_terms": ["合成語"]}
    return old


def test_4784_fields_are_retired_and_ingest_hash_is_repointed() -> None:
    """取込の項目を消した版は取込 hash も計算し直し、その版の索引の記録もそろえる(#4784)。"""
    current = builtin_pack().to_dict()
    old = _with_4784_retired(current)
    profile = {
        "language_pack": {
            "inquiry_cues": {"column_words": ["合成語"]},
            "grounding_cues": {"hedge_words": ["合成語"], "citation_unit_words": ["合成語"]},
        }
    }
    db = _Db(
        rag_language_pack_releases=[_release(old) | {"ingest_hash": "old-ingest"}],
        rag_language_pack_state=[
            {"singleton_id": 1, "draft_revision": 7, "draft_effective_json": old}
        ],
        rag_search_answer_profiles=[{"search_answer_profile_id": "p", "profile_config": profile}],
        rag_chunk_sets=[
            {"language_pack_release_id": "r1", "language_pack_ingest_hash": "old-ingest"},
            {"language_pack_release_id": "r1", "language_pack_ingest_hash": "other"},
            {"language_pack_release_id": "r2", "language_pack_ingest_hash": "old-ingest"},
        ],
        rag_recipe_version_log=[
            {"language_pack_release_id": "r1", "language_pack_ingest_hash": "old-ingest"}
        ],
    )

    remove_retired_language_pack_fields(db)

    pack = builtin_pack()
    release = db.tables["RAG_LANGUAGE_PACK_RELEASES"][0]
    assert release["effective_json"] == current
    assert (release["content_hash"], release["ingest_hash"]) == (pack.hash, pack.ingest_hash)
    assert db.tables["RAG_LANGUAGE_PACK_STATE"][0]["draft_effective_json"] == current
    assert db.tables["RAG_SEARCH_ANSWER_PROFILES"][0]["profile_config"] == {
        "language_pack": {"grounding_cues": {"citation_unit_words": ["合成語"]}}
    }
    assert [row["language_pack_ingest_hash"] for row in db.tables["RAG_CHUNK_SETS"]] == [
        pack.ingest_hash,
        "other",
        "old-ingest",
    ]
    assert db.tables["RAG_RECIPE_VERSION_LOG"][0]["language_pack_ingest_hash"] == pack.ingest_hash

    snapshot = copy.deepcopy(db.tables)
    remove_retired_language_pack_fields(db)
    assert db.tables == snapshot


def test_4784_extraction_artifacts_are_repointed_by_release_and_old_hash(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    statements: list[tuple[str, dict[str, Any]]] = []
    monkeypatch.setattr(module, "_table_exists", lambda _connection, _table: True)
    monkeypatch.setattr(
        "app.clients.oracle._execute",
        lambda _connection, sql, binds, **_: statements.append((sql, binds)),
    )
    module._repoint_ingest_hash(object(), "r1", "old", "new")
    tables = [sql.split()[1] for sql, _ in statements]
    assert tables == [
        "rag_chunk_sets",
        "rag_recipe_version_log",
        "rag_document_extractions",
        "rag_document_extraction_revisions",
    ]
    for sql, binds in statements:
        assert binds == {"id": "r1", "old": "old", "new": "new"}
        assert ":id" in sql and ":old" in sql
    assert "JSON_TRANSFORM" in statements[2][0]


def test_unchanged_ingest_hash_is_not_repointed() -> None:
    """検索・回答の項目だけを消した版は取込 hash が変わらず、索引の記録に触らない。"""
    pack = builtin_pack()
    old = copy.deepcopy(pack.to_dict())
    old["grounding_cues"]["hedge_words"] = ["合成語"]
    db = _Db(
        rag_language_pack_releases=[_release(old)],
        rag_chunk_sets=[{"language_pack_release_id": "r1", "language_pack_ingest_hash": "ingest"}],
    )
    remove_retired_language_pack_fields(db)
    assert db.tables["RAG_LANGUAGE_PACK_RELEASES"][0]["ingest_hash"] == "ingest"
    assert db.tables["RAG_LANGUAGE_PACK_RELEASES"][0]["content_hash"] == pack.hash
    assert db.updates == 1


def test_4784_migration_is_a_destructive_data_step() -> None:
    section = next(s for s in oracle_schema_migration_sections() if s.name == _UNREAD_4784_NAME)
    assert section.data_step is remove_retired_language_pack_fields
    assert "INGEST_HASH" in section.destructive_note
    assert len(split_sql_statements(section.sql)) == 1
    for field in module.RETIRED_4784_FIELDS:
        assert field in section.sql
        assert not any(
            field in fields
            for fields in builtin_pack().to_dict().values()
            if isinstance(fields, dict)
        )


def test_release_with_non_nfkc_normalization_keeps_documents_reprocess_recommended() -> None:
    """NFKC 以外の正規化を公開していた版の索引は、結果が違うので取込 hash を付け替えない(#4784)。"""
    old = _with_4784_retired(builtin_pack().to_dict())
    old["symbols"]["normalization"] = "NFC"
    db = _Db(
        rag_language_pack_releases=[_release(old) | {"ingest_hash": "old-ingest"}],
        rag_chunk_sets=[
            {"language_pack_release_id": "r1", "language_pack_ingest_hash": "old-ingest"}
        ],
    )
    remove_retired_language_pack_fields(db)
    release = db.tables["RAG_LANGUAGE_PACK_RELEASES"][0]
    assert release["ingest_hash"] == builtin_pack().ingest_hash
    assert db.tables["RAG_CHUNK_SETS"][0]["language_pack_ingest_hash"] == "old-ingest"


def test_5515_structure_labels_are_retired_and_ingest_hash_is_repointed() -> None:
    """文書構造索引の削除で読まれなくなった表示のラベルを消し、取込 hash もそろえる(#5515)。"""
    current = builtin_pack().to_dict()
    old = copy.deepcopy(current)
    old["labels"].update({key: "合成語" for key in module.RETIRED_5515_LABEL_FIELDS})
    db = _Db(
        rag_language_pack_releases=[_release(old) | {"ingest_hash": "old-ingest"}],
        rag_language_pack_state=[
            {"singleton_id": 1, "draft_revision": 7, "draft_effective_json": old}
        ],
        rag_search_answer_profiles=[],
        rag_chunk_sets=[
            {"language_pack_release_id": "r1", "language_pack_ingest_hash": "old-ingest"}
        ],
        rag_recipe_version_log=[],
    )

    remove_retired_language_pack_fields(db)

    pack = builtin_pack()
    release = db.tables["RAG_LANGUAGE_PACK_RELEASES"][0]
    assert release["effective_json"] == current
    assert (release["content_hash"], release["ingest_hash"]) == (pack.hash, pack.ingest_hash)
    assert db.tables["RAG_LANGUAGE_PACK_STATE"][0]["draft_effective_json"] == current
    assert db.tables["RAG_CHUNK_SETS"][0]["language_pack_ingest_hash"] == pack.ingest_hash
    section = next(
        s
        for s in oracle_schema_migration_sections()
        if s.name == "20261119_5515_language_pack_retired_structure_labels"
    )
    assert section.data_step is remove_retired_language_pack_fields
    assert section.destructive_note


def test_release_saved_before_fields_were_added_is_still_stripped() -> None:
    """項目を足す前の公開版(欠けた項目がある)も、廃止項目を消して今の全項目にそろえる(#5524)。"""
    current = builtin_pack().to_dict()
    old = copy.deepcopy(current)
    del old["labels"]["field_id"]
    old["labels"].update({key: "合成語" for key in module.RETIRED_5515_LABEL_FIELDS})
    old["answer_labels"]["removed_section"] = "合成語"
    db = _Db(
        rag_language_pack_releases=[_release(old) | {"ingest_hash": "old-ingest"}],
        rag_language_pack_state=[
            {"singleton_id": 1, "draft_revision": 7, "draft_effective_json": current}
        ],
        rag_search_answer_profiles=[],
        rag_chunk_sets=[
            {"language_pack_release_id": "r1", "language_pack_ingest_hash": "old-ingest"}
        ],
        rag_recipe_version_log=[],
    )

    remove_retired_language_pack_fields(db)

    release = db.tables["RAG_LANGUAGE_PACK_RELEASES"][0]
    pack = builtin_pack()
    assert release["effective_json"] == current
    assert (release["content_hash"], release["ingest_hash"]) == (pack.hash, pack.ingest_hash)
    # 取込の項目(labels.field_id)を入れたので、前の索引の hash は付け替えない。
    assert db.tables["RAG_CHUNK_SETS"][0]["language_pack_ingest_hash"] == "old-ingest"


def _hash_before_field_was_added(
    monkeypatch: pytest.MonkeyPatch, pack: dict[str, Any], section: str, key: str
) -> tuple[str, str]:
    """項目を足す前のコードが、その項目の無い内容を保存したときの hash。"""
    import rag_parser_core.language as language

    with monkeypatch.context() as before:
        specs = tuple(s for s in language.FIELD_SPECS if (s.section, s.key) != (section, key))
        before.setattr(language, "FIELD_SPECS", specs)
        before.setattr(language, "_SPECS", {(s.section, s.key): s for s in specs})
        saved = build_pack(pack)
    return saved.hash, saved.ingest_hash


@pytest.mark.parametrize(
    ("section", "key", "ingest"),
    [
        ("entity_cues", "organization_suffix_min_chars", True),
        ("answer_labels", "applications_section", False),
    ],
)
def test_7674_missing_fields_are_saved_and_draft_and_release_share_one_hash(
    monkeypatch: pytest.MonkeyPatch, section: str, key: str, ingest: bool
) -> None:
    """項目を足す前の公開版・下書きを全項目で保存し直し、同じ内容なら差分も警告も出ない(D-7674)。"""
    from app.clients.language_pack_release_store import _state
    from app.rag.language_pack_releases import compare_releases

    old = builtin_pack().to_dict()
    del old[section][key]
    old["answer_labels"]["gaps_section"] = "合成の保存済みの文言"
    content_hash, ingest_hash = _hash_before_field_was_added(monkeypatch, old, section, key)
    row = _release(copy.deepcopy(old), content_hash=content_hash) | {
        "ingest_hash": ingest_hash,
        "published_at": datetime(2026, 1, 1, tzinfo=UTC),
    }
    db = _Db(
        rag_language_pack_releases=[row],
        rag_language_pack_state=[
            {
                "singleton_id": 1,
                "draft_revision": 7,
                "draft_effective_json": copy.deepcopy(old),
                "current_release_id": "r1",
            }
        ],
        rag_search_answer_profiles=[],
        rag_chunk_sets=[
            {"language_pack_release_id": "r1", "language_pack_ingest_hash": ingest_hash}
        ],
        rag_recipe_version_log=[],
    )

    remove_retired_language_pack_fields(db)
    updates = db.updates
    remove_retired_language_pack_fields(db)
    assert db.updates == updates == 2

    pool = FakeOraclePool(execute_results=[db.tables["RAG_LANGUAGE_PACK_STATE"], [row]])
    state = _state(pool.connection)
    current = state.current
    assert state.draft_revision == 7
    assert state.draft_effective == current.effective
    assert current.effective["answer_labels"]["gaps_section"] == "合成の保存済みの文言"
    assert current.effective[section][key] == builtin_pack().value(section, key) or (
        tuple(current.effective[section][key]) == builtin_pack().value(section, key)
    )

    def draft(effective: dict[str, Any]) -> LanguagePackRelease:
        pack = build_pack(effective)
        return current.model_copy(
            update={
                "id": "draft",
                "effective": pack.to_dict(),
                "hash": pack.hash,
                "ingest_hash": pack.ingest_hash,
            }
        )

    same = draft(state.draft_effective)
    assert (same.hash, same.ingest_hash) == (current.hash, current.ingest_hash)
    comparison = compare_releases(current, same)
    assert (comparison.differences, comparison.ingest_changed) == ([], False)
    # 取込の項目を変えた下書きでは、差分と警告の両方が出る。
    edited = copy.deepcopy(state.draft_effective)
    edited["entity_cues"]["organization_suffix_min_chars"] = ["部=3"]
    comparison = compare_releases(current, draft(edited))
    assert [item.key for item in comparison.differences] == ["organization_suffix_min_chars"]
    assert comparison.ingest_changed
    # 取込の項目を入れた版の索引は付け替えず、「再処理を推奨」にする。
    used = db.tables["RAG_CHUNK_SETS"][0]["language_pack_ingest_hash"]
    assert used == ingest_hash
    assert (used != current.ingest_hash) is ingest


def test_7674_migration_is_applied_without_approval() -> None:
    """値を足すだけで消さないので、通常の更新で承認なしに当てる。"""
    section = next(
        item
        for item in oracle_schema_migration_sections()
        if item.name == "20270102_7674_language_pack_all_fields"
    )
    assert section.data_step is remove_retired_language_pack_fields
    assert not section.destructive


def test_support_guide_fields_are_removed_from_synthetic_rows() -> None:
    """公開版・下書き・プロファイルの合成の行から、#7229 で廃止した項目を除く。"""
    current = builtin_pack().to_dict()
    assert "guide_import_cues" not in current
    old = copy.deepcopy(current)
    old["guide_import_cues"] = {"headings": ["合成語"]}
    old["answer_labels"]["guide_approval_template"] = "合成の文"
    profile = {"language_pack": {"answer_labels": {"guide_approval_template": "合成の文"}}}
    db = _db(_release(old), draft=old, profile=profile)
    remove_retired_language_pack_fields(db)
    release = db.tables["RAG_LANGUAGE_PACK_RELEASES"][0]
    assert release["effective_json"] == current
    assert release["content_hash"] == build_pack(current).hash
    assert db.tables["RAG_LANGUAGE_PACK_STATE"][0]["draft_effective_json"] == current
    assert db.tables["RAG_SEARCH_ANSWER_PROFILES"][0]["profile_config"]["language_pack"] == {}
