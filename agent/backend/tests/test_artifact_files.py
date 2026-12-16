"""Run の成果物のファイル（ツールが作った .xlsx / .docx / .pptx / .md）の保存とダウンロード
（#5837・#5867）。

- 形式・大きさ・ファイル名の検査と、合わないファイルを保存しないこと（zip の署名は OOXML の
  3 つだけ）。
- 中身（バイト列・base64）が Run の JSON・一覧・イベント・ツールの結果・MCP の結果に載らないこと。
- MCP の Run の結果に、ファイルの一覧（名前・形式・大きさ）と受け取り方が載ること。
- MCP の結果の署名つきの URL（#6484）で、Cookie・API キーなしにファイルを取れること。期限切れ・
  改ざん・別の Run / 成果物 / キー・範囲の外・削除したキーのトークンは拒否されること。
- ダウンロードの API は Run を見られる利用者だけ（ほかの利用者は Run の詳細と同じ 404）。
- Run の行を消すと、ファイルも消えること（Oracle は偽の表 `checkpoint_support`）。

ファイルは合成の中身（zip の署名 + 目印の文字列）。Oracle・OCI には接続しない。
"""

from __future__ import annotations

import base64
import contextlib
import hashlib
import time
from collections.abc import Iterator
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any
from urllib.parse import parse_qs, quote, urlsplit
from uuid import uuid4

import pytest
from checkpoint_support import CheckpointTable, load_state
from pr_system_settings.auth.api_keys import api_key_rate_limiter
from pytest import MonkeyPatch
from security_support import client, enable_production_auth, login

from app.features.agent import artifact_file_store
from app.features.agent.artifact_file_store import (
    FILE_ARTIFACT_EXTENSIONS,
    FILE_ARTIFACT_KIND,
    FILE_NAME_MAX_CHARS,
    ArtifactFileError,
    attachment_disposition,
    checked_file,
    safe_file_name,
    save_tool_file,
)
from app.features.agent.mcp_file_url import issue_file_token
from app.features.agent.mcp_server import (
    FILE_URL_EXPIRED_MESSAGE,
    FILES_DOWNLOAD_MESSAGE,
    FILES_SCREEN_MESSAGE,
    run_output,
)
from app.features.agent.runtime import (
    AgentProfile,
    AgentRuntimeOracleCheckpointRepository,
    AgentRuntimeRepository,
    AgentRuntimeSnapshot,
    Artifact,
    RunCreateRequest,
    RunEventType,
    RunState,
    RunStatus,
    runtime_repository,
)
from app.features.agent.runtime_checkpoint_store import RUN, write_entities
from app.features.agent.tools import (
    ToolCall,
    ToolDefinition,
    ToolInvocationContext,
    tool_registry,
)
from app.security.permissions import AUDIT_VIEW, RUNS_OPERATE, RUNS_VIEW
from app.security.service import set_security_service
from app.settings import get_settings

XLSX, DOCX, PPTX, MARKDOWN = FILE_ARTIFACT_EXTENSIONS
MARKER = b"synthetic-file-marker-5837"
# 合成のファイル（zip の署名で始まる。中身は目印の繰り返し）。
DATA = b"PK\x03\x04" + MARKER * 64
# 署名つきの URL の鍵（合成。共通 `.env` の PLATFORM_SERVICE_TOKEN_SECRET）。
SECRET = "synthetic-service-token-secret-6484-0123456789"


def _leaks(text: str) -> bool:
    """応答・記録の文字列に、ファイルの中身（そのまま・base64）が入っているか。"""
    encoded = base64.b64encode(DATA).decode("ascii")
    return MARKER.decode("ascii") in text or encoded[:64] in text


# ---- 検査（形式・大きさ・ファイル名） -------------------------------------------------------


@pytest.mark.parametrize(
    ("name", "mime_type", "expected"),
    [
        ("集計表.xlsx", XLSX, "集計表.xlsx"),
        # 拡張子は MIME から決める（付いていた対象の形式の拡張子は外す）。
        ("report.DOCX", XLSX, "report.xlsx"),
        ("slides", PPTX, "slides.pptx"),
        ("v1.2 draft", DOCX, "v1.2 draft.docx"),
        # パス区切り・OS が使えない文字は残さない。
        ("../../etc/passwd", XLSX, "_.._etc_passwd.xlsx"),
        ("C:\\temp\\a?b*.xlsx", XLSX, "C__temp_a_b_.xlsx"),
        # 制御文字・書字方向の制御・改行は除く。
        ("a\x00b\u202excod.pptx", DOCX, "abxcod.docx"),
        ("line1\r\nline2\t.xlsx", XLSX, "line1 line2.xlsx"),
        ("", XLSX, "file.xlsx"),
        (" . ", PPTX, "file.pptx"),
        ("手順.md", MARKDOWN, "手順.md"),
        ("notes.MD", MARKDOWN, "notes.md"),
        ("report.xlsx", MARKDOWN, "report.md"),
    ],
    ids=[
        "japanese",
        "extension-from-mime",
        "no-extension",
        "inner-dot",
        "path-traversal",
        "windows-path",
        "control-and-bidi",
        "newline",
        "empty",
        "dots-only",
        "markdown",
        "markdown-upper",
        "markdown-from-office",
    ],
)
def test_safe_file_name(name: str, mime_type: str, expected: str) -> None:
    assert safe_file_name(name, mime_type) == expected


def test_safe_file_name_limits_the_length() -> None:
    name = safe_file_name("あ" * 500, XLSX)

    assert len(name) == FILE_NAME_MAX_CHARS
    assert name.endswith(".xlsx")


