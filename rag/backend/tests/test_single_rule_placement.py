"""構造化出力の規則を、指示の本文か応答 schema の項目の説明の 1 か所にだけ置く契約（#5250）。

項目の説明は送る時に system の指示の最後の Step になる（``pr_backend_core.response_schema``）。
モデルに送る最初のターン（system に説明の Step を足した文と、利用者側の指示）で、同じ規則が
2 回入らないことを確かめる。
"""

from __future__ import annotations

from pr_backend_core.response_schema import with_schema_field_guide

from app.rag.document_summary import DOCUMENT_SUMMARY_RESPONSE_SCHEMA
from app.rag.ingestion_prompts import DOCUMENT_SUMMARY_PROMPT


def test_document_summary_rules_follow_the_editable_instruction() -> None:
    """要約の summary の書き方は、利用者が編集できる指示にだけ置く。"""
    guided, _schema = with_schema_field_guide(
        DOCUMENT_SUMMARY_PROMPT, DOCUMENT_SUMMARY_RESPONSE_SCHEMA
    )
    assert "description" not in DOCUMENT_SUMMARY_RESPONSE_SCHEMA["properties"]["summary"]
    for rule in ("3〜5 文", "文書の本文と同じ言語"):
        assert rule in DOCUMENT_SUMMARY_PROMPT
        assert guided.count(rule) == 1
    # topics の「本文の語のまま」は、片方だけにすると守られる数が減ったので両方に置く（#5250）。
    assert "本文の語のまま" in DOCUMENT_SUMMARY_PROMPT
    assert (
        "本文の語のまま" in DOCUMENT_SUMMARY_RESPONSE_SCHEMA["properties"]["topics"]["description"]
    )
    assert guided.count("本文の語のまま") == 2
