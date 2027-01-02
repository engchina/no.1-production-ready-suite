"""言語資源は書き込みも読み取りも全項目を要求し、hash を全項目から計算する。"""

from copy import deepcopy

import pytest

from rag_parser_core.language import (
    FIELD_SPECS,
    FieldSpec,
    LanguagePackError,
    _digest,
    build_pack,
    builtin_pack,
)


@pytest.mark.parametrize("spec", FIELD_SPECS, ids=lambda spec: f"{spec.section}.{spec.key}")
def test_every_current_field_is_required_without_mutating_saved_input(spec: FieldSpec) -> None:
    saved = builtin_pack().to_dict()
    del saved[spec.section][spec.key]
    before = deepcopy(saved)
    with pytest.raises(LanguagePackError):
        build_pack(saved)
    assert saved == before


def test_retired_sections_are_not_silently_removed_from_saved_pack() -> None:
    saved = builtin_pack().to_dict()
    saved["inquiry_cues"] = {"condition_terms": ["合成条件"]}
    before = deepcopy(saved)
    with pytest.raises(LanguagePackError):
        build_pack(saved)
    assert saved == before


def test_same_content_always_has_the_same_hash() -> None:
    """公開版・草稿・組み込みのどれから読んでも、hash は全項目から同じ計算で出る(D-7674)。"""
    builtin = builtin_pack()
    pack = build_pack(deepcopy(builtin.to_dict()))
    assert (pack.hash, pack.ingest_hash) == (builtin.hash, builtin.ingest_hash)
    assert pack.hash == _digest(builtin.locale, builtin.sections, FIELD_SPECS)
    assert pack.ingest_hash == _digest(
        builtin.locale, builtin.sections, tuple(spec for spec in FIELD_SPECS if spec.ingest)
    )
