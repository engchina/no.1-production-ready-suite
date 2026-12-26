"""RAG に登録済みの Excel・CSV を、承認の後に Sandbox へ渡す（#7268。D-7268）。

Sandbox とモデルは `test_sandbox` の fake、RAG は `mcp_support` の契約どおりの fake。
"""

from __future__ import annotations

import logging
from typing import Any
from urllib.parse import parse_qs

import anyio
import httpx
import pytest
import test_sandbox
from agents.testing import ScriptedModel, assistant_message, function_call
from mcp_support import FakeProductMcp, McpToolError, fake_product_mcp
from pr_backend_core.chat_branches import CHAT_BRANCH_ROOT
from pr_system_settings.chat_attachments import ChatAttachmentReference
from pytest import LogCaptureFixture, MonkeyPatch
from test_sandbox import AGENT_ID, THREAD_ID, USER_UUID, FakeSandboxApi, _script

from app.features.agent import builtin_runtime, registered_files
from app.features.agent.chat_progress import tool_details
from app.features.agent.config import runtime_config_store
from app.features.agent.data_scope import AgentDataScope
from app.features.agent.file_scope import (
    BRANCH_EXCLUDED_DOCUMENTS_METADATA_KEY,
    FILE_SCOPE_BLOCKED_MESSAGE,
    FILE_SCOPE_METADATA_KEY,
    THREAD_EXCLUDED_DOCUMENTS_METADATA_KEY,
)
from app.features.agent.runtime import (
    AgentProfile,
    ApprovalDecisionRequest,
    RunCreateRequest,
    RunState,
    RunStatus,
    runtime_repository,
)
from app.features.agent.skills import (
    DATA_ANALYSIS_SKILL_ID,
    DOCUMENT_REVIEW_SKILL_ID,
    REGISTERED_FILES_SKILL_ID,
)
from app.features.agent.tool_grounding import grounding_attempted
from app.features.agent.tools import (
    ExternalToolError,
    ToolCall,
    ToolPolicy,
    ToolPolicyDecision,
    ToolResult,
)
from app.settings import get_settings

api = test_sandbox.api
attachments = test_sandbox.attachments

DOCUMENT_ID = "doc-sales"
FILE_NAME = "売上明細.xlsx"
INPUT_PATH = f"/workspace/input/{FILE_NAME}"
CONTENT = b"synthetic-content-of-the-original"
TOKEN = "d1.synthetic.token"
FIND = function_call("rag__rag_find_documents", {"name": "売上"}, call_id="find")
DONE = [assistant_message("集計しました。")]
SKILL_IDS = [DATA_ANALYSIS_SKILL_ID, REGISTERED_FILES_SKILL_ID]


def _found(**values: Any) -> dict[str, Any]:
    document = {
        "document_id": DOCUMENT_ID,
        "file_name": FILE_NAME,
        "read_document_id": DOCUMENT_ID,
        "other_names": [],
        "knowledge_bases": ["ナレッジベース A"],
        "uploaded_at": "2026-01-01T00:00:00Z",
        "file_size_bytes": len(CONTENT),
        "version": "v1",
        "superseded": False,
        "readable": True,
        "file_available": True,
        **values,
    }
    return {"schema_version": 51, "documents": [document], "truncated": False, "next_step": None}


def _file(version: str = "v1") -> dict[str, Any]:
    return {
        "schema_version": 51,
        "document_id": DOCUMENT_ID,
        "file_name": FILE_NAME,
        "file_size_bytes": len(CONTENT),
        "version": version,
        # 応答の host は使わない（送り先は接続の設定の URL）。
        "download_url": f"https://other.example.test/api/mcp?file={TOKEN}",
        "expires_at": "2026-01-01T00:05:00Z",
    }


@pytest.fixture
def rag(api: FakeSandboxApi, monkeypatch: MonkeyPatch) -> FakeProductMcp:
    fake = fake_product_mcp(
        monkeypatch, outputs={"rag_find_documents": _found(), "rag_get_document_file": _file()}
    )
    fake.document_file = httpx.Response(200, content=CONTENT)
    _agent()
    return fake


def _agent(**values: Any) -> None:
    runtime_repository.delete_agent(AGENT_ID)
    runtime_repository.create_agent(
        AgentProfile.model_validate(
            {"id": AGENT_ID, "name": AGENT_ID, "skill_ids": SKILL_IDS, **values}
        )
    )


