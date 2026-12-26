"""OCI の Sandboxes でコマンドを実行する Control Plane のツール `sandbox_run`（#5128）。

コードは Oracle が管理する隔離した環境でだけ動かし、Agent のサーバーでは動かさない（D-5128）。

- 渡し方: スキルが `control-plane:sandbox_run` を宣言した業務 Agent の Run に、Sandbox を使える
  ときだけ渡す（`unavailable_reason`）。既定の判定は承認（1 回ごと）。
- sandbox は Run に 1 つ。表示名（`agent-run-<Run の ID>`）で引くので、再開・別のプロセスでも同じ
  ものを使い、対応表を持たない。Run の終わりに止めて消す（`stop_run_sandbox`）。呼び出しのたびに
  期限を `LIFETIME_MINUTES` 先まで延ばすので、承認を待つ間も残り、止め漏れはこの期限で OCI が
  止める（#5129）。
- 出力は sandbox の中のファイルに受けて上限までを読む（大きい stdout をそのまま返させると、OCI の
  API が出力を失い、コマンドも時間切れまで終わらない）。
- ファイル（#5130・#7268。`sandbox_files.py`・`registered_files.py`）: 会話の添付と、RAG に
  登録済みの Excel・CSV を渡し、作ったファイルを Run の成果物にする。
- sandbox に secret・API キー・環境変数を渡さない（`environment_variables` を使わない）。
"""

from __future__ import annotations

import asyncio
import logging
import shlex
import time
from collections.abc import Callable, Sequence
from contextlib import suppress
from datetime import UTC, datetime
from importlib import import_module
from threading import Lock
from typing import Any, Literal
from uuid import uuid4

from pr_backend_core.logging import safe_exception_fields
from pr_system_settings.oci_auth import load_oci_config_without_prompt
from pydantic import BaseModel

from app.features.agent.call_abort import (
    TOOL_CALL_ABORTED_CODE,
    TOOL_CALL_ABORTED_MESSAGE,
    current_call_abort,
)
from app.features.agent.config import SandboxRuntimeConfig, runtime_config_store
from app.features.agent.file_tool_support import (
    FILE_OUTPUT_SCHEMA,
    MAX_FILES_PER_RUN,
    running_run,
)
from app.features.agent.registered_files import MAX_INPUT_FILES, fetch_registered_files
from app.features.agent.sandbox_files import (
    INPUT_DIR,
    LIBRARY_PATH,
    MAX_ANSWER_TABLES,
    MAX_TABLE_COLUMNS,
    MAX_TABLE_ROWS,
    OUTPUT_DIR,
    OUTPUT_EXTENSIONS,
    SandboxFileTooLarge,
    input_files,
    output_names,
    python_library,
    read_table,
    save_outputs,
    table_names,
)
from app.features.agent.tools import (
    ExternalToolError,
    ToolDefinition,
    ToolHandler,
    ToolInvocationContext,
    ToolPermissionLevel,
)
from app.observability import SANDBOX_COMMANDS_TOTAL
from app.settings import get_settings

logger = logging.getLogger(__name__)

SANDBOX_RUN_TOOL = "sandbox_run"
DISPLAY_NAME_PREFIX = "agent-run-"
RUNTIME = "python-3.11"
SHAPE = "SMALL"
# 最後の呼び出しから残す時間（承認を待つ間を含む。利用者の決定 D-5128）。
LIFETIME_MINUTES = 30
DEFAULT_COMMAND_TIMEOUT_SECONDS = 60
MAX_COMMAND_TIMEOUT_SECONDS = 300
MAX_COMMAND_CHARS = 20_000
# stdout・stderr のそれぞれで返す上限（UTF-8 のバイト数）。
MAX_OUTPUT_BYTES = 20_000
_START_TIMEOUT_SECONDS = 60.0
_POLL_SECONDS = 0.5
_MAX_FAILURES = 3
# 1 回に書ける大きさ（実測: 10 MB は通り、20 MB は 400）。
_MAX_WRITE_BYTES = 8 * 1024 * 1024
# OCI の側の時間切れは、sandbox の中の `timeout` が部分の出力を返した後に効くようにする。
_OUTER_TIMEOUT_MARGIN_SECONDS = 15
_STATUS_TTL_SECONDS = 300.0
# OCI に届かない結果を使い回す時間（届かない間、Run の開始のたびに待たせない）。
_UNREACHABLE_TTL_SECONDS = 30.0
SWEEP_INTERVAL_SECONDS = 300.0
_LIVE_STATES = frozenset({"CREATING", "RUNNING", "UPDATING"})
# 終わった Run の状態（`RunStatus` の値）。
_TERMINAL_STATUSES = frozenset({"completed", "failed", "cancelled"})
_sleep: Callable[[float], None] = time.sleep