def test_only_the_office_formats_and_markdown_are_allowed() -> None:
    assert sorted(FILE_ARTIFACT_EXTENSIONS.values()) == [".docx", ".md", ".pptx", ".xlsx"]
    assert MARKDOWN == "text/markdown; charset=utf-8"
    for mime_type in ("application/pdf", "text/html", "application/zip", "text/markdown", ""):
        with pytest.raises(ArtifactFileError) as error:
            checked_file("a", mime_type, DATA, max_bytes=1_000_000)
        assert error.value.code == "artifact.file_type_not_allowed"


def test_too_large_and_invalid_content_are_rejected() -> None:
    with pytest.raises(ArtifactFileError) as too_large:
        checked_file("a", XLSX, DATA, max_bytes=len(DATA) - 1)
    assert too_large.value.code == "artifact.file_too_large"
    assert checked_file("a", XLSX, DATA, max_bytes=len(DATA)).sha256 == (
        hashlib.sha256(DATA).hexdigest()
    )
    for data in (b"", b"<html>synthetic</html>"):
        with pytest.raises(ArtifactFileError) as invalid:
            checked_file("a", XLSX, data, max_bytes=1_000_000)
        assert invalid.value.code == "artifact.file_invalid"


def test_markdown_is_not_checked_as_zip() -> None:
    """Markdown は zip の署名を見ず、大きさだけを確かめる（#5867）。

    UTF-8 にできない本文は、`markdown_create` が引数の誤りにする（`test_markdown_tool.py`）。
    """
    text = "# 合成の題\n\n- 項目\n".encode()
    saved = checked_file("合成", MARKDOWN, text, max_bytes=len(text))
    assert (saved.file_name, saved.data) == ("合成.md", text)
    # zip の署名で始まる中身も Markdown として保存できる。
    assert checked_file("a", MARKDOWN, b"PK\x03\x04 text", max_bytes=1_000).file_name == "a.md"
    with pytest.raises(ArtifactFileError) as too_large:
        checked_file("a", MARKDOWN, text, max_bytes=len(text) - 1)
    assert too_large.value.code == "artifact.file_too_large"


def test_attachment_disposition_encodes_non_ascii_names() -> None:
    assert attachment_disposition("report.xlsx") == (
        "attachment; filename=\"report.xlsx\"; filename*=UTF-8''report.xlsx"
    )
    assert attachment_disposition("集計 表.xlsx") == (
        f"attachment; filename=\"download.xlsx\"; filename*=UTF-8''{quote('集計 表.xlsx', safe='')}"
    )


# ---- 保存と読み出し（memory） ---------------------------------------------------------------


def _running_run(repository: Any, *, agent_id: str = "default", user: str | None = None) -> str:
    run = RunState(
        id=f"run5837-{uuid4().hex[:8]}",
        goal="合成の質問",
        agent_id=agent_id,
        runtime_id="builtin",
        status=RunStatus.RUNNING,
        created_by_user_uuid=user,
        thread_owner_user_uuid=user,
        thread_id=f"thread5837-{uuid4().hex[:8]}",
        thread_seq=1,
    )
    with repository._lock:
        repository._runs[run.id] = run
    return run.id


def test_file_artifact_keeps_only_metadata_in_the_run() -> None:
    repository = AgentRuntimeRepository()
    run_id = _running_run(repository)

    artifact = repository.save_file_artifact(
        run_id, file_name="dir/集計表", mime_type=XLSX, data=DATA
    )

    assert artifact.kind == FILE_ARTIFACT_KIND
    assert artifact.name == "dir_集計表.xlsx"
    assert artifact.content == {
        "file_name": "dir_集計表.xlsx",
        "mime_type": XLSX,
        "size_bytes": len(DATA),
        "sha256": hashlib.sha256(DATA).hexdigest(),
    }
    run = repository.get_run(run_id)
    assert [item.id for item in run.artifacts] == [artifact.id]
    created = [event for event in run.events if event.type == RunEventType.ARTIFACT_CREATED]
    assert [event.payload for event in created] == [
        {"artifact_id": artifact.id, "kind": FILE_ARTIFACT_KIND}
    ]
    # Run の JSON（snapshot・API の応答・イベント）と一覧に、中身は載らない。
    assert not _leaks(run.model_dump_json())
    assert not _leaks(repository.get_artifact(run_id, artifact.id).model_dump_json())
    assert not _leaks("".join(item.model_dump_json() for item in repository.list_artifacts(run_id)))
    with repository._lock:
        assert not _leaks(repository._export_snapshot_locked().model_dump_json())
    # 読み出すと同じ中身。
    file = repository.read_artifact_file(run_id, artifact.id)
    assert (file.data, file.file_name, file.mime_type) == (DATA, "dir_集計表.xlsx", XLSX)


def test_rejected_files_are_not_saved(monkeypatch: MonkeyPatch) -> None:
    repository = AgentRuntimeRepository()
    run_id = _running_run(repository)
    monkeypatch.setattr(get_settings(), "agent_artifact_file_max_bytes", len(DATA) - 1)

    with pytest.raises(ArtifactFileError) as too_large:
        repository.save_file_artifact(run_id, file_name="a", mime_type=XLSX, data=DATA)
    with pytest.raises(ArtifactFileError) as not_allowed:
        repository.save_file_artifact(run_id, file_name="a", mime_type="text/html", data=DATA[:8])

    assert too_large.value.code == "artifact.file_too_large"
    assert not_allowed.value.code == "artifact.file_type_not_allowed"
    assert repository.get_run(run_id).artifacts == []
    assert repository._artifact_files == {}


def test_default_limit_is_20_megabytes() -> None:
    assert type(get_settings()).model_fields["agent_artifact_file_max_bytes"].default == (
        20 * 1024 * 1024
    )


def test_finished_run_does_not_accept_files() -> None:
    repository = AgentRuntimeRepository()
    run_id = _running_run(repository)
    repository.cancel_run(run_id)

    with pytest.raises(ArtifactFileError) as error:
        repository.save_file_artifact(run_id, file_name="a", mime_type=XLSX, data=DATA)

    assert error.value.code == "artifact.file_run_closed"
    assert repository._artifact_files == {}


