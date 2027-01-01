"""OCI Sandboxes でコマンドを実行する `sandbox_run`（#5128・#5129。D-5128）の決定論テスト。

OCI の API は fake（`FakeSandboxApi`）、モデルは SDK の `ScriptedModel`。外部への通信はしない。
"""

from __future__ import annotations

import asyncio
import contextlib
import subprocess
import sys
import time
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from typing import Any

import anyio
import pytest
from agents.testing import ScriptedModel, assistant_message, function_call
from edit_version_support import latest_version
from pr_system_settings.chat_attachments import (
    ChatAttachmentReference,
    ChatAttachmentService,
    InMemoryChatAttachmentStore,
)
from pytest import MonkeyPatch
from security_support import client

from app.features.agent import builtin_runtime, control_plane_store, sandbox, sandbox_files
from app.features.agent import router as agent_api
from app.features.agent.builtin_runtime import ModelTarget
from app.features.agent.call_abort import TOOL_CALL_ABORTED_CODE, bind_call_abort
from app.features.agent.chat_attachments import set_chat_attachment_service
from app.features.agent.chat_progress import tool_details
from app.features.agent.config import SandboxRuntimeConfig, runtime_config_store
from app.features.agent.runtime import (
    AgentProfile,
    ApprovalDecisionRequest,
    RunCreateRequest,
    RunStatus,
    runtime_repository,
)
from app.features.agent.sandbox_files import LIBRARY_PATH, SandboxFileTooLarge
from app.features.agent.skills import COMMAND_RUN_SKILL_ID
from app.features.agent.tool_grounding import grounding_used, needs_grounding
from app.features.agent.tools import (
    ToolCall,
    ToolInvocationContext,
    ToolPolicy,
    ToolPolicyDecision,
    ToolResult,
    tool_registry,
)
from app.security.permissions import MENU_RUNTIMES, permission_for_route

AGENT_ID = "test5128-agent"
USER_UUID = "11111111-2222-3333-4444-555555555128"
PROJECT = "ocid1.generativeaiproject.oc1..example"
CONFIG = SandboxRuntimeConfig(enabled=True, project_ocid=PROJECT, region="ap-osaka-1")


class FakeOciError(Exception):
    def __init__(self, status: int) -> None:
        super().__init__(f"{PROJECT} の誤り")
        self.status = status


class FakeSandboxApi:
    def __init__(self) -> None:
        self.sandboxes: dict[str, SimpleNamespace] = {}
        self.commands: list[str] = []
        self.files: dict[str, bytes] = {}
        self.cancelled: list[str] = []
        self.extended: list[int] = []
        self.stopped: list[str] = []
        self.enabled = True
        self.network = "DENY_ALL"
        self.error: Exception | None = None
        self.running_forever = False
        self.result: dict[str, Any] = {"exit_code": 0, "stdout": "42\n", "stderr": ""}

    def project_config(self) -> Any:
        if self.error:
            raise self.error
        policy = SimpleNamespace(mode=self.network)
        return SimpleNamespace(
            is_enabled=self.enabled,
            sandbox_outbound_networking_config=SimpleNamespace(
                network_mode="MANAGED", network_policy=policy
            ),
        )

    def list(self, display_name: str | None = None, lifecycle_state: str | None = None) -> Any:
        return [
            item
            for item in self.sandboxes.values()
            if display_name in {None, item.display_name}
            and lifecycle_state in {None, item.lifecycle_state}
        ]

    def add(self, name: str, state: str = "RUNNING") -> SimpleNamespace:
        sandbox_id = f"sbx-{len(self.sandboxes) + 1}"
        item = SimpleNamespace(
            id=sandbox_id,
            display_name=name,
            lifecycle_state=state,
            time_expires=datetime.now(UTC) + timedelta(minutes=30),
        )
        self.sandboxes[sandbox_id] = item
        return item

    def create(self, name: str) -> Any:
        return self.add(name, "CREATING")

    def get(self, sandbox_id: str) -> Any:
        item = self.sandboxes[sandbox_id]
        if item.lifecycle_state == "CREATING":
            item.lifecycle_state = "RUNNING"
        return item

    def extend(self, _sandbox_id: str, seconds: int) -> None:
        self.extended.append(seconds)

    def stop(self, sandbox_id: str) -> None:
        # 実際の OCI は、作成の途中の停止を 409 で断る。
        assert self.sandboxes[sandbox_id].lifecycle_state == "RUNNING"
        self.stopped.append(sandbox_id)
        self.sandboxes[sandbox_id].lifecycle_state = "STOPPED"

    def delete(self, sandbox_id: str) -> None:
        assert self.sandboxes[sandbox_id].lifecycle_state == "STOPPED"
        del self.sandboxes[sandbox_id]

    def start_command(self, _sandbox_id: str, command: str, _timeout: int) -> str:
        # 本物は 4,000 文字を超える command を 400 で断る（#7292）。中身はファイルから読む。
        assert len(command) <= 4000
        shell, path = command.split(" ")
        body = self.files.pop(path).decode()
        assert shell == "/bin/sh" and body.startswith(f"rm -f {path}; ")
        self.commands.append(body)
        return f"cmd-{len(self.commands)}"

    def get_command(self, _sandbox_id: str, _command_id: str) -> Any:
        done = None if self.running_forever else self.result["exit_code"]
        return SimpleNamespace(time_finished=None, exit_code=done)

    def command_output(self, _sandbox_id: str, _command_id: str) -> Any:
        return SimpleNamespace(**self.result)

    def cancel_command(self, _sandbox_id: str, command_id: str) -> None:
        self.cancelled.append(command_id)

    def write_file(self, _sandbox_id: str, path: str, data: bytes) -> None:
        self.files[path] = data

    def read_file(self, _sandbox_id: str, path: str, max_bytes: int) -> bytes:
        if path not in self.files:
            raise FakeOciError(404)
        if len(self.files[path]) > max_bytes:
            raise SandboxFileTooLarge
        return self.files[path]