# OCI の Sandboxes が使えるリージョン（公式の一覧。Project と同じリージョンを使う）。
# https://docs.oracle.com/en-us/iaas/Content/generative-ai/sandbox-regions.htm
SANDBOX_REGIONS: tuple[str, ...] = (
    "ap-osaka-1",
    "ap-hyderabad-1",
    "eu-frankfurt-1",
    "me-riyadh-1",
    "sa-saopaulo-1",
    "uk-london-1",
    "us-ashburn-1",
    "us-chicago-1",
    "us-phoenix-1",
)

StatusReason = Literal["not_configured", "disabled", "forbidden", "unreachable"]


class SandboxStatus(BaseModel):
    """Sandbox を使えるか（「実行環境」の画面と、Run にツールを渡すかの判定）。"""

    usable: bool = False
    reason: StatusReason | None = None
    # Project の Sandbox が有効か・外部通信の方針（`ALLOW_ALL` など）・Sandbox の API を呼べたか。
    # None は確かめていない。
    project_enabled: bool | None = None
    network_mode: str | None = None
    accessible: bool | None = None


class OciSandboxApi:
    """OCI の SDK の薄い包み（テストはスタブに差し替える。`api_factory`）。"""

    def __init__(self, config: SandboxRuntimeConfig) -> None:
        oci: Any = import_module("oci")
        sandbox_sdk: Any = import_module("oci.generative_ai_sandbox")

        settings = get_settings()
        # SDK の既定の再試行は 8 回・10 分まで続き、Run の開始・取消・後始末を止める。使わない。
        self._no_retry = oci.retry.NoneRetryStrategy()
        self.project = config.project_ocid
        self._models = sandbox_sdk.models
        self._auth = load_oci_config_without_prompt(
            oci.config, settings.oci_config_file, settings.oci_config_profile, region=config.region
        )

        def client(read_timeout: int) -> Any:
            return sandbox_sdk.GenerativeAiSandboxClient(
                self._auth,
                service_endpoint=(
                    f"https://inference.generativeai.{config.region}.oci.oraclecloud.com"
                ),
                timeout=(5, read_timeout),
                retry_strategy=self._no_retry,
            )

        self._client = client(20)
        # SDK の `write_sandbox_file` は Content-Type を付けず、400 になる（2.191 で確認）。
        self._files = client(60)
        self._files.base_client.session.headers["content-type"] = "application/octet-stream"

    def project_config(self) -> Any:
        sdk: Any = import_module("oci.generative_ai")
        client = sdk.GenerativeAiClient(self._auth, timeout=(5, 15), retry_strategy=self._no_retry)
        return client.get_generative_ai_project(self.project).data.sandbox_config

    def list(self, **filters: Any) -> list[Any]:
        pagination: Any = import_module("oci.pagination")
        return list(
            pagination.list_call_get_all_results(
                self._client.list_sandboxes, project_id=self.project, **filters
            ).data
        )

    def create(self, name: str) -> Any:
        details = self._models.CreateSandboxDetails(
            display_name=name,
            runtime=RUNTIME,
            shape=SHAPE,
            # 最初のコマンドが上限まで掛かっても、その後 `LIFETIME_MINUTES` 残す。
            expires_in_minutes=LIFETIME_MINUTES + MAX_COMMAND_TIMEOUT_SECONDS // 60,
        )
        return self._client.create_sandbox(self.project, details).data

    def get(self, sandbox_id: str) -> Any:
        return self._client.get_sandbox(sandbox_id).data

    def extend(self, sandbox_id: str, seconds: int) -> None:
        self._client.extend_sandbox(
            sandbox_id, self._models.ExtendSandboxDetails(additional_duration=f"PT{seconds}S")
        )

    def stop(self, sandbox_id: str) -> None:
        self._client.stop_sandbox(sandbox_id, self._models.StopSandboxDetails(is_force=False))

    def delete(self, sandbox_id: str) -> None:
        self._client.delete_sandbox(sandbox_id)

    def start_command(self, sandbox_id: str, command: str, timeout_seconds: int) -> str:
        details = self._models.RunSandboxCommandDetails(
            command=command, timeout=f"PT{timeout_seconds}S"
        )
        return str(self._client.run_sandbox_command(sandbox_id, details).data.id)

    def get_command(self, sandbox_id: str, command_id: str) -> Any:
        return self._client.get_sandbox_command(sandbox_id, command_id).data

    def command_output(self, sandbox_id: str, command_id: str) -> Any:
        return self._client.get_sandbox_command_output(sandbox_id, command_id, from_seq=0).data

    def cancel_command(self, sandbox_id: str, command_id: str) -> None:
        self._client.cancel_sandbox_command(
            sandbox_id, command_id, self._models.CancelSandboxCommandDetails(signal="SIGTERM")
        )

    def write_file(self, sandbox_id: str, path: str, data: bytes) -> None:
        self._files.write_sandbox_file(sandbox_id, path, data)

    def read_file(self, sandbox_id: str, path: str, max_bytes: int) -> bytes:
        """ファイルの中身（上限を超えたら、全体を読まずに `SandboxFileTooLarge`）。"""
        response = self._files.read_sandbox_file(sandbox_id, path).data
        data = bytearray()
        try:
            for chunk in response.iter_content(1024 * 1024):
                data += chunk
                if len(data) > max_bytes:
                    raise SandboxFileTooLarge
        finally:
            response.close()
        return bytes(data)