def test_only_file_artifacts_with_matching_content_are_read() -> None:
    repository = AgentRuntimeRepository()
    run_id = _running_run(repository)
    artifact = repository.save_file_artifact(run_id, file_name="a", mime_type=XLSX, data=DATA)
    with repository._lock:
        run = repository._runs[run_id]
        other = Artifact(name="表", kind="structured_table", content={"rows": []})
        run.artifacts.append(other)
        repository._mark_run_changed(run)

    for artifact_id in (other.id, "artifact_missing"):
        with pytest.raises(KeyError):
            repository.read_artifact_file(run_id, artifact_id)
    with pytest.raises(KeyError):
        repository.read_artifact_file("run_missing", artifact.id)
    # 保存した sha256 と合わない中身は返さない。
    repository._artifact_files[(run_id, artifact.id)] = DATA + b"x"
    with pytest.raises(KeyError):
        repository.read_artifact_file(run_id, artifact.id)


def test_files_of_removed_runs_are_dropped_from_memory() -> None:
    repository = AgentRuntimeRepository()
    kept, removed = _running_run(repository), _running_run(repository)
    for run_id in (kept, removed):
        repository.save_file_artifact(run_id, file_name="a", mime_type=XLSX, data=DATA)

    load_state(repository, AgentRuntimeSnapshot(runs=[repository.get_run(kept)]))

    assert {run_id for run_id, _ in repository._artifact_files} == {kept}


# ---- ツールの handler の入口 ----------------------------------------------------------------


def _file_tool(mime_type: str) -> tuple[ToolDefinition, Any]:
    def handler(_arguments: dict[str, Any], context: ToolInvocationContext) -> dict[str, Any]:
        return {
            "file": save_tool_file(
                context.run_id, file_name="合成の表", mime_type=mime_type, data=DATA
            )
        }

    return (
        ToolDefinition(
            name="synthetic_file_tool",
            description="合成のファイルを作る。",
            input_schema={"type": "object", "properties": {}},
            output_schema={"type": "object"},
        ),
        handler,
    )


@pytest.fixture
def memory_run() -> Iterator[str]:
    """既定の repository（memory）に置いた実行中の Run。"""
    run_id = _running_run(runtime_repository)
    yield run_id
    repository: Any = runtime_repository
    with repository._lock:
        repository._runs.pop(run_id, None)
        repository._artifact_files = {
            key: data for key, data in repository._artifact_files.items() if key[0] != run_id
        }


def test_tool_handler_saves_a_file_and_returns_only_the_reference(memory_run: str) -> None:
    definition, handler = _file_tool(XLSX)

    result = tool_registry.invoke(
        ToolCall(name=definition.name),
        context=ToolInvocationContext(run_id=memory_run),
        definition=definition,
        handler=handler,
    )

    assert result.success, result.error
    [artifact] = runtime_repository.get_run(memory_run).artifacts
    assert result.output == {
        "file": {
            "artifact_id": artifact.id,
            "file_name": "合成の表.xlsx",
            "mime_type": XLSX,
            "size_bytes": len(DATA),
            "sha256": hashlib.sha256(DATA).hexdigest(),
        }
    }
    assert not _leaks(result.model_dump_json())


def test_tool_handler_fails_instead_of_succeeding_without_a_file(memory_run: str) -> None:
    definition, handler = _file_tool("application/pdf")

    result = tool_registry.invoke(
        ToolCall(name=definition.name),
        context=ToolInvocationContext(run_id=memory_run),
        definition=definition,
        handler=handler,
    )
    outside = tool_registry.invoke(
        ToolCall(name=definition.name),
        context=ToolInvocationContext(),
        definition=_file_tool(XLSX)[0],
        handler=_file_tool(XLSX)[1],
    )

    assert (result.success, result.error_code) == (False, "artifact.file_type_not_allowed")
    assert (outside.success, outside.error_code) == (False, "artifact.file_run_closed")
    assert runtime_repository.get_run(memory_run).artifacts == []


# ---- ダウンロードの API ---------------------------------------------------------------------


@dataclass
class People:
    agent_id: str
    logins: dict[str, str]
    owner: str
    # 業務 Agent の範囲はあるが、Run を読む権限の無い利用者（#6484）。
    no_permission: str = ""


@pytest.fixture
def people(monkeypatch: MonkeyPatch) -> Iterator[People]:
    auth = enable_production_auth(monkeypatch)
    monkeypatch.setattr(get_settings(), "app_service_token_secret", SECRET)
    monkeypatch.setattr(get_settings(), "app_public_base_url", "")
    monkeypatch.setattr(get_settings(), "agent_mcp_public_url", "")
    suffix = uuid4().hex[:8]
    agent_id = f"agent5837-{suffix}"
    runtime_repository.create_agent(
        AgentProfile(id=agent_id, name="合成の Agent", instructions="答える。")
    )
    permissions = [RUNS_VIEW, RUNS_OPERATE, AUDIT_VIEW]
    owner = auth.user_with_permissions(f"owner-{suffix}", permissions, agent_ids=[agent_id])
    other = auth.user_with_permissions(f"other-{suffix}", permissions, agent_ids=[agent_id])
    out_of_scope = auth.user_with_permissions(f"scope-{suffix}", permissions)
    admin = auth.create_user(f"admin-{suffix}", system_admin=True)
    no_permission = auth.user_with_permissions(f"noperm-{suffix}", [], agent_ids=[agent_id])
    api_key_rate_limiter.reset()
    try:
        yield People(
            agent_id=agent_id,
            owner=owner.user_uuid,
            no_permission=no_permission.user_uuid,
            logins={
                "no_permission": no_permission.login_user_id,
                "owner": owner.login_user_id,
                "other": other.login_user_id,
                "out_of_scope": out_of_scope.login_user_id,
                "system_admin": admin.login_user_id,
            },
        )
    finally:
        set_security_service(None)
        repository: Any = runtime_repository
        with repository._lock:
            for run_id in [
                run_id for run_id, run in repository._runs.items() if run.agent_id == agent_id
            ]:
                repository._runs.pop(run_id)
            repository._artifact_files = {
                key: data
                for key, data in repository._artifact_files.items()
                if key[0] in repository._runs
            }
        with contextlib.suppress(KeyError, ValueError):
            runtime_repository.delete_agent(agent_id)


