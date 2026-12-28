"""NL2SQL の実呼出入口で用途を付け、引数と結果を変えない。"""

from types import SimpleNamespace
from typing import Any

import pytest
from pr_backend_core.observability.model_purpose import model_purpose_attributes
from pr_backend_core.observability.tracing import operation_trace
from test_health import _FakeOracleDb, _FakeRuntimeOracleAdapter

from app.features.settings import router as settings_router
from app.settings import Settings


def test_select_ai_generate_records_fixed_purpose() -> None:
    adapter = _FakeRuntimeOracleAdapter(_FakeOracleDb())
    with operation_trace("nl2sql.execute", operation_id="purpose-select") as summary:
        result = adapter.generate_select_ai_sql(profile_name="PROFILE_A", question="合成の質問")
    assert result.startswith("SELECT")
    [call] = [span for span in summary.spans if span.operation_name == "oracle.select_ai"]
    assert call.attributes["pr.gen_ai.purpose"] == "sql.generate"


@pytest.mark.parametrize("target", ["enterprise_text", "enterprise_vision", "embedding", "rerank"])
async def test_connection_check_purpose_reaches_actual_client(
    monkeypatch: pytest.MonkeyPatch, target: str
) -> None:
    calls: list[dict[str, str]] = []

    class Client:
        def __init__(self, **_kwargs: Any) -> None:
            pass

        async def generate(self, *_args: Any, **_kwargs: Any) -> str:
            calls.append(model_purpose_attributes())
            return "合成応答"

        generate_from_image = generate

        async def embed(self, *_args: Any, **_kwargs: Any) -> list[list[float]]:
            calls.append(model_purpose_attributes())
            return [[0.1]]

        async def rerank(self, *_args: Any, **_kwargs: Any) -> list[tuple[int, float]]:
            calls.append(model_purpose_attributes())
            return [(0, 0.5)]

    monkeypatch.setattr(settings_router, "OciEnterpriseAiClient", Client)
    monkeypatch.setattr(settings_router, "OciGenAiClient", Client)
    await settings_router._run_model_settings_test(Settings(), any_request(target))
    assert calls == [{"pr.gen_ai.purpose": "connection.check"}]
    assert model_purpose_attributes() == {}


def any_request(target: str) -> Any:
    return SimpleNamespace(target_type=target)


def test_requirement_purpose_reaches_selected_generate_function() -> None:
    import json
    from datetime import date

    from app.features.nl2sql.sql_requirement import RequirementContext, call_requirement_llm

    class Client:
        def is_configured(self) -> bool:
            return True

        def generate(self, **kwargs: Any) -> str:
            assert model_purpose_attributes() == {"pr.gen_ai.purpose": "requirement.clarify"}
            assert kwargs["prompt"] == "合成の質問"
            return json.dumps(
                {
                    "clarified_question_ja": "合成の質問",
                    "items": [],
                    "answerable": True,
                    "unanswerable_reason_ja": "",
                }
            )

    context = RequirementContext(
        question="合成の質問",
        tables={},
        relationships=[],
        profile_context={},
        ontology_concepts=[],
        evidence_corpus="",
        fiscal_year_start=None,
        today=date(2026, 1, 1),
    )
    output, _model = call_requirement_llm(
        Client(), question="合成の質問", context=context, mode="draft"
    )
    assert output.answerable
    assert model_purpose_attributes() == {}
