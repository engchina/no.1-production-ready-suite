"""Agent の会話と回答の Word・Excel の書き出し（#7302）。"""

from __future__ import annotations

from importlib import import_module
from io import BytesIO
from typing import Any
from urllib.parse import unquote

import pytest
import test_admin_operates_others
import test_evidence_read_authz
from docx import Document
from mcp_support import FakeProductMcp
from pr_system_settings.chat_attachments import AttachmentNotice
from security_support import client, login
from test_admin_operates_others import People
from test_evidence_read_authz import HIDDEN, READABLE

from app.features.agent.chat_export import thread_export
from app.features.agent.confirmation import (
    ConfirmationAnswer,
    ConfirmationItem,
    ConfirmationRequest,
)
from app.features.agent.runtime import (
    Artifact,
    RunState,
    RunStatus,
    RunView,
    RunViewer,
)
from app.security.audit_events import AUDIT_EVENTS

# ほかのテストの fixture を使う（`people` は、名前の同じ 2 つを別の名前で使う）。
people = test_admin_operates_others.people
evidence_people = test_evidence_read_authz.people
rag = test_evidence_read_authz.rag


def _rows(response: Any) -> list[dict[str, Any]]:
    assert response.status_code == 200, response.text
    sheet: Any = import_module("openpyxl").load_workbook(BytesIO(response.content)).active
    header, *rows = [list(row) for row in sheet.iter_rows(values_only=True)]
    return [dict(zip(header, row, strict=True)) for row in rows]


def _get(path: str, headers: dict[str, str], **params: str) -> Any:
    return client.get(path, params={"format": "xlsx", **params}, headers=headers)


def test_only_the_owner_exports_the_branch_on_the_screen(people: People) -> None:
    alice, bob = login(people.alice_login), login(people.bob_login)
    admin = login(people.admin_login)

    def send(goal: str, **body: Any) -> dict[str, Any]:
        response = client.post(
            "/api/runs", json={"goal": goal, "agent_id": people.agent_id, **body}, headers=alice
        )
        data: dict[str, Any] = response.json()["data"]
        return data

    first = send("質問 1")
    thread_id = first["thread_id"]
    second = send("=質問 2", thread_id=thread_id)
    send("質問 2 の直し", thread_id=thread_id, parent_run_id=first["id"])
    path = f"/api/threads/{thread_id}"

    # 別の分岐は入れない。画面に出ている最後の往復までを書き出す。
    exported = _get(f"{path}/export", alice, run_id=second["id"])
    rows = _rows(exported)
    assert [row["質問"] for row in rows] == ["質問 1", "=質問 2"]
    assert rows[1]["回答"].startswith("回答: =質問 2") and rows[1]["回答日時"]
    name = exported.headers["content-disposition"].split("filename*=UTF-8''")[1]
    assert unquote(name) == "質問 1.xlsx"
    assert len(_rows(_get(f"{path}/export", alice, run_id=first["id"]))) == 1

    answer = client.get(
        f"{path}/runs/{second['id']}/export", params={"format": "docx"}, headers=alice
    )
    texts = [item.text for item in Document(BytesIO(answer.content)).paragraphs]
    assert "=質問 2" in texts and "質問 1" not in texts[1:]

    # 他の利用者の会話は system_admin でも 404（D-3244。閲覧はできる）。
    assert client.get(path, headers=admin).status_code == 200
    for route in ("export", f"runs/{second['id']}/export"):
        for headers in (bob, admin):
            assert _get(f"{path}/{route}", headers).status_code == 404
    assert _get(f"{path}/export", alice, run_id="none").status_code == 404
    assert _get(f"{path}/runs/none/export", alice).status_code == 404
    # 削除した会話は、持ち主でも 404（D-7300）。
    assert client.delete(path, headers=alice).status_code == 200
    for route in ("export", f"runs/{second['id']}/export"):
        assert _get(f"{path}/{route}", alice).status_code == 404


