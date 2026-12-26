"""既存の PDF を加工するツール `pdf_edit` と、組み込みのスキル「PDF 編集」（#7198）。

- 使えるのは、その会話の添付の PDF と、同じ会話で作った PDF（前の Run は、完了して渡したもの）だけ。
- 元の PDF は変わらない。断ったときはファイルを残さない。個数が収まらなければ ZIP 1 つにする。
- LibreOffice が無くても、透かしのほかは使える。承認は要らない。

加工は実物の子の process を動かす。モデルは SDK の `ScriptedModel`、保存先は memory。値は合成。
"""

from __future__ import annotations

import io
import json
import zipfile
from collections.abc import Iterator
from types import SimpleNamespace
from typing import Any
from uuid import uuid4

import anyio
import pytest
from agents.testing import ScriptedModel, assistant_message, function_call
from pr_system_settings.chat_attachments import ChatAttachmentToolError
from pypdf import PdfReader
from pypdf.generic import DictionaryObject, NameObject
from pytest import MonkeyPatch
from test_pdf_edit import numbered_pdf, save, with_field

from app.features.agent import builtin_runtime, pdf_convert, pdf_edit_tool
from app.features.agent.artifact_file_store import (
    FILE_ARTIFACT_KIND,
    FILE_TOO_LARGE,
    PDF_MIME_TYPE,
    ZIP_MIME_TYPE,
)
from app.features.agent.builtin_runtime import ModelTarget
from app.features.agent.file_tool_support import FILE_LIMIT_CODE, MAX_FILES_PER_RUN
from app.features.agent.markdown_tool import MARKDOWN_CREATE_TOOL
from app.features.agent.pdf_edit_tool import (
    PDF_EDIT_PROTECTED,
    PDF_EDIT_TOOL,
    PDF_EDIT_UNREADABLE,
    SIGNATURE_NOTICE,
    created_pdf_instructions,
)
from app.features.agent.runtime import (
    FILE_CREATE_AGENT_ID,
    RunCreateRequest,
    RunState,
    RunStatus,
    runtime_repository,
)
from app.features.agent.tool_arguments import INVALID_ARGUMENTS_CODE
from app.features.agent.tools import (
    ToolCall,
    ToolInvocationContext,
    ToolResult,
    tool_registry,
)
from app.settings import get_settings

USER_UUID = "11111111-2222-3333-4444-555555557198"
ANSWER = "合成の回答。"


class _Attachments:
    """会話の添付（`thread_attachment_toolset` の代わり）。"""

    def __init__(self, files: dict[str, tuple[str, str, bytes]]) -> None:
        self.files = files

    def original(self, attachment_id: str) -> tuple[Any, bytes]:
        if attachment_id not in self.files:
            raise ChatAttachmentToolError("synthetic")
        kind, name, data = self.files[attachment_id]
        return SimpleNamespace(kind=kind, file_name=name), data


@pytest.fixture
def attachments(monkeypatch: MonkeyPatch) -> dict[str, tuple[str, str, bytes]]:
    files = {
        "att-a": ("pdf", "合成の資料A.pdf", save(numbered_pdf(3))),
        "att-b": ("pdf", "合成の資料B.pdf", save(numbered_pdf(2, start=11))),
        "att-text": ("text", "合成のメモ.txt", b"synthetic"),
    }
    monkeypatch.setattr(
        pdf_edit_tool, "thread_attachment_toolset", lambda _thread_id, **_: _Attachments(files)
    )
    return files


def _add_run(thread_id: str, status: RunStatus = RunStatus.RUNNING) -> RunState:
    run = RunState(
        id=f"run7198-{uuid4().hex[:8]}",
        goal="合成の PDF を加工して",
        agent_id="default",
        runtime_id="builtin",
        thread_id=thread_id,
        status=status,
    )
    repository: Any = runtime_repository
    with repository._lock:  # 実行中の Run を直接置く
        repository._runs[run.id] = run
    return run


def _finish(run_id: str, status: RunStatus) -> None:
    runtime_repository.save_builtin_artifact(
        run_id, kind="answer", name="回答", content={"text": ANSWER}
    )
    repository: Any = runtime_repository
    with repository._lock:
        repository._runs[run_id].status = status


