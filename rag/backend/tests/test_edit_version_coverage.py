"""更新の API は、編集を始めたときの版を求める（D-7584・#7588）。

ここに載せるのは、版を求めない更新の API と、その理由だけ。
"""

from __future__ import annotations

from pr_system_settings.edit_version_coverage import assert_updates_require_version

from app.main import app

_ONE_VALUE = "1 つの値だけを変える"
_LATER_DOCUMENTS = "#7588 の RAG の文書とナレッジベースの PR で版を求める"
_LATER_SETTINGS = "#7588 の RAG の設定と NL2SQL の PR で版を求める"

UPDATES_WITHOUT_VERSION = {
    "PATCH /api/document-categories/{category_id}": _ONE_VALUE,
    "PUT /api/documents/{document_id}/superseded-by": _ONE_VALUE,
    "PATCH /api/documents/{document_id}/recipes/{recipe_id}/review-edits": "直した要素だけを送る",
    "PUT /api/documents/{document_id}/sections": "base_revision を比べる（最初は版が無い）",
    "PUT /api/search-answer-profiles/{search_answer_profile_id}/approved-faq/settings": _ONE_VALUE,
    "PATCH /api/settings/answer-records": _ONE_VALUE,
    "PATCH /api/settings/entity-index": _ONE_VALUE,
    "PATCH /api/settings/evaluation-suite": _ONE_VALUE,
    "PATCH /api/settings/preprocess": _ONE_VALUE,
    "PATCH /api/settings/vector-index": _ONE_VALUE,
    "PUT /api/documents/{document_id}/classification": _LATER_DOCUMENTS,
    "PUT /api/documents/{document_id}/knowledge-bases": _LATER_DOCUMENTS,
    "PUT /api/documents/{document_id}/recipes/{recipe_id}": _LATER_DOCUMENTS,
    "PUT /api/knowledge-bases/{knowledge_base_id}/extraction-fields": _LATER_DOCUMENTS,
    "PUT /api/settings/answer-prompts/{key}": _LATER_SETTINGS,
    "PATCH /api/settings/answering": _LATER_SETTINGS,
    "PATCH /api/settings/chunking": _LATER_SETTINGS,
    "PATCH /api/settings/extraction-fields": _LATER_DOCUMENTS,
    "PATCH /api/settings/file-type-defaults": _LATER_SETTINGS,
    "PATCH /api/settings/parser-adapters": _LATER_SETTINGS,
    "PATCH /api/settings/pipeline": _LATER_SETTINGS,
    "PATCH /api/settings/section-rules": _LATER_SETTINGS,
}


def test_updates_require_the_edited_version() -> None:
    assert_updates_require_version(app.openapi(), UPDATES_WITHOUT_VERSION)
