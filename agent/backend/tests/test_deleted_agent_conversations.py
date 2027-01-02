"""削除した業務 Agent の会話（決定 D-7699）。

本人だけが読む・書き出す・消すことができ、続きの質問はできない。ほかの利用者の会話、残っている
業務 Agent の範囲から外れた会話、共有された会話の見え方は変えない（D-7303）。
"""

from __future__ import annotations

from typing import Any

import test_admin_operates_others as others
from security_support import client, login
from test_admin_operates_others import People

from app.features.agent.runtime import runtime_repository

people = others.people
READ_PATHS = (
    "/threads/{thread}",
    "/threads/{thread}/export?format=xlsx",
    "/threads/{thread}/runs/{run}/export?format=docx",
    "/runs/{run}",
    "/runs/{run}/artifacts",
    "/runs/{run}/events",
    "/runs/{run}/trace",
)


def _conversation(people: People) -> dict[str, str]:
    created = others._ask(login(people.alice_login), people.agent_id, "最初の質問")
    assert created.status_code == 200, created.text
    data = created.json()["data"]
    return {"thread": data["thread_id"], "run": data["id"]}


def _statuses(headers: dict[str, str], ids: dict[str, str]) -> set[int]:
    return {
        client.get(f"/api{path.format(**ids)}", headers=headers).status_code for path in READ_PATHS
    }


def _delete_agent(people: People) -> None:
    admin = login(people.admin_login)
    deleted = client.delete(f"/api/agents/{people.agent_id}", headers=admin)
    assert deleted.status_code == 200, deleted.text


def _thread_ids(headers: dict[str, str]) -> set[str]:
    listed = client.get("/api/threads?limit=100", headers=headers).json()["data"]["items"]
    return {item["thread_id"] for item in listed}


def test_owner_reads_and_deletes_the_conversation_but_cannot_continue(people: People) -> None:
    ids = _conversation(people)
    _delete_agent(people)
    alice = login(people.alice_login)

    assert _statuses(alice, ids) == {200}
    # 会話の履歴には並べない。入口は実行履歴の「会話を開く」。
    assert ids["thread"] not in _thread_ids(alice)
    found = client.post("/api/threads/search", json={"query": "最初の質問"}, headers=alice)
    assert found.json()["data"]["items"] == []

    # 続きの質問・名前の変更・評価・再実行は、使えない業務 Agent として今までどおり断る。
    thread, run = f"/api/threads/{ids['thread']}", f"/api/runs/{ids['run']}"
    refused = [
        others._ask(alice, people.agent_id, "続きの質問", ids["thread"]),
        client.patch(thread, json={"title": "変えた名前"}, headers=alice),
        client.post(f"{thread}/branch", json={"run_id": ids["run"]}, headers=alice),
        client.put(f"{run}/feedback", json={"rating": "helpful"}, headers=alice),
        client.post(f"{run}/replay", headers=alice),
    ]
    assert [response.status_code for response in refused] == [403] * len(refused)

    assert client.delete(thread, headers=alice).status_code == 200
    assert client.get(thread, headers=alice).status_code == 404
    # 記録は残す（D-7300）。
    assert runtime_repository.get_run(ids["run"]).thread_id is None


def test_other_users_do_not_see_the_conversation(people: People) -> None:
    """①ほかの利用者には、業務 Agent の削除の前も後も「無い」（404）。共有しても変わらない。"""
    ids = _conversation(people)
    bob = login(people.bob_login)
    assert _statuses(bob, ids) == {404}
    _delete_agent(people)
    assert _statuses(bob, ids) == {404}
    assert client.delete(f"/api/threads/{ids['thread']}", headers=bob).status_code == 404
    assert runtime_repository.get_run(ids["run"]).thread_id == ids["thread"]


def test_conversation_of_an_existing_agent_out_of_scope_stays_closed(people: People) -> None:
    """②通すのは削除した業務 Agent だけ。残っている業務 Agent から外れたら、自分の会話でも 403。"""
    ids = _conversation(people)
    _move_to_other_agent(people, ids["run"])
    alice = login(people.alice_login)
    assert _statuses(alice, ids) == {403}
    assert client.delete(f"/api/threads/{ids['thread']}", headers=alice).status_code == 403


def test_run_in_another_users_conversation_stays_closed(people: People) -> None:
    """自分が実行した Run でも、ほかの人の会話の Run は削除の後に読めるようにしない。"""
    ids = _conversation(people)
    repository: Any = runtime_repository
    with repository._lock:
        repository._runs[ids["run"]].thread_owner_user_uuid = people.bob
    _delete_agent(people)
    alice = login(people.alice_login)
    assert client.get(f"/api/runs/{ids['run']}", headers=alice).status_code == 403


def _move_to_other_agent(people: People, run_id: str) -> None:
    repository: Any = runtime_repository
    with repository._lock:
        repository._runs[run_id].agent_id = people.other_agent_id


def test_system_admin_reads_but_does_not_export(people: People) -> None:
    """system_admin の閲覧と、書き出しは本人だけ（#7302）なのは変わらない。"""
    ids = _conversation(people)
    _delete_agent(people)
    admin = login(people.admin_login)
    thread = f"/api/threads/{ids['thread']}"
    assert client.get(thread, headers=admin).status_code == 200
    assert client.get(f"{thread}/export?format=xlsx", headers=admin).status_code == 404