@pytest.fixture
def api(monkeypatch: MonkeyPatch) -> Iterator[FakeSandboxApi]:
    fake = FakeSandboxApi()
    before = runtime_config_store.get_sandbox()
    monkeypatch.setattr(sandbox, "api_factory", lambda _config: fake)
    monkeypatch.setattr(sandbox, "_sleep", lambda _seconds: None)
    monkeypatch.setattr(sandbox, "_status_cache", None)
    runtime_config_store.set_sandbox(CONFIG)
    runtime_repository.create_agent(
        AgentProfile(id=AGENT_ID, name=AGENT_ID, skill_ids=[COMMAND_RUN_SKILL_ID])
    )
    try:
        yield fake
    finally:
        runtime_config_store.set_sandbox(before)
        repository: Any = runtime_repository
        with repository._lock:
            for run_id in [k for k, run in repository._runs.items() if run.agent_id == AGENT_ID]:
                repository._runs.pop(run_id)
        with contextlib.suppress(KeyError, ValueError):
            runtime_repository.delete_agent(AGENT_ID)


def _script(monkeypatch: MonkeyPatch, *steps: Any) -> ScriptedModel:
    model = ScriptedModel(list(steps))
    monkeypatch.setattr(
        builtin_runtime,
        "resolve_model_target",
        lambda model_id="": ModelTarget(
            model_id=model_id or "test-model",
            endpoint="https://oci.example",
            project_ocid="",
            api_key="k",
        ),
    )
    monkeypatch.setattr(builtin_runtime, "model_factory", lambda _target: model)
    return model


def _run_id() -> str:
    run = runtime_repository.create_builtin_run(
        RunCreateRequest(goal="合計を計算して", agent_id=AGENT_ID), created_by_user_uuid=USER_UUID
    )
    return run.id


def _invoke(run_id: str, command: str = "echo 42", **arguments: Any) -> ToolResult:
    return tool_registry.invoke(
        ToolCall(name="sandbox_run", arguments={"command": command, **arguments}),
        policy=ToolPolicy(allow={"sandbox_run"}),
        context=ToolInvocationContext(run_id=run_id),
    )


def test_default_is_off_and_needs_approval() -> None:
    """既定はオフで、既定の判定は承認（D-5128）。"""
    assert SandboxRuntimeConfig().enabled is False
    assert ToolPolicy().decide(sandbox.SANDBOX_RUN_DEFINITION) == ToolPolicyDecision.ASK


