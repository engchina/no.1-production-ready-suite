"""略称付きの番号と、引用元で同じ番号を持つ章節を分ける（#6770）。"""

import json
from typing import Any

import pytest

from app.rag.answer_engine import _SearchState
from app.rag.cross_references import (
    REFERENCE_RESOLUTION_VERSION_KEY,
    REFERENCE_TARGETS_KEY,
    ReferenceTarget,
    SectionIndex,
    annotate_cross_references,
    apply_reference_search_context,
    reference_targets,
    resolve_reference_specs,
)
from app.rag.reference_graph import MAX_DECLARATIONS, bind_declarations
from app.schemas.search import RetrievedChunk
from tests.test_cross_references import ReferenceOracle, _chunk, _engine
from tests.test_reference_expansion_plan import chunk


def _declaration(title: str = "合成文書乙") -> RetrievedChunk:
    row = chunk("decl", "宣言")
    row.text = title + "（以下「甲」という。）"
    return row


def _links(text: str) -> list[ReferenceTarget]:
    source = _chunk(
        2, text, "見本 > 第三条", source_parser="xml_tree_json", engine_search_text=text
    )
    chunks = [
        _chunk(0, _declaration().text, "見本 > 序"),
        _chunk(1, "引用元にだけある本文。", "見本 > 第一条"),
        source,
    ]
    annotate_cross_references(chunks)
    if "甲" in text and "。第一条" not in text:
        assert apply_reference_search_context(chunks) == 0
        assert source.metadata["engine_search_text"] == text == source.text
        assert "合成文書乙" not in str(source.metadata[REFERENCE_TARGETS_KEY])
    return reference_targets(source.metadata)


def test_declared_number_does_not_add_local_text_or_reconnect_in_wiki() -> None:
    [target] = _links("甲第一条第一項に規定する。")
    assert target.label == "甲第一条第一項" and target.declared_alias == "甲"
    assert not target.resolved and target.document_title is None
    lookup = SectionIndex(["見本 > 第一条"])
    assert resolve_reference_specs([target.spec], lookup) == [target]
    [same_number] = _links("甲第三条第一項に規定する。")
    assert same_number.declared_alias == "甲"
    [local] = _links("第一条第一項に規定する。")
    assert local.section_path == "見本 > 第一条"


def test_plain_and_qualified_occurrences_remain_distinct() -> None:
    text = "甲第一条第一項に規定する。第一条第二項に規定する。甲第一条第三項に規定する。"
    links = _links(text)
    source = chunk("s", "見本 > 第三条", links)
    source.text = text
    bound = bind_declarations(source, links, [_declaration()])
    assert {(t.label, t.document_title, t.section_path) for t in bound} == {
        ("甲第一条第一項", "合成文書乙", None),
        ("第一条第二項", None, "見本 > 第一条"),
        ("甲第一条第三項", "合成文書乙", None),
    }


def test_ambiguous_derived_old_and_missing_declarations_never_restore_local_link() -> None:
    text = "甲第一条第一項に規定する。"
    links = _links(text)
    source = chunk("s", "第三条", links)
    source.text = text
    a, b, summary, old = _declaration(), _declaration("合成文書丙"), _declaration(), _declaration()
    summary.metadata["content_kind"] = "document_summary"
    old.metadata["chunk_set_id"] = "old"
    for rows in ([], [a, b], [old], [summary], [a] * (MAX_DECLARATIONS + 1)):
        assert bind_declarations(source, links, rows) == links
    stored = links[0].to_dict()
    stored.update(document_title="別の文書", section_path="第一条")
    assert ReferenceTarget.from_dict(stored) == links[0]


class _Visible(ReferenceOracle):
    calls = 0

    async def retrieval_alias_declarations(
        self, filters: dict[str, str], **kwargs: Any
    ) -> list[RetrievedChunk]:
        assert filters == {"category_name": "範囲"}
        assert kwargs == {"document_id": "synthetic-doc", "chunk_set_id": "version-a"}
        self.calls += 1
        return [_declaration()]


