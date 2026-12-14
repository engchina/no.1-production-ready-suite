"""Issue #467: 能力の実行結果の照会と応答回復の回帰。"""

from __future__ import annotations

import pytest
from ontology_release_support import no_auth  # noqa: F401
from test_nl2sql_ontology_capabilities import binding, ready, request

from app.features.nl2sql.ontology_service import OntologyGateBlockedError, OntologyNotFoundError


def test_action_outcome_lookup_is_read_only_and_recovers_original_result(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    svc, adapter, release, ids = ready(monkeypatch)
    svc.bind("sales", ids["approve"], binding(release), "*", None)
    preview = svc.preview("sales", ids["approve"], request(release), "preview", None)
    assert svc.outcome("sales", ids["approve"], preview["id"], None) == {"status": "unresolved"}
    assert adapter.commits == 0
    result = svc.execute("sales", ids["approve"], preview["id"], "execute", None)
    assert svc.outcome("sales", ids["approve"], preview["id"], None) == {
        "status": "succeeded",
        "execution": result,
    }
    assert adapter.commits == 1
    with pytest.raises(OntologyGateBlockedError):
        svc.outcome("sales", "other-action", preview["id"], None)
    with pytest.raises(OntologyNotFoundError):
        svc.outcome("support", ids["approve"], preview["id"], None)


@pytest.mark.asyncio
async def test_outcome_api_enforces_profile_and_definition_ownership(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from fastapi import FastAPI
    from httpx import ASGITransport, AsyncClient

    from app.features.nl2sql.ontology_capability_router import create_capability_router
    from app.features.nl2sql.ontology_router import _raise_domain_error

    svc, adapter, release, ids = ready(monkeypatch)
    svc.bind("sales", ids["approve"], binding(release), "*", None)
    preview = svc.preview("sales", ids["approve"], request(release), "preview", None)
    app = FastAPI()
    app.include_router(create_capability_router(lambda: svc.runtime, _raise_domain_error))
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        url = (
            f"/profiles/sales/ontology-capabilities/{ids['approve']}"
            f"/previews/{preview['id']}/outcome"
        )
        response = await client.get(url)
        assert response.status_code == 200
        assert response.json()["data"] == {"status": "unresolved"}
        assert (await client.get(url.replace("/sales/", "/support/"))).status_code == 404
        assert (await client.get(url.replace(ids["approve"], "foreign"))).status_code != 200
        assert adapter.commits == 0
