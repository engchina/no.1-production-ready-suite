"""PDF のファイルを作るツール `pdf_create` と、組み込みのスキル「PDF 作成」（#7197）。

- 同じ Run の `docx_create`・`pptx_create` が作ったファイルだけを変換する（Sandbox などが作った
  .docx・ほかの ID は、サーバーの LibreOffice で開かない）。
- PDF だけを渡すときは、PDF を保存した後に元のファイルを外す。失敗したら元のファイルは残る。
- LibreOffice が無い環境では、ツールを渡さずに Run を続ける。

変換は差し替える（実物は `test_pdf_convert.py`）。モデルは SDK の `ScriptedModel`、保存先は memory。
"""

from __future__ import annotations

import json
from collections.abc import Iterator
from concurrent.futures import ThreadPoolExecutor
from typing import Any
from uuid import uuid4

import anyio
import pytest
from agents.testing import ScriptedModel, assistant_message, function_call
from pytest import MonkeyPatch

from app.features.agent import builtin_runtime, pdf_convert, pdf_tool
from app.features.agent.artifact_file_store import FILE_ARTIFACT_KIND, PDF_MIME_TYPE
from app.features.agent.builtin_runtime import ModelTarget
from app.features.agent.docx_document import DOCX_MIME_TYPE
from app.features.agent.docx_tool import DOCX_CREATE_TOOL
from app.features.agent.file_tool_support import FILE_LIMIT_CODE, MAX_FILES_PER_RUN
from app.features.agent.pdf_convert import PDF_FAILED, ConvertedPdf
from app.features.agent.pdf_tool import PDF_CREATE_TOOL
from app.features.agent.pptx_tool import PPTX_CREATE_TOOL
from app.features.agent.runtime import (
    FILE_CREATE_AGENT_ID,
    RunCreateRequest,
    RunState,
    RunStatus,
    runtime_repository,
)
from app.features.agent.tool_arguments import INVALID_ARGUMENTS_CODE
from app.features.agent.tools import (
    ExternalToolError,
    ToolCall,
    ToolInvocationContext,
    ToolResult,
    tool_registry,
)

USER_UUID = "11111111-2222-3333-4444-555555557197"
PDF = b"%PDF-1.7 synthetic-pdf-marker"
ANSWER = "合成の回答。"
DOCX_ARGUMENTS: dict[str, Any] = {
    "title": "合成の文書",
    "subtitle": None,
    "blocks": [
        {
            "type": "paragraph",
            "text": "合成の段落。",
            "level": None,
            "items": [],
            "table": None,
            "chart": None,
        }
    ],
}


def _invoke(run_id: str, name: str, arguments: dict[str, Any]) -> ToolResult:
    """ツールを呼び、組み込み Runtime と同じく結果を Run の step に残す。"""
    call = ToolCall(name=name, arguments=arguments)
    step_id, _ = runtime_repository.start_builtin_tool_step(run_id, call)
    result = tool_registry.invoke(call, context=ToolInvocationContext(run_id=run_id))
    runtime_repository.finish_builtin_tool_step(run_id, step_id, result)
    return result


def _docx(run_id: str) -> str:
    result = _invoke(run_id, DOCX_CREATE_TOOL, DOCX_ARGUMENTS)
    assert result.success and result.output, result
    return str(result.output["file"]["artifact_id"])


def _pdf(run_id: str, artifact_id: str, *, keep_source: bool = False) -> ToolResult:
    return _invoke(
        run_id, PDF_CREATE_TOOL, {"artifact_id": artifact_id, "keep_source": keep_source}
    )


def _file_names(run_id: str) -> list[str]:
    return [
        item.content["file_name"]
        for item in runtime_repository.get_run(run_id).artifacts
        if item.kind == FILE_ARTIFACT_KIND
    ]


def _forget_run(run_id: str) -> None:
    repository: Any = runtime_repository
    with repository._lock:  # テストの後始末
        repository._runs.pop(run_id, None)
        repository._artifact_files = {
            key: data for key, data in repository._artifact_files.items() if key[0] != run_id
        }


@pytest.fixture
def run_id() -> Iterator[str]:
    run = RunState(
        id=f"run7197-{uuid4().hex[:8]}",
        goal="合成の文書を PDF にして",
        agent_id="default",
        runtime_id="builtin",
        status=RunStatus.RUNNING,
    )
    repository: Any = runtime_repository
    with repository._lock:  # 実行中の Run を直接置く
        repository._runs[run.id] = run
    try:
        yield run.id
    finally:
        _forget_run(run.id)