api_factory: Callable[[SandboxRuntimeConfig], Any] = OciSandboxApi


# ---- 状態 ------------------------------------------------------------------

_status_lock = Lock()
_status_cache: tuple[SandboxRuntimeConfig, float, SandboxStatus] | None = None


def sandbox_status(*, refresh: bool = False) -> SandboxStatus:
    """今の設定で Sandbox を使えるか（OCI への確認は読むだけ。結果は短い間だけ使い回す）。"""
    global _status_cache
    config = runtime_config_store.get_sandbox()
    if not config.project_ocid or not config.region:
        return SandboxStatus(reason="not_configured")
    with _status_lock:
        cached = _status_cache
        if (
            not refresh
            and cached is not None
            and cached[0] == config
            and time.monotonic() - cached[1]
            < (
                _UNREACHABLE_TTL_SECONDS
                if cached[2].reason == "unreachable"
                else _STATUS_TTL_SECONDS
            )
        ):
            return cached[2]
    status = _check_status(config)
    with _status_lock:
        _status_cache = (config, time.monotonic(), status)
    return status


def _check_status(config: SandboxRuntimeConfig) -> SandboxStatus:
    status = SandboxStatus()
    try:
        api = api_factory(config)
        project = api.project_config()
        status.project_enabled = bool(project is not None and project.is_enabled)
        if not status.project_enabled:
            status.reason = "disabled"
            return status
        networking = getattr(project, "sandbox_outbound_networking_config", None)
        policy = getattr(networking, "network_policy", None)
        status.network_mode = getattr(policy, "mode", None) or getattr(
            networking, "network_mode", None
        )
        api.list(lifecycle_state="RUNNING")
        status.accessible = True
        status.usable = True
    except Exception as exc:  # 状態の確認は失敗も状態として返す
        # OCI は権限が無い相手にも 404 を返す（NotAuthorizedOrNotFound）。
        forbidden = getattr(exc, "status", None) in {401, 403, 404}
        status.reason = "forbidden" if forbidden else "unreachable"
        status.accessible = False if forbidden else None
        logger.warning("agent_sandbox_status_failed", extra=safe_exception_fields(exc))
    return status


_REASON_MESSAGES: dict[str, str] = {
    "off": "Sandbox がオフです。",
    "not_configured": "Sandbox の Project とリージョンが設定されていません。",
    "disabled": "Project の Sandbox が無効です。",
    "forbidden": "Sandbox を使う権限が無いか、Project が見つかりません。",
    "unreachable": "OCI の Sandbox の状態を確認できません。",
}


def unavailable_reason() -> str | None:
    """`sandbox_run` を渡せない理由（使えるなら None）。"""
    if not runtime_config_store.get_sandbox().enabled:
        return _REASON_MESSAGES["off"]
    status = sandbox_status()
    return None if status.usable else _REASON_MESSAGES[status.reason or "unreachable"]


# ---- 実行 ------------------------------------------------------------------

# 同じ Run の並行の呼び出しが sandbox を 2 つ作らないための lock。
# ponytail: 作成の間（約 10 秒）はほかの Run も待つ。並行が増えたら Run ごとの lock にする。
_sandbox_lock = Lock()


def _raise_if_aborted() -> None:
    abort = current_call_abort()
    if abort is not None and abort.aborted:
        abort.note_interrupted()
        raise ExternalToolError(TOOL_CALL_ABORTED_CODE, TOOL_CALL_ABORTED_MESSAGE)


def _live(api: Any, run_id: str) -> Any | None:
    items = api.list(display_name=f"{DISPLAY_NAME_PREFIX}{run_id}")
    return next((item for item in items if item.lifecycle_state in _LIVE_STATES), None)


