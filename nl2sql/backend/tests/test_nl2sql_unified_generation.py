"""統合概念生成・補完・任意の表示プロパティの回帰。外部APIは使用しない。"""

from typing import Any

import pytest
from test_nl2sql_ontology_definitions import definition_payload

from app.features.nl2sql.ontology_definition_validation import validate_definitions
from app.features.nl2sql.ontology_definitions import (
    ObjectTypeDefinition,
    ProfileOntologyBundle,
    PropertyDefinition,
)
from app.features.nl2sql.ontology_models import (
    OntologyConceptExtraction,
)
from app.features.nl2sql.structured_outputs import response_format, validate_json_output


def all_concepts() -> list[dict[str, Any]]:
    definitions = definition_payload()
    definitions[2]["join_expression_sql"] = "APP.ORDERS.CUSTOMER_ID = APP.ORDERS.ID"
    return [
        *definitions,
        # 使われない AI の共有プロパティは外すため、列の対応を持たせる（#1734）。
        {
            "kind": "shared_property",
            "api_name": "Amount",
            "name_ja": "金額",
            "data_type": "number",
            "mappings": [{"owner": "APP", "object_name": "ORDERS", "column_name": "ID"}],
        },
        {"kind": "value_type", "api_name": "Money", "name_ja": "金額型", "data_type": "number"},
        {"kind": "enumeration", "api_name": "Status", "name_ja": "状態", "property": "Order.id"},
        {
            "kind": "metric",
            "api_name": "Total",
            "name_ja": "合計",
            "description_ja": "受注の合計。",
        },
        {
            "kind": "business_rule",
            "api_name": "Rule",
            "name_ja": "受注条件",
            "applies_to": ["Order"],
        },
        {
            "kind": "business_event",
            "api_name": "Created",
            "name_ja": "受注作成",
            "object_type": "Order",
        },
        {"kind": "object_set", "api_name": "Orders", "name_ja": "受注集合", "object_type": "Order"},
    ]


@pytest.mark.parametrize(
    "title,owner,code",
    [
        ("", "Order", None),
        ("Order.label", "Order", None),
        ("missing", "Order", "REFERENCE_INVALID"),
        ("Order.label", "Other", "PROPERTY_OWNER_MISMATCH"),
        ("Order", "Order", "REFERENCE_INVALID"),
    ],
)
def test_optional_title_property_checks_reference_and_owner(
    title: str, owner: str, code: str | None
) -> None:
    obj = ObjectTypeDefinition(id="order", api_name="Order", name_ja="受注", title_property=title)
    prop = PropertyDefinition(
        id="label", api_name="Order.label", name_ja="表示名", data_type="string", object_type=owner
    )
    bundle = ProfileOntologyBundle(
        id="b",
        job_id="job",
        profile_id="sales",
        schema_fingerprint="s",
        profile_fingerprint="p",
        definitions=[obj, prop],
    )
    findings = validate_definitions(bundle, {})
    title_findings = [f for f in findings if f.field == "title_property"]
    if code:
        assert any(f.code == code for f in title_findings), title_findings
    else:
        assert not title_findings
    assert {"OBJECT_IDENTITY_REQUIRED", "OBJECT_MAPPING_REQUIRED"} <= {f.code for f in findings}
    wire = response_format(OntologyConceptExtraction)
    output = OntologyConceptExtraction(definitions=[obj, prop]).model_dump_json()
    validate_json_output(output, wire)
    assert (
        "任意"
        in wire["schema"]["$defs"]["ObjectTypeDefinition"]["properties"]["title_property"][
            "description"
        ]
    )