@pytest.mark.parametrize("version", ["current", "unique-v3", None])
async def test_answer_checks_authorized_declaration_before_section_lookup(
    version: str | None,
) -> None:
    text = "甲第一条第一項に規定する。"
    anchor = chunk("s", "見本 > 第三条", _links(text))
    anchor.text = text
    if version != "current":
        anchor.metadata[REFERENCE_TARGETS_KEY] = json.dumps(
            [ReferenceTarget("第一条第一項", "article", "1", section_path="第一条").to_dict()]
        )
        if version:
            anchor.metadata[REFERENCE_RESOLUTION_VERSION_KEY] = version
        else:
            anchor.metadata.pop(REFERENCE_RESOLUTION_VERSION_KEY)
    oracle = _Visible([anchor], [])
    engine = _engine(oracle)
    state = _SearchState()
    for _ in range(2):
        [link] = await engine._anchor_reference_targets({"category_name": "範囲"}, state, anchor)
        assert link.document_title == "合成文書乙" and not link.section_path
    assert oracle.calls == 1 and not state.reference_section_indexes


@pytest.mark.parametrize("tail", ["。同条第二項", "及び甲第一条第二項", "及び第二条第二項"])
def test_declaration_carries_over_to_an_enumeration(tail: str) -> None:
    text = "甲第一条第一項" + tail + "に規定する。"
    if tail.startswith("。"):
        text = text.replace("。", "に規定する。", 1)
    links = _links(text)
    assert len(links) == 2 and all(link.declared_alias == "甲" for link in links)
    source = chunk("s", "第三条", links)
    source.text = text
    assert all(
        link.document_title == "合成文書乙"
        for link in bind_declarations(source, links, [_declaration()])
    )


def test_multiple_declarations_on_one_line_are_not_unique() -> None:
    a = _declaration()
    a.text += _declaration("合成文書丙").text
    source = chunk("s", "第三条")
    source.text = "甲第一条第一項に規定する。"
    links = _links(source.text)
    assert bind_declarations(source, links, [a]) == links


def test_alias_matching_the_file_name_is_not_resolved_as_a_local_title() -> None:
    rows = [
        _chunk(0, "合成文書乙（以下「甲規程」という。）", "見本 > 第一条"),
        _chunk(1, "甲規程第一条第一項に規定する。", "見本 > 第二条"),
    ]
    annotate_cross_references(rows, document_title="甲規程.pdf")
    [link] = reference_targets(rows[1].metadata)
    assert link.declared_alias == "甲規程" and not link.resolved


async def test_old_bare_numbers_keep_stored_paths_without_additional_reads() -> None:
    from rag_engine.resources.deadline import Deadline

    stored = ReferenceTarget("第一条第一項", "article", "1", section_path="見本 > 第一条")
    oracle = _Visible([], [])
    engine = _engine(oracle)
    state = _SearchState(deadline=Deadline(0))
    for i in range(20):
        row = chunk(str(i), "見本 > 第二条", [stored])
        row.document_id = str(i)
        row.metadata[REFERENCE_RESOLUTION_VERSION_KEY] = "unique-v3"
        row.text = "第一条第一項に規定する。"
        assert await engine._anchor_reference_targets({}, state, row) == [stored]
    assert not oracle.calls and not state.reference_section_indexes


async def test_old_qualified_number_with_truncated_declarations_or_no_time() -> None:
    from rag_engine.resources.deadline import Deadline

    class Limited(_Visible):
        async def retrieval_alias_declarations(
            self, filters: dict[str, str], **kwargs: Any
        ) -> list[RetrievedChunk]:
            self.calls += 1
            return [chunk("x", "見本")] * (MAX_DECLARATIONS + 1)

    oracle = Limited([], [])
    engine = _engine(oracle)
    row = chunk(
        "s",
        "見本 > 第二条",
        [ReferenceTarget("第一条", "article", "1", section_path="見本 > 第一条")],
    )
    row.metadata[REFERENCE_RESOLUTION_VERSION_KEY] = "unique-v3"
    row.text = "甲第一条第一項に規定する。"
    expired = _SearchState(deadline=Deadline(0))
    assert await engine._anchor_reference_targets({}, expired, row) == []
    assert not expired.reference_section_indexes and not expired.degraded_steps()
    assert int(oracle.calls) == 0
    state = _SearchState()
    assert await engine._anchor_reference_targets({}, state, row) == []
    assert oracle.calls == 1 and not state.reference_section_indexes