def _run_command(call_id: str = "run", **document: Any) -> Any:
    return function_call(
        "sandbox_run",
        {
            "command": "python3 a.py",
            "registered_files": [{"document_id": DOCUMENT_ID, "file_name": FILE_NAME, **document}],
        },
        call_id=call_id,
    )


def _start(
    metadata: dict[str, Any] | None = None, attachments: dict[str, str] | None = None
) -> str:
    run_id = runtime_repository.create_builtin_run(
        RunCreateRequest(goal="登録済みの売上を集計して", agent_id=AGENT_ID),
        created_by_user_uuid=USER_UUID,
    ).id
    repository: Any = runtime_repository
    with repository._lock:
        repository._runs[run_id].thread_id = THREAD_ID
        repository._runs[run_id].metadata.update(metadata or {})
        # 会話の添付は、分岐の質問に付いたものだけを使える（#7236）。
        repository._runs[run_id].attachments = [
            ChatAttachmentReference(attachment_id=item, file_name=name, kind="csv")
            for name, item in (attachments or {}).items()
        ]
    anyio.run(builtin_runtime.execute_run, run_id)
    return run_id


def _decide(run_id: str, *, approved: bool = True) -> RunState:
    run = runtime_repository.get_run(run_id)
    pending = next(item for item in run.approvals if item.status.value == "pending")
    runtime_repository.decide_approval(
        pending.id, ApprovalDecisionRequest(approved=approved, decided_by="tester")
    )
    if approved:
        anyio.run(builtin_runtime.resume_run, run_id)
    return runtime_repository.get_run(run_id)


def _fields(call: ToolCall | None, result: ToolResult | None = None) -> list[tuple[str, str]]:
    details = tool_details(call, result)
    assert details is not None
    return [(item.label, item.value) for item in details.fields]


def _command_error(run: RunState) -> str:
    result = run.steps[-1].tool_result
    assert result is not None and not result.success
    return str(result.error)


def _model_input(model: ScriptedModel) -> str:
    return "".join(str(call.input) for call in model.calls)


def test_file_is_fetched_only_after_approval_and_leaves_no_trace(
    rag: FakeProductMcp,
    api: FakeSandboxApi,
    monkeypatch: MonkeyPatch,
    caplog: LogCaptureFixture,
) -> None:
    caplog.set_level(logging.DEBUG)
    model = _script(monkeypatch, [FIND], [_run_command()], DONE)
    run_id = _start()
    run = runtime_repository.get_run(run_id)
    assert run.status == RunStatus.WAITING_APPROVAL
    # 承認の画面に、渡す資料の名前が出る。承認するまで取得しない。
    [approval] = run.approvals
    assert approval.tool_call.arguments["registered_files"] == [
        {"document_id": DOCUMENT_ID, "file_name": FILE_NAME}
    ]
    assert rag.calls_of("rag_get_document_file") == [] and rag.downloads == []

    run = _decide(run_id)
    assert run.status == RunStatus.COMPLETED, run.events[-1].model_dump_json()
    assert api.files[INPUT_PATH] == CONTENT
    [call] = rag.calls_of("rag_get_document_file")
    assert call["claims"]["sub"] == USER_UUID
    assert call["claims"]["purpose"] == "document_file"
    # モデルが呼ぶ検索には、原本を取れる印を付けない。
    assert "purpose" not in rag.calls_of("rag_find_documents")[0]["claims"]
    [download] = rag.downloads
    assert download.url.host == "rag.test" and "authorization" not in download.headers
    assert parse_qs(download.url.query.decode())["file"] == [TOKEN]
    # 中身・URL・トークンは、Run の記録・モデルの入力・ログに残らない。
    for text in (run.model_dump_json(), _model_input(model), caplog.text):
        assert TOKEN not in text and CONTENT.decode() not in text
    assert "rag__rag_get_document_file" not in {tool.name for tool in model.calls[0].tools}
    assert grounding_attempted(run.steps)
    step = run.steps[-1]
    assert ("渡す登録済みの資料", FILE_NAME) in _fields(step.tool_call, step.tool_result)