def _sandbox_for(api: Any, run_id: str) -> str:
    """この Run の sandbox（無ければ作る）。動いているものは期限を延ばして返す。"""
    while not _sandbox_lock.acquire(timeout=_POLL_SECONDS):
        _raise_if_aborted()
    try:
        found = _live(api, run_id)
        sandbox: Any = found or api.create(f"{DISPLAY_NAME_PREFIX}{run_id}")
        sandbox_id = str(sandbox.id)
        deadline = time.monotonic() + _START_TIMEOUT_SECONDS
        while sandbox.lifecycle_state != "RUNNING":
            _raise_if_aborted()
            if sandbox.lifecycle_state not in _LIVE_STATES or time.monotonic() > deadline:
                raise ExternalToolError(
                    "sandbox.start_failed",
                    "Sandbox を開始できませんでした。もう一度試してください。",
                )
            _sleep(_POLL_SECONDS)
            sandbox = api.get(sandbox_id)
        if found is None or not _has_library(api, sandbox_id):
            _retried(api.write_file, sandbox_id, LIBRARY_PATH, python_library())
    finally:
        _sandbox_lock.release()
    if found is not None:
        _extend(api, sandbox)
    return sandbox_id


def _has_library(api: Any, sandbox_id: str) -> bool:
    """library を置き終えた sandbox か（置く前に失敗・中断したものを、次の呼び出しで直す）。"""
    try:
        _retried(api.read_file, sandbox_id, LIBRARY_PATH, 0)
    except SandboxFileTooLarge:
        return True
    except Exception as exc:
        if getattr(exc, "status", None) != 404:
            raise
    return False


def _extend(api: Any, sandbox: Any) -> None:
    expires = getattr(sandbox, "time_expires", None)
    if expires is None:
        return
    remaining = (expires - datetime.now(UTC)).total_seconds()
    missing = int(LIFETIME_MINUTES * 60 + MAX_COMMAND_TIMEOUT_SECONDS - remaining)
    if missing < 60:
        return
    try:
        api.extend(str(sandbox.id), missing)
    except Exception as exc:  # 延ばせなくても、今の期限までは使える
        logger.warning("agent_sandbox_extend_failed", extra=safe_exception_fields(exc))


def _wrapped(command: str, timeout_seconds: int, outputs: Sequence[str]) -> str:
    """時間の上限を付け、出力をファイルに受けて上限までを返すコマンド（終了コードは元のまま）。

    失敗したら、受け取るはずのファイルのうち、今回書き換えた作りかけのものだけを消す（次の実行の
    成果物と取り違えない。前の呼び出しで作り終えたファイルは残す）。
    """
    # 書けるのは作業の場所（/workspace）だけ（/tmp は読み取り専用）。`$$` は並行の呼び出しの分離。
    limit = MAX_OUTPUT_BYTES + 1
    paths = " ".join(shlex.quote(f"{OUTPUT_DIR}/{name}") for name in outputs)
    # 印と同じ時刻のもの（時刻は数 ms 単位）は、今回書いたものとみなす。
    discard = f'for f in {paths}; do [ "$f" -ot "$m" ] || rm -f "$f"; done; ' if paths else ""
    return (
        f"export PYTHONPATH={LIBRARY_PATH}; mkdir -p {INPUT_DIR} {OUTPUT_DIR}; "
        f"o=/workspace/.agent-out-$$; e=/workspace/.agent-err-$$; m=/workspace/.agent-start-$$; "
        f': >"$m"; '
        f'timeout -k 2 {timeout_seconds} /bin/sh -c {shlex.quote(command)} >"$o" 2>"$e"; '
        f'code=$?; head -c {limit} "$o"; head -c {limit} "$e" >&2; '
        f'[ $code -eq 0 ] || {{ {discard or ":; "}}}; rm -f "$o" "$e" "$m"; exit $code'
    )


def _clipped(text: str) -> tuple[str, bool]:
    data = text.encode("utf-8", errors="replace")
    if len(data) <= MAX_OUTPUT_BYTES:
        return text, False
    return data[:MAX_OUTPUT_BYTES].decode("utf-8", errors="ignore"), True


def _retried(call: Any, *args: Any) -> Any:
    """繰り返しても結果が同じ呼び出し（読み取り・ファイルの上書き）を、一時的な失敗で諦めない。"""
    for _ in range(_MAX_FAILURES - 1):
        try:
            return call(*args)
        except SandboxFileTooLarge:
            raise
        except Exception as exc:
            if getattr(exc, "status", None) in {400, 401, 403, 404}:
                raise
            _sleep(_POLL_SECONDS)
            _raise_if_aborted()
    return call(*args)