@pytest.mark.parametrize(
    ("text", "expected"),
    [
        (
            "甲第一条第一項に規定する。同条第二項に規定する。乙第二条第一項に規定する。同条第三項に規定する。",
            [("甲", "1"), ("甲", "1"), ("乙", "2"), ("乙", "2")],
        ),
        (
            "甲第一条第一項及び第二条第二項に規定する。同条第三項に規定する。",
            [("甲", "1"), ("甲", "2"), ("甲", "2")],
        ),
        (
            "甲第一条第一項及び第三条第二項に規定する。乙第二条第一項及び第三条第二項に規定する。",
            [("甲", "1"), ("甲", "3"), ("乙", "2"), ("乙", "3")],
        ),
        (
            "甲規程第一条第一項に規定する。同条第二項に規定する。",
            [("甲規程", "1"), ("甲規程", "1")],
        ),
    ],
)
def test_each_relative_article_preserves_its_own_qualifier(
    text: str, expected: list[tuple[str, str]]
) -> None:
    declarations = []
    for i, alias in enumerate(["甲", "乙", "甲規程"]):
        declaration = chunk(str(i), "見本")
        declaration.text = f"合成文書{alias}（以下「{alias}」という。）"
        declarations.append(declaration)
    source = _chunk(5, text, "見本 > 第四条")
    rows = [_chunk(i, d.text, "見本") for i, d in enumerate(declarations)]
    annotate_cross_references([*rows, _chunk(4, "合成本文", "見本 > 第二条"), source])
    links = reference_targets(source.metadata)
    assert [(t.declared_alias, t.key) for t in links] == expected
    assert all(not t.section_path for t in links)
    anchor = chunk("s", "第四条", links)
    anchor.text = text
    assert [t.document_title for t in bind_declarations(anchor, links, declarations)] == [
        "合成文書" + name for name, _ in expected
    ]


@pytest.mark.parametrize(
    "scope", [{"page_number_min": "2"}, {"section_path": "見本"}, {"source_acl": "a"}]
)
async def test_old_partial_scope_preserves_other_references(scope: dict[str, str]) -> None:
    row = chunk("s", "見本 > 第二条", [])
    row.metadata[REFERENCE_RESOLUTION_VERSION_KEY] = "unique-v3"
    row.text = "甲第一条に規定する。第三章を参照する。なお、第四条に規定する。"
    oracle = ReferenceOracle(
        [row],
        [chunk("a", "見本 > 第一条"), chunk("b", "見本 > 第三章"), chunk("c", "見本 > 第四条")],
    )
    links = await _engine(oracle)._anchor_reference_targets(scope, _SearchState(), row)
    assert [(t.kind, t.key) for t in links] == [("chapter", "3"), ("article", "4")]


@pytest.mark.parametrize(
    "text",
    [
        "第一条に規定する。",
        "本文。第一条に規定する。",
        "なお、第一条に規定する。",
        "見本\n第一条に規定する。",
    ],
)
def test_plain_numbers_after_a_boundary_need_no_declaration_read(text: str) -> None:
    from app.rag.cross_references import may_have_article_alias

    assert not may_have_article_alias(text)


async def test_expired_declaration_read_preserves_other_cached_sections() -> None:
    from rag_engine.resources.deadline import Deadline

    from app.schemas.search import SearchRequest
    from tests.test_reference_expansion_plan import target

    link = _links("甲第一条に規定する。")[0]
    anchor = chunk("s", "見本 > 第三条", [link, target(2)])
    anchor.text = "甲第一条に規定する。第2章を参照する。"
    oracle = _Visible([anchor], [chunk("x", "第2章")])
    engine = _engine(oracle)
    state = _SearchState()
    request = SearchRequest(query="合成の質問")
    await engine._reference_target_chunks({}, state, anchor, target(2), request=request)
    state.deadline = Deadline(0)
    receipt: dict[str, Any] = {}
    result = await engine._reference_expansion(
        request, state, [anchor], existing={"s"}, receipt=receipt
    )
    assert [r.chunk_id for r in result["s"]] == ["x"]
    assert not oracle.calls and not state.degraded_steps()
    assert receipt["sources"][0]["outcome"] == "added"
    assert "deadline" in receipt["sources"][0]["dependency_reasons"]
    assert "deadline" in receipt["stop_reasons"]


async def test_legacy_lookup_skipped_for_time_is_reported() -> None:
    from rag_engine.resources.deadline import Deadline

    from app.schemas.search import SearchRequest

    anchor = chunk("s", "見本 > 第三条")
    anchor.metadata[REFERENCE_RESOLUTION_VERSION_KEY] = "unique-v3"
    anchor.text = "甲第一条に規定する。"
    oracle = _Visible([anchor], [])
    receipt: dict[str, Any] = {}
    state = _SearchState(deadline=Deadline(0))
    await _engine(oracle)._reference_expansion(
        SearchRequest(query="合成の質問"), state, [anchor], existing={"s"}, receipt=receipt
    )
    assert receipt["stop_reasons"] == ["deadline"]
    assert receipt["sources"][0]["dependency_reasons"] == ["deadline"]
    assert not oracle.calls and not state.degraded_steps()
