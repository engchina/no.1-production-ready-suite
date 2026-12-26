"""業務ガイドの手順ごとの検索と参照の頁の固定(#2395)。OCI・Oracle はスタブ(合成の fixture)。"""

from __future__ import annotations

import json
from typing import Any

import pytest

from app.config import Settings
from app.rag.answer_engine import AnswerEngine
from app.rag.support_guide_runtime import apply_guide_to_diagnostics
from app.schemas.search import RetrievedChunk, SearchMode, SearchRequest
from tests.test_answer_engine import FakeGenAi, FakeOracle, _doc_chunk, _evidence_ids, _fake_llm


class GuideStepOracle(FakeOracle):
    """質問の文では手順 A の資料だけを、手順 B の題名・参照の頁でだけ手順 B の資料を返す。"""

    def __init__(self) -> None:
        super().__init__()
        self.calls: list[tuple[str, dict[str, str]]] = []
        self.step_a = _doc_chunk("doc-a", "設定 A は画面 A で変更します。")
        self.step_b = _doc_chunk("doc-b", "設定 A を変えたあとは、画面 B で反映ボタンを押します。")
        self.page = _doc_chunk("doc-c", "画面 B の項目の説明です。反映の前に確認します。")
        # 参照の2〜3ページに保存された原文。検索スタブも実際のページ位置を返す。
        self.page.metadata.update(page_start=2, page_end=2, parent_page_start=2, parent_page_end=3)

    async def hybrid_search(
        self,
        query: str,
        embedding: list[float],
        top_k: int,
        mode: SearchMode = SearchMode.HYBRID,
        filters: dict[str, str] | None = None,
    ) -> list[RetrievedChunk]:
        filters = dict(filters or {})
        self.calls.append((query, filters))
        if "page_ranges" in filters:
            return [self.page]
        return [self.step_b] if "画面 B" in query else [self.step_a]

    async def context_group_siblings(
        self,
        anchors: list[RetrievedChunk],
        *,
        max_chunks_per_group: int,
        neighbor_child_count: int | None = None,
    ) -> list[RetrievedChunk]:
        return []


def _guide(decision: str = "answer") -> dict[str, Any]:
    return {
        "guide_id": "g-1",
        "revision": 2,
        "decision": decision,
        "step_plan": [
            {"id": "s1", "title": "画面 A で変える", "references": []},
            {
                "id": "s2",
                "title": "画面 B で反映する",
                "references": [
                    {
                        "document_id": "doc-c",
                        "title": "文書 C",
                        "page_ranges": [{"page_start": 2, "page_end": 3}],
                    }
                ],
            },
        ],
    }


async def _answer(monkeypatch: pytest.MonkeyPatch, oracle: GuideStepOracle, **settings: Any) -> Any:
    import rag_engine.adapters.oci as engine_oci

    monkeypatch.setattr(engine_oci, "parse_text_response", _fake_llm)
    engine = AnswerEngine(
        Settings(
            rag_rerank_enabled=False,
            **{"rag_support_guide_enabled": True, **settings},
        ),
        oracle=oracle,  # type: ignore[arg-type]
        genai=FakeGenAi(),  # type: ignore[arg-type]
    )
    return await engine.run(
        SearchRequest(query="設定 A の変更方法は？", filters={"knowledge_base_id": "kb-1"})
    )


