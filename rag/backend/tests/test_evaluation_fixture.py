"""リポジトリ同梱の評価セットと負荷の例の契約テスト。"""

import json
import re
from pathlib import Path

from pr_evaluation_scoring import contains_normalized

from app.rag.search_load_cli import SearchLoadScenario
from app.schemas.evaluation import EvaluationRunRequest
from tests.evaluation_set_support import referenced_files


def test_search_load_example_matches_load_schema() -> None:
    """search load example は p95 gate CLI の scenario schema と一致する。"""
    repo_root = Path(__file__).resolve().parents[2]
    payload = json.loads(
        (repo_root / "evaluation/search-load.example.json").read_text(encoding="utf-8")
    )

    scenario = SearchLoadScenario.model_validate(payload)

    assert scenario.cases
    assert scenario.repeat > 0
    assert scenario.concurrency > 0
    assert scenario.thresholds.server_p95_ms is not None
    assert all(case.top_k > 0 for case in scenario.cases)
    assert all(value > 0 for value in scenario.thresholds.stage_p95_ms.values())


def test_business_support_set_has_answers_and_its_corpus_exists() -> None:
    """業務支援の合成の評価セット（#1231）は、答えと根拠が同梱の資料にある。"""
    corpus = Path(__file__).resolve().parents[2] / "evaluation/business-support"
    payload = json.loads((corpus / "business-support.json").read_text(encoding="utf-8"))
    request = EvaluationRunRequest.model_validate(payload)

    # 確認・現場のデータ・資料に答えが無い質問も、期待する返し方を標準回答に書く。
    assert all(case.standard_answer for case in request.cases)
    # 必要な根拠の語句は、指した資料の原稿に実際に書いてある（架空の値を足さない）。
    evidence = [item for case in request.cases for item in case.required_evidence]
    assert evidence
    for item in evidence:
        assert item.document_id is not None and item.document_id.startswith("file:")
        # 評価セットの根拠は本文の語句で書く（ページ・章節だけの根拠は Excel の取込で作る。#2065）。
        assert item.text is not None, item.id
        source = corpus / "sources" / f"{Path(item.document_id.removeprefix('file:')).stem}.html"
        text = re.sub(r"<[^>]+>", "", source.read_text(encoding="utf-8"))
        assert contains_normalized(text, item.text), item.id
    names = referenced_files(payload)
    assert names
    assert all((corpus / name).is_file() for name in names)
    assert all(
        (corpus / "sources" / f"{Path(name).stem}.html").is_file()
        for name in names
        if name.endswith(".pdf")
    )


def test_business_support_guides_are_valid() -> None:
    """C（業務ガイドあり）の業務ガイド（#1289）は、検証を通り、同梱の資料だけを参照する。"""
    from app.rag.support_guide import validate_content
    from app.schemas.support_guide import SupportGuideContent

    corpus = Path(__file__).resolve().parents[2] / "evaluation/business-support"
    payload = json.loads((corpus / "support-guides.json").read_text(encoding="utf-8"))
    guides = [SupportGuideContent.model_validate(raw) for raw in payload["guides"]]
    assert guides
    for guide in guides:
        assert not validate_content(guide), guide.title
        for reference in (item for step in guide.steps for item in step.references):
            assert reference.document_id.startswith("file:")
            assert (corpus / reference.document_id.removeprefix("file:")).is_file()