@pytest.fixture
def thread_id() -> Iterator[str]:
    thread = f"thread7198-{uuid4().hex[:8]}"
    try:
        yield thread
    finally:
        repository: Any = runtime_repository
        with repository._lock:
            ids = {
                run.id
                for run in repository._runs.values()
                if str(run.thread_id)[:10] == "thread7198"
            }
            for run_id in ids:
                repository._runs.pop(run_id)
            repository._artifact_files = {
                key: data for key, data in repository._artifact_files.items() if key[0] not in ids
            }


@pytest.fixture
def run_id(thread_id: str) -> str:
    return _add_run(thread_id).id


def _file(
    title: str,
    *source_ids: str,
    split_every: int | None = None,
    pages: Any = None,
    rotate: int = 0,
) -> dict[str, Any]:
    return {
        "title": title,
        "parts": [
            {"source_id": source_id, "pages": pages, "rotate": rotate} for source_id in source_ids
        ],
        "split_every": split_every,
    }


def _arguments(*files: dict[str, Any], watermark: Any = None, keep: bool = False) -> dict[str, Any]:
    return {
        "title": "合成のまとめ",
        "files": list(files),
        "watermark": watermark,
        "keep_sources": keep,
    }


def _invoke(run_id: str, *files: dict[str, Any], **options: Any) -> ToolResult:
    return tool_registry.invoke(
        ToolCall(name=PDF_EDIT_TOOL, arguments=_arguments(*files, **options)),
        context=ToolInvocationContext(run_id=run_id),
    )


def _file_names(run_id: str) -> list[str]:
    return [
        item.content["file_name"]
        for item in runtime_repository.get_run(run_id).artifacts
        if item.kind == FILE_ARTIFACT_KIND
    ]


def _put(run_id: str, name: str, data: bytes) -> str:
    return runtime_repository.save_file_artifact(
        run_id, file_name=name, mime_type=PDF_MIME_TYPE, data=data
    ).id


def _page_numbers(run_id: str, artifact_id: str) -> list[int]:
    data = runtime_repository.read_artifact_file(run_id, artifact_id).data
    return [round(float(page.mediabox.width)) - 100 for page in PdfReader(io.BytesIO(data)).pages]


def _argument_error(result: ToolResult) -> tuple[str, str]:
    assert (result.success, result.error_code) == (False, INVALID_ARGUMENTS_CODE), result
    [error] = result.error_details["argument_errors"]
    return error["argument"], error["code"]


def test_attachments_are_merged_into_a_new_file(
    run_id: str, attachments: dict[str, tuple[str, str, bytes]]
) -> None:
    before = dict(attachments)

    result = _invoke(run_id, _file("結合した資料", "att-a", "att-b"))

    assert result.success and result.output, result
    [file] = result.output.pop("files")
    assert result.output == {"pdf_count": 1, "page_counts": [5], "zipped": False}
    assert (file["file_name"], file["mime_type"]) == ("結合した資料.pdf", PDF_MIME_TYPE)
    assert _page_numbers(run_id, file["artifact_id"]) == [1, 2, 3, 11, 12]
    assert attachments == before
    # 中身は Run の JSON に載らない。
    assert "%PDF" not in runtime_repository.get_run(run_id).model_dump_json()


def test_split_files_are_numbered_and_do_not_share_a_name(
    run_id: str, attachments: dict[str, Any]
) -> None:
    result = _invoke(
        run_id,
        _file("資料", "att-a", split_every=2),
        _file("資料_01", "att-b"),
        _file("a/b", "att-b"),
    )
    assert result.success, result
    assert _file_names(run_id) == ["資料_01.pdf", "資料_02.pdf", "資料_01 (2).pdf", "a_b.pdf"]