@pytest.mark.parametrize("ending", ["rejected", "cancelled"])
def test_nothing_is_fetched_without_approval(
    rag: FakeProductMcp, api: FakeSandboxApi, monkeypatch: MonkeyPatch, ending: str
) -> None:
    """拒否と、承認の待ちのままの終了（取消・期限切れは同じく再開しない）。"""
    _script(monkeypatch, [FIND], [_run_command()], DONE)
    run_id = _start()
    if ending == "rejected":
        _decide(run_id, approved=False)
        anyio.run(builtin_runtime.resume_run, run_id)
    else:
        runtime_repository.cancel_run(run_id)
    assert rag.calls_of("rag_get_document_file") == [] and rag.downloads == []
    assert api.commands == []


def _forbidden() -> McpToolError:
    return McpToolError("source_not_found", "文書が見つかりません。", status=404)


@pytest.mark.parametrize(
    ("output", "response", "message"),
    [
        # 権限を失った・削除された（RAG は区別しない）。
        (_forbidden(), httpx.Response(200, content=CONTENT), registered_files.GONE_MESSAGE),
        (_file("v2"), httpx.Response(200, content=CONTENT), registered_files.CHANGED_MESSAGE),
        # URL を作った後に変わった。
        (_file(), httpx.Response(404), registered_files.GONE_MESSAGE),
        (_file(), httpx.Response(403), registered_files.GONE_MESSAGE),
        (_file(), httpx.Response(409), registered_files.CHANGED_MESSAGE),
        (_file(), httpx.Response(500, text=TOKEN), registered_files.FAILED_MESSAGE),
        (
            McpToolError("document_file_too_large", "大きすぎます。", status=422),
            httpx.Response(200),
            registered_files.NOT_AVAILABLE_MESSAGE,
        ),
        (
            {**_file(), "download_url": ""},
            httpx.Response(200),
            registered_files.FAILED_MESSAGE,
        ),
    ],
)
def test_changes_after_the_approval_stop_the_command(
    rag: FakeProductMcp,
    api: FakeSandboxApi,
    monkeypatch: MonkeyPatch,
    output: Any,
    response: httpx.Response,
    message: str,
) -> None:
    model = _script(monkeypatch, [FIND], [_run_command()], DONE)
    run_id = _start()
    rag.outputs["rag_get_document_file"] = output
    rag.document_file = response
    run = _decide(run_id)
    assert _command_error(run) == message
    # 理由はモデルに返り、コマンドは動かない。
    assert message in _model_input(model)
    assert api.commands == [] and api.sandboxes == {} and INPUT_PATH not in api.files
    assert TOKEN not in run.model_dump_json()


def test_approved_version_is_the_one_found_before_the_approval(
    rag: FakeProductMcp, api: FakeSandboxApi, monkeypatch: MonkeyPatch
) -> None:
    """断った後は、探し直して、もう一度承認を得れば渡せる。"""
    _script(
        monkeypatch,
        [FIND],
        [_run_command()],
        [function_call("rag__rag_find_documents", {"name": "売上明細"}, call_id="find2")],
        [_run_command("run2")],
        DONE,
    )
    run_id = _start()
    rag.outputs.update(rag_find_documents=_found(version="v2"), rag_get_document_file=_file("v2"))
    run = _decide(run_id)
    assert run.status == RunStatus.WAITING_APPROVAL
    assert rag.downloads == [] and api.commands == []
    assert _decide(run_id).status == RunStatus.COMPLETED
    assert api.files[INPUT_PATH] == CONTENT


@pytest.mark.parametrize(
    ("found", "document", "message"),
    [
        (_found(), {"document_id": "doc-other"}, registered_files.NOT_FOUND_IN_RUN_MESSAGE),
        (_found(), {"file_name": "別の名前.xlsx"}, registered_files.NOT_FOUND_IN_RUN_MESSAGE),
        (_found(file_available=False), {}, registered_files.NOT_AVAILABLE_MESSAGE),
        (
            _found(file_name="../売上.xlsx"),
            {"file_name": "../売上.xlsx"},
            registered_files.NOT_AVAILABLE_MESSAGE,
        ),
    ],
)
def test_wrong_documents_are_refused_without_asking_the_user(
    rag: FakeProductMcp,
    api: FakeSandboxApi,
    monkeypatch: MonkeyPatch,
    found: dict[str, Any],
    document: dict[str, Any],
    message: str,
) -> None:
    rag.outputs["rag_find_documents"] = found
    model = _script(monkeypatch, [FIND], [_run_command(**document)], DONE)
    run = runtime_repository.get_run(_start())
    assert run.status == RunStatus.COMPLETED and run.approvals == []
    assert message in _model_input(model)
    assert rag.calls_of("rag_get_document_file") == [] and api.commands == []


