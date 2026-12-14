"""業務定義の公開版（`ontology_release_v2`）を store へ直接置くテスト用の部品。

旧方式の編集・検証・レビュー・公開の操作は削除した（#6458）。能力（capability）のテストは
公開版と公開 pointer の成果物だけを読むため、その 2 つを同じ形で store へ書く。
"""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any

import pytest

from app.features.nl2sql.ontology_definition_service import definition_fingerprint
from app.features.nl2sql.ontology_definition_workspace import ProfileOntologyWorkspaceService
from app.features.nl2sql.ontology_definitions import (
    BusinessDefinition,
    DefinitionMapping,
    ObjectTypeDefinition,
    ProfileOntologyBundle,
    PropertyDefinition,
)
from app.features.nl2sql.ontology_store import stable_ontology_id
from app.settings import get_settings


@pytest.fixture(autouse=True)
def no_auth(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(get_settings(), "auth_mode", "local")


def model() -> list[Any]:
    return [
        ObjectTypeDefinition(
            api_name="Order",
            name_ja="受注",
            properties=["Order.id"],
            primary_key=["Order.id"],
            grain_ja="受注",
            mappings=[DefinitionMapping(owner="APP", object_name="ORDERS")],
        ),
        PropertyDefinition(
            api_name="Order.id",
            name_ja="受注番号",
            object_type="Order",
            data_type="integer",
            required=True,
            mappings=[DefinitionMapping(owner="APP", object_name="ORDERS", column_name="ID")],
        ),
    ]


def publish_release(
    svc: ProfileOntologyWorkspaceService,
    profile_id: str,
    definitions: list[BusinessDefinition],
    *,
    job_id: str = "one",
    source_revision_id: str = "",
) -> tuple[dict[str, Any], ProfileOntologyBundle]:
    """今の業務プロファイルと Schema に合う公開版を作り、公開 pointer をそれへ向ける。"""

    runtime = svc.runtime
    items = []
    for definition in definitions:
        item = definition.model_copy(deep=True)
        item.id = stable_ontology_id("profile_concept", profile_id, item.kind, item.api_name)
        item.review_status = "reviewed"
        items.append(item)
    bundle_id = stable_ontology_id("profile_ontology_bundle", profile_id, job_id)
    bundle = ProfileOntologyBundle(
        id=bundle_id,
        profile_id=profile_id,
        job_id=job_id,
        schema_fingerprint="schema",
        profile_fingerprint=definition_fingerprint(
            runtime._strict_profile(profile_id).model_dump(mode="json")
        ),
        schema_context_fingerprint=definition_fingerprint(
            str(runtime.prepare_build_schema_context(profile_id).schema_context)
        ),
        source_revision_id=source_revision_id,
        status="published",
        definitions=items,
    )
    bundle.etag = definition_fingerprint(bundle.model_dump(mode="json", exclude={"etag"}))
    head = svc.head(profile_id)
    release_id = stable_ontology_id("ontology_release", profile_id, bundle_id, bundle.etag)
    release = {
        "id": release_id,
        "profile_id": profile_id,
        "bundle": bundle.model_dump(mode="json"),
        "published_by": "auth-disabled",
        "published_at": datetime.now(UTC).isoformat(),
        "previous_release_id": head["release_id"],
    }
    svc.store.save_documents_atomic(
        "artifacts",
        [
            (svc.artifact(profile_id, release_id, "ontology_release_v2", release), None),
            _head_artifact(svc, profile_id, release_id, head["etag"]),
        ],
    )
    return release, bundle


def point_head(svc: ProfileOntologyWorkspaceService, profile_id: str, release_id: str) -> None:
    """公開 pointer を、保存済みの公開版へ向け直す。"""

    head = svc.head(profile_id)
    svc.store.save_documents_atomic(
        "artifacts", [_head_artifact(svc, profile_id, release_id, head["etag"])]
    )


def _head_artifact(
    svc: ProfileOntologyWorkspaceService, profile_id: str, release_id: str, etag: str
) -> tuple[dict[str, Any], str | None]:
    return (
        svc.artifact(
            profile_id,
            stable_ontology_id("ontology_head", profile_id),
            "ontology_published_head",
            {"release_id": release_id},
        ),
        etag or None,
    )
