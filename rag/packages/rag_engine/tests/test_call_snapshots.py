"""SDK 境界で要求・応答を記録する合成回帰。"""

from collections.abc import Iterator
from contextlib import contextmanager
from types import SimpleNamespace
from typing import Self

import pytest

from rag_engine.adapters import oci
from rag_engine.config import LlmProviderSettings, get_settings
from rag_engine.models.llm import TextOutput
from rag_engine.resources.tracing import bind_trace_observer


@pytest.mark.parametrize("streamed", [False, True])
@pytest.mark.parametrize("failed", [False, True])
def test_sdk_boundary_records_private_request_schema_and_response(monkeypatch: pytest.MonkeyPatch, streamed: bool, failed: bool) -> None:
    recorded: list[tuple[object, ...]] = []
    sent: list[dict[str, object]] = []
    response = SimpleNamespace(status="completed", output_text=TextOutput(text="合成の結果").model_dump_json(), usage=None)

    class Observation:
        def display(self, *args: object, **kwargs: object) -> None:
            raise AssertionError("表示処理は呼ばれません")

        def usage(self, value: object) -> None:
            pass

        def request(self, value: object, *, schema: object = None) -> None:
            recorded.append(("request", value, schema))

        def response(self, value: object) -> None:
            recorded.append(("response", value))

    @contextmanager
    def observer(operation: str, model: str) -> Iterator[Observation]:
        assert (operation, model) == ("chat", "synthetic-model")
        yield Observation()

    def parse(**request: object) -> SimpleNamespace:
        sent.append(request)
        if failed:
            raise RuntimeError("合成の接続失敗")
        return response

    def stream(
        client: object, request: dict[str, object], settings: object, limits: object, **kwargs: object
    ) -> tuple[SimpleNamespace, None]:
        sent.append(request)
        if failed:
            raise RuntimeError("合成の接続失敗")
        return response, None

    client = SimpleNamespace(responses=SimpleNamespace(parse=parse))
    monkeypatch.setattr(oci, "_stall_detection_enabled", lambda _: streamed)
    monkeypatch.setattr(oci, "_openai_client_for_provider", lambda *_: client)
    monkeypatch.setattr(oci, "_openai_client_with_deadline", lambda client, _: client)
    monkeypatch.setattr(oci, "_stream_parsed", stream)
    provider = LlmProviderSettings(
        provider_id="synthetic",
        region="",
        project_id="",
        api_key="",
        model="synthetic-model",
        label="synthetic",
        reasoning_effort="",
        endpoint="https://synthetic.invalid",
    )
    messages = [{"role": "user", "content": "合成の入力"}]
    with bind_trace_observer(observer):
        if failed:
            with pytest.raises(RuntimeError, match="合成の接続失敗"):
                oci._openai_parsed(messages, get_settings(environ={}, dotenv_path=None), TextOutput, provider)
        else:
            oci._openai_parsed(messages, get_settings(environ={}, dotenv_path=None), TextOutput, provider)
    assert len(sent) == 1
    assert [item[0] for item in recorded] == (["request"] if failed else ["request", "response"])
    request, schema = recorded[0][1:]
    assert isinstance(request, dict)
    assert isinstance(schema, dict)
    assert request["input"] == messages
    assert request["model"] == provider.model
    assert "text_format" not in request
    assert request["text"]["format"] == schema
    assert schema["strict"] is True and schema["schema"]["properties"]["text"]["type"] == "string"
    # SDK に本文を検証させない（応答の状態を確かめてからコードで検証する。#4145・#4197）。送る schema は同じ。
    assert isinstance(sent[0]["text"], dict)
    assert "text_format" not in sent[0] and sent[0]["text"]["format"] == schema
    if not failed:
        assert recorded[1][1] is response


def test_stream_failure_keeps_received_prefix() -> None:
    from pr_backend_core.observability.call_stream import CallStreamCapture

    class Stream:
        def __enter__(self) -> Self:
            return self

        def __exit__(self, *_: object) -> None:
            pass

        def __iter__(self) -> Iterator[SimpleNamespace]:
            yield SimpleNamespace(type="response.reasoning_text.delta", delta="合成の思考", output_index=0)
            yield SimpleNamespace(type="response.output_text.delta", delta="合成の途中の回答", output_index=1)
            raise RuntimeError("synthetic failure")

    client = SimpleNamespace(responses=SimpleNamespace(create=lambda **_: Stream()))
    client.with_options = lambda **_: client
    snapshots: list[dict[str, object]] = []
    with pytest.raises(RuntimeError, match="synthetic failure"):
        oci._stream_parsed(client, {}, get_settings(environ={}, dotenv_path=None), None, capture=CallStreamCapture(snapshots.append))
    assert isinstance(snapshots[-1]["output"], list)
    assert snapshots[-1]["status"] == "interrupted"
    assert snapshots[-1]["output"][0]["content"][0]["text"] == "合成の思考"
    assert snapshots[-1]["output"][1]["content"][0]["text"] == "合成の途中の回答"