def test_run_waits_for_approval_keeps_sandbox_and_stops_at_the_end(
    api: FakeSandboxApi, monkeypatch: MonkeyPatch
) -> None:
    """承認 → 実行 → 次の承認の待ちでは残す → 完了で止めて消す。同じ Run は同じ sandbox を使う。"""
    model = _script(
        monkeypatch,
        [function_call("sandbox_run", {"command": "echo 42 > a"}, call_id="c1")],
        [function_call("sandbox_run", {"command": "cat a"}, call_id="c2")],
        [assistant_message("42 です。")],
    )
    run_id = _run_id()
    anyio.run(builtin_runtime.execute_run, run_id)
    assert "sandbox_run" in {tool.name for tool in model.calls[0].tools}
    assert runtime_repository.get_run(run_id).status == RunStatus.WAITING_APPROVAL
    assert api.commands == []

    def approve() -> None:
        run = runtime_repository.get_run(run_id)
        pending = next(item for item in run.approvals if item.status.value == "pending")
        runtime_repository.decide_approval(
            pending.id, ApprovalDecisionRequest(approved=True, decided_by="tester")
        )

    approve()
    anyio.run(builtin_runtime.resume_run, run_id)
    assert runtime_repository.get_run(run_id).status == RunStatus.WAITING_APPROVAL
    assert len(api.commands) == 1
    assert api.stopped == []
    approve()
    anyio.run(builtin_runtime.resume_run, run_id)
    run = runtime_repository.get_run(run_id)
    assert run.status == RunStatus.COMPLETED
    assert len(api.commands) == 2
    assert api.stopped == ["sbx-1"]
    assert api.sandboxes == {}
    result = run.steps[-1].tool_result
    assert result is not None and result.output is not None
    assert result.output["stdout"] == "42\n"
    assert result.output["exit_code"] == 0


@pytest.mark.parametrize("off", ["switch", "not_configured", "project", "forbidden", "unreachable"])
def test_unavailable_sandbox_hides_the_tool_and_the_run_continues(
    api: FakeSandboxApi, monkeypatch: MonkeyPatch, off: str
) -> None:
    if off == "switch":
        runtime_config_store.set_sandbox(CONFIG.model_copy(update={"enabled": False}))
    elif off == "not_configured":
        runtime_config_store.set_sandbox(SandboxRuntimeConfig(enabled=True))
    elif off == "project":
        api.enabled = False
    else:
        api.error = FakeOciError(404) if off == "forbidden" else ConnectionError("down")
    model = _script(monkeypatch, [assistant_message("コマンドの実行は使えません。")])
    run_id = _run_id()
    anyio.run(builtin_runtime.execute_run, run_id)
    assert "sandbox_run" not in {tool.name for tool in model.calls[0].tools}
    assert runtime_repository.get_run(run_id).status == RunStatus.COMPLETED


def test_output_is_clipped_masked_and_exit_code_is_not_a_failure(api: FakeSandboxApi) -> None:
    api.result = {
        "exit_code": 3,
        "stdout": "あ" * sandbox.MAX_OUTPUT_BYTES,
        "stderr": "Authorization: Bearer abcdefghijklmnopqrstuvwxyz0123456789",
    }
    result = _invoke(_run_id())
    assert result.success
    output = result.output or {}
    assert output["exit_code"] == 3
    assert output["truncated"] is True
    assert len(output["stdout"].encode()) <= sandbox.MAX_OUTPUT_BYTES
    assert "abcdefghijklmnopqrstuvwxyz0123456789" not in output["stderr"]


def test_command_is_quoted_as_one_argument(api: FakeSandboxApi) -> None:
    _invoke(_run_id(), "echo 'a' ) ; rm x", timeout_seconds=7)
    assert "timeout -k 2 7 /bin/sh -c 'echo '\"'\"'a'\"'\"' ) ; rm x' >" in api.commands[0]


def test_long_command_is_run_from_a_file(api: FakeSandboxApi) -> None:
    command = "echo " + "あ" * (sandbox.MAX_COMMAND_CHARS - 5)
    assert _invoke(_run_id(), command).success
    assert command in api.commands[0]


