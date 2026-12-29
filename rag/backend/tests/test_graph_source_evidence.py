"""隔離した原文表と再分割片を合成データで照合する。"""

from dataclasses import replace
from hashlib import sha256

import pytest

from app.rag.graph_source_evidence import (
    GraphSourceEvidence,
    GraphSourceRow,
    GraphSourceScope,
    graph_text,
    verify_graph_fragment,
)
from app.schemas.document import DocumentChunkView

SCOPE = GraphSourceScope("tenant", "kb", "build", "OWNER_A", "SOURCE_A", 1)
DOC_KEY = {"OWNER": "OWNER_A", "SOURCE": "SOURCE_A", "SOURCE_ID": 1, "KEY": {"ID": 1}}
CHUNK = DocumentChunkView(
    document_id="d", chunk_id="c", text="先頭🌱\r\n後半。", element_ids=["a", "b"]
)
ROW = GraphSourceRow.capture(SCOPE, 1, "v1", CHUNK)


def verify(
    fragment: str = "後半。",
    *,
    scope: GraphSourceScope = SCOPE,
    doc_key: object = DOC_KEY,
    source: GraphSourceRow = ROW,
    current: DocumentChunkView | None = CHUNK,
    version: str = "v1",
) -> GraphSourceEvidence | None:
    return verify_graph_fragment(
        scope=scope,
        doc_key=doc_key,
        fragment=fragment,
        source=source,
        current_chunk_set_id=version,
        current=current,
    )


def test_rechunked_unicode_uses_original_offsets_in_reading_order() -> None:
    assert ROW.text_sha256 == sha256(CHUNK.text.encode("utf-8")).hexdigest()
    assert ROW.element_ids == ("a", "b")
    # 写しの本文では `\r` は空白になる。文字の数は変わらない。
    assert verify("先頭🌱 \n") == GraphSourceEvidence(ROW, (0, 5))
    assert verify() == GraphSourceEvidence(ROW, (5, 8))
    assert verify(graph_text(CHUNK.text)) == GraphSourceEvidence(ROW, (0, 8))
    assert verify("先頭🌱\n") is None


def test_text_without_visible_characters_is_kept() -> None:
    assert graph_text("ＡＢ　ｶﾞ〜") == "AB ガ~"
    assert graph_text("\u200b") == "\u200b"


def test_identical_text_in_another_row_never_substitutes_for_the_source() -> None:
    other = CHUNK.model_copy(update={"document_id": "e", "chunk_id": "f"})
    second = GraphSourceRow.capture(SCOPE, 2, "v1", other)
    key = {**DOC_KEY, "KEY": {"ID": 2}}
    assert verify(source=second, current=other, doc_key=key) == GraphSourceEvidence(second, (5, 8))
    assert verify(current=other) is None
    assert verify(doc_key=key) is None
    assert verify(source=second, current=other) is None


@pytest.mark.parametrize(("text", "fragment"), [("甲乙。甲乙。", "甲乙"), ("あああ", "ああ")])
def test_repeated_or_overlapping_match_identifies_only_parent(text: str, fragment: str) -> None:
    chunk = CHUNK.model_copy(update={"text": text})
    row = GraphSourceRow.capture(SCOPE, 1, "v1", chunk)
    assert verify(fragment, source=row, current=chunk) == GraphSourceEvidence(row, None)


@pytest.mark.parametrize(
    "key",
    [
        None,
        "1",
        {},
        {"KEY": {"ID": 1}},
        {**DOC_KEY, "OWNER": "OTHER"},
        {**DOC_KEY, "SOURCE": "OTHER"},
        {**DOC_KEY, "SOURCE_ID": 2},
        {**DOC_KEY, "SOURCE_ID": True},
        {**DOC_KEY, "KEY": None},
        {**DOC_KEY, "KEY": {"ID": 1, "EXTRA": 2}},
        *[{**DOC_KEY, "KEY": {"ID": value}} for value in (True, 1.0, "1", None, 0, -1)],
    ],
)
def test_untrusted_doc_key_is_not_coerced(key: object) -> None:
    assert verify(doc_key=key) is None


def test_scope_and_version_are_required_even_with_identical_content() -> None:
    assert verify(scope=replace(SCOPE, tenant_id_hash="other")) is None
    assert verify(scope=replace(SCOPE, knowledge_base_id="other")) is None
    assert verify(scope=replace(SCOPE, build_id="other")) is None
    assert verify(version="v2") is None
    assert verify(current=None) is None
    assert verify(current=CHUNK.model_copy(update={"chunk_id": "changed"})) is None
    assert verify(current=CHUNK.model_copy(update={"document_id": "changed"})) is None
    assert verify(current=CHUNK.model_copy(update={"element_ids": ["b", "a"]})) is None
    assert verify(current=CHUNK.model_copy(update={"text": "変更。" + CHUNK.text})) is None
    assert verify(source=replace(ROW, text_sha256="0" * 64)) is None
    for fragment in ("", "  ", "別の文"):
        assert verify(fragment) is None


@pytest.mark.parametrize(
    "changes",
    [
        {"text": " "},
        {"chunk_id": ""},
        {"document_id": ""},
        {"content_kind": "document_summary"},
        {"metadata": {"content_kind": "document_summary"}},
        {"metadata": {"chunk_set_id": "v2"}},
        {"metadata": {"content_kind": []}},
    ],
)
def test_invalid_inputs_are_excluded_at_both_steps(changes: dict[str, object]) -> None:
    current = CHUNK.model_copy(update=changes)
    with pytest.raises(ValueError):
        GraphSourceRow.capture(SCOPE, 1, "v1", current)
    assert verify(current=current) is None


def test_source_must_identify_one_row_in_one_build() -> None:
    with pytest.raises(ValueError):
        replace(SCOPE, build_id="")
    with pytest.raises(ValueError):
        replace(SCOPE, source_id=0)
    with pytest.raises(ValueError):
        GraphSourceRow.capture(SCOPE, 0, "v1", CHUNK)
