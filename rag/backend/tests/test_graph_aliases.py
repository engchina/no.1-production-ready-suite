"""別名の宣言、出典と文書選択。"""

from dataclasses import replace

import pytest

from app.clients.graph_authorized import AuthorizedGraph, AuthorizedNode, Evidence
from app.rag.graph_aliases import for_save, rebind, verified
from app.rag.graph_search import _id
from app.schemas.graph_governance import AliasProof, GraphEdit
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