def test_count_and_same_names_are_limited(rag: FakeProductMcp, monkeypatch: MonkeyPatch) -> None:
    monkeypatch.setattr(get_settings(), "chat_attachment_max_files", 1)
    _script(monkeypatch, [FIND], DONE)
    run = runtime_repository.get_run(_start())
    item = {"document_id": DOCUMENT_ID, "file_name": FILE_NAME}

    def message(**arguments: Any) -> str:
        with pytest.raises(ExternalToolError) as caught:
            registered_files.requested_files(arguments, run)
        return caught.value.message

    assert "1 回に 1 件まで" in message(registered_files=[item, item])
    attachment = {"attachment_id": "x", "file_name": FILE_NAME}
    assert message(registered_files=[item], input_files=[attachment]) == (
        registered_files.SAME_NAME_MESSAGE
    )
    monkeypatch.setattr(get_settings(), "chat_attachment_max_files", 5)
    assert message(registered_files=[item, item]) == registered_files.SAME_NAME_MESSAGE
    assert "10 件まで" in message(registered_files=[item], input_files=[attachment] * 10)


def test_oversized_original_is_not_passed(
    rag: FakeProductMcp, api: FakeSandboxApi, monkeypatch: MonkeyPatch
) -> None:
    limit = 1024 * 1024
    monkeypatch.setattr(get_settings(), "chat_attachment_max_bytes", limit)
    _script(monkeypatch, [FIND], [_run_command()], DONE)
    run_id = _start()
    rag.document_file = httpx.Response(200, content=b"x" * limit)
    assert "大きすぎます" in _command_error(_decide(run_id))
    assert api.commands == []


def test_document_excluded_from_the_conversation_is_not_passed(
    rag: FakeProductMcp, api: FakeSandboxApi, monkeypatch: MonkeyPatch
) -> None:
    excluded = [{"document_id": DOCUMENT_ID, "file_name": FILE_NAME}]
    # 送る前に外した資料: 検索の結果に出ず、指しても承認に回さない。
    model = _script(monkeypatch, [FIND], [_run_command()], DONE)
    run = runtime_repository.get_run(_start({FILE_SCOPE_METADATA_KEY: {"excluded": excluded}}))
    assert run.approvals == [] and api.commands == []
    assert "ナレッジベース A" not in _model_input(model)
    # 「選んだ資料だけ」の範囲の外も同じ。
    _script(monkeypatch, [FIND], [_run_command()], DONE)
    only = {"method": "only", "selected": [{"document_id": "doc-other"}]}
    assert runtime_repository.get_run(_start({FILE_SCOPE_METADATA_KEY: only})).approvals == []


def test_original_of_an_excluded_copy_cannot_be_named_directly(
    rag: FakeProductMcp, api: FakeSandboxApi, monkeypatch: MonkeyPatch
) -> None:
    """RAG が返した重複を外していると、結果に無い正本の ID をモデルが書いても渡さない。"""
    excluded = [{"document_id": DOCUMENT_ID, "file_name": FILE_NAME}]
    _script(monkeypatch, [FIND], [_run_command(document_id="doc-original")], DONE)
    run = runtime_repository.get_run(_start({FILE_SCOPE_METADATA_KEY: {"excluded": excluded}}))
    assert run.approvals == [] and api.commands == []
    assert rag.calls_of("rag_get_document_file") == [] and rag.downloads == []


def test_document_excluded_while_waiting_for_approval_is_not_passed(
    rag: FakeProductMcp, api: FakeSandboxApi, monkeypatch: MonkeyPatch
) -> None:
    _script(monkeypatch, [FIND], [_run_command()], DONE)
    run_id = _start()
    repository: Any = runtime_repository
    with repository._lock:
        first = repository._thread_runs_locked(THREAD_ID)[0]
        first.metadata[THREAD_EXCLUDED_DOCUMENTS_METADATA_KEY] = [
            {"document_id": DOCUMENT_ID, "file_name": FILE_NAME}
        ]
    assert _command_error(_decide(run_id)) == FILE_SCOPE_BLOCKED_MESSAGE
    assert rag.calls_of("rag_get_document_file") == [] and api.commands == []


