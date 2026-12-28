"""検索・回答プロファイル単位の登録済みQ&A（質問と回答だけ。#5107）の API。"""

import asyncio
import io
from typing import cast

import pytest
from openpyxl import Workbook, load_workbook  # type: ignore[import-untyped]
from rag_engine.knowledge.approved_faq import ApprovedFaqSuggestion

from app.api.routes import search_answer_profile_knowledge as knowledge_route
from app.clients.oracle import OracleClient
from app.config import get_settings
from app.main import app
from app.rag import approved_faq_answer
from tests.search_answer_profile_support import FakeKnowledgeOracle
from tests.support import AsgiTestClient

client = AsgiTestClient(app)
BASE = "/api/search-answer-profiles/bv-1/approved-faq"


@pytest.fixture
def fake_oracle(monkeypatch: pytest.MonkeyPatch) -> FakeKnowledgeOracle:
    fake = FakeKnowledgeOracle()
    monkeypatch.setattr(knowledge_route, "OracleClient", lambda: fake)
    monkeypatch.setattr(approved_faq_answer, "OciGenAiClient", StubGenAi)
    return fake


class StubGenAi:
    """意味照合の embedding を決定論化する(外部 OCI を呼ばない)。"""

    def __init__(self, *args: object, **kwargs: object) -> None:
        pass

    async def embed(self, texts: list[str], *, input_type: str = "") -> list[list[float]]:
        return [[1.0 if "取り消" in text else 0.0, 1.0] + [0.0] * 1534 for text in texts]


def _suggest(oracle: FakeKnowledgeOracle, query: str) -> list[ApprovedFaqSuggestion]:
    """MCP の rag_chat が回答の前に使う候補の照合。"""
    return asyncio.run(
        approved_faq_answer.approved_faq_candidates(
            cast(OracleClient, oracle),
            "bv-1",
            query,
            get_settings(),
        )
    )


def _excel(header: list[str], rows: list[tuple[str, ...]]) -> bytes:
    workbook = Workbook()
    sheet = workbook.active
    assert sheet is not None
    sheet.append(header)
    for row in rows:
        sheet.append(list(row))
    buffer = io.BytesIO()
    workbook.save(buffer)
    return buffer.getvalue()


def test_add_list_suggest_and_delete_approved_faq(fake_oracle: FakeKnowledgeOracle) -> None:
    added = client.post(
        BASE, json={"question": "受注を取り消すには？", "answer": "受注一覧で取消を押します。"}
    )
    assert added.status_code == 200
    records = added.json()["data"]["records"]
    assert records == [
        {"id": records[0]["id"], "question": "受注を取り消すには？", "answer": records[0]["answer"]}
    ]
    faq_id = records[0]["id"]

    listed = client.get(BASE).json()["data"]
    assert listed["records"][0]["answer"] == "受注一覧で取消を押します。"
    # 候補の下限と件数は全体設定の値（画面の説明に出す。設定欄は無い）。
    assert (listed["min_score"], listed["max_suggestions"]) == (0.92, 3)

    (suggested,) = _suggest(fake_oracle, "受注を取り消すには？")
    assert suggested.record.id == faq_id
    assert suggested.record.question == "受注を取り消すには？"
    assert suggested.record.approved_answer == "受注一覧で取消を押します。"
    assert suggested.score == 1.0
    # 一致度が下限未満の FAQ は出さない。
    assert _suggest(fake_oracle, "在庫の棚卸し手順") == []

    deleted = client.post(f"{BASE}/delete", json={"ids": [faq_id]})
    assert deleted.json()["data"]["deleted_count"] == 1
    assert client.get(BASE).json()["data"]["records"] == []


def test_removed_fields_and_endpoints_are_gone(fake_oracle: FakeKnowledgeOracle) -> None:
    """当てはめない質問・対象のナレッジベース・確かめ直しは無い（#5107）。"""
    added = client.post(
        BASE,
        json={
            "question": "合成の質問",
            "answer": "合成の回答",
            "negative_questions": ["別の質問"],
            "target_knowledge_base_ids": ["kb-1"],
        },
    )
    assert added.status_code == 200
    records = fake_oracle.payloads[("bv-1", "approved_faq")]["records"]
    assert isinstance(records, list) and len(records) == 1
    record = records[0]
    assert set(record) == {"id", "question", "approved_answer", "status", "source", "timestamps"}
    faq_id = record["id"]
    assert client.post(f"{BASE}/{faq_id}/confirm", json={}).status_code in {404, 405}
    negative = client.put(f"{BASE}/{faq_id}/negative-questions", json={"negative_questions": []})
    assert negative.status_code in {404, 405}


