"""会話の共有（D-7303）: 共有された人に見える中身と、会話・Run のほかの API が閉じたままであること。

相手の候補・上限・取り消しの共通の規則は platform の `test_chat_sharing.py` で確かめる。
"""

from __future__ import annotations

import json
from collections.abc import Iterator
from contextlib import suppress
from typing import Any

import pytest
import test_evidence_read_authz as evidence_tests
from mcp_support import FakeProductMcp, McpToolError
from pr_system_settings.chat_sharing.masking import SourceNames
from pr_system_settings.chat_sharing.service import SHARED_FAILED_ANSWER, SHARED_STOPPED_ANSWER
from security_support import ProductionAuth, client, enable_production_auth, login
from test_evidence_read_authz import HIDDEN, HIDDEN_TEXT, READABLE, _evidence

from app.features.agent.answer_passage_vocabulary import vocabulary
from app.features.agent.confirmation import (
    WITHDRAWN_METADATA_KEY,
    ConfirmationItem,
    ConfirmationRequest,
)
from app.features.agent.runtime import (
    AgentProfile,
    Artifact,
    RunEvent,
    RunEventType,
    RunState,
    RunStatus,
    RunStep,
    StepStatus,
    runtime_repository,
)
from app.features.agent.section_coverage import UNREAD_SECTIONS_HEADING
from app.features.agent.shared_chat import SharedThreadView, shared_run
from app.features.agent.tools import ToolCall, ToolResult
from app.security.permissions import CHAT_SHARE, MENU_CHAT, MENU_HISTORY, RUNS_VIEW
from app.security.service import set_security_service

rag = evidence_tests.rag
AGENT = "agent7303"
THREAD = f"thread_{7303:032x}"
UNREAD_TITLES = [UNREAD_SECTIONS_HEADING, *vocabulary()["unread_section_titles"]]


class _World:
    def __init__(self, auth: ProductionAuth, rag: FakeProductMcp) -> None:
        self.auth, self.rag = auth, rag
        self.repository: Any = runtime_repository
        runtime_repository.create_agent(
            AgentProfile(id=AGENT, name="合成の Agent", instructions="答える。")
        )
        self.users: dict[str, Any] = {}
        self.headers: dict[str, dict[str, str]] = {}
        base = [MENU_CHAT, MENU_HISTORY]
        for name in ("owner", "viewer", "other"):
            permissions = [*base, CHAT_SHARE] if name == "owner" else base
            self.users[name] = auth.user_with_permissions(
                f"{name}-7303", permissions, agent_ids=[AGENT]
            )
        self.users["admin"] = auth.create_user("admin-7303", system_admin=True)
        for name, user in self.users.items():
            self.headers[name] = login(user.login_user_id)
        self.first = self.run("run-1", "最初の質問", answer="最初の回答")

    def run(self, run_id: str, goal: str, *, answer: str | None = None, **values: Any) -> RunState:
        owner = self.users["owner"].user_uuid
        run = RunState(
            **{
                "id": run_id,
                "goal": goal,
                "agent_id": AGENT,
                "runtime_id": "builtin",
                "status": RunStatus.COMPLETED,
                "created_by_user_uuid": owner,
                "thread_owner_user_uuid": owner,
                "thread_id": THREAD,
                "artifacts": []
                if answer is None
                else [Artifact(name="回答", kind="answer", content={"text": answer})],
                **values,
            }
        )
        with self.repository._lock:
            self.repository._runs[run_id] = run
        return run

    def call(self, user: str, method: str, path: str, **kwargs: Any) -> Any:
        return client.request(method, f"/api{path}", headers=self.headers[user], **kwargs)

    def share(self, turn_id: str = "run-1") -> Any:
        body = {"user_uuids": [self.users["viewer"].user_uuid], "turn_id": turn_id}
        return self.call("owner", "POST", f"/chat-shares/{THREAD}/users", json=body)

    def shared(self, user: str = "viewer") -> Any:
        return self.call(user, "GET", f"/shared-chats/{THREAD}")

    def data(self) -> dict[str, Any]:
        response = self.shared()
        assert response.status_code == 200, response.text
        return dict(response.json()["data"])