def test_approval_checks_the_documents_excluded_in_its_own_branch(
    rag: FakeProductMcp, api: FakeSandboxApi, monkeypatch: MonkeyPatch
) -> None:
    """承認を待つ間に別の分岐を開いても、その Run の分岐で外した資料で確かめる（#7236）。"""
    _script(monkeypatch, [FIND], [_run_command()], DONE)
    run_id = _start()
    repository: Any = runtime_repository
    other = runtime_repository.create_builtin_run(
        RunCreateRequest(goal="やり直した質問", agent_id=AGENT_ID),
        created_by_user_uuid=USER_UUID,
    ).id
    with repository._lock:
        repository._runs[other].thread_id = THREAD_ID
        repository._runs[other].thread_seq = None
        repository._runs[other].thread_parent_run_id = CHAT_BRANCH_ROOT
        repository._runs[run_id].metadata[BRANCH_EXCLUDED_DOCUMENTS_METADATA_KEY] = [
            {"document_id": DOCUMENT_ID, "file_name": FILE_NAME}
        ]
    shown = runtime_repository.get_thread(THREAD_ID, user_uuid=USER_UUID)
    assert [run.id for run in shown.runs] == [other] and shown.excluded_documents == []
    assert _command_error(_decide(run_id)) == FILE_SCOPE_BLOCKED_MESSAGE
    assert rag.calls_of("rag_get_document_file") == [] and api.commands == []


def test_data_scope_of_the_agent_is_sent_when_fetching(
    rag: FakeProductMcp, monkeypatch: MonkeyPatch
) -> None:
    """業務 Agent のデータの範囲は、探すときも取るときも RAG に渡す（RAG が範囲を強制する）。"""
    _agent(data_scopes={"rag": AgentDataScope(profile_ids=["bv-1"])})
    _script(monkeypatch, [FIND], [_run_command()], DONE)
    _decide(_start())
    for name in ("rag_find_documents", "rag_get_document_file"):
        assert rag.calls_of(name)[0]["claims"]["profile_ids"] == ["bv-1"]


def test_denied_tool_and_other_auth_modes_are_refused(
    rag: FakeProductMcp, api: FakeSandboxApi, monkeypatch: MonkeyPatch
) -> None:
    _script(monkeypatch, [FIND], [_run_command()], DONE)
    run_id = _start()
    policy = runtime_config_store.get_tool_policy()
    monkeypatch.setattr(
        runtime_config_store,
        "get_tool_policy",
        lambda: policy.model_copy(update={"deny": ["rag__rag_get_document_file"]}),
    )
    assert "渡せません" in _command_error(_decide(run_id))
    assert rag.calls_of("rag_get_document_file") == [] and api.commands == []


@pytest.mark.parametrize("found", ["read_document_id", "document_id"])
def test_excluding_the_text_also_excludes_its_other_files(
    rag: FakeProductMcp, api: FakeSandboxApi, monkeypatch: MonkeyPatch, found: str
) -> None:
    """同じ本文の別のファイルは、本文の ID と自分の ID のどちらで外していても渡さない。"""
    rag.outputs["rag_find_documents"] = _found(read_document_id="doc-original")
    key = {"read_document_id": "doc-original", "document_id": DOCUMENT_ID}[found]
    excluded = [{"document_id": key, "file_name": FILE_NAME}]
    _script(monkeypatch, [FIND], [_run_command()], DONE)
    scope = {FILE_SCOPE_METADATA_KEY: {"excluded": excluded}}
    assert runtime_repository.get_run(_start(scope)).approvals == []
    # 承認を待つ間に外したときも同じ。
    _script(monkeypatch, [FIND], [_run_command()], DONE)
    run_id = _start()
    repository: Any = runtime_repository
    with repository._lock:
        first = repository._thread_runs_locked(THREAD_ID)[0]
        first.metadata[THREAD_EXCLUDED_DOCUMENTS_METADATA_KEY] = excluded
    assert _command_error(_decide(run_id)) == FILE_SCOPE_BLOCKED_MESSAGE
    assert api.commands == []
    # 本文の ID で選んだ資料は渡せる。
    _script(monkeypatch, [FIND], [_run_command()], DONE)
    with repository._lock:
        first.metadata.pop(THREAD_EXCLUDED_DOCUMENTS_METADATA_KEY)
    only = {"method": "only", "selected": [{"document_id": key}]}
    assert len(runtime_repository.get_run(_start({FILE_SCOPE_METADATA_KEY: only})).approvals) == 1


