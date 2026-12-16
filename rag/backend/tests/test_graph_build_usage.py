"""申請時の使用量は現在も同じ原文の全件を読める場合に限り返す。"""

from unittest.mock import Mock

import pytest

from app.clients import graph_job_store as store
from app.schemas.graph_jobs import estimate


def _history(digest: str) -> dict[str, object]:
    return dict(
        build_id="b",
        state="PUBLISHED",
        config_revision=1,
        attempt=1,
        actor_uuid="u",
        created_at="2026-01-01T00:00:00Z",
        started_at=None,
        finished_at=None,
        error_code=None,
        actual_amount=None,
        currency=None,
        manifest_digest=digest,
    )


@pytest.mark.parametrize("scope", ["current", "revoked", "changed", "inactive"])
def test_usage_requires_the_original_manifest_for_each_build(
    monkeypatch: pytest.MonkeyPatch, scope: str
) -> None:
    manifest: list[dict[str, object]] = [
        dict(member_id=k, source_id=k, chunk_set_id="v", fingerprint="f") for k in ("a", "b")
    ]
    digest = estimate(
        "kb", manifest, revision=1, generation=0, busy=False, available=True
    ).manifest_digest
    if scope == "revoked":
        manifest[-1]["source_id"] = None
    if scope == "changed":
        manifest[-1]["fingerprint"] = "modified"
    read = Mock(return_value=manifest)
    monkeypatch.setattr(store, "_fetch_all", read)
    monkeypatch.setattr(store, "_graph_manifest_sql", lambda: "manifest")
    monkeypatch.setattr(store, "_with_tenant_bind", lambda rows: rows)
    jobs = Mock(kb_id="kb", active=scope != "inactive")
    legacy = _history(digest)
    recorded = legacy | dict(
        document_count=2,
        input_characters=120,
        accepted_unknown_cost="true",
        extraction_model="g",
        embedding_model="e",
        policy_digest="internal",
    )
    mapped = recorded | dict(
        relation_mapping_status="NO_CANDIDATES",
        relation_mapping_calls=0,
        relation_mapping_proposed=0,
    )
    previous = mapped | dict(manifest_digest="other")
    old, other, plain, zero, *rest = store.GraphJobs._views(
        jobs, [legacy, previous, recorded, mapped] + [mapped] * 96
    )
    assert read.call_count == int(scope != "inactive")
    assert old.usage is None and other.usage is None
    assert old.relation_mapping_calls is None and other.relation_mapping_calls is None
    assert plain.actual_amount is None
    if scope == "current":
        assert plain.usage and plain.usage.model_dump() == dict(
            document_count=2,
            input_characters=120,
            accepted_unknown_cost=True,
            extraction_model="g",
            embedding_model="e",
        )
        assert "internal" not in plain.model_dump_json()
        assert plain.relation_mapping_calls is None
        assert zero.relation_mapping_calls == 0 and zero.relation_mapping_proposed == 0
        assert all(item == zero for item in rest)
    else:
        assert old == other == plain == zero
        assert zero.relation_mapping_status == "REDACTED" and zero.relation_mapping_proposed is None