def _run_with_file(people: People, user: str | None = None) -> tuple[str, str]:
    """持ち主（`user`）の Run と、そのファイルの成果物（回答で完了にする）。"""
    run_id = _running_run(runtime_repository, agent_id=people.agent_id, user=user or people.owner)
    artifact = runtime_repository.save_file_artifact(
        run_id, file_name="集計 表", mime_type=XLSX, data=DATA
    )
    repository: Any = runtime_repository
    with repository._lock:
        run = repository._runs[run_id]
        run.status = RunStatus.COMPLETED
        run.artifacts.append(Artifact(name="回答", kind="answer", content={"text": "合成の回答"}))
        repository._mark_run_changed(run)
    return run_id, artifact.id


@pytest.mark.parametrize(
    ("principal", "status"),
    [("owner", 200), ("system_admin", 200), ("other", 404), ("out_of_scope", 404)],
)
def test_download_is_limited_to_people_who_can_read_the_run(
    people: People, principal: str, status: int
) -> None:
    run_id, artifact_id = _run_with_file(people)
    headers = login(people.logins[principal])

    response = client.get(f"/api/runs/{run_id}/artifacts/{artifact_id}/download", headers=headers)
    detail = client.get(f"/api/runs/{run_id}/artifacts/{artifact_id}", headers=headers)

    # Run の詳細・成果物と同じ判定（見られない利用者には、存在も中身も返さない）。
    assert (response.status_code, detail.status_code) == (status, status)
    if status != 200:
        assert not _leaks(response.text)
        return
    assert response.content == DATA
    assert response.headers["content-type"] == XLSX
    assert response.headers["x-content-type-options"] == "nosniff"
    assert response.headers["content-disposition"] == (
        f"attachment; filename=\"download.xlsx\"; filename*=UTF-8''{quote('集計 表.xlsx', safe='')}"
    )
    assert response.headers["cache-control"] == "private, no-store"


def test_download_needs_a_login(people: People) -> None:
    run_id, artifact_id = _run_with_file(people)

    response = client.get(f"/api/runs/{run_id}/artifacts/{artifact_id}/download")

    assert response.status_code == 401
    assert not _leaks(response.text)


def test_download_of_other_artifacts_and_unknown_ids_is_not_found(people: People) -> None:
    run_id, _ = _run_with_file(people)
    headers = login(people.logins["owner"])
    answer = next(
        item for item in runtime_repository.get_run(run_id).artifacts if item.kind == "answer"
    )

    for path in (
        f"/api/runs/{run_id}/artifacts/{answer.id}/download",
        f"/api/runs/{run_id}/artifacts/artifact_missing/download",
        "/api/runs/run_missing/artifacts/artifact_missing/download",
    ):
        assert client.get(path, headers=headers).status_code == 404, path


def test_run_api_responses_do_not_carry_the_file_content(people: People) -> None:
    run_id, artifact_id = _run_with_file(people)
    headers = login(people.logins["owner"])
    thread_id = runtime_repository.get_run(run_id).thread_id

    for path in (
        f"/api/runs/{run_id}",
        f"/api/runs/{run_id}/artifacts",
        f"/api/runs/{run_id}/artifacts/{artifact_id}",
        f"/api/runs/{run_id}/events",
        f"/api/runs/{run_id}/audit",
        f"/api/threads/{thread_id}",
    ):
        response = client.get(path, headers=headers)
        assert response.status_code == 200, (path, response.text)
        assert not _leaks(response.text), path
    listed = client.get(f"/api/runs/{run_id}/artifacts", headers=headers).json()["data"]
    [file] = [item for item in listed["artifacts"] if item["kind"] == FILE_ARTIFACT_KIND]
    assert file["content"]["file_name"] == "集計 表.xlsx"


def _api_key(
    people: People,
    login_name: str = "owner",
    *,
    products: list[str] | None = None,
    scopes: dict[str, list[str]] | None = None,
) -> tuple[str, str]:
    """利用者の API キー（token と ID）。"""
    created = client.post(
        "/api/account/api-keys",
        json={
            "name": "外部のクライアント",
            "products": products or ["agent"],
            "resource_scopes": scopes or {},
        },
        headers=login(people.logins[login_name]),
    )
    assert created.status_code == 200, created.text
    data = created.json()["data"]
    return data["token"], data["key"]["id"]


def _mcp_get_run_response(token: str, run_id: str) -> Any:
    return client.post(
        "/api/mcp",
        json={
            "jsonrpc": "2.0",
            "id": 1,
            "method": "tools/call",
            "params": {"name": "agent_get_run", "arguments": {"run_id": run_id, "wait_seconds": 0}},
        },
        headers={"authorization": f"Bearer {token}"},
    )


def _file_token(url: str) -> str:
    return parse_qs(urlsplit(url).query)["file_token"][0]


def _fetch(token: str) -> Any:
    """Cookie・API キーを付けずに、署名つきの URL を GET する。"""
    return client.get(f"/api/mcp?file_token={token}")