@pytest.fixture
def world(monkeypatch: pytest.MonkeyPatch, rag: FakeProductMcp) -> Iterator[_World]:
    auth = enable_production_auth(monkeypatch)
    world = _World(auth, rag)
    yield world
    set_security_service(None)
    with world.repository._lock:
        runs = world.repository._runs
        for run_id in [key for key, run in runs.items() if run.agent_id == AGENT]:
            runs.pop(run_id)
    with suppress(KeyError):
        runtime_repository.delete_agent(AGENT)


def _texts(data: dict[str, Any]) -> list[tuple[str, str]]:
    return [(run["goal"], run["artifacts"][0]["content"]["text"]) for run in data["runs"]]


def _rag_step(run_id: str, output: dict[str, Any], tool: str = "rag__rag_search") -> RunStep:
    return RunStep(
        run_id=run_id,
        status=StepStatus.COMPLETED,
        tool_call=ToolCall(name=tool, arguments={"query": "道具の引数"}),
        tool_result=ToolResult(name=tool, success=True, output=output),
    )


def test_shared_person_sees_only_the_branch_up_to_the_shared_time(world: _World) -> None:
    world.run("run-2", "やり直す前の質問", answer="別の分岐の回答", thread_parent_run_id="run-1")
    world.run(
        "run-3",
        "失敗する質問",
        status=RunStatus.FAILED,
        thread_parent_run_id="run-1",
        events=[RunEvent(run_id="run-3", type=RunEventType.RUNTIME_FAILED, message="内部の理由")],
    )
    world.run(
        "run-4",
        "止めた質問",
        status=RunStatus.CANCELLED,
        thread_parent_run_id="run-3",
        answer="途中",
    )
    assert world.shared().status_code == 404
    assert world.share("run-4").status_code == 200
    # 共有した後の質問と回答・名前は、「共有を更新」まで出ない。
    world.run("run-5", "後の質問", answer="後の回答", thread_parent_run_id="run-4")
    world.call("owner", "PATCH", f"/threads/{THREAD}", json={"title": "後で付けた名前"})
    data = world.data()
    assert _texts(data) == [
        ("最初の質問", "最初の回答"),
        ("失敗する質問", SHARED_FAILED_ANSWER),
        ("止めた質問", SHARED_STOPPED_ANSWER),
    ]
    assert (data["title"], data["owned"]) == ("最初の質問", False)
    body = world.shared().text
    for hidden in ("やり直す前", "別の分岐", "後の", "後で", "内部の理由", "途中"):
        assert hidden not in body, hidden

    turn = {"turn_id": "run-5"}
    assert (
        world.call("owner", "POST", f"/chat-shares/{THREAD}/refresh", json=turn).json()["data"][
            "has_updates"
        ]
        is False
    )
    data = world.data()
    assert data["title"] == "後で付けた名前" and _texts(data)[-1] == ("後の質問", "後の回答")


def test_shared_chat_closes_when_its_agent_is_deleted(world: _World) -> None:
    """業務 Agent を削除すると、本人は会話を読めるが、共有された人は開けない（D-7699）。"""
    assert world.share().status_code == 200
    assert world.shared().status_code == 200
    assert world.call("admin", "DELETE", f"/agents/{AGENT}").status_code == 200
    for name, status in (("owner", 200), ("viewer", 404), ("other", 404)):
        assert world.call(name, "GET", f"/threads/{THREAD}").status_code == status, name
    assert world.shared().status_code == 404


def test_shared_title_follows_the_thread_title_without_the_withdrawn_question(
    world: _World,
) -> None:
    """外した最初の質問は名前にも出さない。利用者が付けた名前は、外した後も残す（#7329）。"""
    world.first.metadata[WITHDRAWN_METADATA_KEY] = True
    world.run("run-2", "次の質問", answer="次の回答", thread_parent_run_id="run-1")
    assert world.share("run-2").status_code == 200
    assert world.data()["title"] == "次の質問"
    assert "最初の" not in world.shared().text
    world.call("owner", "PATCH", f"/threads/{THREAD}", json={"title": "合成の相談"})
    refreshed = world.call(
        "owner", "POST", f"/chat-shares/{THREAD}/refresh", json={"turn_id": "run-2"}
    )
    assert refreshed.status_code == 200
    assert world.data()["title"] == "合成の相談"