def _execute(
    api: Any, sandbox_id: str, command: str, timeout_seconds: int, outputs: Sequence[str] = ()
) -> dict[str, Any]:
    # OCI は `command` を 4,000 文字までしか受け付けない（超えると 400。#7292）。長さに関係なく、
    # 包んだコマンドをファイルに置いて実行する。shell が開いた後なので、最初の文で消す。
    script = f"/workspace/.agent-cmd-{uuid4().hex}"
    # `$0` は使わない（別の形で流すと、shell 自身を指して消してしまう）。
    body = f"rm -f {script}; {_wrapped(command, timeout_seconds, outputs)}"
    _retried(api.write_file, sandbox_id, script, body.encode())
    _raise_if_aborted()
    started = time.monotonic()
    command_id = api.start_command(
        sandbox_id, f"/bin/sh {script}", timeout_seconds + _OUTER_TIMEOUT_MARGIN_SECONDS
    )
    deadline = started + timeout_seconds + _OUTER_TIMEOUT_MARGIN_SECONDS * 2
    while True:
        try:
            _raise_if_aborted()
            record = _retried(api.get_command, sandbox_id, command_id)
        except Exception:
            # 取消したときも、状態を読めなくなったときも、コマンドを動かしたままにしない。
            with suppress(Exception):
                api.cancel_command(sandbox_id, command_id)
            raise
        if record.time_finished is not None or record.exit_code is not None:
            break
        if time.monotonic() > deadline:
            with suppress(Exception):
                api.cancel_command(sandbox_id, command_id)
            break
        _sleep(_POLL_SECONDS)
    elapsed = time.monotonic() - started
    output = _retried(api.command_output, sandbox_id, command_id)
    stdout, stdout_cut = _clipped(output.stdout or "")
    stderr, stderr_cut = _clipped(output.stderr or "")
    exit_code = record.exit_code
    return {
        "exit_code": exit_code,
        # `timeout` は 124（-k で止めたら 137）、OCI の時間切れは -1 を返す。コマンド自身の
        # 同じ終了コードと分けるため、経過の時間も見る。
        "timed_out": exit_code in {None, -1, 124, 137} and elapsed >= timeout_seconds,
        "stdout": stdout,
        "stderr": stderr,
        "truncated": stdout_cut or stderr_cut,
        "duration_ms": int(elapsed * 1000),
        "sandbox_id": sandbox_id,
    }


def _files_lost(run_id: str, sandbox_id: str) -> bool:
    """この Run の前の呼び出しが、別の（失効した）sandbox で動いたか。"""
    from app.features.agent.runtime import runtime_repository

    with suppress(KeyError):
        for step in reversed(runtime_repository.get_run(run_id).steps):
            output = step.tool_result.output if step.tool_result is not None else None
            if (
                step.tool_call is not None
                and step.tool_call.name == SANDBOX_RUN_TOOL
                and isinstance(output, dict)
                and output.get("sandbox_id")
            ):
                return bool(output["sandbox_id"] != sandbox_id)
    return False


def _put_input(api: Any, sandbox_id: str, path: str, data: bytes) -> None:
    """ファイルを置く。1 回に書ける大きさを超えるものは、分けて置いてからつなぐ。"""
    if len(data) <= _MAX_WRITE_BYTES:
        _raise_if_aborted()
        _retried(api.write_file, sandbox_id, path, data)
        return
    parts: list[str] = []
    for start in range(0, len(data), _MAX_WRITE_BYTES):
        _raise_if_aborted()
        parts.append(f"/workspace/.agent-part-{len(parts)}")
        _retried(api.write_file, sandbox_id, parts[-1], data[start : start + _MAX_WRITE_BYTES])
    names = " ".join(parts)
    joined = _execute(api, sandbox_id, f"cat {names} > {shlex.quote(path)} && rm {names}", 60)
    if joined["exit_code"] != 0:
        raise ExternalToolError("sandbox.input_file", "ファイルを Sandbox に置けませんでした。")


def _answer_tables(names: Sequence[str], contents: dict[str, bytes]) -> dict[str, Any]:
    """回答から値を参照する表（読めた CSV）と、表にできなかった理由。"""
    tables: list[dict[str, Any]] = []
    errors: list[dict[str, str]] = []
    for name in names:
        data = contents.get(f"{OUTPUT_DIR}/{name}")
        if data is None:
            continue  # 受け取れなかった理由は file_errors にある
        try:
            tables.append(read_table(name, data))
        except ValueError as exc:
            errors.append({"file_name": name, "message": str(exc)})
    return {"tables": tables, **({"table_errors": errors} if errors else {})}


