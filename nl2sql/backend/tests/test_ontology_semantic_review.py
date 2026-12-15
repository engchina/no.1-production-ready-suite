"""#6406: 公開確認画面と同じ API で合成行・受入条件・前版との差分を確かめる。"""

import sqlite3
from types import SimpleNamespace
from typing import Any

import pytest
import sqlglot
from fastapi import FastAPI, Request
from fastapi.testclient import TestClient
from test_nl2sql_ontology_build import _FakeEnterpriseAiClient
from test_nl2sql_ontology_definitions import runtime

from app.features.nl2sql.models import SchemaColumnProfile
from app.features.nl2sql.ontology_build import OntologyBuildService
from app.features.nl2sql.ontology_markdown_router import create_markdown_router
from app.features.nl2sql.ontology_markdown_workspace import MarkdownOntologyWorkspace
from app.features.nl2sql.ontology_router import OntologyMarkdownDraftPatch, _raise_domain_error
from app.features.nl2sql.ontology_semantic_layer import parse_layer, render_layer
from app.security.domain import Principal
from app.security.permissions import SQL_EXECUTE_PERMISSION
from app.security.request_actor import current_actor_user_uuid
from app.settings import get_settings


@pytest.mark.usefixtures("local_ontology_ranking")
def test_publication_reviews_semantic_concepts_and_only_permitted_sample_columns(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    rt, service = runtime()
    monkeypatch.setattr(get_settings(), "auth_mode", "local")
    monkeypatch.setattr(get_settings(), "nl2sql_ontology_worker_mode", "external")
    service._enterprise_ai_client = _FakeEnterpriseAiClient("", configured=False)
    for table in service.catalog.tables:
        for c in table.columns:
            c.profile = SchemaColumnProfile(
                sampling="pii" if c.column_name in {"NAME", "CUSTOMER_ID"} else "sampled"
            )
    monkeypatch.setattr(
        service,
        "_schema_sampling_rules",
        lambda: {("APP", "ORDERS", "AMOUNT"): "exclude", ("APP", "CUSTOMERS", "ID"): "include"},
        raising=False,
    )
    statements = []
    executing = []
    db = sqlite3.connect(":memory:", check_same_thread=False)
    db.row_factory = sqlite3.Row
    db.executescript("""ATTACH DATABASE ':memory:' AS APP;
        CREATE TABLE APP.ORDERS(ID INTEGER, CUSTOMER_ID INTEGER, AMOUNT INTEGER);
        CREATE TABLE APP.CUSTOMERS(ID INTEGER, NAME TEXT);
        INSERT INTO APP.ORDERS VALUES(1,4,2),(2,4,3);
        INSERT INTO APP.CUSTOMERS VALUES(4,'private-marker');""")

    def execute(sql: str, limit: int) -> Any:
        statements.append(sql)
        executing.append(current_actor_user_uuid())
        rows = db.execute(sqlglot.transpile(sql, read="oracle", write="sqlite")[0]).fetchmany(
            limit + 1
        )
        return SimpleNamespace(rows=[dict(r) for r in rows[:limit]], has_more=len(rows) > limit)

    monkeypatch.setattr(
        service, "_oracle_adapter", SimpleNamespace(execute_select=execute), raising=False
    )
    build = OntologyBuildService(rt)
    job = build.run_persisted(build.start("sales").id)
    assert job.status == "succeeded", job.error_message_ja
    ws = MarkdownOntologyWorkspace(rt)
    app = FastAPI()

    @app.middleware("http")
    async def actor(request: Request, call_next: Any) -> Any:
        if name := request.headers.get("X-Test-Actor"):
            request.state.principal = Principal(
                user_uuid=name,
                login_user_id=name,
                display_name=name,
                status="ACTIVE",
                force_password_change=False,
                role_codes=["GENERAL"],
                permissions={SQL_EXECUTE_PERMISSION}
                if name == "executor"
                else {"menu.ontology_build"},
                allowed_profile_ids={"sales"},
                session_id="s",
                csrf_token_hash="x",
                password_change_allowed=True,
            )
        return await call_next(request)

    app.include_router(create_markdown_router(lambda: rt, _raise_domain_error))
    base = "/profiles/sales/semantic-layer"
    with TestClient(app) as client:

        def prepare(key: str, etag: str) -> dict[str, Any]:
            response = client.post(
                base + "/prepare", json={"draft_etag": etag}, headers={"Idempotency-Key": key}
            )
            assert response.status_code == 202, response.text
            identity = response.json()["data"]["id"]
            ws.run_preparation("sales", identity)
            data = client.get(base + "/preparations/" + identity).json()["data"]
            assert isinstance(data, dict)
            return data

        first = prepare("first", job.draft_etag)
        assert len(first["definitions"]) == 8
        assert all(d["before"] is None for d in first["differences"])
        endpoint = base + "/preparations/" + first["id"] + "/validate-data"
        case = {
            "question_ja": "合成の確認",
            "expected_concepts": ["受注", "APP.ORDERS.ID"],
            "expected_path": ["受注", "顧客"],
            "sql": "SELECT COUNT(*) AS N FROM APP.ORDERS",
            "expected_rows": [{"N": 2}],
        }

        def check(example: dict[str, Any]) -> Any:
            return client.post(endpoint, json={"confirmed": True, "acceptance_cases": [example]})

        denied = client.post(endpoint, json={"confirmed": True}, headers={"X-Test-Actor": "viewer"})
        assert denied.status_code == 403 and not statements
        authorized = client.post(
            endpoint, json={"confirmed": True}, headers={"X-Test-Actor": "executor"}
        )
        assert authorized.status_code == 200 and set(executing) == {"executor"}
        failure = check({**case, "expected_concepts": ["存在しない概念"]}).json()["data"][
            "data_report"
        ]
        assert failure["errors"] == 1
        body = {"preparation_id": first["id"], "draft_etag": job.draft_etag, "confirmed": True}
        assert (
            client.post(
                base + "/publish", json=body, headers={"Idempotency-Key": "blocked"}
            ).status_code
            >= 400
        )
        assert not ws.head("sales")["snapshot_id"]
        for sql in [
            "SELECT AMOUNT FROM APP.ORDERS",
            "SELECT NAME FROM APP.CUSTOMERS",
            "SELECT * FROM APP.ORDERS",
            "SELECT ID FROM ORDERS",
            "SELECT ID FROM OTHER.ORDERS",
            "SELECT ( FROM APP.ORDERS",
        ]:
            response = check({**case, "sql": sql})
            assert response.status_code == 422, response.text
            assert sql not in statements
        truncated = client.post(
            endpoint,
            json={
                "confirmed": True,
                "sample_limit": 1,
                "acceptance_cases": [
                    {
                        **case,
                        "sql": "SELECT ID FROM APP.ORDERS ORDER BY ID",
                        "expected_rows": [{"ID": 1}],
                    }
                ],
            },
        )
        assert truncated.json()["data"]["data_report"]["acceptance_cases"][0]["sql_pass"] is False
        result = check(case)
        assert result.status_code == 200, result.text
        report = result.json()["data"]["data_report"]
        assert report["errors"] == 0 and report["instance_count"] == 3
        assert report["non_null_counts"] == {"APP.ORDERS": {"ID": 2}, "APP.CUSTOMERS": {"ID": 1}}
        assert all(
            "AMOUNT" not in sql and "CUSTOMER_ID" not in sql and "NAME" not in sql
            for sql in statements
        )
        response = client.post(base + "/publish", json=body, headers={"Idempotency-Key": "publish"})
        assert response.status_code == 200, response.text
        snapshot = ws.snapshot("sales")
        assert snapshot and snapshot["definitions"] == [] and "data_report" not in snapshot
        layer = parse_layer(first["layer_json"])
        layer.concepts[0].name = "変更した合成名"
        layer.business_text = "今回だけの合成指示"
        changed = rt.save_ontology_markdown_draft(
            "sales",
            OntologyMarkdownDraftPatch(
                layer_json=render_layer(layer),
                base_etag=rt.ontology_markdown_state("sales").draft_etag,
            ),
        )
        second = prepare("second", changed.draft_etag)
        assert {item["after"]["name_ja"] for item in second["differences"]} == {
            "変更した合成名",
            "プロファイル全体の指示",
        }
        previous = ws.snapshot("sales")
        assert previous is not None
        rejected = client.post(
            base + "/preparations/" + second["id"] + "/validate-data",
            json={
                "confirmed": True,
                "acceptance_cases": [{**case, "expected_concepts": ["未登録"]}],
            },
        )
        assert rejected.json()["data"]["data_report"]["errors"] == 1
        blocked = client.post(
            base + "/publish",
            json={
                "preparation_id": second["id"],
                "confirmed": True,
                "expected_head": previous["id"],
                "draft_etag": second["draft_etag"],
            },
            headers={"Idempotency-Key": "blocked-second"},
        )
        assert (
            blocked.status_code == 422 and "SEMANTIC_LAYER_DATA_VALIDATION_FAILED" in blocked.text
        )
        assert (
            ws.snapshot("sales") == previous and ws.head("sales")["snapshot_id"] == previous["id"]
        )
    db.close()