@pytest.mark.parametrize("status", ["running", "waiting_approval", "confirmation"])
def test_unfinished_turns_are_not_shared(world: _World, status: str) -> None:
    waiting = status == "confirmation"
    world.run(
        "run-2",
        "確認の途中の質問",
        answer="途中",
        status=RunStatus.COMPLETED if waiting else RunStatus(status),
        confirmations=[
            ConfirmationRequest(
                source="nl2sql", items=[ConfirmationItem(id="q1", prompt="どの期間ですか？")]
            )
        ]
        if waiting
        else [],
    )
    assert world.share("run-2").status_code == 200
    assert _texts(world.data()) == [("最初の質問", "最初の回答")]
    world.first.status = RunStatus.FAILED
    assert world.shared().status_code == 404
    refused = world.share("run-2")
    assert (refused.status_code, refused.json()["error_code"]) == (409, "CHAT_SHARE_NO_ANSWER")


def test_only_the_answer_and_readable_evidence_are_returned(world: _World) -> None:
    run = world.first
    run.steps = [_rag_step(run.id, {"evidence": [_evidence(READABLE), _evidence(HIDDEN)]})]
    text = f"本文。\n根拠：{READABLE}.pdf p.1\n根拠：{HIDDEN}.pdf p.1"
    attachment = {"document_id": "attachment:file-1", "chunk_id": "x", "file_name": "持ち主の添付"}
    run.artifacts = [
        Artifact(name="回答", kind="answer", content={"text": text, "internal": "内部の値"}),
        Artifact(name="表", kind="table", content={"rows": [["結果の行"]]}),
        Artifact(name="報告.docx", kind="file", content={"file_name": "報告.docx"}),
        Artifact(
            name="回答の根拠",
            kind="answer_evidence",
            content={
                "items": [_evidence(READABLE), _evidence(HIDDEN), attachment],
                "markers": [],
                "passages": [
                    {"text": f"根拠：{item}.pdf p.1", "chunk_ids": [f"{item}:c1"]}
                    for item in (READABLE, HIDDEN)
                ],
                "references": [{"quote": HIDDEN_TEXT, "chunk_ids": [f"{HIDDEN}:c1"]}],
                "citation_lines": [f"根拠：{item}.pdf p.1" for item in (READABLE, HIDDEN)],
                "internal": "内部の値",
            },
        ),
    ]
    run.metadata["file_scope"] = {"selected": [{"document_id": HIDDEN, "file_name": "範囲の資料"}]}
    world.share()
    world.rag.unreadable_documents = {HIDDEN}
    response = world.shared()
    [shared] = response.json()["data"]["runs"]
    assert shared["withheld_evidence_count"] == 2
    assert [item["kind"] for item in shared["artifacts"]] == ["answer", "answer_evidence"]
    assert shared["artifacts"][0]["content"]["text"] == f"本文。\n根拠：{READABLE}.pdf p.1"
    evidence = shared["artifacts"][1]["content"]
    assert [item["document_id"] for item in evidence["items"]] == [READABLE]
    assert (evidence["references"], len(evidence["passages"])) == ([], 1)
    for hidden in (HIDDEN, "添付", "内部の値", "結果の行", "報告", "道具の引数", "範囲の資料"):
        assert hidden not in response.text, hidden
    # 見る人として確かめる（持ち主の権限は借りない）。
    sub = world.rag.calls_of("rag_readable_documents")[-1]["claims"]["sub"]
    assert sub == world.users["viewer"].user_uuid

    # 原本も、見る人として RAG に作らせる。共有した範囲に無い Run は 404。
    query = f"document_id={READABLE}&chunk_id={READABLE}:c1"
    path = f"/shared-chats/{THREAD}/runs"
    opened = world.call("viewer", "GET", f"{path}/run-1/source-preview?{query}")
    assert world.rag.calls_of("rag_read_source")[-1]["claims"]["sub"] == sub, opened.text
    assert opened.headers["cache-control"] == "private, no-store"
    world.run("run-9", "後の質問", answer="後の回答")
    for user, run_id in (("viewer", "run-9"), ("other", "run-1")):
        response = world.call(user, "GET", f"{path}/{run_id}/source-preview?{query}")
        assert response.status_code == 404