def test_files_over_the_limit_become_one_zip(run_id: str, attachments: dict[str, Any]) -> None:
    attachments["att-a"] = ("pdf", "合成.pdf", save(numbered_pdf(MAX_FILES_PER_RUN + 1)))

    result = _invoke(run_id, _file("資料", "att-a", split_every=1))

    assert result.success and result.output, result
    [file] = result.output["files"]
    assert (file["file_name"], file["mime_type"]) == ("合成のまとめ.zip", ZIP_MIME_TYPE)
    assert (result.output["zipped"], result.output["pdf_count"]) == (True, MAX_FILES_PER_RUN + 1)
    data = runtime_repository.read_artifact_file(run_id, file["artifact_id"]).data
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        assert archive.testzip() is None
        assert archive.namelist() == [f"資料_{n:02d}.pdf" for n in range(1, MAX_FILES_PER_RUN + 2)]
    # 残りの枠に収まる数なら、まとめない。
    attachments["att-a"] = ("pdf", "合成.pdf", save(numbered_pdf(MAX_FILES_PER_RUN - 1)))
    second = _invoke(run_id, _file("資料", "att-a", split_every=1))
    assert second.success and second.output and second.output["zipped"] is False
    full = _invoke(run_id, _file("資料", "att-a"))
    assert (full.success, full.error_code) == (False, FILE_LIMIT_CODE)
    assert len(_file_names(run_id)) == MAX_FILES_PER_RUN


@pytest.mark.parametrize("keep", [False, True])
def test_pdf_made_in_this_run_is_kept_only_when_asked(
    run_id: str, attachments: dict[str, Any], keep: bool
) -> None:
    cover = _put(run_id, "表紙", save(numbered_pdf(1, start=21)))
    result = _invoke(run_id, _file("表紙つき", cover, "att-b"), keep=keep)
    assert result.success and result.output, result
    assert _page_numbers(run_id, result.output["files"][0]["artifact_id"]) == [21, 11, 12]
    assert _file_names(run_id) == (["表紙.pdf"] if keep else []) + ["表紙つき.pdf"]


def test_only_pdfs_of_this_conversation_can_be_used(
    thread_id: str, attachments: dict[str, Any]
) -> None:
    def made(thread: str, status: RunStatus = RunStatus.COMPLETED) -> tuple[str, str]:
        run = _add_run(thread)
        artifact_id = _put(run.id, "前に作った資料", save(numbered_pdf(1)))
        _finish(run.id, status)
        return run.id, artifact_id

    earlier_run, earlier = made(thread_id)
    _, failed = made(thread_id, status=RunStatus.FAILED)
    _, other = made(f"{thread_id[:10]}-other")
    run_id = _add_run(thread_id).id

    result = _invoke(run_id, _file("前の資料から", earlier))
    assert result.success, result
    # 前に渡したファイルは残る。
    assert _file_names(earlier_run) == ["前に作った資料.pdf"]
    listed = created_pdf_instructions(run_id)
    assert earlier in listed and failed not in listed and other not in listed
    for source_id in (failed, other, "unknown", "../att-a"):
        assert _argument_error(_invoke(run_id, _file("使えない", source_id))) == (
            "files",
            "unknown_source",
        )
    assert _argument_error(_invoke(run_id, _file("文字", "att-text"))) == ("files", "not_a_pdf")
    assert _file_names(run_id) == ["前の資料から.pdf"]


def test_refused_sources_leave_no_file(run_id: str, attachments: dict[str, Any]) -> None:
    locked = numbered_pdf(1)
    locked.encrypt("", "synthetic-owner")
    attachments["locked"] = ("pdf", "制限つき.pdf", save(locked))
    attachments["broken"] = ("pdf", "破損.pdf", save(numbered_pdf(1))[:200])
    for source_id, code, name in (
        ("locked", PDF_EDIT_PROTECTED, "制限つき.pdf"),
        ("broken", PDF_EDIT_UNREADABLE, "破損.pdf"),
    ):
        result = _invoke(run_id, _file("資料", "att-a", source_id))
        assert (result.success, result.error_code) == (False, code)
        assert name in str(result.error)
    outside = _invoke(run_id, _file("資料", "att-a", pages=[{"first": 2, "last": 9}]))
    assert _argument_error(outside) == ("files[0].parts[0].pages", "out_of_range")
    assert _file_names(run_id) == []