def _run_command(arguments: dict[str, Any], context: ToolInvocationContext) -> dict[str, Any]:
    if reason := unavailable_reason():
        raise ExternalToolError("sandbox.unavailable", reason)
    if not context.run_id:
        raise ExternalToolError(
            "sandbox.run_required", "Sandbox は業務 Agent の実行の中だけで使えます。"
        )
    run = running_run(context.run_id)
    inputs = input_files(arguments, run)
    outputs = output_names(arguments, run)
    tables = table_names(arguments, outputs)
    registered = fetch_registered_files(arguments, run, context, _raise_if_aborted)
    timeout_seconds = int(arguments.get("timeout_seconds") or DEFAULT_COMMAND_TIMEOUT_SECONDS)
    outcome = "error"
    try:
        api = api_factory(runtime_config_store.get_sandbox())
        sandbox_id = _sandbox_for(api, context.run_id)
        for name, data in [*inputs, *registered]:
            _put_input(api, sandbox_id, f"{INPUT_DIR}/{name}", data)
        result = _execute(api, sandbox_id, str(arguments["command"]), timeout_seconds, outputs)
        if outputs and result["exit_code"] == 0:
            contents: dict[str, bytes] = {}

            def read(path: str, limit: int) -> bytes:
                _raise_if_aborted()
                contents[path] = bytes(_retried(api.read_file, sandbox_id, path, limit))
                return contents[path]

            result["files"], file_errors = save_outputs(context.run_id, outputs, read)
            if file_errors:
                result["file_errors"] = file_errors
            if tables:
                result.update(_answer_tables(tables, contents))
        outcome = (
            "timeout" if result["timed_out"] else "ok" if result["exit_code"] == 0 else "nonzero"
        )
    except ExternalToolError as exc:
        if exc.code == TOOL_CALL_ABORTED_CODE:
            outcome = "cancelled"
        raise
    except Exception as exc:  # OCI の誤りの本文（OCID を含む）を外へ出さない
        status = getattr(exc, "status", None)
        logger.warning(
            "agent_sandbox_command_failed",
            extra={"run_id": context.run_id, "status": status, **safe_exception_fields(exc)},
        )
        raise ExternalToolError(
            "sandbox.request_failed",
            _REASON_MESSAGES["forbidden"]
            if status in {401, 403, 404}
            else "Sandbox でコマンドを実行できませんでした。時間をおいて試してください。",
            {"status": status} if isinstance(status, int) else None,
        ) from exc
    finally:
        SANDBOX_COMMANDS_TOTAL.labels(outcome=outcome).inc()
    logger.info(
        "agent_sandbox_command",
        extra={
            "run_id": context.run_id,
            "sandbox_id": sandbox_id,
            "shape": SHAPE,
            "exit_code": result["exit_code"],
            "timed_out": result["timed_out"],
            "duration_ms": result["duration_ms"],
            "input_files": len(inputs),
            "registered_files": len(registered),
            "output_files": len(result.get("files", [])),
        },
    )
    if _files_lost(context.run_id, sandbox_id):
        result["notice"] = (
            "前の Sandbox が残っていないため、新しい Sandbox で実行しました。"
            "前の呼び出しで作ったファイルは消えています。必要なら作り直してください。"
        )
    return result


_FILE_ERRORS_SCHEMA: dict[str, Any] = {
    "type": "array",
    "items": {
        "type": "object",
        "properties": {"file_name": {"type": "string"}, "message": {"type": "string"}},
    },
}