@pytest.mark.parametrize("read_fails", [False, True])
def test_cancel_stops_the_command(
    api: FakeSandboxApi, monkeypatch: MonkeyPatch, read_fails: bool
) -> None:
    """実行中の取消。状態の読み取りが失敗し続けていても、すぐ止める。"""
    api.running_forever = True
    run_id = _run_id()
    with bind_call_abort(run_id) as abort:
        original = api.get_command

        def aborting(*args: Any) -> Any:
            abort.abort("run_cancelled")
            if read_fails:
                raise FakeOciError(503)
            return original(*args)

        monkeypatch.setattr(api, "get_command", aborting)
        result = _invoke(run_id)
    assert result.error_code == TOOL_CALL_ABORTED_CODE
    assert abort.interrupted
    assert api.cancelled == ["cmd-1"]


def test_expired_sandbox_is_recreated_with_a_notice(
    api: FakeSandboxApi, monkeypatch: MonkeyPatch
) -> None:
    """承認を待つ間に期限が切れたら作り直し、前のファイルが無いことを結果で伝える（D-5128）。"""
    run_id = _run_id()
    first = _invoke(run_id)
    assert "notice" not in (first.output or {})
    run = runtime_repository.get_run(run_id)
    step = SimpleNamespace(tool_call=ToolCall(name="sandbox_run"), tool_result=first)
    lost = SimpleNamespace(steps=[step], status=run.status, thread_id=None)
    monkeypatch.setattr(runtime_repository, "get_run", lambda _id: lost)
    api.sandboxes["sbx-1"].lifecycle_state = "FAILED"
    second = _invoke(run_id)
    assert (second.output or {})["sandbox_id"] == "sbx-2"
    assert "消えています" in (second.output or {})["notice"]


def test_reuse_extends_the_expiration(api: FakeSandboxApi) -> None:
    run_id = _run_id()
    _invoke(run_id)
    api.sandboxes["sbx-1"].time_expires = datetime.now(UTC) + timedelta(minutes=5)
    _invoke(run_id)
    assert list(api.sandboxes) == ["sbx-1"]
    assert api.extended and api.extended[-1] >= 25 * 60


def test_oci_error_does_not_leak_the_message(api: FakeSandboxApi, monkeypatch: MonkeyPatch) -> None:
    sandbox.sandbox_status()

    def fail(_name: str) -> Any:
        raise FakeOciError(404)

    monkeypatch.setattr(api, "create", fail)
    result = _invoke(_run_id())
    assert not result.success
    assert PROJECT not in result.model_dump_json()


def test_cancelling_a_waiting_run_stops_its_sandbox(
    api: FakeSandboxApi, monkeypatch: MonkeyPatch
) -> None:
    _script(monkeypatch, [function_call("sandbox_run", {"command": "echo"}, call_id="c1")])
    run_id = _run_id()
    anyio.run(builtin_runtime.execute_run, run_id)
    api.add(f"agent-run-{run_id}")
    before = runtime_repository.get_run(run_id).status
    run = runtime_repository.cancel_run(run_id)

    async def cancel() -> None:
        agent_api._schedule_nl2sql_job_cancel(before, run)
        await asyncio.gather(*agent_api._builtin_tasks)

    anyio.run(cancel)
    assert api.stopped == ["sbx-1"]


def test_cancel_while_the_sandbox_is_starting_still_stops_it(
    api: FakeSandboxApi, monkeypatch: MonkeyPatch
) -> None:
    """作成の途中に取消した Run の sandbox も、動き始めてから止めて消す（#5129）。"""
    _script(monkeypatch, [function_call("sandbox_run", {"command": "echo"}, call_id="c1")])
    run_id = _run_id()
    anyio.run(builtin_runtime.execute_run, run_id)
    api.add(f"agent-run-{run_id}", "CREATING")
    runtime_repository.cancel_run(run_id)
    anyio.run(sandbox.stop_run_sandbox, run_id)
    assert api.stopped == ["sbx-1"]
    assert api.sandboxes == {}


def test_sweep_stops_only_sandboxes_of_finished_runs(api: FakeSandboxApi) -> None:
    finished, active = _run_id(), _run_id()
    runtime_repository.cancel_run(finished)
    for name in (f"agent-run-{finished}", f"agent-run-{active}", "agent-run-unknown", "other"):
        api.add(name)
    assert sandbox.sweep_sandboxes() == 1
    assert api.stopped == ["sbx-1"]
    assert len(api.sandboxes) == 3