@pytest.mark.parametrize(
    ("other", "note"),
    [
        ({"knowledge_bases": ["ナレッジベース B"]}, "ナレッジベース A"),
        # ナレッジベースも同じなら、登録の日時（設定の時間帯）を足す。
        (
            {"uploaded_at": "2026-02-01T00:00:00Z"},
            "ナレッジベース A、2026-01-01 00:00 登録",
        ),
        (
            {
                "file_name": "写し.xlsx",
                "other_names": [FILE_NAME],
                "knowledge_bases": ["ナレッジベース B"],
            },
            "ナレッジベース A",
        ),
        ({"file_name": "別の資料.xlsx"}, None),
    ],
)
def test_approval_tells_documents_with_the_same_name_apart(
    rag: FakeProductMcp, monkeypatch: MonkeyPatch, other: dict[str, Any], note: str | None
) -> None:
    monkeypatch.setattr(get_settings(), "timezone", "UTC")
    documents = [
        *_found()["documents"],
        *_found(document_id="doc-2", read_document_id="doc-2", **other)["documents"],
    ]
    rag.outputs["rag_find_documents"] = {**_found(), "documents": documents}
    _script(monkeypatch, [FIND], [_run_command()], DONE)
    run_id = _start()
    [approval] = runtime_repository.get_run(run_id).approvals
    call = approval.tool_call
    assert call.registered_file_notes == ({DOCUMENT_ID: note} if note else None)
    # モデルの引数には入れない（承認した引数と、実行する引数は同じ）。
    assert call.arguments["registered_files"] == [
        {"document_id": DOCUMENT_ID, "file_name": FILE_NAME}
    ]
    run = _decide(run_id)
    assert run.status == RunStatus.COMPLETED, run.events[-1].model_dump_json()
    step = run.steps[-1]
    shown = f"{FILE_NAME}（{note}）" if note else FILE_NAME
    assert ("渡す登録済みの資料", shown) in _fields(step.tool_call, step.tool_result)


@pytest.mark.parametrize("skill_id", [DATA_ANALYSIS_SKILL_ID, DOCUMENT_REVIEW_SKILL_ID])
@pytest.mark.parametrize("connection", ["missing", "no_tools"])
def test_attachments_work_without_rag(
    api: FakeSandboxApi,
    attachments: dict[str, str],
    monkeypatch: MonkeyPatch,
    skill_id: str,
    connection: str,
) -> None:
    """RAG が無い・ツールを 1 つも使えない利用者でも、添付の依頼は動く。"""
    if connection == "no_tools":
        fake_product_mcp(monkeypatch).servers["rag"].tools.clear()
    _agent(skill_ids=[skill_id])
    name = "売上 1.csv"
    files = [{"attachment_id": attachments[name], "file_name": name}]
    command = {"command": "python3 a.py", "input_files": files}
    calls = {
        DATA_ANALYSIS_SKILL_ID: function_call("sandbox_run", command, call_id="c1"),
        DOCUMENT_REVIEW_SKILL_ID: function_call("chat_attachment_list", {}, call_id="c1"),
    }
    _script(monkeypatch, [calls[skill_id]], DONE)
    monkeypatch.setattr(ToolPolicy, "decide", lambda *_args, **_kwargs: ToolPolicyDecision.ALLOW)
    run = runtime_repository.get_run(_start(attachments={name: attachments[name]}))
    assert run.status == RunStatus.COMPLETED, run.events[-1].model_dump_json()
    [step] = run.steps
    assert step.tool_result is not None and step.tool_result.success, step.tool_result


def test_registered_files_skill_can_find_documents(
    rag: FakeProductMcp, monkeypatch: MonkeyPatch
) -> None:
    _agent(skill_ids=[REGISTERED_FILES_SKILL_ID])
    model = _script(monkeypatch, DONE)
    _start()
    names = {tool.name for tool in model.calls[0].tools}
    assert "rag__rag_find_documents" in names
    assert "rag__rag_get_document_file" not in names


def test_progress_lists_names_of_malformed_calls() -> None:
    call = ToolCall(name="sandbox_run", arguments={"registered_files": "x"})
    assert "渡す登録済みの資料" not in dict(_fields(call))