def test_too_large_output_is_refused(
    run_id: str, attachments: dict[str, Any], monkeypatch: MonkeyPatch
) -> None:
    settings = get_settings().model_copy(update={"agent_artifact_file_max_bytes": 300})
    monkeypatch.setattr(pdf_edit_tool, "get_settings", lambda: settings)
    result = _invoke(run_id, _file("資料", "att-a", "att-b"))
    assert (result.success, result.error_code) == (False, FILE_TOO_LARGE)
    assert _file_names(run_id) == []


def test_signed_source_adds_the_notice(run_id: str, attachments: dict[str, Any]) -> None:
    signature = DictionaryObject({NameObject("/Type"): NameObject("/Sig")})
    attachments["signed"] = ("pdf", "署名つき.pdf", with_field("s", signature, "/Sig"))
    result = _invoke(run_id, _file("資料", "signed"))
    assert result.success and result.output and result.output["notice"] == SIGNATURE_NOTICE


def test_only_the_watermark_needs_libreoffice(
    run_id: str, attachments: dict[str, Any], monkeypatch: MonkeyPatch
) -> None:
    monkeypatch.setattr(pdf_convert, "unavailable_reason", lambda: "合成の理由。")
    assert _invoke(run_id, _file("回転", "att-a", rotate=90)).success
    refused = _invoke(run_id, _file("透かし", "att-a"), watermark={"text": "x", "pages": None})
    assert (refused.success, refused.error_code) == (False, pdf_convert.PDF_UNAVAILABLE)
    assert "合成の理由。" in str(refused.error)
    blank = _invoke(run_id, _file("透かし", "att-a"), watermark={"text": " \n", "pages": None})
    assert _argument_error(blank) == ("watermark.text", "unsupported")
    assert _file_names(run_id) == ["回転.pdf"]


def test_file_agent_edits_without_approval_and_lists_earlier_pdfs(
    attachments: dict[str, Any], monkeypatch: MonkeyPatch
) -> None:
    arguments = _arguments(_file("結合した資料", "att-a", "att-b"))
    model = ScriptedModel(
        [
            [function_call(PDF_EDIT_TOOL, arguments, call_id="call-edit")],
            [assistant_message(ANSWER)],
            [assistant_message(ANSWER)],
        ]
    )
    monkeypatch.setattr(
        builtin_runtime,
        "resolve_model_target",
        lambda model_id="": ModelTarget(
            model_id="test-model", endpoint="https://oci.example", project_ocid="", api_key="k"
        ),
    )
    monkeypatch.setattr(builtin_runtime, "model_factory", lambda _target: model)
    runs: list[str] = []

    def run(thread_id: str | None) -> RunState:
        created = runtime_repository.create_builtin_run(
            RunCreateRequest(
                goal="合成の PDF を加工して", agent_id=FILE_CREATE_AGENT_ID, thread_id=thread_id
            ),
            created_by_user_uuid=USER_UUID,
        )
        runs.append(created.id)
        anyio.run(builtin_runtime.execute_run, created.id)
        return runtime_repository.get_run(created.id)

    try:
        first = run(None)
        assert first.status == RunStatus.COMPLETED, first.events[-1].model_dump_json()
        assert first.approvals == []
        assert _file_names(first.id) == ["結合した資料.pdf"]
        instructions = str(model.calls[0].system_instructions)
        assert "# Skill: PDF 編集" in instructions
        assert "この会話で前に作った PDF" not in instructions
        assert "%PDF" not in json.dumps(model.calls[1].input, default=str)
        [artifact] = [item for item in first.artifacts if item.kind == FILE_ARTIFACT_KIND]

        run(first.thread_id)
        listed = f"結合した資料.pdf（artifact_id={artifact.id}）"
        assert listed in str(model.calls[2].system_instructions)
        # 加工のツールを持たない業務 Agent には足さない。
        assert MARKDOWN_CREATE_TOOL in {tool.name for tool in model.calls[2].tools}
        model.assert_complete()
    finally:
        repository: Any = runtime_repository
        with repository._lock:
            for item in runs:
                repository._runs.pop(item, None)