def _with_evidence(world: _World) -> None:
    """最初の往復が、見られる資料と見られない資料を使った会話にする。"""
    world.first.artifacts.append(
        Artifact(
            name="回答の根拠",
            kind="answer_evidence",
            content={"items": [_evidence(READABLE), _evidence(HIDDEN)]},
        )
    )
    world.rag.unreadable_documents = {HIDDEN}


def test_names_in_a_later_answer_without_evidence_follow_the_reader(world: _World) -> None:
    # 続きの質問に道具を使わずに答えた往復は、根拠の記録なしで、前の往復の資料の名前を書く。
    _with_evidence(world)
    world.run(
        "run-2",
        "続きの質問",
        answer=f"{HIDDEN}.pdf のとおり。\n根拠：{HIDDEN}.pdf p.3\n根拠：{READABLE}.pdf p.3\n"
        "- 出典：記録の無い資料.pdf p.1",
        thread_parent_run_id="run-1",
    )
    world.share("run-2")
    shared = world.data()["runs"][-1]
    assert shared["withheld_evidence_count"] == 0
    assert shared["artifacts"][0]["content"]["text"] == "（権限の無い根拠） のとおり。"
    # 会話の資料を全部見られる人には残す（会話の根拠に無いファイルの行だけを除く）。
    world.rag.unreadable_documents = set()
    text = world.data()["runs"][-1]["artifacts"][0]["content"]["text"]
    assert text == (f"{HIDDEN}.pdf のとおり。\n根拠：{HIDDEN}.pdf p.3\n根拠：{READABLE}.pdf p.3")


@pytest.mark.parametrize("recorded", [False, True])
def test_table_rows_keep_their_values(world: _World, recorded: bool) -> None:
    """出典の列がある表も、行と値を残す。欠けた表を、完全な表と読ませない（グラフも同じ値で描ける）。"""
    _with_evidence(world)
    names = (f"{HIDDEN}.pdf", f"{READABLE}.pdf", "記録の無い資料.pdf")
    rows = [f"| {name} p.3 | {10 * index} |" for index, name in enumerate(names, start=1)]
    table = "\n".join(["<!-- chart:column -->", "| 資料 | 日数 |", "|---|---|"])
    evidence = {
        "items": [_evidence(HIDDEN)],
        "references": [{"quote": "合成の原文", "chunk_ids": [f"{HIDDEN}:c1"]}],
        "passages": [{"text": rows[0], "chunk_ids": [f"{HIDDEN}:c1"]}],
        "citation_lines": [rows[0]],
    }
    run = world.run(
        "run-2",
        "続きの質問",
        answer="\n".join([table, *rows]),
        thread_parent_run_id="run-1",
    )
    if recorded:
        run.artifacts.append(Artifact(name="回答の根拠", kind="answer_evidence", content=evidence))
    world.share("run-2")

    def shown() -> str:
        artifacts = world.data()["runs"][-1]["artifacts"]
        # 画面は出典の行を本文から外すので、表の行は入れない。
        assert all(not item["content"].get("citation_lines") for item in artifacts)
        return str(artifacts[0]["content"]["text"])

    unknown = "| （権限の無い根拠） | 30 |"
    # 一部だけ見られる人。
    assert shown() == "\n".join([table, "| （権限の無い根拠） p.3 | 10 |", rows[1], unknown])
    # 会話の資料を全部見られる人。
    world.rag.unreadable_documents = set()
    assert shown() == "\n".join([table, *rows[:2], unknown])


