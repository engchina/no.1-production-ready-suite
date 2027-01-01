"""検索・回答プロファイルの言語資源の上書きを、全体の言語資源に重ねる。

プロファイルだけで設定する項目(根拠がないときの固定返信。#5463)は、全体の値を使わず組み込みの値に重ねる。
"""

from collections.abc import Iterator, Mapping
from contextlib import contextmanager

from rag_parser_core.language import (
    FIELD_SPECS,
    FieldSpec,
    LanguagePack,
    bind_pack,
    builtin_pack,
    default_pack,
    resolve,
)

from app.config import Settings
from app.rag.language_pack_releases import active_release, pack_from_release
from app.rag.search_answer_profile_config import (
    PROFILE_LANGUAGE_PACK_SECTIONS,
    PROFILE_ONLY_LANGUAGE_PACK_FIELDS,
)


def profile_language_fields() -> list[FieldSpec]:
    """プロファイルで上書きできる項目（検索と回答で読む節の、取込ではない項目）。"""
    return [
        spec
        for spec in FIELD_SPECS
        if not spec.ingest and spec.section in PROFILE_LANGUAGE_PACK_SECTIONS
    ]


def inherited_profile_language(
    base: LanguagePack, overrides: Mapping[str, Mapping[str, object]] | None = None
) -> LanguagePack:
    """プロファイルが継承する値（全体の値。プロファイルだけの項目は組み込みの値）に、上書きを重ねる。"""
    builtin = builtin_pack(base.locale)
    profile_only: dict[str, dict[str, object]] = {}
    for section, key in PROFILE_ONLY_LANGUAGE_PACK_FIELDS:
        profile_only.setdefault(section, {})[key] = builtin.value(section, key)
    return resolve(base, profile_only, overrides)


def resolved_profile_language(settings: Settings) -> LanguagePack:
    """全体の既定へ、この要求で指定されたプロファイルの上書きだけを重ねる。"""
    release = active_release()
    base = pack_from_release(release) if release is not None else default_pack()
    return inherited_profile_language(base, settings.rag_language_pack_overrides)


@contextmanager
def profile_language_scope(settings: Settings) -> Iterator[LanguagePack]:
    """await と thread へ伝播し、終了・失敗時に必ず元の要求へ戻す。"""
    pack = resolved_profile_language(settings)
    with bind_pack(pack):
        yield pack
