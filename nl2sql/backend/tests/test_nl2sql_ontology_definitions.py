"""型付きの業務定義の契約と、テストで共有する runtime。"""

from __future__ import annotations

import json

import pytest
from pydantic import ValidationError
from test_nl2sql_ontology_build import _FakeLegacyNl2SqlService

from app.features.nl2sql.ontology_definitions import FunctionDefinition
from app.features.nl2sql.ontology_models import OntologyBuildExtraction
from app.features.nl2sql.ontology_router import OntologyApiRuntime
from app.features.nl2sql.ontology_store import InMemoryOntologyStore
from app.features.nl2sql.structured_outputs import response_format


def runtime() -> tuple[OntologyApiRuntime, _FakeLegacyNl2SqlService]:
    legacy = _FakeLegacyNl2SqlService()
    return OntologyApiRuntime(legacy_service=legacy, store=InMemoryOntologyStore()), legacy


def test_model_forbids_arbitrary_executable_code_and_unknown_fields() -> None:
    with pytest.raises(ValidationError):
        FunctionDefinition.model_validate(
            {"api_name": "bad", "name_ja": "不正", "python_code": "print(1)"}
        )
    with pytest.raises(ValidationError):
        OntologyBuildExtraction.model_validate_json(
            json.dumps({"definitions": [{"kind": "unknown", "api_name": "x", "name_ja": "不明"}]})
        )


def test_structured_output_wire_schema_supports_all_concepts() -> None:
    schema = response_format(OntologyBuildExtraction)["schema"]
    assert "definitions" in schema["properties"]
    assert all(
        item.get("additionalProperties") is False
        for item in schema["$defs"].values()
        if item.get("type") == "object"
    )