@pytest.mark.parametrize("everyone", [False, True])
def test_only_a_note_that_names_a_file_is_removed_from_a_sentence(
    world: _World, everyone: bool
) -> None:
    _with_evidence(world)
    kept = "売上は 120 件（参考：前年は 100 件）です。"
    answer = f"{kept}\n出典：記録の無い資料.xlsx（シート：一覧）"
    world.run("run-2", "続きの質問", answer=answer, thread_parent_run_id="run-1")
    world.share("run-2")
    if everyone:
        world.rag.unreadable_documents = set()
    assert world.data()["runs"][-1]["artifacts"][0]["content"]["text"] == kept


def test_a_source_line_with_a_place_note_is_removed_whole(world: _World) -> None:
    _with_evidence(world)
    line = "出典：見られない手引（章：2）"
    run = world.run(
        "run-2", "続きの質問", answer=f"5 件です。\n{line}", thread_parent_run_id="run-1"
    )
    evidence = {
        "items": [_evidence(HIDDEN)],
        "references": [{"quote": "合成の原文", "chunk_ids": [f"{HIDDEN}:c1"]}],
        "passages": [{"text": line, "chunk_ids": [f"{HIDDEN}:c1"]}],
        "citation_lines": [line],
    }
    run.artifacts.append(Artifact(name="回答の根拠", kind="answer_evidence", content=evidence))
    world.share("run-2")
    assert world.data()["runs"][-1]["artifacts"][0]["content"]["text"] == "5 件です。"


@pytest.mark.parametrize("heading", ["## 参考資料", "**出典**", "出典："])
def test_a_title_in_a_source_section_is_removed_with_its_note(world: _World, heading: str) -> None:
    """出典の節の行は、題も資料の名前なので行ごと除く。節の外と、節の中の文は、括弧だけを除く。"""
    _with_evidence(world)
    note = "（出典：記録の無い資料.pdf p.3）"
    answer = (
        f"- 申請の手順{note}\n\n{heading}\n- 見られない手引：申請の期限{note}\n"
        f"- 見られない手引（2024年版）{note}\n- 期限は 30 日です{note}。"
    )
    world.run("run-2", "続きの質問", answer=answer, thread_parent_run_id="run-1")
    world.share("run-2")
    text = world.data()["runs"][-1]["artifacts"][0]["content"]["text"]
    assert text == f"- 申請の手順\n\n{heading}\n- 期限は 30 日です。"


@pytest.mark.parametrize("heading", ["### 申請の手順", "**申請の手順**"])
def test_a_note_on_a_heading_does_not_make_a_source_section(world: _World, heading: str) -> None:
    _with_evidence(world)
    note = "（出典：記録の無い資料.pdf p.3）"
    answer = f"{heading}{note}\n- 回数：2 回{note}\n- 提出先：窓口{note}"
    world.run("run-2", "続きの質問", answer=answer, thread_parent_run_id="run-1")
    world.share("run-2")
    text = world.data()["runs"][-1]["artifacts"][0]["content"]["text"]
    assert text == f"{heading}\n- 回数：2 回\n- 提出先：窓口"


def test_a_source_after_a_sentence_is_removed_alone(world: _World) -> None:
    _with_evidence(world)
    answer = (
        "- 期限は 30 日です。（出典：記録の無い資料.pdf p.3）\n"
        "- 期間は 7 日です（出典：記録の無い資料(案).pdf p.3）。\n"
        "- 回数：2 回（出典：記録の無い資料.pdf p.1）\n"
        "- 第5条の期限は 9 日です（出典：記録の無い資料.tsv）。\n"
        "- 第5条の期限：9 日（出典：記録の無い資料．ｐｄｆの3ページ）\n"
        "- （出典：記録の無い資料.pdf p.1）\n"
        f"- 上限は 5 件です。（出典：{READABLE}.pdf p.1）"
    )
    world.run("run-2", "続きの質問", answer=answer, thread_parent_run_id="run-1")
    world.share("run-2")
    text = world.data()["runs"][-1]["artifacts"][0]["content"]["text"]
    kept = (
        "- 期限は 30 日です。\n- 期間は 7 日です。\n- 回数：2 回\n"
        "- 第5条の期限は 9 日です。\n- 第5条の期限：9 日\n- 上限は 5 件です。"
    )
    assert text == kept
    world.rag.unreadable_documents = set()
    text = world.data()["runs"][-1]["artifacts"][0]["content"]["text"]
    assert text == f"{kept}（出典：{READABLE}.pdf p.1）"