def test_mcp_run_result_returns_a_signed_url_instead_of_the_content(people: People) -> None:
    run_id, _ = _run_with_file(people)
    token, _ = _api_key(people)

    response = _mcp_get_run_response(token, run_id)

    assert response.status_code == 200, response.text
    result = response.json()["result"]
    assert result.get("isError") is not True, response.text
    assert not _leaks(response.text)
    # ファイルの一覧と受け取り方は、モデルの回答の文に頼らずコードで載せる。
    output = result["structuredContent"]
    assert output["schema_version"] == 7
    assert output["answer"] == "合成の回答"
    [file] = output["files"]
    assert {key: file[key] for key in ("file_name", "mime_type", "size_bytes")} == {
        "file_name": "集計 表.xlsx",
        "mime_type": XLSX,
        "size_bytes": len(DATA),
    }
    # 起点の設定が無ければ、要求を受けた MCP の入口の URL（#6484）。期限は既定 15 分。
    assert file["download_url"].startswith("http://testserver/api/mcp?file_token=")
    expires_at = datetime.fromisoformat(file["expires_at"])
    assert 0 < (expires_at - datetime.now(UTC)).total_seconds() <= 900
    assert output["message"].endswith(FILES_DOWNLOAD_MESSAGE)
    # 画面のダウンロードの API の URL は出さない。
    assert "/download" not in response.text

    fetched = client.get(file["download_url"])

    assert fetched.status_code == 200, fetched.text
    assert fetched.content == DATA
    assert fetched.headers["content-type"] == XLSX
    assert fetched.headers["x-content-type-options"] == "nosniff"
    assert fetched.headers["cache-control"] == "private, no-store"
    assert fetched.headers["referrer-policy"] == "no-referrer"
    assert fetched.headers["content-disposition"] == attachment_disposition("集計 表.xlsx")
    # URL・トークンは Run の記録（イベント・監査の元）に残さない。
    file_token = _file_token(file["download_url"])
    assert file_token not in runtime_repository.get_run(run_id).model_dump_json()
    audit = client.get(f"/api/runs/{run_id}/audit", headers=login(people.logins["owner"]))
    assert audit.status_code == 200 and file_token not in audit.text


def test_signed_url_origin_follows_the_public_url_settings(
    people: People, monkeypatch: MonkeyPatch
) -> None:
    run_id, _ = _run_with_file(people)
    token, _ = _api_key(people)
    settings = get_settings()

    monkeypatch.setattr(settings, "app_public_base_url", "https://suite.example.test/")
    [by_base] = _mcp_get_run_response(token, run_id).json()["result"]["structuredContent"]["files"]
    monkeypatch.setattr(
        settings, "agent_mcp_public_url", "https://gw.example.test/suite/agent/api/mcp/"
    )
    [by_mcp] = _mcp_get_run_response(token, run_id).json()["result"]["structuredContent"]["files"]

    # API キーの画面の接続先と同じ `/agent/api/mcp`、API Gateway の URL があればそちら（#6484）。
    assert by_base["download_url"].startswith(
        "https://suite.example.test/agent/api/mcp?file_token="
    )
    assert by_mcp["download_url"].startswith(
        "https://gw.example.test/suite/agent/api/mcp?file_token="
    )


def test_signed_url_is_not_returned_without_a_signing_key(
    people: People, monkeypatch: MonkeyPatch
) -> None:
    run_id, artifact_id = _run_with_file(people)
    token, key_id = _api_key(people)
    monkeypatch.setattr(get_settings(), "app_service_token_secret", "")

    output = _mcp_get_run_response(token, run_id).json()["result"]["structuredContent"]
    [file] = output["files"]

    # 鍵が無い構成では URL を作らず、画面のダウンロードを案内する（fail closed）。
    assert (file["download_url"], file["expires_at"]) == (None, None)
    assert output["message"].endswith(FILES_SCREEN_MESSAGE)
    issued = issue_file_token(
        SECRET,
        run_id=run_id,
        artifact_id=artifact_id,
        key_id=key_id,
        subject=people.owner,
        ttl_seconds=900,
    )
    assert issued is not None
    assert _fetch(issued[0]).status_code == 404


def test_get_without_a_file_token_is_not_allowed(people: People) -> None:
    response = client.get("/api/mcp")

    # MCP の SSE の stream は持たない（#6484 の前と同じ 405）。
    assert response.status_code == 405
    assert response.headers["allow"] == "POST"


def test_signed_url_rejects_expired_and_tampered_tokens(people: People) -> None:
    run_id, artifact_id = _run_with_file(people)
    token, key_id = _api_key(people)
    [file] = _mcp_get_run_response(token, run_id).json()["result"]["structuredContent"]["files"]
    valid = _file_token(file["download_url"])
    version, body, signature = valid.split(".")
    flipped = signature[:-1] + ("A" if signature[-1] != "A" else "B")
    other_body = base64.urlsafe_b64encode(b'{"run":"x"}').decode().rstrip("=")
    expired = issue_file_token(
        SECRET,
        run_id=run_id,
        artifact_id=artifact_id,
        key_id=key_id,
        subject=people.owner,
        ttl_seconds=60,
        now=time.time() - 120,
    )
    other_secret = issue_file_token(
        "another-synthetic-secret-6484-0123456789",
        run_id=run_id,
        artifact_id=artifact_id,
        key_id=key_id,
        subject=people.owner,
        ttl_seconds=900,
    )
    assert expired is not None and other_secret is not None

    assert _fetch(valid).status_code == 200
    response = _fetch(expired[0])
    assert (response.status_code, response.json()["error_messages"]) == (
        403,
        [FILE_URL_EXPIRED_MESSAGE],
    )
    for tampered in (
        f"{version}.{body}.{flipped}",
        f"{version}.{other_body}.{signature}",
        f"x1.{body}.{signature}",
        f"{body}.{signature}",
        other_secret[0],
        "not-a-token",
        # 誰でも送れる query。ASCII でない値も 500 にせず無効として扱う。
        f"{version}.あ.{signature}",
        f"{version}.{body}.署名",
    ):
        response = _fetch(tampered)
        assert response.status_code == 404, tampered
        assert not _leaks(response.text)


