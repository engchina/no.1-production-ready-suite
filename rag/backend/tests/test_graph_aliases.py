"""別名の宣言、出典と文書選択。"""

from dataclasses import replace
from unittest.mock import Mock

import pytest
from fastapi.testclient import TestClient

from app.api.routes import graph_search as api
from app.clients.graph_authorized import AuthorizedGraph, AuthorizedNode, Evidence
from app.mcp import graph_tools as mcp
from app.mcp.file_selection import FileSelection
from app.rag.graph_aliases import for_save, rebind, verified
from app.rag.graph_search import _id
from app.schemas.graph_governance import AliasProof, GraphEdit
from app.security.permissions import KNOWLEDGE_BASES_MANAGE, MENU_GRAPH_SEARCH, ROUTE_PERMISSIONS
from tests.test_graph_http import client as client

SOURCE = Evidence("d", "v", "c", "🍎略称", (), 1, 1, "合成文書")
NODE = AuthorizedNode(
    "a",
    "A",
    "build",
    1,
    None,
    None,
    (SOURCE,),
    "対象名",
    "primary",
    document_aliases=(("d", "略称"),),
)
GRAPH = AuthorizedGraph((NODE,), (), False)
PROOF = AliasProof(value="略称", scope="document", source_id=_id(NODE, "s", "d", "v", "c"), start=1)
EDIT = GraphEdit(aliases=["略称"], alias_proofs=[PROOF])


def test_legacy_values_are_editable_but_new_aliases_require_evidence() -> None:
    legacy = GraphEdit(aliases=["以前の呼称"])
    assert for_save(NODE, legacy, legacy).aliases == legacy.aliases
    assert for_save(NODE, GraphEdit(aliases=[]), legacy).aliases == []
    assert for_save(NODE, GraphEdit(name="変更"), EDIT).alias_proofs == [PROOF]
    assert for_save(NODE, EDIT, legacy) == EDIT
    assert verified(NODE, EDIT) == {"略称": "d"}
    with pytest.raises(ValueError):
        for_save(NODE, legacy, None)
    with pytest.raises(ValueError):
        for_save(NODE, GraphEdit(aliases=EDIT.aliases, alias_proofs=[]), EDIT)


@pytest.mark.parametrize(
    "proofs",
    [
        [PROOF, PROOF],
        [PROOF.model_copy(update={"start": 2})],
        [PROOF.model_copy(update={"source_id": "s_" + "0" * 64})],
        [PROOF.model_copy(update={"value": "異なる"})],
    ],
)
def test_alias_must_have_one_exact_source(proofs: list[AliasProof]) -> None:
    with pytest.raises(ValueError):
        for_save(NODE, EDIT.model_copy(update={"alias_proofs": proofs}), None)


def test_rekey_build_verifies_the_new_chunk_again() -> None:
    new = replace(NODE, build_id="next")
    updated = rebind(NODE, new, EDIT)
    assert updated.alias_proofs[0].source_id != PROOF.source_id
    assert verified(new, updated) == {"略称": "d"}
    with pytest.raises(ValueError):
        rebind(NODE, replace(new, evidence=(replace(SOURCE, text="変更"),)), EDIT)


def test_document_choices_and_lookup_are_scoped(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(api, "load_authorized_graph", Mock(return_value=GRAPH))
    endpoint = "/graph/alias-documents"
    assert ROUTE_PERMISSIONS["GET", endpoint] == {MENU_GRAPH_SEARCH}
    assert ROUTE_PERMISSIONS["GET", "/knowledge-bases/{knowledge_base_id}" + endpoint] == {
        KNOWLEDGE_BASES_MANAGE
    }
    url = endpoint + "?profile_id=p&kb_id=a"
    expected = {"items": [{"id": "d", "name": "合成文書"}], "partial": False}
    assert client.get(url).json()["data"] == expected
    assert client.get("/knowledge-bases/a" + endpoint).json()["data"] == expected
    assert client.get(url + "x").status_code == 404
    payload = {"mode": "entity", "question": "略称", "profile_id": "p", "kb_ids": ["a"]}
    assert not client.post("/graph/search", json=payload).json()["data"]["nodes"]
    payload["alias_document_id"] = "d"
    assert (
        client.post("/graph/search", json=payload).json()["data"]["nodes"][0]["label"] == "対象名"
    )
    assert client.post("/graph/search", json={**payload, "kb_ids": ["a", "b"]}).status_code == 422
    payload["alias_document_id"] = "other"
    assert not client.post("/graph/search", json=payload).json()["data"]["nodes"]
    monkeypatch.setattr(
        api, "load_authorized_graph", Mock(side_effect=[GRAPH, AuthorizedGraph((), (), False)])
    )
    denied = client.get(url)
    assert denied.status_code == 404 and "合成文書" not in denied.text


def test_mcp_requires_both_single_kb_and_single_document(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(mcp, "load_authorized_graph", Mock(return_value=GRAPH))
    monkeypatch.setattr(mcp, "get_profile_scope", Mock(return_value={"a": "A", "b": "B"}))
    args = mcp.Search(
        search_answer_profile_id="p", query="略称", mode="entity", knowledge_base_ids=["a"]
    )
    assert not mcp._read(Mock(), args).nodes
    args.file_selection = FileSelection(include=["d"])
    assert mcp._read(Mock(), args).nodes
    args.knowledge_base_ids = None
    assert not mcp._read(Mock(), args).nodes
    args.knowledge_base_ids = ["a"]
    args.file_selection = FileSelection(include=["d"], exclude=["d"])
    assert not mcp._read(Mock(), args).nodes