def test_settings_api(api: FakeSandboxApi, monkeypatch: MonkeyPatch) -> None:
    """変えられるのは管理者だけ。`ALLOW_ALL` でも使え、画面が注意を出せるように方針を返す。"""
    saved: list[SandboxRuntimeConfig] = []
    monkeypatch.setattr(control_plane_store, "save_sandbox", saved.append)
    body = {"enabled": True, "project_ocid": f" {PROJECT} ", "region": "us-chicago-1"}
    api.network = "ALLOW_ALL"
    data = client.put(
        "/api/runtime/sandbox", headers=latest_version(client, "/api/runtime/sandbox"), json=body
    ).json()["data"]
    assert data["project_ocid"] == PROJECT
    assert data["status"]["usable"] is True
    assert data["status"]["network_mode"] == "ALLOW_ALL"
    assert saved[0].region == "us-chicago-1"
    # オフにしても入力した値は残り、OCI へは確かめに行かない。
    api.error = AssertionError("オフの間は呼ばない")
    off = client.put(
        "/api/runtime/sandbox",
        headers=latest_version(client, "/api/runtime/sandbox"),
        json={**body, "enabled": False},
    )
    assert off.json()["data"]["project_ocid"] == PROJECT
    assert off.json()["data"]["status"] is None
    for wrong in (
        {**body, "region": "ap-tokyo-1"},
        {**body, "project_ocid": "x"},
        {**body, "project_ocid": ""},
    ):
        assert (
            client.put(
                "/api/runtime/sandbox",
                headers=latest_version(client, "/api/runtime/sandbox"),
                json=wrong,
            ).status_code
            == 422
        )
    assert len(saved) == 2


def test_setting_survives_restart() -> None:
    before = runtime_config_store.get_sandbox()
    try:
        control_plane_store._restore_item("sandbox", CONFIG.model_dump())
        assert runtime_config_store.get_sandbox() == CONFIG
    finally:
        runtime_config_store.set_sandbox(before)


def test_only_admins_change_the_settings() -> None:
    assert permission_for_route("PUT", "/runtime/sandbox") == permission_for_route(
        "PATCH", "/settings/tool-policy"
    )
    assert permission_for_route("GET", "/runtime/sandbox") == frozenset({MENU_RUNTIMES})


def test_progress_shows_command_and_output_separately() -> None:
    """処理の経過に、コマンド・終了コード・標準出力・標準エラーを分けて出す（#5131）。"""
    details = tool_details(
        ToolCall(name="sandbox_run", arguments={"command": "echo 1\nexit 3"}),
        ToolResult(
            name="sandbox_run",
            success=True,
            output={
                "exit_code": 3,
                "timed_out": False,
                "stdout": "1\n",
                "stderr": "",
                "truncated": True,
                "duration_ms": 1500,
            },
        ),
    )
    assert details is not None
    dumped = details.model_dump()
    assert [item["label"] for item in dumped["code"]] == ["コマンド", "標準出力"]
    assert dumped["code"][0]["text"] == "echo 1\nexit 3"
    fields = {item["label"]: item["value"] for item in dumped["fields"]}
    assert fields["終了コード"] == "3（失敗）"
    assert "切れています" in fields["出力"]


def test_progress_shows_file_names_and_tolerates_malformed_arguments() -> None:
    """ファイルの名前と保存できなかった理由を 1 項目ずつで出す。形の違う引数でも失敗しない。"""

    def fields(arguments: dict[str, Any], output: dict[str, Any] | None = None) -> dict[str, Any]:
        details = tool_details(
            ToolCall(name="sandbox_run", arguments=arguments),
            ToolResult(name="sandbox_run", success=output is not None, output=output),
        )
        assert details is not None
        return {item["label"]: item["value"] for item in details.model_dump()["fields"]}

    given = {"input_files": [{"file_name": "a.csv"}, {"file_name": "b.csv"}]}
    errors = [{"file_name": "c.csv", "message": "ありません。"}]
    shown = fields(
        {**given, "output_files": ["c.csv"]}, {"exit_code": 0, "files": [], "file_errors": errors}
    )
    assert shown["渡すファイル"] == "a.csv、b.csv" and shown["受け取るファイル"] == "c.csv"
    assert shown["保存できなかったファイル"] == "c.csv: ありません。"
    for wrong in (5, True, "c.csv", [1, None], {"file_name": "a"}):
        assert "受け取るファイル" not in fields({"input_files": wrong, "output_files": wrong})