def test_signed_url_is_bound_to_its_run_artifact_and_key(people: People) -> None:
    run_id, artifact_id = _run_with_file(people)
    second_run, second_artifact = _run_with_file(people)
    token, key_id = _api_key(people)
    _, other_key = _api_key(people, "other")
    _, admin_key = _api_key(people, "system_admin")
    answer = next(
        item for item in runtime_repository.get_run(run_id).artifacts if item.kind == "answer"
    )

    def fetch(**changes: str) -> int:
        claims = {
            "run_id": run_id,
            "artifact_id": artifact_id,
            "key_id": key_id,
            "subject": people.owner,
            **changes,
        }
        issued = issue_file_token(
            SECRET,
            run_id=claims["run_id"],
            artifact_id=claims["artifact_id"],
            key_id=claims["key_id"],
            subject=claims["subject"],
            ttl_seconds=900,
        )
        assert issued is not None
        return int(_fetch(issued[0]).status_code)

    assert fetch() == 200
    # 別の Run の成果物・Run に無い成果物・ファイルでない成果物は取れない。
    assert fetch(artifact_id=second_artifact) == 404
    assert fetch(run_id=second_run) == 404
    assert fetch(artifact_id=answer.id) == 404
    assert fetch(artifact_id="artifact_missing") == 404
    assert fetch(run_id="run_missing") == 404
    # 別のキー: 持ち主がトークンの利用者と違う・Run を読めない利用者のキーは取れない。
    assert fetch(key_id=other_key) == 404
    assert fetch(key_id=other_key, subject="other-user") == 404
    assert fetch(key_id="0123456789abcdef") == 404
    # system_admin のキーは画面と同じく他の利用者の Run を読める（#3244）が、トークンの利用者は
    # キーの持ち主でなければならない。
    assert fetch(key_id=admin_key) == 404
    assert _fetch_run_file(people, run_id, "system_admin").status_code == 200
    # 2 つ目の Run の正しいトークンは取れる（Run ごとに別のトークン）。
    assert fetch(run_id=second_run, artifact_id=second_artifact) == 200


def _fetch_run_file(people: People, run_id: str, login_name: str) -> Any:
    token, _ = _api_key(people, login_name)
    output = _mcp_get_run_response(token, run_id).json()["result"]["structuredContent"]
    [file] = output["files"]
    return client.get(file["download_url"])


def test_signed_url_follows_the_current_state_of_the_key(people: People) -> None:
    run_id, _ = _run_with_file(people)
    token, key_id = _api_key(people)
    [file] = _mcp_get_run_response(token, run_id).json()["result"]["structuredContent"]["files"]
    assert client.get(file["download_url"]).status_code == 200

    deleted = client.delete(
        f"/api/account/api-keys/{key_id}", headers=login(people.logins["owner"])
    )

    # 削除したキーが発行した URL は、期限の内でも取れない（存在を漏らさず 404）。
    assert deleted.status_code in {200, 204}, deleted.text
    assert client.get(file["download_url"]).status_code == 404


def test_signed_url_respects_the_agent_scope_and_products_of_the_key(people: People) -> None:
    run_id, artifact_id = _run_with_file(people)
    _, out_of_scope = _api_key(people, scopes={"agent": ["another-agent"]})
    _, rag_only = _api_key(people, products=["rag"])

    def fetch(key_id: str) -> int:
        issued = issue_file_token(
            SECRET,
            run_id=run_id,
            artifact_id=artifact_id,
            key_id=key_id,
            subject=people.owner,
            ttl_seconds=900,
        )
        assert issued is not None
        return int(_fetch(issued[0]).status_code)

    # キーの業務 Agent の範囲の外の Run・agent を使えないキーは取れない。
    assert fetch(out_of_scope) == 404
    assert fetch(rag_only) == 404


def test_signed_url_counts_toward_the_call_limit_of_the_key(
    people: People, monkeypatch: MonkeyPatch
) -> None:
    """ファイルの取得もキーの呼び出しの回数に数え、上限は 429 と Retry-After で返す（#6484）。"""
    run_id, artifact_id = _run_with_file(people)
    _, key_id = _api_key(people)
    issued = issue_file_token(
        SECRET,
        run_id=run_id,
        artifact_id=artifact_id,
        key_id=key_id,
        subject=people.owner,
        ttl_seconds=900,
    )
    assert issued is not None
    monkeypatch.setattr(get_settings(), "app_api_key_calls_per_minute", 1)

    first, second = _fetch(issued[0]), _fetch(issued[0])

    assert first.status_code == 200
    assert second.status_code == 429
    assert int(second.headers["retry-after"]) > 0


def test_signed_url_needs_the_permission_to_read_runs(people: People) -> None:
    """Run を読む権限（`agent_get_run` と同じ）を持たない持ち主のキーでは取れない（#6484）。

    URL を出した後にロールを外された利用者も、期限の内に取り続けられない。
    """
    run_id, artifact_id = _run_with_file(people, people.no_permission)
    _, key_id = _api_key(people, "no_permission")
    issued = issue_file_token(
        SECRET,
        run_id=run_id,
        artifact_id=artifact_id,
        key_id=key_id,
        subject=people.no_permission,
        ttl_seconds=900,
    )
    assert issued is not None

    response = _fetch(issued[0])

    assert response.status_code == 404
    assert not _leaks(response.text)


def test_mcp_run_result_without_files_has_an_empty_list(people: People) -> None:
    run_id = _running_run(runtime_repository, agent_id=people.agent_id, user=people.owner)

    output = run_output(runtime_repository.get_run(run_id))

    assert output.files == []
    assert FILES_DOWNLOAD_MESSAGE not in output.message


# ---- 完了した Run だけに渡す（#5950） -------------------------------------------------------

NOT_DELIVERED = "回答が完成してからダウンロードできます。"
UNFINISHED = [
    RunStatus.QUEUED,
    RunStatus.RUNNING,
    RunStatus.WAITING_APPROVAL,
    RunStatus.WAITING_CONFIRMATION,
    RunStatus.FAILED,
    RunStatus.CANCELLED,
]