def test_evidence_marks_become_source_numbers(
    evidence_people: test_evidence_read_authz.People, rag: FakeProductMcp
) -> None:
    run = test_evidence_read_authz._seed_evidence_run(evidence_people)
    text = f"一つ目【{READABLE}:c1】。\n二つ目【{HIDDEN}:c1】。\n{HIDDEN}.pdf p.1"
    run.artifacts[0].content["text"] = text
    evidence = run.artifacts[2].content
    evidence["markers"] = [
        {"text": f"【{item}:c1】", "chunk_ids": [f"{item}:c1"]} for item in (READABLE, HIDDEN)
    ]
    evidence["passages"] = [{"text": f"{HIDDEN}.pdf p.1", "chunk_ids": [f"{HIDDEN}:c1"]}]
    evidence["citation_lines"] = [f"{HIDDEN}.pdf p.1"]
    headers = test_evidence_read_authz._headers(evidence_people, "owner")
    path = f"/api/threads/{run.thread_id}/export"

    [row] = _rows(_get(path, headers))
    assert row["回答"].startswith("一つ目[1]。\n二つ目[2]。")
    assert row["参照元"] == f"[1] {READABLE}.pdf p.1\n[2] {HIDDEN}.pdf p.1"

    # 今の権限では見られない資料は、名前も場所も書かない（数だけ）。
    rag.unreadable_documents = {HIDDEN}
    response = _get(path, headers)
    [row] = _rows(response)
    assert row["回答"].startswith("一つ目[1]。\n二つ目。")
    assert row["参照元"] == f"[1] {READABLE}.pdf p.1\n権限の無い根拠 1 件"
    assert not any(f"{HIDDEN}.pdf" in str(value) for value in row.values())


def test_line_without_saved_evidence_is_kept_unless_it_names_a_hidden_source(
    evidence_people: test_evidence_read_authz.People, rag: FakeProductMcp
) -> None:
    """根拠を保存していない行は残し、見られない資料の名前を書く行だけを除く（#7758）。"""
    run = test_evidence_read_authz._seed_evidence_run(evidence_people)
    kept, hidden = f"根拠：{READABLE}.pdf p.9", f"根拠：{HIDDEN}.pdf p.9"
    run.artifacts[0].content["text"] = f"一。\n{kept}\n二。\n{hidden}"
    evidence = run.artifacts[2].content
    evidence["passages"] = [{"text": kept}, {"text": hidden}]
    evidence["citation_lines"] = [kept, hidden]
    headers = test_evidence_read_authz._headers(evidence_people, "owner")
    path = f"/api/threads/{run.thread_id}/export"
    assert _rows(_get(path, headers))[0]["回答"] == f"一。\n{kept}\n二。\n{hidden}"
    rag.unreadable_documents = {HIDDEN}
    assert _rows(_get(path, headers))[0]["回答"] == f"一。\n{kept}\n二。"


def test_uncited_sources_do_not_replace_a_hidden_citation(
    evidence_people: test_evidence_read_authz.People, rag: FakeProductMcp
) -> None:
    """引用した根拠だけが見られないとき、引用していない資料を参照元にしない（件数だけ）。"""
    run = test_evidence_read_authz._seed_evidence_run(evidence_people)
    run.artifacts[2].content["items"][0]["cited"] = False
    rag.unreadable_documents = {HIDDEN}
    headers = test_evidence_read_authz._headers(evidence_people, "owner")
    [row] = _rows(_get(f"/api/threads/{run.thread_id}/export", headers))
    assert row["参照元"] == "権限の無い根拠 1 件"


def test_uncited_evidence_is_not_a_source(
    evidence_people: test_evidence_read_authz.People, rag: FakeProductMcp
) -> None:
    """どの資料も引用していない回答は、検索で渡しただけの資料を参照元にしない。"""
    run = test_evidence_read_authz._seed_evidence_run(evidence_people)
    for item in run.artifacts[2].content["items"]:
        item["cited"] = False
    headers = test_evidence_read_authz._headers(evidence_people, "owner")
    path = f"/api/threads/{run.thread_id}/export"
    [row] = _rows(_get(path, headers))
    assert row["回答"] == "合成の回答" and not row.get("参照元")

    # RAG の回答の、まとまりだけを引用した資料には印が無い。本文の出典の行に名前があれば参照元。
    run.artifacts[0].content["text"] = (
        f"・合成の事項。\n根拠：{READABLE}.pdf p.1\n\n{HIDDEN}.pdf には記載がありません。"
    )
    # どの箇所かは決まっていないので、場所は書かない。名前の一部が重なる別の資料は入れない。
    items = run.artifacts[2].content["items"]
    items += [
        {**items[0], "chunk_id": "p7", "locator": {"page_start": 7}},
        {**items[0], "chunk_id": "x", "file_name": f"{READABLE[1:]}.pdf"},
        {**items[0], "chunk_id": "y", "file_name": f"長い名前の{READABLE}.pdf"},
    ]
    run.artifacts[0].content["text"] += f"\n\n根拠：長い名前の{READABLE}.pdf p.2"
    [row] = _rows(_get(path, headers))
    assert row["参照元"] == f"{READABLE}.pdf\n長い名前の{READABLE}.pdf"


