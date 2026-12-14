"""業務定義の操作の権限の境界。"""

from __future__ import annotations

import pytest


def test_profile_manager_does_not_gain_sql_execute_permission() -> None:
    from fastapi import HTTPException
    from test_nl2sql_ontology_access import _principal

    from app.features.nl2sql.ontology_definition_workspace import authorize_definition_operation
    from app.security.permissions import SQL_EXECUTE_PERMISSION

    with pytest.raises(HTTPException) as exc:
        authorize_definition_operation(
            "sales", _principal({"sales"}, profile_manager=True), SQL_EXECUTE_PERMISSION
        )
    assert exc.value.status_code == 403