def test_excel_reads_only_question_and_answer_columns(fake_oracle: FakeKnowledgeOracle) -> None:
    content = _excel(
        ["QUESTION", "ANSWER", "NEGATIVE_QUESTIONS", "TARGET_KNOWLEDGE_BASES"],
        [
            ("受注を登録するには？", "受注入力画面で登録します。", "別の質問", "kb-9"),
            ("", "", "", ""),
        ],
    )
    files = {"file": ("faq.xlsx", content, "application/octet-stream")}

    preview = client.post(f"{BASE}/import/preview", files=files)
    assert preview.status_code == 200
    assert preview.json()["data"] == {
        "total": 1,
        "rows": [
            {"question": "受注を登録するには？", "answer": "受注入力画面で登録します。", "row": 2}
        ],
    }

    imported = client.post(f"{BASE}/import", files=files, data={"mode": "INSERT"})
    assert imported.json()["data"]["inserted_count"] == 1
    again = client.post(f"{BASE}/import", files=files, data={"mode": "INSERT"})
    assert again.json()["data"]["inserted_count"] == 0
    assert len(again.json()["data"]["records"]) == 1

    bad = client.post(f"{BASE}/import/preview", files={"file": ("faq.csv", b"a,b", "text/csv")})
    assert bad.status_code == 422


def test_template_has_only_the_question_and_answer_columns(
    fake_oracle: FakeKnowledgeOracle,
) -> None:
    response = client.get(f"{BASE}/import/template")

    assert response.status_code == 200
    assert 'filename="approved_faq_template.xlsx"' in response.headers["content-disposition"]
    sheet = load_workbook(io.BytesIO(response.content)).active
    assert [cell.value for cell in sheet[1]] == ["QUESTION", "ANSWER"]
    assert sheet.max_row == 1
    # テンプレートをそのまま取り込める形（行が無いので取込行は 0 件の扱い）。
    assert (
        client.get("/api/search-answer-profiles/bv-9/approved-faq/import/template").status_code
        == 404
    )


@pytest.mark.parametrize(
    ("payload", "message"),
    [
        ({"question": "  ", "answer": "a"}, "質問を入力してください。"),
        ({"question": "q", "answer": ""}, "回答を入力してください。"),
    ],
    ids=["question", "answer"],
)
def test_add_rejects_blank_fields_like_the_screen(
    fake_oracle: FakeKnowledgeOracle, payload: dict[str, str], message: str
) -> None:
    """FAQ の追加の未入力は、画面の欄の下と同じ文言で欄を指す 422（#541）。"""
    response = client.post(BASE, json=payload)
    assert response.status_code == 422
    assert response.json()["error_messages"] == [message]


def test_suggestion_toggle_is_kept_across_faq_edits_and_stops_suggestions(
    fake_oracle: FakeKnowledgeOracle,
) -> None:
    """候補の提示は検索・回答プロファイルごとにオン / オフでき、未設定はオン(#684)。"""
    assert client.get(BASE).json()["data"]["enabled"] is True
    client.post(BASE, json={"question": "受注を取り消すには？", "answer": "取消を押します。"})

    off = client.put(f"{BASE}/settings", json={"enabled": False})
    assert off.status_code == 200
    assert off.json()["data"]["enabled"] is False
    # FAQ を追加・削除しても設定は消えない。
    client.post(BASE, json={"question": "受注を登録するには？", "answer": "登録を押します。"})
    assert client.get(BASE).json()["data"]["enabled"] is False
    assert _suggest(fake_oracle, "受注を取り消すには？") == []

    client.put(f"{BASE}/settings", json={"enabled": True})
    assert _suggest(fake_oracle, "受注を取り消すには？")
    # 「そのまま返す」の設定は無い。
    assert client.put(f"{BASE}/settings", json={"direct_answer_enabled": True}).status_code == 422


def test_suggestions_use_the_min_score_and_the_max_count_settings(
    fake_oracle: FakeKnowledgeOracle, monkeypatch: pytest.MonkeyPatch
) -> None:
    """候補は RAG_APPROVED_FAQ_MIN_SCORE 以上を最大 RAG_APPROVED_FAQ_MAX_SUGGESTIONS 件。"""
    monkeypatch.setattr(get_settings(), "rag_approved_faq_semantic_enabled", False)
    for index in range(5):
        client.post(BASE, json={"question": f"合成の質問 {index}", "answer": f"回答 {index}"})
    client.post(BASE, json={"question": "合成の質問", "answer": "完全一致の回答"})

    monkeypatch.setattr(get_settings(), "rag_approved_faq_min_score", 0.9)
    loose = _suggest(fake_oracle, "合成の質問")
    assert len(loose) == 3
    assert loose[0].record.approved_answer == "完全一致の回答"

    monkeypatch.setattr(get_settings(), "rag_approved_faq_max_suggestions", 1)
    one = _suggest(fake_oracle, "合成の質問")
    assert [item.record.approved_answer for item in one] == ["完全一致の回答"]

    monkeypatch.setattr(get_settings(), "rag_approved_faq_max_suggestions", 3)
    monkeypatch.setattr(get_settings(), "rag_approved_faq_min_score", 0.99)
    strict = _suggest(fake_oracle, "合成の質問 9")
    assert strict == []
