"""型付き成果物の Profile 所有境界。既存 artifact store を利用し DDL を実行しない。"""

from __future__ import annotations

import hashlib
from typing import Any

from .ontology_store import canonical_json


def definition_fingerprint(value: Any) -> str:
    return hashlib.sha256(canonical_json(value).encode()).hexdigest()


def profile_ontology_session_id(profile_id: str) -> str:
    """業務プロファイルが所有する成果物の `session_id`。"""

    return f"profile-ontology:{profile_id}"


class ProfileOntologyDefinitionService:
    def __init__(self, runtime: Any) -> None:
        self.runtime = runtime
        self.store = runtime.store

    def _session(self, profile_id: str) -> str:
        self.runtime.ensure_profile(profile_id)
        return profile_ontology_session_id(profile_id)