async def test_guide_steps_skip_without_answer_decision_or_when_disabled(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """確認のガイド、設定で無効なときは手順ごとに検索しない。"""
    oracle = GuideStepOracle()
    outcome = await _answer(monkeypatch, oracle, rag_support_guide=_guide(decision="clarify"))
    assert "guide_step_retrieval" not in outcome.diagnostics
    assert "doc-b:c1" not in _evidence_ids(outcome)

    disabled = GuideStepOracle()
    outcome = await _answer(
        monkeypatch,
        disabled,
        rag_support_guide=_guide(),
        rag_guide_step_retrieval_enabled=False,
    )
    assert outcome.diagnostics["guide_step_retrieval"]["skipped"] == "disabled"
    assert not any("page_ranges" in filters for _, filters in disabled.calls)


def test_with_page_ranges_intersects_user_scope() -> None:
    """利用者の確認で絞った頁の範囲があれば、重なる頁だけを検索する(範囲を広げない)。"""
    from app.rag.answer_engine import _with_page_ranges

    wanted = [{"document_id": "doc-c", "page_start": 2, "page_end": 5}]
    plain = _with_page_ranges({"knowledge_base_id": "kb-1"}, wanted)
    assert plain is not None
    assert json.loads(plain["page_ranges"]) == wanted
    scoped = _with_page_ranges(
        {"page_ranges": json.dumps([{"document_id": "doc-c", "page_start": 4, "page_end": 9}])},
        wanted,
    )
    assert scoped is not None
    assert json.loads(scoped["page_ranges"]) == [
        {"document_id": "doc-c", "page_start": 4, "page_end": 5}
    ]
    other = json.dumps([{"document_id": "doc-x", "page_start": 1, "page_end": 2}])
    assert _with_page_ranges({"page_ranges": other}, wanted) is None


def test_with_page_ranges_keeps_sheet_rows_apart_from_pages() -> None:
    """表計算のシートの行の範囲(#2663)は、同じシートの行とだけ重ね、頁の範囲とは重ねない。"""
    from app.rag.answer_engine import _with_page_ranges

    wanted = [{"document_id": "doc-s", "sheet_name": "シートA", "row_start": 40, "row_end": 50}]
    plain = _with_page_ranges({}, wanted)
    assert plain is not None
    assert json.loads(plain["page_ranges"]) == [
        {
            "document_id": "doc-s",
            "page_start": None,
            "page_end": None,
            "sheet_name": "シートA",
            "row_start": 40,
            "row_end": 50,
        }
    ]

    def scope(*items: dict[str, Any]) -> dict[str, str]:
        return {"page_ranges": json.dumps(list(items))}

    rows = _with_page_ranges(
        scope({"document_id": "doc-s", "sheet_name": "シートA", "row_start": 45}), wanted
    )
    assert rows is not None
    assert json.loads(rows["page_ranges"])[0]["row_start"] == 45
    whole = _with_page_ranges(scope({"document_id": "doc-s"}), wanted)
    assert whole is not None
    assert json.loads(whole["page_ranges"])[0]["sheet_name"] == "シートA"
    other_sheet = scope({"document_id": "doc-s", "sheet_name": "シートB", "row_start": 45})
    assert _with_page_ranges(other_sheet, wanted) is None
    pages = scope({"document_id": "doc-s", "page_start": 40, "page_end": 50})
    assert _with_page_ranges(pages, wanted) is None


async def test_guide_step_sheet_reference_searches_sheet_rows(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """表計算の資料を参照する手順は、シートの行に絞って検索する(行を頁として絞らない。#2663)。"""
    oracle = GuideStepOracle()
    guide = _guide()
    guide["step_plan"][1]["references"] = [
        {
            "document_id": "doc-c",
            "title": "表計算 C",
            "page_ranges": [],
            "sheet_ranges": [{"sheet_name": "シートA", "row_start": 42, "row_end": 45}],
        }
    ]

    await _answer(monkeypatch, oracle, rag_support_guide=guide)

    page_filters = [filters for _, filters in oracle.calls if "page_ranges" in filters]
    assert page_filters
    assert json.loads(page_filters[0]["page_ranges"]) == [
        {
            "document_id": "doc-c",
            "page_start": None,
            "page_end": None,
            "sheet_name": "シートA",
            "row_start": 42,
            "row_end": 45,
        }
    ]


def test_build_engine_settings_passes_guide_step_settings(tmp_path: Any) -> None:
    """手順ごとの検索の設定と追加の検索の枠を rag_engine の設定へ渡す。"""
    from app.rag.answer_engine import build_engine_settings

    off = build_engine_settings(Settings(_env_file=None), output_dir=tmp_path)
    assert off.guide_step_retrieval_enabled is False
    default = build_engine_settings(Settings(rag_support_guide_enabled=True), output_dir=tmp_path)
    custom = build_engine_settings(
        Settings(
            rag_guide_step_retrieval_enabled=False,
            rag_guide_step_max_queries=2,
            rag_guide_step_chunks_per_step=3,
            rag_guide_step_deadline_seconds=2.5,
            rag_extra_retrieval_max_queries=5,
        ),
        output_dir=tmp_path,
    )

    assert default.guide_step_retrieval_enabled is True
    assert (default.guide_step_max_queries, default.extra_retrieval_max_queries) == (4, 8)
    # 手順の多い業務ガイドで後ろの手順が残らないよう、期限の既定は上限の 60 秒（#2826）。
    assert default.guide_step_deadline_seconds == 60.0
    assert custom.guide_step_retrieval_enabled is False
    assert (custom.guide_step_max_queries, custom.guide_step_chunks_per_step) == (2, 3)
    assert custom.guide_step_deadline_seconds == 2.5
    assert custom.extra_retrieval_max_queries == 5


def test_step_retrieval_record_goes_to_guide_diagnostics_not_envelope() -> None:
    diagnostics: dict[str, Any] = {
        "envelope": {"outcome": "answered"},
        "guide_step_retrieval": {"steps": [{"id": "s2", "evidence_count": 1}]},
    }

    apply_guide_to_diagnostics(diagnostics, {"guide_id": "g-1", "revision": 2})

    assert diagnostics["guide"]["step_retrieval"]["steps"][0]["id"] == "s2"
    assert "step_retrieval" not in diagnostics["envelope"]["guide"]
    assert "guide_step_retrieval" not in diagnostics


def test_step_coverage_and_embedding_go_to_guide_diagnostics() -> None:
    """手順の充足と embedding の呼び出しを業務ガイドの記録に移す（#2686。envelope は除く）。"""
    diagnostics: dict[str, Any] = {
        "envelope": {"outcome": "conditional"},
        "guide_step_coverage": [{"step_id": "s1", "status": "unused", "required": True}],
        "guide_step_embedding": {"calls": 1, "texts": 4, "elapsed_ms": 30, "failed": False},
    }

    apply_guide_to_diagnostics(diagnostics, {"guide_id": "g-1", "revision": 2})

    assert diagnostics["guide"]["step_coverage"] == [
        {"step_id": "s1", "status": "unused", "required": True}
    ]
    assert diagnostics["guide"]["step_embedding"]["calls"] == 1
    assert "step_retrieval" not in diagnostics["guide"]
    assert {"step_coverage", "step_embedding"}.isdisjoint(diagnostics["envelope"]["guide"])
    assert {"guide_step_coverage", "guide_step_embedding"}.isdisjoint(diagnostics)


async def test_master_off_discards_stale_guide_and_does_not_run_step_retrieval(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    oracle = GuideStepOracle()
    outcome = await _answer(
        monkeypatch,
        oracle,
        rag_support_guide_enabled=False,
        rag_guide_step_retrieval_enabled=True,
        rag_support_guide=_guide(),
    )
    assert "guide_step_retrieval" not in outcome.diagnostics
    assert not any("page_ranges" in filters for _, filters in oracle.calls)
    assert "doc-b:c1" not in _evidence_ids(outcome)