@pytest.fixture
def converted(monkeypatch: MonkeyPatch) -> list[str]:
    """変換を差し替え、渡された拡張子を集める。"""
    calls: list[str] = []

    def convert(data: bytes, extension: str) -> ConvertedPdf:
        assert data.startswith(b"PK\x03\x04")
        calls.append(extension)
        return ConvertedPdf(data=PDF, page_count=3)

    monkeypatch.setattr(pdf_convert, "unavailable_reason", lambda: None)
    monkeypatch.setattr(pdf_tool, "convert_to_pdf", convert)
    return calls


@pytest.mark.parametrize(
    ("keep_source", "expected"),
    [(False, ["合成の文書.pdf"]), (True, ["合成の文書.docx", "合成の文書.pdf"])],
    ids=["pdf-only", "both"],
)
def test_pdf_replaces_or_joins_the_source(
    run_id: str, converted: list[str], keep_source: bool, expected: list[str]
) -> None:
    source_id = _docx(run_id)

    result = _pdf(run_id, source_id, keep_source=keep_source)

    assert result.success and result.output, result
    assert converted == [".docx"]
    assert (result.output["page_count"], result.output["source_kept"]) == (3, keep_source)
    file = result.output["file"]
    assert (file["file_name"], file["mime_type"]) == ("合成の文書.pdf", PDF_MIME_TYPE)
    assert _file_names(run_id) == expected
    assert runtime_repository.read_artifact_file(run_id, file["artifact_id"]).data == PDF
    # 外した元のファイルは、中身も読めない。
    if not keep_source:
        with pytest.raises(KeyError):
            runtime_repository.read_artifact_file(run_id, source_id)
        repository: Any = runtime_repository
        assert (run_id, source_id) not in repository._artifact_files
    # 中身は Run の JSON（step・イベント・成果物）に載らない。
    assert "synthetic-pdf-marker" not in runtime_repository.get_run(run_id).model_dump_json()


def test_slides_are_converted_too(run_id: str, converted: list[str]) -> None:
    slide = {
        "type": "bullets",
        "title": "合成の題",
        "subtitle": None,
        "items": [{"text": "合成の項目", "children": []}],
        "left": None,
        "right": None,
        "table": None,
        "chart": None,
        "notes": None,
    }
    created = _invoke(run_id, PPTX_CREATE_TOOL, {"title": "合成の資料", "slides": [slide]})
    assert created.success and created.output, created
    assert _pdf(run_id, created.output["file"]["artifact_id"]).success
    assert converted == [".pptx"]
    assert _file_names(run_id) == ["合成の資料.pdf"]


def test_only_files_made_by_the_document_tools_are_opened(
    run_id: str, converted: list[str]
) -> None:
    """Sandbox などほかの経路で入った .docx・PDF・無い ID は、LibreOffice に渡さない。"""
    foreign = runtime_repository.save_file_artifact(
        run_id, file_name="外から来た文書", mime_type=DOCX_MIME_TYPE, data=b"PK\x03\x04foreign"
    )
    # 失敗した呼び出し・ほかのツールの結果に ID があっても、作った印にならない。
    for name, success in ((DOCX_CREATE_TOOL, False), ("sandbox_run", True)):
        step_id, _ = runtime_repository.start_builtin_tool_step(
            run_id, ToolCall(name=name, arguments={})
        )
        runtime_repository.finish_builtin_tool_step(
            run_id,
            step_id,
            ToolResult(name=name, success=success, output={"file": {"artifact_id": foreign.id}}),
        )
    for artifact_id in (foreign.id, "unknown"):
        result = _pdf(run_id, artifact_id)
        assert (result.success, result.error_code) == (False, INVALID_ARGUMENTS_CODE)
        [error] = result.error_details["argument_errors"]
        assert (error["argument"], error["code"]) == ("artifact_id", "unknown_file")
    assert converted == []
    assert _file_names(run_id) == ["外から来た文書.docx"]


def test_failed_conversion_keeps_the_source(
    run_id: str, converted: list[str], monkeypatch: MonkeyPatch
) -> None:
    def fail(_data: bytes, _extension: str) -> ConvertedPdf:
        raise ExternalToolError(PDF_FAILED, "PDF を作れませんでした。")

    source_id = _docx(run_id)
    monkeypatch.setattr(pdf_tool, "convert_to_pdf", fail)
    result = _pdf(run_id, source_id)
    assert (result.success, result.error_code) == (False, PDF_FAILED)
    assert _file_names(run_id) == ["合成の文書.docx"]


