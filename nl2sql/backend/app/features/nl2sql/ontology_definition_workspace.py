"""Profile 業務定義の編集・検証・レビュー・原子的な公開。"""

from __future__ import annotations

import json
from typing import Any

from fastapi import HTTPException

from app.security.domain import Principal
from app.security.permissions import PROFILE_MANAGE_PERMISSION
from app.settings import get_settings

from .ontology_definition_service import ProfileOntologyDefinitionService, definition_fingerprint
from .ontology_service import (
    OntologyGateBlockedError,
    OntologyNotFoundError,
)
from .ontology_store import canonical_json, stable_ontology_id


def authorize_definition_operation(
    profile_id: str, actor: Principal | None, permission: str = "menu.ontology_build"
) -> str:
    settings = get_settings()
    if settings.app_auth_enabled and not settings.local_debug_enabled:
        if actor is None:
            raise HTTPException(403, "認証が必要です。")
        from app.security.service import get_security_service

        actor = get_security_service().principal_for_worker(actor.user_uuid)
    if actor is not None and (
        not actor.can_use_profile(profile_id)
        or not actor.has_any_permission(
            {permission, PROFILE_MANAGE_PERMISSION}
            if permission == "menu.ontology_build"
            else {permission}
        )
    ):
        raise HTTPException(403, "この業務プロファイルの操作権限がありません。")
    return actor.user_uuid if actor else "auth-disabled"


class ProfileOntologyWorkspaceService(ProfileOntologyDefinitionService):
    def document(self, profile_id: str, artifact_id: str, kind: str) -> dict[str, Any]:
        return self.checked_document(profile_id, self.store.get_artifact(artifact_id), kind)

    def checked_document(
        self, profile_id: str, record: dict[str, Any] | None, kind: str
    ) -> dict[str, Any]:
        """読んだ成果物が、この業務プロファイルの指定の種類のものか確かめる。"""

        if (
            record is None
            or record.get("session_id") != self._session(profile_id)
            or record.get("profile_id") != profile_id
            or record.get("artifact_type") != kind
        ):
            raise OntologyNotFoundError("ONTOLOGY_ARTIFACT_NOT_FOUND", "成果物が見つかりません。")
        return dict(record)

    def artifact(self, profile_id: str, artifact_id: str, kind: str, value: Any) -> dict[str, Any]:
        return {
            "artifact_id": artifact_id,
            "session_id": self._session(profile_id),
            "profile_id": profile_id,
            "artifact_type": kind,
            "content": canonical_json(value),
            "content_hash": definition_fingerprint(value),
        }

    def head(self, profile_id: str) -> dict[str, Any]:
        record = self.store.get_artifact(stable_ontology_id("ontology_head", profile_id))
        if record is None:
            self._session(profile_id)
            return {"release_id": "", "etag": ""}
        record = self.document(profile_id, str(record["artifact_id"]), "ontology_published_head")
        return {**json.loads(record["content"]), "etag": record["etag"]}

    def release(self, profile_id: str, release_id: str = "") -> dict[str, Any] | None:
        selected = release_id or str(self.head(profile_id)["release_id"])
        if not selected:
            return None
        record = self.document(profile_id, selected, "ontology_release_v2")
        value: dict[str, Any] = json.loads(record["content"])
        if definition_fingerprint(value) != record["content_hash"]:
            raise OntologyGateBlockedError(
                "ARTIFACT_HASH_MISMATCH", "成果物の整合性を確認できません。"
            )
        return value