def test_lines_that_are_not_document_sources_stay(world: _World) -> None:
    # 資料の名前ではない出典の行は、会話の資料を全部見られる人（NL2SQL だけの会話など）には残す。
    text = "結論。\n\n## 参考\n\n- 前年同月：100 万円\n\n出典：受注の表"
    world.run("run-2", "続きの質問", answer=text, thread_parent_run_id="run-1")
    world.share("run-2")
    assert world.data()["runs"][-1]["artifacts"][0]["content"]["text"] == text
    _with_evidence(world)
    shown = world.data()["runs"][-1]["artifacts"][0]["content"]["text"]
    assert shown.rstrip() == "結論。\n\n## 参考"


def test_evidence_of_the_shown_sentences_is_kept(world: _World) -> None:
    # 段落の根拠は文ごとに付く。見られない資料の名前は、段落の根拠の側の文からも消す。
    texts = ("1 文目。", f"{HIDDEN}.pdf も参照する文。", "消えた文。")
    world.first.artifacts = [
        Artifact(name="回答", kind="answer", content={"text": "".join(texts[:2])}),
        Artifact(
            name="回答の根拠",
            kind="answer_evidence",
            content={
                "items": [_evidence(READABLE), _evidence(HIDDEN)],
                "passages": [
                    {"text": text, "chunk_ids": [f"{READABLE}:c1", f"{HIDDEN}:c1"]}
                    for text in texts
                ],
            },
        ),
    ]
    world.share()
    world.rag.unreadable_documents = {HIDDEN}
    response = world.shared()
    assert HIDDEN not in response.text
    [shared] = response.json()["data"]["runs"]
    assert shared["artifacts"][1]["content"]["passages"] == [
        {"text": text, "chunk_ids": [f"{READABLE}:c1"]}
        for text in ("1 文目。", "（権限の無い根拠） も参照する文。")
    ]


def test_lines_with_the_same_text_are_hidden_when_one_source_is_hidden(world: _World) -> None:
    """同じ文字の根拠の行が別の根拠を指すとき、1 つでも見られなければどれも出さない（#7758）。

    残る行の根拠は、本文に出る順のまま返す。
    """
    same, kept = "根拠：同じ名前.pdf p.1", "根拠：残る資料.pdf p.2"
    passages = [
        {"text": same, "chunk_ids": [f"{HIDDEN}:c1"], "unresolved_chunk_ids": []},
        {"text": kept, "chunk_ids": [f"{READABLE}:c1"], "unresolved_chunk_ids": []},
        {"text": same, "chunk_ids": [f"{READABLE}:c1"], "unresolved_chunk_ids": []},
        {
            "text": kept,
            "chunk_ids": [f"{READABLE}:c1"],
            "unresolved_chunk_ids": [f"{READABLE}:c1"],
        },
    ]
    text = f"一。\n{same}\n二。\n{kept}\n三。\n{same}\n四。\n{kept}"
    world.first.artifacts = [
        Artifact(name="回答", kind="answer", content={"text": text}),
        Artifact(
            name="回答の根拠",
            kind="answer_evidence",
            content={
                "items": [_evidence(READABLE), _evidence(HIDDEN)],
                "passages": passages,
                "citation_lines": [same, kept],
            },
        ),
    ]
    world.share()
    world.rag.unreadable_documents = {HIDDEN}
    [shared] = world.data()["runs"]
    answer, evidence = (item["content"] for item in shared["artifacts"])
    assert answer["text"] == f"一。\n二。\n{kept}\n三。\n四。\n{kept}"
    assert evidence["passages"] == [passages[1], passages[3]]
    assert evidence["citation_lines"] == [kept]