def _set_status(run_id: str, status: RunStatus) -> None:
    repository: Any = runtime_repository
    with repository._lock:
        run = repository._runs[run_id]
        run.status = status
        repository._mark_run_changed(run)


def _run_with_unfinished_file(people: People, status: RunStatus) -> tuple[str, str]:
    """実行中に保存したファイルを持ち、状態が ``status`` の持ち主の Run。"""
    run_id = _running_run(runtime_repository, agent_id=people.agent_id, user=people.owner)
    artifact = runtime_repository.save_file_artifact(
        run_id, file_name="集計 表", mime_type=XLSX, data=DATA
    )
    _set_status(run_id, status)
    return run_id, artifact.id


def _mcp_get_run(people: People, run_id: str) -> dict[str, Any]:
    created = client.post(
        "/api/account/api-keys",
        json={"name": "外部のクライアント", "products": ["agent"]},
        headers=login(people.logins["owner"]),
    )
    assert created.status_code == 200, created.text
    response = client.post(
        "/api/mcp",
        json={
            "jsonrpc": "2.0",
            "id": 1,
            "method": "tools/call",
            "params": {"name": "agent_get_run", "arguments": {"run_id": run_id, "wait_seconds": 0}},
        },
        headers={"authorization": f"Bearer {created.json()['data']['token']}"},
    )
    assert response.status_code == 200, response.text
    result = response.json()["result"]
    assert result.get("isError") is not True, response.text
    output: dict[str, Any] = result["structuredContent"]
    return output


def _delivered_files(people: People, run_id: str, artifact_id: str) -> dict[str, Any]:
    """外へ返す経路ごとの、ファイルの成果物の見え方。"""
    headers = login(people.logins["owner"])
    thread_id = runtime_repository.get_run(run_id).thread_id

    def files(artifacts: list[dict[str, Any]]) -> list[str]:
        return [item["id"] for item in artifacts if item["kind"] == FILE_ARTIFACT_KIND]

    detail = client.get(f"/api/runs/{run_id}", headers=headers)
    thread = client.get(f"/api/threads/{thread_id}", headers=headers)
    listed = client.get(f"/api/runs/{run_id}/artifacts", headers=headers)
    for response in (detail, thread, listed):
        assert response.status_code == 200, response.text
    [thread_run] = [item for item in thread.json()["data"]["runs"] if item["id"] == run_id]
    one = client.get(f"/api/runs/{run_id}/artifacts/{artifact_id}", headers=headers)
    download = client.get(f"/api/runs/{run_id}/artifacts/{artifact_id}/download", headers=headers)
    return {
        "detail": files(detail.json()["data"]["artifacts"]),
        "thread": files(thread_run["artifacts"]),
        "listed": files(listed.json()["data"]["artifacts"]),
        "one": one,
        "download": download,
        "mcp": run_output(runtime_repository.get_run(run_id)),
    }


@pytest.mark.parametrize("status", UNFINISHED, ids=[item.value for item in UNFINISHED])
def test_files_of_unfinished_runs_are_not_delivered(people: People, status: RunStatus) -> None:
    run_id, artifact_id = _run_with_unfinished_file(people, status)

    seen = _delivered_files(people, run_id, artifact_id)

    # 画面の Run・会話・成果物の一覧に出さず、1 件・ダウンロードは 409（中身を返さない）。
    assert (seen["detail"], seen["thread"], seen["listed"]) == ([], [], [])
    for response in (seen["one"], seen["download"]):
        assert response.status_code == 409, response.text
        assert response.json()["error_messages"] == [NOT_DELIVERED]
        assert not _leaks(response.text)
    # MCP の応答にもファイルを出さず、受け取り方の案内も付けない。
    assert seen["mcp"].files == []
    assert FILES_DOWNLOAD_MESSAGE not in seen["mcp"].message
    # 渡さないだけで、保存したファイルと Run の記録は消さない（監査に残す）。
    assert [item.id for item in runtime_repository.get_run(run_id).artifacts] == [artifact_id]
    assert runtime_repository.read_artifact_file(run_id, artifact_id).data == DATA
    audit = client.get(f"/api/runs/{run_id}/audit", headers=login(people.logins["owner"]))
    assert audit.status_code == 200, audit.text


def test_files_are_delivered_once_the_run_completes(people: People) -> None:
    run_id, artifact_id = _run_with_unfinished_file(people, RunStatus.RUNNING)
    running = _delivered_files(people, run_id, artifact_id)
    assert running["detail"] == [] and running["download"].status_code == 409
    assert _mcp_get_run(people, run_id)["files"] == []

    _set_status(run_id, RunStatus.COMPLETED)
    completed = _delivered_files(people, run_id, artifact_id)

    assert (completed["detail"], completed["thread"], completed["listed"]) == (
        [artifact_id],
        [artifact_id],
        [artifact_id],
    )
    assert completed["one"].status_code == 200, completed["one"].text
    assert completed["download"].status_code == 200
    assert completed["download"].content == DATA
    assert [item.file_name for item in completed["mcp"].files] == ["集計 表.xlsx"]
    [file] = _mcp_get_run(people, run_id)["files"]
    assert (file["file_name"], file["size_bytes"]) == ("集計 表.xlsx", len(DATA))


def test_signed_url_does_not_deliver_files_of_an_unfinished_run(people: People) -> None:
    run_id, artifact_id = _run_with_unfinished_file(people, RunStatus.RUNNING)
    _, key_id = _api_key(people)
    issued = issue_file_token(
        SECRET,
        run_id=run_id,
        artifact_id=artifact_id,
        key_id=key_id,
        subject=people.owner,
        ttl_seconds=900,
    )
    assert issued is not None

    # 画面と同じく、完了した Run のファイルだけを渡す（#5950）。
    assert _mcp_get_run(people, run_id)["files"] == []
    assert _fetch(issued[0]).status_code == 404
    _set_status(run_id, RunStatus.COMPLETED)
    assert _fetch(issued[0]).content == DATA