def test_runs_without_saved_evidence_have_no_sources(
    evidence_people: test_evidence_read_authz.People, rag: FakeProductMcp
) -> None:
    """根拠の成果物が無い Run（停止・失敗など）は、画面と同じく参照元を出さない。"""
    run = test_evidence_read_authz._seed_evidence_run(evidence_people)
    del run.artifacts[2]
    headers = test_evidence_read_authz._headers(evidence_people, "owner")
    [row] = _rows(_get(f"/api/threads/{run.thread_id}/export", headers))
    assert row["回答"] == "合成の回答" and not row.get("参照元")


@pytest.mark.parametrize(
    ("text", "expected"),
    [
        ("\n## 回答 ##\n\n本文\n\n## 回答\n続き", "本文\n\n## 回答\n続き"),
        ("**回答**：\n本文", "本文"),
        ("【回答】\n本文", "本文"),
        ("## 回答の要約\n本文", "## 回答の要約\n本文"),
        ("回答は次のとおりです。", "回答は次のとおりです。"),
    ],
)
def test_the_frame_heading_is_not_repeated(text: str, expected: str) -> None:
    """本文の先頭の「回答」の見出しは、書き出しの見出しと重なるので除く（#4061）。"""
    run = _view(
        status=RunStatus.COMPLETED,
        artifacts=[Artifact(name="回答", kind="answer", content={"text": text})],
    )
    [turn] = thread_export("会話", [run], single=False).turns
    assert turn.answers[0].text == expected


def test_warnings_on_the_screen_are_exported() -> None:
    run = _view(
        status=RunStatus.COMPLETED,
        attachment_notices=[
            AttachmentNotice(attachment_id="f", file_name="表.csv", code="partial")
        ],
        metadata={"tool_grounding": {"output_retry": True}},
    )
    [turn] = thread_export("会話", [run], single=False).turns
    assert [text.split("\n")[0] for text in turn.answers[0].warnings] == [
        "添付ファイルの一部を使っていません",
        "この回答では出力の項目が記録されませんでした。"
        "質問を具体的にして、もう一度試してください。",
    ]


def _view(**values: Any) -> RunView:
    run = RunState(id="run-1", goal="質問", agent_id="agent", **values)
    return RunView.of(run, RunViewer())


def test_status_confirmations_and_files() -> None:
    confirmation = ConfirmationRequest(
        source="agent",
        status="answered",
        items=[ConfirmationItem(id="i1", prompt="年度は")],
        answers=[ConfirmationAnswer(item_id="i1", other_text="2026 年度")],
    )
    artifacts = [
        Artifact(name="回答", kind="answer", content={"text": "途中", "notice": "注意"}),
        Artifact(name="f", kind="file", content={"file_name": "表.xlsx"}),
    ]

    def answer(status: RunStatus) -> Any:
        run = _view(status=status, artifacts=artifacts, confirmations=[confirmation])
        [turn] = thread_export("会話", [run], single=False).turns
        assert turn.confirmations == [("年度は", "2026 年度")]
        return turn.answers[0]

    completed = answer(RunStatus.COMPLETED)
    assert (completed.note, completed.notice, completed.files) == ("", "注意", ["表.xlsx"])
    # 停止・失敗は、途中までの回答と理由の文。渡さないファイルの名前は書かない。
    cancelled = answer(RunStatus.CANCELLED)
    assert (cancelled.text, cancelled.notice, cancelled.files) == ("途中", "", [])
    assert "停止" in cancelled.note and answer(RunStatus.FAILED).note
    assert "作成しています" in answer(RunStatus.RUNNING).note


def test_exports_are_audited() -> None:
    names = {
        path: getattr(AUDIT_EVENTS[("GET", path)], "operation", "")
        for path in ("/threads/{thread_id}/export", "/threads/{thread_id}/runs/{run_id}/export")
    }
    assert list(names.values()) == ["会話をダウンロード", "回答をダウンロード"]