@pytest.mark.parametrize("method", ["get_command", "command_output"])
@pytest.mark.parametrize(("failures", "success"), [(2, True), (3, False)])
def test_reading_a_command_tolerates_a_few_transient_errors(
    api: FakeSandboxApi, monkeypatch: MonkeyPatch, method: str, failures: int, success: bool
) -> None:
    """実行済みのコマンドを、読み取りの一時的な失敗で「実行できなかった」と返さない。"""
    remaining = [failures]
    original = getattr(api, method)

    def flaky(*args: Any) -> Any:
        if remaining[0]:
            remaining[0] -= 1
            raise FakeOciError(503)
        return original(*args)

    monkeypatch.setattr(api, method, flaky)
    assert _invoke(_run_id()).success is success
    assert len(api.commands) == 1
    # 状態を読めなくなったら止める。終わった後の出力の読み取りでは止めない。
    assert api.cancelled == (["cmd-1"] if method == "get_command" and not success else [])


def test_unreachable_status_is_reused_for_a_short_time(
    api: FakeSandboxApi, monkeypatch: MonkeyPatch
) -> None:
    """OCI に届かない間、Run の開始のたびに待たせない。直ったら短い時間で使えるようにする。"""
    now = [1000.0]
    monkeypatch.setattr("app.features.agent.sandbox.time.monotonic", lambda: now[0])
    api.error = ConnectionError("down")
    assert sandbox.unavailable_reason()
    api.error = None
    assert sandbox.unavailable_reason()
    now[0] += 31
    assert sandbox.unavailable_reason() is None


def test_sdk_clients_do_not_retry(monkeypatch: MonkeyPatch) -> None:
    """SDK の既定の再試行（10 分まで）を使わず、作成の期限は最初のコマンドの後も 30 分残す。"""
    created: list[dict[str, Any]] = []

    class Client:
        def __init__(self, _auth: object, **kwargs: Any) -> None:
            created.append(kwargs)
            self.base_client = SimpleNamespace(session=SimpleNamespace(headers={}))

        def get_generative_ai_project(self, _project: str) -> Any:
            return SimpleNamespace(data=SimpleNamespace(sandbox_config=None))

        def create_sandbox(self, _project: str, details: Any) -> Any:
            return SimpleNamespace(data=details)

    monkeypatch.setattr("oci.generative_ai.GenerativeAiClient", Client)
    monkeypatch.setattr("oci.generative_ai_sandbox.GenerativeAiSandboxClient", Client)
    monkeypatch.setattr(sandbox, "load_oci_config_without_prompt", lambda *_a, **_k: {})
    sdk = sandbox.OciSandboxApi(CONFIG)
    sdk.project_config()
    assert [type(item["retry_strategy"]).__name__ for item in created] == ["NoneRetryStrategy"] * 3
    assert sdk.create("agent-run-x").expires_in_minutes == 35


def test_changing_the_project_stops_sandboxes_left_in_the_old_one(api: FakeSandboxApi) -> None:
    """Project を変えたら、待っている Run・作成中の sandbox も止める。別の環境のものは触らない。"""
    api.add(f"agent-run-{_run_id()}")
    api.add(f"agent-run-{_run_id()}", "CREATING")
    other = api.add("agent-run-of-another-environment")
    response = client.put(
        "/api/runtime/sandbox",
        headers=latest_version(client, "/api/runtime/sandbox"),
        json={"enabled": False},
    )
    assert response.status_code == 200
    for _ in range(100):
        if len(api.sandboxes) == 1:
            break
        client.get("/api/health")
        time.sleep(0.01)
    assert api.stopped == ["sbx-1", "sbx-2"]
    assert list(api.sandboxes) == [other.id]


# ---- ファイルの受け渡し（#5130。D-7268） ----


@pytest.fixture
def attachments(monkeypatch: MonkeyPatch) -> Iterator[dict[str, str]]:
    """会話「mine」と「other」に、合成の添付を 1 つずつ送った状態（名前 → ID）。"""
    service = ChatAttachmentService(
        InMemoryChatAttachmentStore(), product="agent", settings=lambda: SimpleNamespace()
    )
    set_chat_attachment_service(service)
    owner = SimpleNamespace(user_uuid=USER_UUID, is_system_admin=False)
    ids: dict[str, str] = {}
    for thread_id, name in ((THREAD_ID, "売上 1.csv"), (f"thread_{'b' * 32}", "ほか.csv")):
        record = asyncio.run(service.upload(owner, file_name=name, data=b"a,b\n1,2\n"))
        references = service.prepare_attachments(
            owner, [record.attachment_id], conversation_id=thread_id
        )
        service.bind_references(references, conversation_id=thread_id, owner_user_uuid=USER_UUID)
        ids[name] = record.attachment_id
    try:
        yield ids
    finally:
        set_chat_attachment_service(None)