def test_cancel_response_does_not_deliver_the_files(people: People) -> None:
    run_id, _ = _run_with_unfinished_file(people, RunStatus.RUNNING)

    response = client.post(f"/api/runs/{run_id}/cancel", headers=login(people.logins["owner"]))

    assert response.status_code == 200, response.text
    data = response.json()["data"]
    assert data["status"] == RunStatus.CANCELLED
    assert [item for item in data["artifacts"] if item["kind"] == FILE_ARTIFACT_KIND] == []


def test_other_artifacts_of_unfinished_runs_are_still_returned(people: People) -> None:
    run_id, _ = _run_with_unfinished_file(people, RunStatus.RUNNING)
    repository: Any = runtime_repository
    with repository._lock:
        table = Artifact(name="表", kind="structured_table", content={"rows": []})
        repository._runs[run_id].artifacts.append(table)
        repository._mark_run_changed(repository._runs[run_id])
    headers = login(people.logins["owner"])

    detail = client.get(f"/api/runs/{run_id}", headers=headers).json()["data"]
    one = client.get(f"/api/runs/{run_id}/artifacts/{table.id}", headers=headers)

    # 判定はファイルの成果物だけ（実行中の表の結果などは今までどおり返す）。
    assert [item["kind"] for item in detail["artifacts"]] == ["structured_table"]
    assert one.status_code == 200, one.text


# ---- Oracle（偽の表）-----------------------------------------------------------------------


def _oracle_run(table: CheckpointTable) -> tuple[AgentRuntimeOracleCheckpointRepository, str]:
    repository = AgentRuntimeOracleCheckpointRepository(connect_factory=table.connect)
    run = repository.create_builtin_run(RunCreateRequest(goal="合成の質問", agent_id="default"))
    assert repository.begin_builtin_run(run.id) is not None
    return repository, run.id


def test_oracle_stores_the_content_outside_the_run_row() -> None:
    table = CheckpointTable()
    repository, run_id = _oracle_run(table)

    artifact = repository.save_file_artifact(run_id, file_name="a", mime_type=DOCX, data=DATA)

    assert table.files == {("default", run_id, artifact.id): DATA}
    assert repository._artifact_files == {}
    # Run の行（ENTITY_JSON）には参照とメタデータだけ。
    row = table.entities[("default", "run", run_id)]
    assert row.text is not None and artifact.id in row.text
    assert not _leaks(row.text)
    # 別のプロセス（同じ保存先を読み込んだ repository）からも読める。
    other = AgentRuntimeOracleCheckpointRepository(connect_factory=table.connect)
    assert other.read_artifact_file(run_id, artifact.id).data == DATA


def test_oracle_deletes_the_files_with_the_run_row() -> None:
    table = CheckpointTable()
    repository, run_id = _oracle_run(table)
    _, kept_run_id = _oracle_run(table)
    repository.save_file_artifact(run_id, file_name="a", mime_type=XLSX, data=DATA)
    kept = AgentRuntimeOracleCheckpointRepository(connect_factory=table.connect)
    kept_artifact = kept.save_file_artifact(kept_run_id, file_name="b", mime_type=XLSX, data=DATA)

    # Run の行を消す書き込み（削除の印）は、同じ書き込みでその Run のファイルも消す。
    with table.connect() as connection, connection.cursor() as cursor:
        write_entities(cursor, "default", {(RUN, run_id): None}, version=table.version() + 1)

    assert table.files == {("default", kept_run_id, kept_artifact.id): DATA}


def test_oracle_refused_run_drops_its_files() -> None:
    """拒答に置き換える Run は、ファイルの成果物と中身（表の行）を消す（#5912）。"""
    table = CheckpointTable()
    repository, run_id = _oracle_run(table)
    _, kept_run_id = _oracle_run(table)
    artifact = repository.save_file_artifact(run_id, file_name="a", mime_type=XLSX, data=DATA)
    kept = AgentRuntimeOracleCheckpointRepository(connect_factory=table.connect)
    kept_artifact = kept.save_file_artifact(kept_run_id, file_name="b", mime_type=XLSX, data=DATA)

    repository.record_tool_grounding(run_id, "refused", "合成の回答")

    # ほかの Run のファイルは残る。
    assert table.files == {("default", kept_run_id, kept_artifact.id): DATA}
    # 別のプロセス（同じ保存先を読み込んだ repository）からも、成果物・中身のどちらも読めない。
    other = AgentRuntimeOracleCheckpointRepository(connect_factory=table.connect)
    assert [item for item in other.list_artifacts(run_id) if item.kind == FILE_ARTIFACT_KIND] == []
    with pytest.raises(KeyError):
        other.read_artifact_file(run_id, artifact.id)


def test_oracle_without_the_table_fails_the_save_and_keeps_run_deletes_working() -> None:
    table = CheckpointTable(files_table=False)
    repository, run_id = _oracle_run(table)

    with pytest.raises(ArtifactFileError) as error:
        repository.save_file_artifact(run_id, file_name="a", mime_type=XLSX, data=DATA)

    assert error.value.code == "artifact.file_store_failed"
    assert "システムテーブル" in str(error.value)
    assert repository.get_run(run_id).artifacts == []
    # 表を作る前（migration 018 の前）でも、Run の行の削除は止めない。
    with table.connect() as connection, connection.cursor() as cursor:
        write_entities(cursor, "default", {(RUN, run_id): None}, version=table.version() + 1)
    assert table.entities[("default", "run", run_id)].text is None


def test_store_sql_uses_the_managed_table() -> None:
    from app.system_schema import MANAGED_TABLES

    assert artifact_file_store.ARTIFACT_FILE_TABLE in MANAGED_TABLES
