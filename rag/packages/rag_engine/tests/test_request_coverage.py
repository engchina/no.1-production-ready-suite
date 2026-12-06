"""要求ごとの根拠の覆域と、根拠の無い要求だけの再検索（#1279）。外部 I/O と LLM は使わない。"""

from __future__ import annotations

import re

from rag_engine.generation.answer_models import AnswerContext, AnswerRecord
from rag_engine.retrieval.context_builder import ContextChildEvidence, ContextParentEvidence
from rag_engine.retrieval.request_coverage import coverage_targets

_VOCABULARY = re.compile("請求書|請求|再発行|受注|登録|方法|業務|種別|追加|担当|インボイス|承認|取消|締め|語[0-9]")


def split(text: str) -> list[str]:
    """決定的な分かち書きのスタブ（語彙の一致だけ）。"""
    return _VOCABULARY.findall(text)


def record(uid: str, text: str, level: str = "parent") -> AnswerRecord:
    return AnswerRecord(
        id=uid,
        engine="docling",
        engine_label="Docling",
        page=1,
        seq_no=1,
        category="Chunk",
        text=text,
        source="manual.pdf",
        source_run_id="source",
        chunk_id=uid,
        chunk_uid=f"run:{uid}",
        chunk_level=level,
    )


def parent(uid: str, text: str, child_text: str = "") -> ContextParentEvidence:
    children = (ContextChildEvidence(record(f"{uid}c", child_text, "child"), "retrieved_anchor", "top"),) if child_text else ()
    return ContextParentEvidence(record=record(uid, text), role="synthesis_parent", reason="top", children=children)


def context(*parents: ContextParentEvidence) -> AnswerContext:
    return AnswerContext(records=[p.record for p in parents], text="x", evidence_tree=tuple(parents))


QUESTION = "受注の登録方法は？請求書の再発行方法は？"


def test_request_registration_does_not_assess_evidence() -> None:
    targets = coverage_targets(QUESTION, split)
    assert [t.id for t in targets] == ["Q1"]
    assert targets[0].text == QUESTION


def test_background_sentence_is_not_assessed() -> None:
    targets = coverage_targets("先月から担当が変わった。受注の登録方法を教えてください。", split)

    assert [t.kind for t in targets] == ["request"]


def test_parallel_targets_are_assessed_separately() -> None:
    # 「AとBを追加」は対象ごとに判定する（親の文は一方だけで足りてしまう）。
    targets = coverage_targets("業務と種別を追加したい。", split)

    assert [t.text for t in targets] == ["業務と種別を追加したい。"]
