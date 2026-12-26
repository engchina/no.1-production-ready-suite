"""「文書の閲覧」だけの利用者に見える範囲を、実 Oracle AI Database で確かめる（D-7272）。"""

import asyncio
import re
from uuid import uuid4

import pytest

from app.clients.oracle import OracleClient
from app.main import app
from app.security.permissions import DOCUMENTS_VIEW
from tests.security_support import enable_production_auth, login
from tests.support import AsgiTestClient
from tests.test_answer_scope_oracle import _chunk, _indexed_document
from tests.test_document_view_permission import VIEWABLE

client = AsgiTestClient(app)


async def _seed(token: str) -> tuple[dict[str, str], dict[str, str], str]:
    """ナレッジベースごとに文書を 1 件作る。（ナレッジベース, 文書, b の文書のレシピ）を返す。"""
    oracle = OracleClient()
    bases, documents = {}, {}
    for label in ("a", "b"):
        base = await oracle.create_knowledge_base(name=f"閲覧 {label} {token}")
        bases[label] = base.id
        documents[label] = await _indexed_document(
            oracle,
            file_name=f"{label}-{token}.pdf",
            chunks=[_chunk(0, label)],
            knowledge_base_ids=[base.id],
        )
    recipe = str((await oracle.list_document_recipes(documents["b"]))[0]["recipe_id"])
    return bases, documents, recipe


@pytest.mark.usefixtures("oracle_db")
def test_documents_outside_the_assignment_are_invisible_on_real_oracle(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    token = uuid4().hex[:12]
    bases, documents, recipe = asyncio.run(_seed(token))
    auth = enable_production_auth(monkeypatch)
    auth.user_with_permissions("viewer", [DOCUMENTS_VIEW], knowledge_base_ids=[bases["a"]])
    auth.user_with_permissions("nobody", [DOCUMENTS_VIEW])
    viewer, nobody = login(client, "viewer"), login(client, "nobody")

    def listed(headers: dict[str, str], **params: str) -> list[str]:
        response = client.get("/api/documents", headers=headers, params={"q": token, **params})
        assert response.status_code == 200, response.text
        return [item["id"] for item in response.json()["data"]["items"]]

    assert listed(viewer) == [documents["a"]]
    assert listed(viewer, knowledge_base_id=bases["b"]) == []
    assert listed(nobody) == []
    names = client.get("/api/knowledge-bases", headers=viewer, params={"q": token}).json()["data"]
    assert [item["id"] for item in names["items"]] == [bases["a"]]
    assert client.get(f"/api/documents/{documents['a']}", headers=viewer).status_code == 200

    # 範囲の外の文書は、正しい ID とレシピを指定しても、無い文書と同じ応答になる。
    missing = uuid4().hex
    for operation in VIEWABLE:
        if "{document_id}" not in operation:
            continue
        method, template = operation.split(" ", 1)
        path = template.replace("{recipe_id}", recipe).replace("{page_number}", "1")
        answers = [
            client.request(
                method,
                "/api" + path.replace("{document_id}", document_id),
                headers=viewer,
                params={"expected_revision": "r"} if path.endswith("/reader") else None,
                json={} if method == "POST" else None,
            )
            for document_id in (documents["b"], missing)
        ]
        outside, absent = (
            (item.status_code, re.sub(rf"{documents['b']}|{missing}", "ID", item.text))
            for item in answers
        )
        assert outside[0] == 404, (operation, outside)
        assert outside == absent, operation