THREAD_ID = f"thread_{'a' * 32}"


def _thread_run(attachments: dict[str, str]) -> str:
    """質問に添付を付けた Run（ほかの会話の添付の ID も付けて、断ることを見る）。"""
    run_id = _run_id()
    repository: Any = runtime_repository
    with repository._lock:
        repository._runs[run_id].thread_id = THREAD_ID
        repository._runs[run_id].attachments = [
            ChatAttachmentReference(attachment_id=item, file_name=name, kind="csv")
            for name, item in attachments.items()
        ]
    return run_id


def test_attachment_goes_in_and_the_output_becomes_an_artifact(
    api: FakeSandboxApi, attachments: dict[str, str]
) -> None:
    api.files["/workspace/output/集計.csv"] = "合計\n3\n".encode()
    run_id = _thread_run(attachments)
    result = _invoke(
        run_id,
        input_files=[{"attachment_id": attachments["売上 1.csv"], "file_name": "売上 1.csv"}],
        output_files=["集計.csv", "無い.txt"],
    )
    assert result.success and result.output is not None
    assert api.files["/workspace/input/売上 1.csv"] == b"a,b\n1,2\n"
    [saved] = result.output["files"]
    assert saved["file_name"] == "集計.csv" and saved["mime_type"] == "text/csv; charset=utf-8"
    [error] = result.output["file_errors"]
    assert error["file_name"] == "無い.txt"
    run = runtime_repository.get_run(run_id)
    [artifact] = [item for item in run.artifacts if item.kind == "file"]
    file = runtime_repository.read_artifact_file(run_id, artifact.id)
    assert file.data == "合計\n3\n".encode()


def test_large_attachment_is_written_in_parts(
    api: FakeSandboxApi, attachments: dict[str, str], monkeypatch: MonkeyPatch
) -> None:
    monkeypatch.setattr(sandbox, "_MAX_WRITE_BYTES", 5)
    given = [{"attachment_id": attachments["売上 1.csv"], "file_name": "売上 1.csv"}]
    assert _invoke(_thread_run(attachments), input_files=given).success
    parts = [api.files[f"/workspace/.agent-part-{index}"] for index in range(2)]
    assert b"".join(parts) == b"a,b\n1,2\n"
    assert "/workspace/input/売上 1.csv" in api.commands[0] and len(api.commands) == 2


@pytest.mark.parametrize(
    ("owner", "name"), [("ほか.csv", "ほか.csv"), ("売上 1.csv", "別の名前.csv")]
)
def test_other_attachments_and_wrong_names_are_refused_before_running(
    api: FakeSandboxApi, attachments: dict[str, str], owner: str, name: str
) -> None:
    """ほかの会話の添付と、承認の画面に出した名前と違う添付は渡さない。"""
    result = _invoke(
        _thread_run(attachments),
        input_files=[{"attachment_id": attachments[owner], "file_name": name}],
    )
    assert not result.success
    assert api.commands == [] and api.sandboxes == {}


@pytest.mark.parametrize(
    "name",
    [
        "../秘密.txt",
        "/etc/passwd.txt",
        "a/b.csv",
        "図.png",
        "報告.pdf",
        "全部.zip",
        "a.csv\n",
        'a"b.csv',
    ],
)
def test_output_names_outside_the_folder_are_refused(api: FakeSandboxApi, name: str) -> None:
    result = _invoke(_run_id(), output_files=[name])
    assert not result.success and result.error_code == "sandbox.output_file"
    assert api.commands == [] and api.sandboxes == {}