@pytest.mark.parametrize("unreadable", [set(), {HIDDEN}])
def test_line_without_saved_evidence_follows_the_unrecorded_source_rule(
    world: _World, unreadable: set[str]
) -> None:
    """根拠を保存していない行（`chunk_ids` なし）は、資料を全部見られる人にだけ残す（#7758）。"""
    line = f"根拠：{READABLE}.pdf p.9"
    world.first.artifacts = [
        Artifact(name="回答", kind="answer", content={"text": f"一。\n{line}"}),
        Artifact(
            name="回答の根拠",
            kind="answer_evidence",
            content={
                "items": [_evidence(READABLE), _evidence(HIDDEN)],
                "passages": [{"text": line}],
                "citation_lines": [line],
            },
        ),
    ]
    world.share()
    world.rag.unreadable_documents = unreadable
    [shared] = world.data()["runs"]
    answer, evidence = (item["content"] for item in shared["artifacts"])
    assert answer["text"] == ("一。" if unreadable else f"一。\n{line}")
    assert evidence["passages"] == ([] if unreadable else [{"text": line}])


@pytest.mark.parametrize("heading", UNREAD_TITLES)
def test_sections_that_list_unread_documents_are_not_shown(world: _World, heading: str) -> None:
    # RAG の回答をそのまま出した回答の節と、Agent が足す節（どちらも、資料と章節の名前を書く）。
    world.run(
        "run-2",
        "続きの質問",
        answer=f"要約。\n\n**{heading}**\n\n案内の文。\n- 「第2章」（読めない資料、p.3）: 理由",
        thread_parent_run_id="run-1",
    )
    world.share("run-2")
    assert world.data()["runs"][-1]["artifacts"][0]["content"]["text"] == "要約。"


def test_evidence_is_withheld_when_access_cannot_be_checked(world: _World) -> None:
    world.first.artifacts.append(
        Artifact(
            name="回答の根拠", kind="answer_evidence", content={"items": [_evidence(READABLE)]}
        )
    )
    world.share()
    world.rag.outputs["rag_readable_documents"] = McpToolError("unavailable", "失敗", status=503)
    world.rag.unreadable_documents = {READABLE}
    [shared] = world.data()["runs"]
    assert shared["withheld_evidence_count"] == 1
    assert READABLE not in json.dumps(shared, ensure_ascii=False)


@pytest.mark.parametrize(
    ("output", "status", "code"),
    [
        ({"registered": False}, 200, None),
        ({"registered": True}, 409, "CHAT_SHARE_PERSONAL_DOCUMENTS"),
        ({}, 503, "CHAT_SHARE_UNAVAILABLE"),
        (McpToolError("unavailable", "失敗", status=503), 503, "CHAT_SHARE_UNAVAILABLE"),
    ],
)
def test_conversation_that_may_contain_personal_documents_cannot_be_shared(
    world: _World, output: Any, status: int, code: str | None
) -> None:
    # 出していない分岐で RAG を使っていても確かめる。
    world.run("run-2", "別の分岐", answer="回答", steps=[_rag_step("run-2", {})])
    world.run("run-3", "今の分岐", answer="回答", thread_parent_run_id="run-1")
    world.rag.outputs["rag_personal_document_usage"] = output
    response = world.share("run-3")
    assert response.status_code == status, response.text
    assert response.json().get("error_code") == code
    [call] = world.rag.calls_of("rag_personal_document_usage")
    assert call["claims"]["sub"] == world.users["owner"].user_uuid


def test_conversation_without_rag_does_not_ask_rag(world: _World) -> None:
    world.first.steps = [_rag_step("run-1", {}, tool="nl2sql__nl2sql_query")]
    assert world.share().status_code == 200
    assert world.rag.calls_of("rag_personal_document_usage") == []


def test_it_disappears_when_revoked_deleted_or_access_is_lost(world: _World) -> None:
    viewer = world.users["viewer"]
    world.share()
    listed = world.call("viewer", "GET", "/shared-chats").json()["data"]["items"]
    assert [item["conversation_id"] for item in listed] == [THREAD]
    world.call("owner", "DELETE", f"/chat-shares/{THREAD}/users/{viewer.user_uuid}")
    assert world.shared().status_code == 404

    world.share()
    stored = world.auth.store.users[viewer.user_uuid]
    allowed = list(stored.role_ids)
    without_agent = world.auth.create_role([MENU_CHAT])
    without_chat = world.auth.create_role([RUNS_VIEW], agent_ids=[AGENT])
    for role, status in ((without_agent, 404), (without_chat, 403)):
        stored.role_ids = [role.role_id]
        assert world.shared().status_code == status
    stored.role_ids = allowed
    assert world.shared().status_code == 200

    assert world.call("owner", "DELETE", f"/threads/{THREAD}").status_code == 200
    assert world.shared().status_code == 404
    assert world.call("viewer", "GET", "/shared-chats").json()["data"]["items"] == []
    assert world.auth.service.chat_shares.get(THREAD) is None


