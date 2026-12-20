"""同じ文書範囲で Wiki は公開済みの許可分だけを読み、Graph 構築は部分公開しない。"""

from dataclasses import replace
from uuid import uuid4

import pytest

from app.clients.graph_config_store import GraphConfigStore
from app.clients.graph_job_store import GraphJobs
from app.clients.oracle import OracleClient
from app.clients.wiki_graph_store import WikiGraphStore
from app.clients.wiki_store import WikiStore
from app.rag.request_context import (
    current_audit_request_context,
    reset_audit_request_context,
    set_audit_request_context,
)
from app.schemas.graph_config import GraphConfigUpdate
from app.security.permissions import GRAPH_EDIT
from tests.test_document_summary_oracle import _indexed_document
from tests.test_wiki_graph_store_oracle import _publish


@pytest.mark.usefixtures("oracle_db")
async def test_same_access_change_gates_wiki_results_and_whole_graph_build() -> None:
    db = OracleClient()
    actor = replace(
        current_audit_request_context(),
        user_uuid=uuid4().hex,
        graph_actions=frozenset({GRAPH_EDIT}),
    )
    context = set_audit_request_context(actor)
    try:
        kb = await db.create_knowledge_base(name=uuid4().hex)
        wiki = WikiStore(db)
        await wiki.set_enabled(kb.id, True)
        docs = []
        for label in ("甲", "乙"):
            did, _, _ = await _indexed_document(db, knowledge_base_id=kb.id, token=uuid4().hex)
            await _publish(wiki, did, label)
            docs.append(did)
        configs = GraphConfigStore(db)
        initial = await configs.get(kb.id)
        assert initial
        await configs.save(
            kb.id,
            GraphConfigUpdate(
                config=initial.config,
                display=initial.display,
                expected_revision=0,
                expected_display_revision=0,
            ),
        )

        async def check(visible: set[str]) -> None:
            scope = await wiki.resolve({"knowledge_base_id": kb.id})
            assert {page.unit.document_id for page in await wiki.pages(scope)} == visible
            assert await WikiGraphStore(db).document_count(kb.id) == {"total": len(visible)}
            if len(visible) < len(docs):
                with pytest.raises(KeyError):
                    await db._run_transaction(
                        lambda conn: GraphJobs(conn, kb.id, write=True).preview(available=True)
                    )
                return
            plan = await db._run_transaction(
                lambda conn: GraphJobs(conn, kb.id, write=True).preview(available=True)
            )
            assert plan.can_start
            assert not set(plan.blocked_document_ids) - visible

        await check(set(docs))
        restricted = set_audit_request_context(
            replace(actor, allowed_document_ids=frozenset(docs[:1]))
        )
        try:
            await check({docs[0]})
        finally:
            reset_audit_request_context(restricted)
        await check(set(docs))
    finally:
        reset_audit_request_context(context)
