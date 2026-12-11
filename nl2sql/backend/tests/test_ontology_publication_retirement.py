"""保存済みの旧 Markdown や準備ジョブから、新しい公開版は作成できない。"""

import pytest
from test_nl2sql_ontology_build import _FakeLegacyNl2SqlService

from app.features.nl2sql.ontology_markdown_workspace import (
    PREPARATION,
    MarkdownConfirmRequest,
    MarkdownOntologyWorkspace,
    now,
)
from app.features.nl2sql.ontology_router import OntologyApiRuntime, OntologyMarkdownDraftPatch
from app.features.nl2sql.ontology_service import OntologyGateBlockedError
from app.features.nl2sql.ontology_store import InMemoryOntologyStore, stable_ontology_id
from app.settings import get_settings


@pytest.mark.parametrize("profile_id", ["", "sales"])
def test_global_revision_publish_rejects_new_jobs(profile_id: str) -> None:
    from fastapi import FastAPI
    from fastapi.testclient import TestClient

    from app.features.nl2sql.ontology_router import router

    app = FastAPI()
    app.include_router(router)
    with TestClient(app) as client:
        result = client.post(
            "/nl2sql/ontology/revisions/synthetic/publish",
            json={"etag": "e", "profile_id": profile_id},
            headers={"If-Match": "e", "Idempotency-Key": "retired-publish"},
        )
    assert result.status_code == 422
    assert "MARKDOWN_PREPARATION_REQUIRED" in result.json()["detail"]


def test_legacy_draft_is_read_only_and_old_preparation_cannot_publish(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(get_settings(), "nl2sql_ontology_worker_mode", "external")
    rt = OntologyApiRuntime(
        legacy_service=_FakeLegacyNl2SqlService(), store=InMemoryOntologyStore()
    )
    base = rt.management_profile_view("sales")[1]
    _, draft = rt.create_build_markdown_draft(
        profile_id="sales",
        base_revision_id=base.revision.id,
        payloads=[],
        titles=[],
        markdown="# 旧版の合成定義",
        note="履歴",
    )
    svc = MarkdownOntologyWorkspace(rt)
    state = rt.ontology_markdown_state("sales")
    with pytest.raises(OntologyGateBlockedError, match="旧形式"):
        rt.save_ontology_markdown_draft(
            "sales", OntologyMarkdownDraftPatch(markdown="# 更新", base_etag=draft["etag"])
        )
    with pytest.raises(OntologyGateBlockedError, match="旧形式"):
        svc.prepare("sales", draft["etag"], "new-preparation", None)
    assert not rt.store.list_documents("jobs", {"job_type": "markdown_prepare"})
    identity = stable_ontology_id(PREPARATION + "_management", "sales", "legacy")
    saved = {
        "id": identity,
        "profile_id": "sales",
        "actor": "local-operator",
        "draft_etag": draft["etag"],
        "expected_head": "",
        "status": "queued",
        "created_at": now(),
        "deadline_at": "2999-01-01T00:00:00+00:00",
    }
    svc._write("sales", identity, PREPARATION, saved)
    svc.run_preparation("sales", identity)
    assert svc.preparation("sales", identity)["error_code"] == "ONTOLOGY_REBUILD_REQUIRED"
    # 更新前に「確認済み」だったものも新しい版として公開できない。
    from app.features.nl2sql.ontology_definition_workspace import authorize_definition_operation

    svc._write(
        "sales",
        identity,
        PREPARATION,
        {**saved, "status": "ready", "actor": authorize_definition_operation("sales", None)},
    )
    with pytest.raises(OntologyGateBlockedError, match="旧形式"):
        svc.publish(
            "sales",
            MarkdownConfirmRequest(
                preparation_id=identity, draft_etag=draft["etag"], confirmed=True
            ),
            "publish-old",
            None,
        )
    assert rt.ontology_markdown_state("sales") == state
    assert not svc.head("sales")["snapshot_id"]