def test_large_undecodable_and_failed_outputs_are_not_saved(
    api: FakeSandboxApi, monkeypatch: MonkeyPatch
) -> None:
    limit = SimpleNamespace(agent_artifact_file_max_bytes=10)
    monkeypatch.setattr(sandbox_files, "get_settings", lambda: limit)
    api.files["/workspace/output/大.csv"] = b"x" * 11
    api.files["/workspace/output/文字.txt"] = "値".encode("cp932")
    run_id = _run_id()
    result = _invoke(run_id, output_files=["大.csv", "文字.txt"])
    assert result.output is not None and result.output["files"] == []
    messages = [item["message"] for item in result.output["file_errors"]]
    assert "大きすぎます" in messages[0] and "UTF-8" in messages[1]

    api.files["/workspace/output/小.csv"] = b"1"
    api.result["exit_code"] = 1
    failed = _invoke(run_id, output_files=["小.csv"])
    assert failed.success and failed.output is not None and "files" not in failed.output
    assert not runtime_repository.get_run(run_id).artifacts


def test_file_limit_is_checked_before_running(
    api: FakeSandboxApi, monkeypatch: MonkeyPatch
) -> None:
    monkeypatch.setattr(sandbox_files, "MAX_FILES_PER_RUN", 1)
    api.files["/workspace/output/a.csv"] = b"1"
    run_id = _run_id()
    assert _invoke(run_id, output_files=["a.csv"]).success
    assert not _invoke(run_id, output_files=["a.csv"]).success
    assert len(api.commands) == 1


def test_library_works_from_the_zip_and_is_restored(api: FakeSandboxApi, tmp_path: Any) -> None:
    """標準ライブラリだけの Python でも、置いた zip で Excel を読み書きできる。"""
    run_id = _run_id()
    assert _invoke(run_id).success
    library = tmp_path / "library.zip"
    library.write_bytes(api.files.pop(LIBRARY_PATH))
    assert _invoke(run_id).success
    assert LIBRARY_PATH in api.files
    code = (
        "import io,openpyxl; b=io.BytesIO(); w=openpyxl.Workbook(); w.active.append([42]); "
        "w.save(b); b.seek(0); print(openpyxl.load_workbook(b).active['A1'].value)"
    )
    done = subprocess.run(
        [sys.executable, "-S", "-c", code],
        env={"PYTHONPATH": str(library)},
        capture_output=True,
        text=True,
        check=True,
    )
    assert done.stdout.strip() == "42"


def test_only_a_successful_run_with_an_attachment_counts_as_grounding() -> None:
    """添付を渡して成功した実行だけを、添付を調べたと数える（失敗・却下では注意を消さない）。"""

    def unverified(arguments: dict[str, Any], exit_code: int | None) -> bool:
        call = ToolCall(name="sandbox_run", arguments={"command": "x", **arguments})
        output = None if exit_code is None else {"exit_code": exit_code}
        result = ToolResult(name=call.name, success=output is not None, output=output)
        status = "failed" if output is None else "completed"
        step: Any = SimpleNamespace(id="s", tool_call=call, tool_result=result, status=status)
        needs = needs_grounding(
            "合計は 3 です。", steps=[step], tool_names=["rag__rag_search", "sandbox_run"]
        )
        assert needs != grounding_used([step])
        return needs

    given = {"input_files": [{"attachment_id": "a", "file_name": "a.csv"}]}
    assert not unverified(given, 0)
    assert unverified(given, 1)
    assert unverified(given, None)
    assert unverified({}, 0)


def test_failed_command_discards_its_partial_outputs(tmp_path: Any) -> None:
    """失敗した実行が書き換えた出力だけを消す（シェルで実際に動かす）。"""

    def run(command: str) -> int:
        wrapped = sandbox._wrapped(command, 5, ["集計 1.csv"]).replace("/workspace", str(tmp_path))
        return subprocess.run(["/bin/sh", "-c", wrapped], check=False).returncode

    (tmp_path / "output").mkdir()
    kept, target = tmp_path / "output/ほか.csv", tmp_path / "output/集計 1.csv"
    kept.write_text("1")
    write = f"echo 1 > '{target}'"
    for _ in range(20):  # 印と同じ時刻に書いたものも消す
        assert run(f"{write}; exit 3") == 3
        assert kept.exists() and not target.exists()
    assert run(write) == 0
    assert target.exists()
    # 前の実行で作り終えたファイルは、読むだけの実行が失敗しても残す。
    time.sleep(0.05)
    assert run(f"cat '{target}'; exit 1") == 1
    assert target.exists()