SANDBOX_RUN_DEFINITION = ToolDefinition(
    name=SANDBOX_RUN_TOOL,
    title="コマンドの実行",
    description=(
        "隔離された Linux の環境（Sandbox）で、シェルのコマンドを実行する。計算・データの変換・"
        "コードの動作の確認に使う。\n\n"
        "## Step 1: コマンドを渡す\n"
        "Python 3.11（標準ライブラリと、Excel を読み書きする openpyxl だけ）とシェルの基本の"
        "コマンドが使える。作業の場所は /workspace。複数行のコードはヒアドキュメントで渡す。"
        "パスワード・API キーなどの秘密の値を書かない。\n\n"
        "## Step 2: ファイルを受け渡す\n"
        "利用者が添付したファイルは input_files に、登録済みの資料の Excel・CSV は "
        f"registered_files に書く。{INPUT_DIR}/<file_name> に置かれる。"
        f"利用者に渡すファイルは {OUTPUT_DIR}/ に作り、"
        "その名前を output_files に書く。exit_code が 0 のときだけ保存し、保存したものを files、"
        "保存できなかったものと理由を file_errors で返す。"
        "計算した値を回答の表・グラフ・Excel に使うときは、結果を CSV にして answer_tables に書く。"
        "値を参照できる表を tables、表にできなかった理由を table_errors で返す。\n\n"
        "## Step 3: 結果を確かめる\n"
        "exit_code が 0 以外なら失敗。stderr を見て直す。timed_out が true なら時間切れ。"
        "truncated が true なら、stdout・stderr はそれぞれ "
        f"{MAX_OUTPUT_BYTES} バイトで切れている。\n\n"
        "同じ実行の中では、作ったファイルが次の呼び出しにも残る。notice があれば残っていない。"
    ),
    input_schema={
        "type": "object",
        "properties": {
            "command": {
                "type": "string",
                "minLength": 1,
                "maxLength": MAX_COMMAND_CHARS,
                "description": "実行するシェルのコマンド",
            },
            "timeout_seconds": {
                "type": "integer",
                "minimum": 1,
                "maximum": MAX_COMMAND_TIMEOUT_SECONDS,
                "description": f"時間の上限（秒）。省略すると {DEFAULT_COMMAND_TIMEOUT_SECONDS}",
            },
            "input_files": {
                "type": "array",
                "maxItems": MAX_INPUT_FILES,
                "description": "Sandbox に渡す添付（この会話で利用者が添付したファイルだけ）",
                "items": {
                    "type": "object",
                    "properties": {
                        "attachment_id": {"type": "string", "minLength": 1},
                        "file_name": {
                            "type": "string",
                            "minLength": 1,
                            "description": "添付の名前（承認する人に見せる。索引のとおりに書く）",
                        },
                    },
                    "required": ["attachment_id", "file_name"],
                    "additionalProperties": False,
                },
            },
            "registered_files": {
                "type": "array",
                "maxItems": MAX_INPUT_FILES,
                "description": (
                    "Sandbox に渡す登録済みの資料（この実行で名前で探し、file_available が true の"
                    "ものだけ）"
                ),
                "items": {
                    "type": "object",
                    "properties": {
                        "document_id": {"type": "string", "minLength": 1},
                        "file_name": {
                            "type": "string",
                            "minLength": 1,
                            "description": "資料の名前（承認する人に見せる。結果のとおりに書く）",
                        },
                    },
                    "required": ["document_id", "file_name"],
                    "additionalProperties": False,
                },
            },
            "output_files": {
                "type": "array",
                "maxItems": MAX_FILES_PER_RUN,
                "uniqueItems": True,
                "description": (
                    f"利用者に渡すファイルの名前（{OUTPUT_DIR}/ の中。フォルダーは付けない）。"
                    f"形式は {' / '.join(OUTPUT_EXTENSIONS)}"
                ),
                "items": {"type": "string", "maxLength": 120},
            },
            "answer_tables": {
                "type": "array",
                "maxItems": MAX_ANSWER_TABLES,
                "uniqueItems": True,
                "description": (
                    "output_files のうち、回答から値を参照する集計結果の CSV の名前。"
                    "1 行目は列の名前、数値は桁区切り・単位・% を付けずに書く。"
                    f"{MAX_TABLE_ROWS} 行・{MAX_TABLE_COLUMNS} 列まで"
                ),
                "items": {"type": "string", "maxLength": 120},
            },
        },
        "required": ["command"],
        "additionalProperties": False,
    },
    output_schema={
        "type": "object",
        "properties": {
            "exit_code": {"type": ["integer", "null"]},
            "timed_out": {"type": "boolean"},
            "stdout": {"type": "string"},
            "stderr": {"type": "string"},
            "truncated": {"type": "boolean"},
            "duration_ms": {"type": "integer"},
            "sandbox_id": {"type": "string"},
            "notice": {"type": "string"},
            "files": {"type": "array", "items": FILE_OUTPUT_SCHEMA},
            "file_errors": _FILE_ERRORS_SCHEMA,
            "tables": {
                "type": "array",
                "description": "answer_tables の CSV の値",
                "items": {
                    "type": "object",
                    "properties": {
                        "file_name": {"type": "string"},
                        "status": {"type": "string"},
                        "columns": {"type": "array", "items": {"type": "string"}},
                        "rows": {"type": "array", "items": {"type": "object"}},
                    },
                },
            },
            "table_errors": _FILE_ERRORS_SCHEMA,
        },
    },
    permission_level=ToolPermissionLevel.SENSITIVE,
    side_effects=True,
    # SDK の時間切れはこの 2 倍。sandbox の開始・コマンドの上限・ファイルの受け渡しを収める。
    timeout_seconds=_START_TIMEOUT_SECONDS + MAX_COMMAND_TIMEOUT_SECONDS + 180,
    audit_tags=["sandbox", "code"],
)


def sandbox_run_tool() -> tuple[ToolDefinition, ToolHandler]:
    """`tool_registry` に登録する `sandbox_run`（定義と handler）。"""
    return SANDBOX_RUN_DEFINITION, _run_command