def test_deferred_run_write_does_not_lose_the_pdf(
    run_id: str, converted: list[str], monkeypatch: MonkeyPatch
) -> None:
    """入れ替えた後の Run の書き込みが 1 度失敗しても、成功として続け、次の書き込みで残す。"""
    source_id = _docx(run_id)
    lazy: Any = runtime_repository
    write = lazy._write_staged
    repository = write.__self__  # 遅延の入れ物ではなく、実体の書き込みを差し替える
    failures: list[int] = []

    def fail_when_replaced(batch: Any) -> None:
        if not failures and _file_names(run_id) == ["合成の文書.pdf"]:
            failures.append(1)
            raise ConnectionError("synthetic")
        write(batch)

    monkeypatch.setattr(repository, "_write_staged", fail_when_replaced)
    result = _pdf(run_id, source_id)
    assert result.success, result
    assert failures == [1]
    assert _file_names(run_id) == ["合成の文書.pdf"]
    assert repository.pending_writes() == 0


def test_file_limit_counts_the_replaced_source_once(run_id: str, converted: list[str]) -> None:
    ids = [_docx(run_id) for _ in range(MAX_FILES_PER_RUN)]
    refused = _pdf(run_id, ids[0], keep_source=True)
    assert (refused.success, refused.error_code) == (False, FILE_LIMIT_CODE)
    assert converted == []
    # 並行に入れ替えても、上限の誤りにならない（足すのと外すのが 1 回の更新）。
    with ThreadPoolExecutor(4) as pool:
        results = list(pool.map(lambda artifact_id: _pdf(run_id, artifact_id), ids))
    assert all(result.success for result in results), results
    assert _file_names(run_id) == ["合成の文書.pdf"] * MAX_FILES_PER_RUN


def _script(monkeypatch: MonkeyPatch, *steps: Any) -> ScriptedModel:
    model = ScriptedModel(list(steps))
    monkeypatch.setattr(
        builtin_runtime,
        "resolve_model_target",
        lambda model_id="": ModelTarget(
            model_id="test-model", endpoint="https://oci.example", project_ocid="", api_key="k"
        ),
    )
    monkeypatch.setattr(builtin_runtime, "model_factory", lambda _target: model)
    return model


def _run_file_agent() -> RunState:
    created = runtime_repository.create_builtin_run(
        RunCreateRequest(goal="合成の文書を PDF にして", agent_id=FILE_CREATE_AGENT_ID),
        created_by_user_uuid=USER_UUID,
    )
    anyio.run(builtin_runtime.execute_run, created.id)
    return runtime_repository.get_run(created.id)


def test_file_agent_returns_only_the_pdf_without_approval(
    monkeypatch: MonkeyPatch, converted: list[str]
) -> None:
    model = _script(
        monkeypatch, [function_call(DOCX_CREATE_TOOL, DOCX_ARGUMENTS, call_id="call-docx")]
    )
    save = runtime_repository.save_file_artifact

    def save_and_continue(run_id: str, **file: Any) -> Any:
        """元のファイルの ID が決まってから、モデルの次の手（PDF・回答）を足す。"""
        artifact = save(run_id, **file)
        if file["mime_type"] == DOCX_MIME_TYPE:
            arguments = {"artifact_id": artifact.id, "keep_source": False}
            model.enqueue([function_call(PDF_CREATE_TOOL, arguments, call_id="call-pdf")])
            model.enqueue([assistant_message(ANSWER)])
        return artifact

    monkeypatch.setattr(runtime_repository, "save_file_artifact", save_and_continue)
    run = _run_file_agent()
    try:
        assert run.status == RunStatus.COMPLETED, run.events[-1].model_dump_json()
        assert run.approvals == []
        assert _file_names(run.id) == ["合成の文書.pdf"]
        assert "# Skill: PDF 作成" in str(model.calls[0].system_instructions)
        # モデルへの入力に、PDF の中身を載せない。
        assert "synthetic-pdf-marker" not in json.dumps(model.calls[-1].input, default=str)
        model.assert_complete()
    finally:
        _forget_run(run.id)


def test_server_without_libreoffice_runs_without_the_tool(monkeypatch: MonkeyPatch) -> None:
    reason = "PDF への変換に使う LibreOffice が、サーバーにありません。"
    monkeypatch.setattr(pdf_convert, "unavailable_reason", lambda: reason)
    model = _script(monkeypatch, [assistant_message(ANSWER)])
    run = _run_file_agent()
    try:
        assert run.status == RunStatus.COMPLETED, run.events[-1].model_dump_json()
        names = {tool.name for tool in model.calls[0].tools}
        assert PDF_CREATE_TOOL not in names
        assert {DOCX_CREATE_TOOL, PPTX_CREATE_TOOL} <= names
        assert any(reason in event.message for event in run.events)
    finally:
        _forget_run(run.id)