def test_every_other_conversation_api_stays_closed_to_the_reader(world: _World) -> None:
    world.share()
    query = f"document_id={READABLE}&chunk_id={READABLE}:c1"
    for method, path, body in (
        ("GET", f"/threads/{THREAD}", None),
        ("GET", f"/threads/{THREAD}/export?format=docx", None),
        ("GET", f"/threads/{THREAD}/runs/run-1/export?format=xlsx", None),
        ("PATCH", f"/threads/{THREAD}", {"title": "改名"}),
        ("DELETE", f"/threads/{THREAD}", None),
        ("POST", f"/threads/{THREAD}/branch", {"run_id": "run-1"}),
        ("GET", "/runs/run-1", None),
        ("GET", "/runs/run-1/events", None),
        ("GET", "/runs/run-1/trace", None),
        ("GET", "/runs/run-1/artifacts", None),
        ("GET", f"/runs/run-1/source-preview?{query}", None),
        ("GET", f"/runs/run-1/figure-url?{query}", None),
        ("POST", "/runs/run-1/cancel", None),
        ("PUT", "/runs/run-1/feedback", {"rating": "helpful"}),
        ("POST", "/runs", {"goal": "続き", "agent_id": AGENT, "thread_id": THREAD}),
    ):
        for user in ("viewer", "other"):
            response = world.call(user, method, path, json=body)
            assert response.status_code == 404, (user, method, path, response.text)
    for user in ("viewer", "other"):
        listed = world.call(user, "GET", "/threads").json()["data"]
        assert (listed["items"], listed["total"]) == ([], 0)
    assert world.shared("other").status_code == 404
    assert world.shared().status_code == 200


def test_sharing_needs_the_permission_and_ownership(world: _World) -> None:
    world.share()
    path = f"/chat-shares/{THREAD}"
    sharer = world.auth.user_with_permissions("sharer-7303", [CHAT_SHARE], agent_ids=[AGENT])
    world.headers["sharer"] = login(sharer.login_user_id)
    for method, url, body in (
        ("GET", path, None),
        ("GET", f"{path}/candidates?keyword=vi", None),
        ("POST", f"{path}/users", {"user_uuids": ["x"], "turn_id": "run-1"}),
        ("POST", f"{path}/refresh", {"turn_id": "run-1"}),
        ("DELETE", f"{path}/users/{world.users['viewer'].user_uuid}", None),
    ):
        # 権限が無い人は、共有された人も 403。権限があっても他人の会話は 404。管理者は 403。
        assert world.call("viewer", method, url, json=body).status_code == 403
        assert world.call("sharer", method, url, json=body).status_code == 404
        assert world.call("admin", method, url, json=body).status_code == 403
    assert world.shared().status_code == 200


def test_draft_conversation_cannot_be_shared(world: _World) -> None:
    world.first.metadata["agent_version"] = "draft"
    assert world.share().status_code == 404


def test_new_run_fields_must_be_reviewed_before_they_are_shared() -> None:
    """Run に項目を足しても、共有の応答には出ない（`shared_run` に足すまで既定のまま）。"""
    run = RunState(id="run-1", goal="質問", agent_id=AGENT, status=RunStatus.COMPLETED)
    assert shared_run(run, {}, frozenset(), SourceNames.of([], [])).model_fields_set == {
        "id",
        "goal",
        "agent_id",
        "status",
        "thread_id",
        "artifacts",
        "created_at",
        "updated_at",
        "executed_by_me",
        "owned_by_me",
        "can_decide",
        "withheld_evidence_count",
    }
    assert "title" in SharedThreadView.model_fields