# ---- 後始末（#5129） --------------------------------------------------------


def _used_sandbox(run: Any) -> bool:
    return any(
        step.tool_call is not None and step.tool_call.name == SANDBOX_RUN_TOOL for step in run.steps
    )


def _remove(api: Any, sandbox_id: str) -> None:
    """sandbox を止めて、記録も消す（止めた記録は一覧に残り続ける）。

    作成の途中（約 10 秒）は止められず、止まりきる前は消せない（どちらも 409）。
    期限で終わった sandbox の記録（`FAILED`）は、後の確認のために残す。
    """
    stopping = False
    for _ in range(int(_START_TIMEOUT_SECONDS / _POLL_SECONDS)):
        state = api.get(sandbox_id).lifecycle_state
        if state == "STOPPED":
            api.delete(sandbox_id)
            return
        if state == "RUNNING" and not stopping:
            api.stop(sandbox_id)
            stopping = True
            continue
        if state in {"FAILED", "DELETING", "DELETED"}:
            return
        _sleep(_POLL_SECONDS)


def _stop_run_sandbox(run_id: str) -> None:
    from app.features.agent.runtime import runtime_repository

    run = runtime_repository.get_run(run_id)
    config = runtime_config_store.get_sandbox()
    if (
        run.status.value not in _TERMINAL_STATUSES
        or not _used_sandbox(run)
        or not config.project_ocid
    ):
        return
    api = api_factory(config)
    # 取消と同時に作成が進んでいることがある。作成が終わるのを待ってから探す。
    with _sandbox_lock:
        found = _live(api, run_id)
    if found is not None:
        _remove(api, str(found.id))


async def stop_run_sandbox(run_id: str) -> None:
    """終わった Run の sandbox を止める（止められなくても Run の結果は変えない。期限で止まる）。"""
    try:
        await asyncio.to_thread(_stop_run_sandbox, run_id)
    except Exception as exc:  # Run は終わっている
        logger.warning(
            "agent_sandbox_stop_failed", extra={"run_id": run_id, **safe_exception_fields(exc)}
        )


def sweep_sandboxes(config: SandboxRuntimeConfig | None = None) -> int:
    """終わった Run の、止め漏れた sandbox を止める（止めた数）。

    `config` を渡すと、その Project に残る、この Agent のすべての Run の sandbox を止める（設定で
    Project を変えた後は、もう使わない）。この Agent の保存先に無い Run の sandbox は触らない
    （同じ Project を使う別の環境のもの）。
    """
    from app.features.agent.runtime import runtime_repository

    abandoned = config is not None
    config = config or runtime_config_store.get_sandbox()
    if not config.project_ocid or not config.region:
        return 0
    api = api_factory(config)
    stopped = 0
    # 変える前の Project は後で見に行かないので、作成中のものも待って止める。
    for item in api.list(**({} if abandoned else {"lifecycle_state": "RUNNING"})):
        name = str(item.display_name or "")
        if item.lifecycle_state not in _LIVE_STATES or not name.startswith(DISPLAY_NAME_PREFIX):
            continue
        try:
            run = runtime_repository.get_run(name.removeprefix(DISPLAY_NAME_PREFIX))
        except KeyError:
            continue
        if abandoned or run.status.value in _TERMINAL_STATUSES:
            try:
                _remove(api, str(item.id))
                stopped += 1
            except Exception as exc:  # 1 つの失敗で、残りを止めずに終わらない
                logger.warning(
                    "agent_sandbox_stop_failed",
                    extra={"run_id": run.id, **safe_exception_fields(exc)},
                )
    return stopped


async def stop_abandoned_sandboxes(previous: SandboxRuntimeConfig) -> None:
    """変える前の設定の Project に残る sandbox を止める（止められなければ期限で止まる）。"""
    try:
        await asyncio.to_thread(sweep_sandboxes, previous)
    except Exception as exc:  # 設定の保存は済んでいる
        logger.warning("agent_sandbox_sweep_failed", extra=safe_exception_fields(exc))


async def run_sandbox_sweeper() -> None:
    """止め漏れの後始末を定期に回す（API のプロセスの lifespan。起動時にも 1 回）。"""
    from app.features.agent import storage_bootstrap

    while True:
        if storage_bootstrap.is_ready():
            try:
                stopped = await asyncio.to_thread(sweep_sandboxes)
                if stopped:
                    logger.info("agent_sandbox_swept", extra={"count": stopped})
            except Exception as exc:  # 後始末の失敗で API を止めない
                logger.warning("agent_sandbox_sweep_failed", extra=safe_exception_fields(exc))
            await asyncio.sleep(SWEEP_INTERVAL_SECONDS)
        else:
            await asyncio.sleep(5)
